/**
 * @file charts.js — Chart.js construction and update helpers.
 *
 * Provides factory, data-manipulation, and annotation-rendering
 * functions consumed by `app.js`.  All functions are intentionally
 * global so the dashboard script can call them without a module loader.
 */

/* ------------------------------------------------------------------ */
/*  Constants                                                         */
/* ------------------------------------------------------------------ */

/** @type {string} */
const CHART_GRID_COLOR = "rgba(255,255,255,.06)";

/** Default border width for dataset lines. */
const LINE_WIDTH = 2;

/* ------------------------------------------------------------------ */
/*  Chart factory                                                     */
/* ------------------------------------------------------------------ */

/**
 * Create a dual-axis (Temperature / Humidity) line chart.
 *
 * @param {HTMLCanvasElement} ctx  Canvas element to render into.
 * @returns {Chart}               Configured Chart.js instance.
 */
function makeChart(ctx) {
  return new Chart(ctx, {
    type: "line",
    data: {
      labels: [],
      datasets: [
        {
          label: "Temperature (°C)",
          data: [],
          tension: 0.25,
          pointRadius: 0,
          borderWidth: LINE_WIDTH,
          yAxisID: "yTemp",
        },
        {
          label: "Humidity (%RH)",
          data: [],
          tension: 0.25,
          pointRadius: 0,
          borderWidth: LINE_WIDTH,
          yAxisID: "yRh",
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: { top: 6, right: 6, bottom: 0, left: 6 } },
      animation: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: true },
        annotation: { annotations: {} },
        tooltip: {
          callbacks: {
            /** Show full locale date/time in tooltip header. */
            title(items) {
              const label = items?.[0]?.label;
              const d = new Date(label);
              return Number.isNaN(d.getTime()) ? (label ?? "") : d.toLocaleString();
            },
          },
        },
      },
      scales: {
        x: {
          ticks: {
            maxTicksLimit: 8,
            callback(value) {
              const ts = this.getLabelForValue(value);
              const d = new Date(ts);
              if (Number.isNaN(d.getTime())) return "";
              return d.toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              });
            },
          },
          grid: { color: CHART_GRID_COLOR },
        },
        yTemp: {
          position: "left",
          title: { display: true, text: "°C" },
          grid: { color: CHART_GRID_COLOR },
        },
        yRh: {
          position: "right",
          title: { display: true, text: "%RH" },
          grid: { drawOnChartArea: false },
          min: 0,
          max: 100,
        },
      },
    },
  });
}

/* ------------------------------------------------------------------ */
/*  Data manipulation                                                 */
/* ------------------------------------------------------------------ */

/**
 * Replace chart data with a complete server-supplied window.
 *
 * @param {Chart}           chart   Target chart instance.
 * @param {Array<Object>}   points  `[{t, temp, rh}, …]`
 */
function setChartData(chart, points) {
  chart.data.labels = points.map((p) => p.t);
  chart.data.datasets[0].data = points.map((p) => p.temp);
  chart.data.datasets[1].data = points.map((p) => p.rh);
  chart.update("none");
}

/**
 * Append a single data point to the chart without re-rendering.
 *
 * @param {Chart}  chart  Target chart.
 * @param {Object} p      `{t, temp, rh}`
 */
function appendPoint(chart, p) {
  chart.data.labels.push(p.t);
  chart.data.datasets[0].data.push(p.temp);
  chart.data.datasets[1].data.push(p.rh);
}

/**
 * Trim the chart to keep only the last `windowSeconds` of data,
 * using real timestamps rather than sample count.
 *
 * @param {Chart}  chart          Target chart.
 * @param {number} windowSeconds  Visible time window in seconds.
 */
function trimToWindow(chart, windowSeconds) {
  const labels = chart.data.labels;
  if (!labels.length || windowSeconds <= 0) return;

  const latestTs = new Date(labels[labels.length - 1]).getTime();
  if (Number.isNaN(latestTs)) return;

  const cutoffTs = latestTs - windowSeconds * 1000;

  while (labels.length > 0) {
    const oldestTs = new Date(labels[0]).getTime();
    if (Number.isNaN(oldestTs) || oldestTs >= cutoffTs) break;
    labels.shift();
    chart.data.datasets[0].data.shift();
    chart.data.datasets[1].data.shift();
  }
}

/* ------------------------------------------------------------------ */
/*  Annotations (events + disconnect regions)                         */
/* ------------------------------------------------------------------ */

/**
 * Find the chart label index closest to `targetTs` using binary search.
 *
 * @param {Array<{index:number, ts:number}>} labelTimes  Pre-parsed label timestamps.
 * @param {number}                           targetTs    Epoch ms to locate.
 * @returns {number}                                     Nearest label index.
 */
