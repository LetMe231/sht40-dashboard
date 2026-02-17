/**
 * @file app.js — Main dashboard UI wiring.
 *
 * Manages state synchronisation (WebSocket + HTTP polling), chart
 * interactions, detail/semantics rendering, and user controls.
 *
 * Conventions
 * -----------
 * - All DOM look-ups happen once at load time via `$()` / `$$()`.
 * - `setText()` is null-safe: missing elements are silently ignored.
 * - Toast notifications provide feedback for user actions and errors.
 * - Resize handlers are debounced to avoid layout thrashing.
 */

/* ================================================================== */
/*  § 1 — Utility helpers                                             */
/* ================================================================== */

/**
 * Shorthand for `document.getElementById`.
 * @param {string} id
 * @returns {HTMLElement | null}
 */
const $ = (id) => document.getElementById(id);

/**
 * Null-safe text setter.
 * @param {HTMLElement | null} el
 * @param {string}             value
 */
function setText(el, value) {
  if (el) el.textContent = value;
}

/**
 * Format a number to fixed decimals with optional unit.
 * @param {*}      v
 * @param {number} [digits=2]
 * @param {string} [unit=""]
 * @returns {string}
 */
function fmtNum(v, digits = 2, unit = "") {
  if (v == null || !Number.isFinite(Number(v))) return "--";
  return `${Number(v).toFixed(digits)}${unit}`;
}

/**
 * Return `HH:MM:SS` from an ISO string.
 * @param {string} iso
 * @returns {string}
 */
function niceTime(iso) {
  if (!iso) return "--";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/**
 * Return a full locale date/time from an ISO string.
 * @param {string} iso
 * @returns {string}
 */
function niceDateTime(iso) {
  if (!iso) return "--";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString([], {
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit",
      });
}

/** Escape HTML special characters to prevent injection. */
function escapeHtml(s) {
  return (s || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Return a debounced version of `fn` that delays by `ms`.
 * @param {Function} fn
 * @param {number}   ms
 * @returns {Function}
 */
function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

/**
 * Fetch JSON with cache-busting.
 * @param {string}         url
 * @param {RequestInit}    [opts]
 * @returns {Promise<any>}
 */
async function fetchJson(url, opts) {
  const r = await fetch(url, { cache: "no-store", ...opts });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/* ================================================================== */
/*  § 2 — Toast notifications                                        */
/* ================================================================== */

/**
 * Show a Bootstrap toast message.
 *
 * @param {string}  message  Text to display.
 * @param {"info"|"success"|"warning"|"danger"} [type="info"]
 * @param {number}  [duration=3000]  Auto-hide delay in ms.
 */
function showToast(message, type = "info", duration = 3000) {
  const container = $("toastContainer");
  if (!container) return;

  const colorMap = { info: "primary", success: "success", warning: "warning", danger: "danger" };
  const bg = `text-bg-${colorMap[type] || "primary"}`;

  const wrapper = document.createElement("div");
  wrapper.className = `toast align-items-center border-0 ${bg}`;
  wrapper.setAttribute("role", "alert");
  wrapper.setAttribute("aria-live", "assertive");
  wrapper.setAttribute("aria-atomic", "true");
  wrapper.innerHTML = `
    <div class="d-flex">
      <div class="toast-body">${escapeHtml(message)}</div>
      <button type="button" class="btn-close btn-close-white me-2 m-auto"
              data-bs-dismiss="toast" aria-label="Close"></button>
    </div>`;

  container.appendChild(wrapper);
  const toast = new bootstrap.Toast(wrapper, { delay: duration });
  toast.show();
  wrapper.addEventListener("hidden.bs.toast", () => wrapper.remove());
}

/* ================================================================== */
/*  § 3 — Application state                                          */
/* ================================================================== */

/** @type {number} Current visible window in seconds. */
let rangeSeconds = 10 * 60;

/** @type {string | null} Last known sample timestamp. */
let lastSeenTime = null;

/** @type {boolean} */
let loggingEnabled = true;

/** @type {Array<{start: string, end: string | null}>} */
let disconnectPeriods = [];

/** @type {string | null} */
let disconnectOpenStart = null;

/** @type {Object | null} */
let latestSnapshot = null;

/** @type {Array<Object>} */
let historySnapshot = [];

/** @type {Object | null} */
let diagnosticsSnapshot = null;

/** @type {Array<{t: string, note: string}>} */
let eventsCache = [];

/** @type {boolean} */
let wsOk = false;

/* ================================================================== */
/*  § 4 — DOM references (resolved once)                              */
/* ================================================================== */

const badge       = $("badgeStatus");
const tempEl      = $("tempValue");
const rhEl        = $("rhValue");
const batEl       = $("batValue");
const batBar      = $("batBar");
const lastUpdateEl = $("lastUpdate");
const modeEl      = $("modeValue");
const wsStateEl   = $("wsState");
const dbInfoEl    = $("dbInfo");
const diagBox     = $("diagBox");
const eventsList  = $("eventsList");
const btnLogging  = $("btnLogging");
const btnMark     = $("btnMark");
const btnDeleteEvent = $("btnDeleteEvent");
const btnRange2      = $("btnRange2");
const btnRange10     = $("btnRange10");
const btnRange30     = $("btnRange30");
const btnRange1h     = $("btnRange1h");
const btnRange2h     = $("btnRange2h");
const btnRange6h     = $("btnRange6h");
const btnRange24h    = $("btnRange24h");
const btnReconnect   = $("btnReconnect");

/** Details + semantics field references. */
const D = {
  status:           $("detailsStatus"),
  lastSample:       $("detailsLastSample"),
  temp:             $("detailsTemp"),
  rh:               $("detailsRh"),
  battery:          $("detailsBattery"),
  mode:             $("detailsMode"),
  range:            $("detailsRange"),
  points:           $("detailsPoints"),
  span:             $("detailsSpan"),
  tempStats:        $("detailsTempStats"),
  rhStats:          $("detailsRhStats"),
  events:           $("detailsEvents"),
  disconnects:      $("detailsDisconnects"),
  address:          $("detailsAddress"),
  ws:               $("detailsWs"),
  logging:          $("detailsLogging"),
  connectRatio:     $("detailsConnectRatio"),
  reconnects:       $("detailsReconnects"),
  connectMs:        $("detailsConnectMs"),
  disconnectReason: $("detailsDisconnectReason"),
  readError:        $("detailsReadError"),
  dbPath:           $("detailsDbPath"),
  semComfort:       $("semComfort"),
  semDewPoint:      $("semDewPoint"),
  semAbsHumidity:   $("semAbsHumidity"),
  semVpd:           $("semVpd"),
  semTempTrend:     $("semTempTrend"),
  semRhTrend:       $("semRhTrend"),
  semTempSigma:     $("semTempSigma"),
  semRhSigma:       $("semRhSigma"),
  semWetBulb:       $("semWetBulb"),
  semHumidex:       $("semHumidex"),
  semHeatIndex:     $("semHeatIndex"),
  semDewSpread:     $("semDewSpread"),
  semCondRisk:      $("semCondRisk"),
  semMoldRisk:      $("semMoldRisk"),
  semTempAvg15:     $("semTempAvg15"),
  semRhAvg15:       $("semRhAvg15"),
};

/* ================================================================== */
/*  § 5 — Chart setup                                                 */
/* ================================================================== */

const chart = makeChart($("chart"));
window.chartInstance = chart;

// Resize on tab-switch and window resize (debounced).
$("tab-dash")?.addEventListener("shown.bs.tab", () => resizeChart(chart));

function layoutChartHeight() {
  const chartFlex = $("chartFlex");
  const dash = $("pane-dash");
  if (!chartFlex || !dash) return;
  if (!dash.classList.contains("active") && !dash.classList.contains("show")) return;

  const rect = chartFlex.getBoundingClientRect();
  const available = window.innerHeight - rect.top - 34;
  chartFlex.style.height = `${Math.max(260, available)}px`;
  window.chartInstance?.resize();
}

const debouncedLayout = debounce(layoutChartHeight, 100);
window.addEventListener("resize", debouncedLayout);
$("tab-dash")?.addEventListener("shown.bs.tab", layoutChartHeight);
setTimeout(layoutChartHeight, 50);

/* ================================================================== */
/*  § 6 — Psychrometric / semantic calculations                      */
/* ================================================================== */

/** @param {number} t °C  @param {number} rh %  @returns {number|null} */
function dewPointC(t, rh) {
  if (!Number.isFinite(t) || !Number.isFinite(rh) || rh <= 0) return null;
  const g = Math.log(rh / 100) + (17.62 * t) / (243.12 + t);
  return (243.12 * g) / (17.62 - g);
}

/** @returns {number|null} g/m³ */
function absoluteHumidity(t, rh) {
  if (!Number.isFinite(t) || !Number.isFinite(rh) || rh <= 0) return null;
  const svp = 6.112 * Math.exp((17.67 * t) / (t + 243.5));
  return (2.1674 * (rh / 100) * svp) / (273.15 + t) * 100;
}

/** @returns {number|null} kPa */
function vpdKpa(t, rh) {
  if (!Number.isFinite(t) || !Number.isFinite(rh)) return null;
  return 0.6108 * Math.exp((17.27 * t) / (t + 237.3)) * (1 - rh / 100);
}

/** @returns {number|null} */
function stddev(vals) {
  if (!vals.length) return null;
  const m = vals.reduce((a, b) => a + b, 0) / vals.length;
  return Math.sqrt(vals.reduce((a, v) => a + (v - m) ** 2, 0) / vals.length);
}

/** @returns {number|null} */
function avg(vals) {
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

/** Filter points within last N seconds (based on array's final timestamp). */
function pointsSince(pts, seconds) {
  if (!pts.length) return [];
  const last = new Date(pts[pts.length - 1].t).getTime();
  if (Number.isNaN(last)) return [];
  const cutoff = last - seconds * 1000;
  return pts.filter((p) => {
    const ts = new Date(p.t).getTime();
    return !Number.isNaN(ts) && ts >= cutoff;
  });
}

/** @returns {number|null} Stull approximation */
function wetBulbC(t, rh) {
  if (!Number.isFinite(t) || !Number.isFinite(rh)) return null;
  const r = Math.max(1, Math.min(100, rh));
  return (
    t * Math.atan(0.151977 * Math.sqrt(r + 8.313659)) +
    Math.atan(t + r) -
    Math.atan(r - 1.676331) +
    0.00391838 * r ** 1.5 * Math.atan(0.023101 * r) -
    4.686035
  );
}

/** @returns {number|null} */
function humidex(t, dp) {
  if (!Number.isFinite(t) || !Number.isFinite(dp)) return null;
  const e = 6.11 * Math.exp(5417.753 * (1 / 273.16 - 1 / (273.15 + dp)));
  return t + 0.5555 * (e - 10);
}

/** @returns {number|null} */
function heatIndexC(t, rh) {
  if (!Number.isFinite(t) || !Number.isFinite(rh)) return null;
  if (t < 26.7 || rh < 40) return t;
  const tF = t * 9 / 5 + 32;
  const hi = -42.379 + 2.04901523 * tF + 10.14333127 * rh
    - 0.22475541 * tF * rh - 0.00683783 * tF ** 2 - 0.05481717 * rh ** 2
    + 0.00122874 * tF ** 2 * rh + 0.00085282 * tF * rh ** 2
    - 0.00000199 * tF ** 2 * rh ** 2;
  return (hi - 32) * 5 / 9;
}

/** @returns {string} */
function condensationRisk(spread) {
  if (!Number.isFinite(spread)) return "Unknown";
  if (spread <= 1.5) return "High";
  if (spread <= 3.0) return "Medium";
  return "Low";
}

/** @returns {string} */
function moldRisk(rh) {
  if (!Number.isFinite(rh)) return "Unknown";
  if (rh >= 75) return "High";
  if (rh >= 65) return "Medium";
  return "Low";
}

/** @returns {string} */
function classifyComfort(t, rh) {
  if (!Number.isFinite(t) || !Number.isFinite(rh)) return "Unknown";
  if (t >= 20 && t <= 24 && rh >= 40 && rh <= 60) return "Comfortable";
  if (t < 18) return "Too cold";
  if (t > 27) return "Too warm";
  if (rh < 35) return "Too dry";
  if (rh > 70) return "Too humid";
  return "Acceptable";
}

/** @returns {string} */
function trendLabel(delta, unit) {
  if (!Number.isFinite(delta)) return "--";
  return `${delta > 0 ? "+" : ""}${delta.toFixed(2)} ${unit}`;
}

/**
 * Map a risk / comfort label to a Bootstrap badge class.
 * @param {string} label
 * @returns {string} e.g. "text-bg-success"
 */
function riskBadge(label) {
  const l = (label || "").toLowerCase();
  if (["comfortable", "low"].includes(l)) return "text-bg-success";
  if (["acceptable", "medium"].includes(l)) return "text-bg-warning";
  if (["high", "too cold", "too warm", "too dry", "too humid"].includes(l)) return "text-bg-danger";
  return "text-bg-secondary";
}

/**
 * Set text **and** apply a coloured badge on an element.
 * @param {HTMLElement|null} el
 * @param {string}           label
 */
function setBadgeText(el, label) {
  if (!el) return;
  el.textContent = label;
  el.className = `badge ${riskBadge(label)}`;
}

/* ================================================================== */
/*  § 7 — Statistics helpers                                          */
/* ================================================================== */

function stats(values) {
  if (!values.length) return "--";
  const min = Math.min(...values);
  const max = Math.max(...values);
  const a = values.reduce((acc, v) => acc + v, 0) / values.length;
  return `${fmtNum(min)} / ${fmtNum(a)} / ${fmtNum(max)}`;
}

function rangeLabel(seconds) {
  return seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`;
}

/* ================================================================== */
/*  § 8 — Disconnect tracking                                        */
/* ================================================================== */

function isDisconnectedStatus(status) {
  const s = (status ?? "").toString().toLowerCase();
  if (!s || s === "ok") return false;
  return /disconnect|connect|reconnect|error/.test(s);
}

function markDisconnectState(status, tsHint) {
  const ts = tsHint || new Date().toISOString();
  if (isDisconnectedStatus(status)) {
    if (!disconnectOpenStart) disconnectOpenStart = ts;
    return;
  }
  if (disconnectOpenStart) {
    disconnectPeriods.push({ start: disconnectOpenStart, end: ts });
    disconnectOpenStart = null;
    if (disconnectPeriods.length > 200) disconnectPeriods = disconnectPeriods.slice(-200);
  }
}

/* ================================================================== */
/*  § 9 — Rendering                                                   */
/* ================================================================== */

function refreshAnnotations() {
  const open = disconnectOpenStart
    ? [...disconnectPeriods, { start: disconnectOpenStart, end: null }]
    : disconnectPeriods;
  try {
    if (typeof setAnnotations === "function") setAnnotations(chart, eventsCache, open);
  } catch { /* keep UI alive */ }
  renderDetails();
}

/** Populate Details + Semantics panels. */
function renderDetails() {
  if (!D.status) return;

  const latest = latestSnapshot || {};
  const diag = diagnosticsSnapshot || {};
  const pts = historySnapshot || [];
  const temps = pts.map((p) => Number(p.temp)).filter(Number.isFinite);
  const rhs = pts.map((p) => Number(p.rh)).filter(Number.isFinite);

  // Visible span
  let span = "--";
  if (pts.length >= 2) {
    const s = new Date(pts[0].t).getTime();
    const e = new Date(pts[pts.length - 1].t).getTime();
    if (!Number.isNaN(s) && !Number.isNaN(e) && e >= s) {
      const sec = Math.round((e - s) / 1000);
      const mm = Math.floor(sec / 60);
      const ss = sec % 60;
      span = mm > 0 ? `${mm}m ${ss}s` : `${sec}s`;
    }
  }

  const dcCount = disconnectPeriods.length + (disconnectOpenStart ? 1 : 0);
  const tNow = Number(latest.temp_c);
  const rhNow = Number(latest.rh_percent);

  // Windowed sub-sets
  const r5 = pointsSince(pts, 300);
  const r15 = pointsSince(pts, 900);
  const rT5 = r5.map((p) => Number(p.temp)).filter(Number.isFinite);
  const rR5 = r5.map((p) => Number(p.rh)).filter(Number.isFinite);
  const rT15 = r15.map((p) => Number(p.temp)).filter(Number.isFinite);
  const rR15 = r15.map((p) => Number(p.rh)).filter(Number.isFinite);
  const tDelta = rT5.length >= 2 ? rT5[rT5.length - 1] - rT5[0] : null;
  const rDelta = rR5.length >= 2 ? rR5[rR5.length - 1] - rR5[0] : null;

  // Derived metrics
  const dew = dewPointC(tNow, rhNow);
  const ah = absoluteHumidity(tNow, rhNow);
  const vpd = vpdKpa(tNow, rhNow);
  const tSigma = stddev(rT5);
  const rSigma = stddev(rR5);
  const wb = wetBulbC(tNow, rhNow);
  const hx = humidex(tNow, dew);
  const hi = heatIndexC(tNow, rhNow);
  const dewSpread = Number.isFinite(dew) ? tNow - dew : null;
  const tAvg15 = avg(rT15);
  const rAvg15 = avg(rR15);

  // --- Details tab ---
  setText(D.status,           badge?.textContent || latest.status || "--");
  setText(D.lastSample,       latest.time ? niceDateTime(latest.time) : "--");
  setText(D.temp,             fmtNum(latest.temp_c, 2, " °C"));
  setText(D.rh,               fmtNum(latest.rh_percent, 2, " %RH"));
  setText(D.battery,          latest.battery_percent == null ? "--" : `${latest.battery_percent} %`);
  setText(D.mode,             latest.mode || "--");
  setText(D.range,            rangeLabel(rangeSeconds));
  setText(D.points,           String(pts.length));
  setText(D.span,             span);
  setText(D.tempStats,        stats(temps));
  setText(D.rhStats,          stats(rhs));
  setText(D.events,           String(eventsCache.length));
  setText(D.disconnects,      disconnectOpenStart ? `${dcCount} (active)` : String(dcCount));
  setText(D.address,          diag.address || "--");
  setText(D.ws,               wsStateEl?.textContent || "--");
  setText(D.logging,          loggingEnabled ? "ON" : "OFF");
  setText(D.connectRatio,     `${diag.connect_attempts ?? "--"} / ${diag.connect_success ?? "--"}`);
  setText(D.reconnects,       String(diag.reconnects ?? "--"));
  setText(D.connectMs,        diag.last_connect_ms == null ? "--" : `${diag.last_connect_ms} ms`);
  setText(D.disconnectReason, diag.last_disconnect_reason || "--");
  setText(D.readError,        diag.last_read_error || "--");
  setText(D.dbPath,           diag.db_path || "--");

  // --- Semantics tab (colour-coded badges for risk fields) ---
  const comfortLabel = classifyComfort(tNow, rhNow);
  const condLabel = condensationRisk(dewSpread);
  const moldLabel = moldRisk(rhNow);

  setBadgeText(D.semComfort, comfortLabel);
  setText(D.semDewPoint,      dew == null ? "--" : `${dew.toFixed(2)} °C`);
  setText(D.semAbsHumidity,   ah == null ? "--" : `${ah.toFixed(2)} g/m³`);
  setText(D.semVpd,           vpd == null ? "--" : `${vpd.toFixed(3)} kPa`);
  setText(D.semTempTrend,     trendLabel(tDelta, "°C"));
  setText(D.semRhTrend,       trendLabel(rDelta, "%RH"));
  setText(D.semTempSigma,     tSigma == null ? "--" : `${tSigma.toFixed(3)} °C`);
  setText(D.semRhSigma,       rSigma == null ? "--" : `${rSigma.toFixed(3)} %RH`);
  setText(D.semWetBulb,       wb == null ? "--" : `${wb.toFixed(2)} °C`);
  setText(D.semHumidex,       hx == null ? "--" : hx.toFixed(1));
  setText(D.semHeatIndex,     hi == null ? "--" : `${hi.toFixed(2)} °C`);
  setText(D.semDewSpread,     dewSpread == null ? "--" : `${dewSpread.toFixed(2)} °C`);
  setBadgeText(D.semCondRisk, condLabel);
  setBadgeText(D.semMoldRisk, moldLabel);
  setText(D.semTempAvg15,     tAvg15 == null ? "--" : `${tAvg15.toFixed(2)} °C`);
  setText(D.semRhAvg15,       rAvg15 == null ? "--" : `${rAvg15.toFixed(2)} %RH`);
}

/* ================================================================== */
/*  § 10 — Status badge                                               */
/* ================================================================== */

function setBadge(status) {
  const s = (status ?? "").toString().toLowerCase();
  let label = "Unknown";

  if (s === "ok") label = "Live";
  else if (s.includes("reconnect")) label = "Reconnecting";
  else if (s.includes("connect")) label = "Connecting";
  else if (s.startsWith("disconnected")) label = "Disconnected";
  else if (s.includes("error")) label = "Read error";
  else if (s) label = s;

  badge.textContent = label;
  badge.classList.remove("text-bg-secondary", "text-bg-success", "text-bg-warning", "text-bg-danger");

  if (s === "ok")                                       badge.classList.add("text-bg-success");
  else if (/connect|reconnect/.test(s))                 badge.classList.add("text-bg-warning");
  else if (/error|disconnected/.test(s))                badge.classList.add("text-bg-danger");
  else                                                  badge.classList.add("text-bg-secondary");

  // Show reconnect button only when disconnected or in error.
  if (btnReconnect) {
    const showBtn = /error|disconnected/.test(s);
    btnReconnect.classList.toggle("d-none", !showBtn);
  }
}

/* ================================================================== */
/*  § 11 — Data application helpers                                   */
/* ================================================================== */

function applyLatest(j) {
  if (!j) return;
  latestSnapshot = j;
  markDisconnectState(j.status, j.time);
  setBadge(j.status);

  if (modeEl) modeEl.textContent = j.mode ?? "--";
  if (j.time) lastUpdateEl.textContent = niceTime(j.time);
  if (j.temp_c != null) tempEl.textContent = Number(j.temp_c).toFixed(2);
  if (j.rh_percent != null) rhEl.textContent = Number(j.rh_percent).toFixed(2);

  if (j.battery_percent != null) {
    batEl.textContent = j.battery_percent;
    batBar.style.width = `${j.battery_percent}%`;
    batBar.classList.toggle("bg-danger", j.battery_percent <= 15);
    batBar.classList.toggle("bg-warning", j.battery_percent > 15 && j.battery_percent <= 35);
    batBar.classList.toggle("bg-success", j.battery_percent > 35);
  }

  if (typeof j.logging_enabled === "boolean") {
    loggingEnabled = j.logging_enabled;
    updateLoggingButton();
  }
}

function updateLoggingButton() {
  if (!btnLogging) return;
  btnLogging.innerHTML = loggingEnabled
    ? '<i class="bi bi-database"></i> Logging: ON'
    : '<i class="bi bi-database"></i> Logging: OFF';
  renderDetails();
}

function setActiveRange(btn) {
  [btnRange2, btnRange10, btnRange30, btnRange1h, btnRange2h, btnRange6h, btnRange24h].filter(Boolean).forEach((b) => b.classList.remove("active"));
  btn?.classList.add("active");
}

function renderEventsList() {
  if (!eventsList) return;
  if (!eventsCache.length) { eventsList.textContent = "None"; return; }
  eventsList.innerHTML = eventsCache
    .slice(-20)
    .reverse()
    .map((e) => `<div class="events-item"><div class="text-light">${escapeHtml(e.note)}</div><div>${e.t}</div></div>`)
    .join("");
}

/* ================================================================== */
/*  § 12 — Network: init helpers                                      */
/* ================================================================== */

async function initHistory() {
  try {
    const hist = await fetchJson(`/api/history?seconds=${rangeSeconds}`);
    historySnapshot = hist;
    setChartData(chart, hist);
    refreshAnnotations();
    autoscaleY(chart);
    chart.update("none");
    if (hist.length) lastSeenTime = hist[hist.length - 1].t;
  } catch {
    historySnapshot = [];
    refreshAnnotations();
  }
}

async function initEvents() {
  try { eventsCache = await fetchJson("/api/events"); } catch { eventsCache = []; }
  refreshAnnotations();
  renderEventsList();
}

async function initDiagnostics() {
  try {
    const d = await fetchJson("/api/diagnostics");
    diagnosticsSnapshot = d;
    if (dbInfoEl) dbInfoEl.textContent = `DB: ${d.db_path}`;
    if (diagBox) diagBox.textContent = JSON.stringify(d, null, 2);
  } catch { /* retain existing snapshot */ }
  renderDetails();
}

function setWsState(s) {
  if (wsStateEl) wsStateEl.textContent = s;
  renderDetails();
}

/* ================================================================== */
/*  § 13 — WebSocket real-time stream                                 */
/* ================================================================== */

function connectWs() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  setWsState("connecting");

  let ws;
  try {
    ws = new WebSocket(`${proto}://${location.host}/ws`);
  } catch {
    wsOk = false;
    setWsState("failed");
    setTimeout(connectWs, 1500);
    return;
  }

  ws.onopen = () => { wsOk = true; setWsState("connected"); };
  ws.onclose = () => { wsOk = false; setWsState("disconnected"); setTimeout(connectWs, 1500); };
  ws.onerror = () => { wsOk = false; setWsState("error"); };

  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);

      if (msg.type === "sample") {
        markDisconnectState("ok", msg.latest?.time ?? msg.point?.t);
        applyLatest(msg.latest);
        appendPoint(chart, msg.point);
        trimToWindow(chart, rangeSeconds);

        // Keep historySnapshot in sync.
        historySnapshot.push(msg.point);
        const maxPts = Math.max(rangeSeconds * 2, 1200);
        if (historySnapshot.length > maxPts) historySnapshot = historySnapshot.slice(-maxPts);

        const latestTs = new Date(msg.point?.t).getTime();
        if (!Number.isNaN(latestTs) && rangeSeconds > 0) {
          const cutoff = latestTs - rangeSeconds * 1000;
          historySnapshot = historySnapshot.filter((p) => {
            const ts = new Date(p.t).getTime();
            return !Number.isNaN(ts) && ts >= cutoff;
          });
        }

        refreshAnnotations();
        autoscaleY(chart);
        chart.update("none");
        lastSeenTime = msg.latest?.time ?? lastSeenTime;

      } else if (msg.type === "status") {
        markDisconnectState(msg.status, new Date().toISOString());
        setBadge(msg.status);
        refreshAnnotations();

      } else if (msg.type === "event") {
        eventsCache.push(msg.event);
        refreshAnnotations();
        renderEventsList();

      } else if (msg.type === "diagnostics") {
        diagnosticsSnapshot = { ...(diagnosticsSnapshot || {}), ...msg.diagnostics };
        if (diagBox) diagBox.textContent = JSON.stringify(msg.diagnostics, null, 2);
        renderDetails();
      }
    } catch { /* ignore malformed messages */ }
  };
}

/* ================================================================== */
/*  § 14 — HTTP polling fallback                                      */
/* ================================================================== */

async function pollTick() {
  try {
    const j = await fetchJson("/api/latest");
    applyLatest(j);
    refreshAnnotations();

    const now = Date.now();
    if (!pollTick._lastSync || now - pollTick._lastSync >= 2000) {
      pollTick._lastSync = now;
      await initHistory();
    }
    if (j.time && j.time !== lastSeenTime) lastSeenTime = j.time;
  } catch { /* keep scheduler alive */ }
}

let diagCounter = 0;
async function diagTick() {
  diagCounter++;
  if (diagCounter % 5 === 0) await initDiagnostics();
}

/* ================================================================== */
/*  § 15 — User controls                                              */
/* ================================================================== */

btnLogging?.addEventListener("click", async () => {
  loggingEnabled = !loggingEnabled;
  updateLoggingButton();
  try {
    await fetchJson("/api/logging", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: loggingEnabled }),
    });
    showToast(`Logging ${loggingEnabled ? "enabled" : "disabled"}`, "success");
  } catch {
    showToast("Failed to toggle logging", "danger");
  }
});