function _nearestIndex(labelTimes, targetTs) {
  let lo = 0;
  let hi = labelTimes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (labelTimes[mid].ts < targetTs) lo = mid + 1;
    else hi = mid;
  }
  // Check neighbours for the true closest.
  if (lo > 0) {
    const dPrev = Math.abs(labelTimes[lo - 1].ts - targetTs);
    const dCurr = Math.abs(labelTimes[lo].ts - targetTs);
    if (dPrev < dCurr) return labelTimes[lo - 1].index;
  }
  return labelTimes[lo].index;
}

/** @deprecated Use {@link setAnnotations} instead. */
function setEventMarkers(chart, events) {
  setAnnotations(chart, events, []);
}

/**
 * Render event lines and disconnect-period boxes on the chart.
 *
 * @param {Chart}         chart              Target chart.
 * @param {Array<Object>} events             `[{t, note}, …]`
 * @param {Array<Object>} disconnectPeriods  `[{start, end?}, …]`
 */
function setAnnotations(chart, events, disconnectPeriods) {
  /** @type {Object<string, Object>} */
  const ann = {};
  const labels = chart.data.labels ?? [];
  if (!labels.length) {
    chart.options.plugins.annotation.annotations = ann;
    chart.update("none");
    return;
  }

  const labelTimes = labels.map((label, index) => ({
    index,
    ts: new Date(label).getTime(),
  }));
  const visibleStartTs = labelTimes[0].ts;
  const visibleEndTs = labelTimes[labelTimes.length - 1].ts;

  // --- disconnect regions ---
  let discIdx = 0;
  for (const period of disconnectPeriods ?? []) {
    const startTs = new Date(period.start).getTime();
    const endTs = period.end ? new Date(period.end).getTime() : visibleEndTs;
    if (Number.isNaN(startTs) || Number.isNaN(endTs)) continue;
    if (endTs < visibleStartTs || startTs > visibleEndTs) continue;

    let xMin = _nearestIndex(labelTimes, Math.max(startTs, visibleStartTs));
    let xMax = _nearestIndex(labelTimes, Math.min(endTs, visibleEndTs));
    if (xMax < xMin) [xMin, xMax] = [xMax, xMin];
    if (xMin === xMax) {
      xMin = Math.max(0, xMin - 0.35);
      xMax = Math.min(labelTimes.length - 1, xMax + 0.35);
    }

    ann[`disc${discIdx}`] = {
      type: "box",
      xScaleID: "x",
      xMin,
      xMax,
      backgroundColor: "rgba(220, 53, 69, 0.14)",
      borderWidth: 0,
    };
    discIdx++;
  }

  // --- event markers ---
  let evIdx = 0;
  for (const e of events ?? []) {
    const eventTs = new Date(e.t).getTime();
    if (Number.isNaN(eventTs)) continue;
    if (eventTs < visibleStartTs || eventTs > visibleEndTs) continue;

    const xIndex = _nearestIndex(labelTimes, eventTs);
    ann[`ev${evIdx}`] = {
      type: "line",
      xScaleID: "x",
      xMin: xIndex,
      xMax: xIndex,
      borderWidth: 2,
      borderDash: [6, 6],
      label: {
        display: true,
        content:
          e.note.length > 20 ? e.note.slice(0, 20) + "\u2026" : e.note,
        position: "start",
      },
    };
    evIdx++;
  }

  chart.options.plugins.annotation.annotations = ann;
  chart.update("none");
}

/* ------------------------------------------------------------------ */
/*  Axis helpers                                                      */
/* ------------------------------------------------------------------ */

/**
 * Auto-scale both Y-axes to fit visible data with padding.
 *
 * @param {Chart} chart  Target chart.
 */
function autoscaleY(chart) {
  const temps = chart.data.datasets[0].data.filter(Number.isFinite);
  const rhs = chart.data.datasets[1].data.filter(Number.isFinite);

  if (temps.length) {
    const minT = Math.min(...temps);
    const maxT = Math.max(...temps);
    const pad = Math.max(0.2, (maxT - minT) * 0.15);
    chart.options.scales.yTemp.min = minT - pad;
    chart.options.scales.yTemp.max = maxT + pad;
  }

  if (rhs.length) {
    const minH = Math.min(...rhs);
    const maxH = Math.max(...rhs);
    const pad = Math.max(1.0, (maxH - minH) * 0.15);
    chart.options.scales.yRh.min = Math.max(0, minH - pad);
    chart.options.scales.yRh.max = Math.min(100, maxH + pad);
  }
}

/**
 * Force a chart resize (useful after tab switches).
 *
 * @param {Chart} chart  Target chart.
 */
function resizeChart(chart) {
  requestAnimationFrame(() => chart.resize());
}