btnMark?.addEventListener("click", async () => {
  const note = prompt("Event note (e.g. 'opened window', 'sprayed water'):");
  if (!note) return;
  try {
    await fetchJson("/api/event", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note }),
    });
    showToast("Event marked", "success");
  } catch {
    showToast("Failed to add event", "danger");
  }
});

btnDeleteEvent?.addEventListener("click", async () => {
  try {
    await fetchJson("/api/event/latest", { method: "DELETE" });
    await initEvents();
    autoscaleY(chart);
    chart.update("none");
    showToast("Latest event deleted", "info");
  } catch {
    showToast("Failed to delete event", "danger");
  }
});

async function setRange(seconds, btn) {
  rangeSeconds = seconds;
  setActiveRange(btn);
  await initHistory();
  trimToWindow(chart, rangeSeconds);
  refreshAnnotations();
  autoscaleY(chart);
  chart.update("none");
  chart.resize();
}

btnRange2?.addEventListener("click", () => setRange(120, btnRange2));
btnRange10?.addEventListener("click", () => setRange(600, btnRange10));
btnRange30?.addEventListener("click", () => setRange(1800, btnRange30));
btnRange1h?.addEventListener("click", () => setRange(3600, btnRange1h));
btnRange2h?.addEventListener("click", () => setRange(7200, btnRange2h));
btnRange6h?.addEventListener("click", () => setRange(21600, btnRange6h));
btnRange24h?.addEventListener("click", () => setRange(86400, btnRange24h));

btnReconnect?.addEventListener("click", () => {
  showToast("Forcing reconnect...", "warning", 2000);
  connectWs();
  pollTick();
});

/* ================================================================== */
/*  § 16 — Boot sequence                                              */
/* ================================================================== */

(async function boot() {
  try {
    const latest = await fetchJson("/api/latest");
    applyLatest(latest);
  } catch { /* continue boot */ }

  await Promise.allSettled([
    initDiagnostics(),
    initHistory(),
    initEvents(),
  ]);

  updateLoggingButton();
  connectWs();

  setInterval(pollTick, 1000);
  setInterval(diagTick, 1000);
  pollTick();

  showToast("Dashboard ready", "success", 2000);
})();
