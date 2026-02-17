"""HTTP routes for dashboard pages, API endpoints, and CSV export.

All API endpoints return JSON.  Input is validated and clamped to
sensible ranges rather than raising 400 errors, making the front-end
more resilient.
"""

from __future__ import annotations

import csv
import io
import logging
import time
from datetime import datetime, timedelta

from flask import Blueprint, Response, jsonify, render_template, request

from .ble import (
    add_event,
    ensure_started,
    get_diagnostics,
    get_history,
    get_latest,
    request_reconnect,
    set_logging,
)
from .config import APP_NAME, APP_VERSION
from .db import db_path_str, delete_latest_event, fetch_events, fetch_history, fetch_samples

logger = logging.getLogger(__name__)

bp = Blueprint("main", __name__)

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

_BOOT_TIME = time.monotonic()


def _clamp(value: int, lo: int, hi: int) -> int:
    """Clamp *value* into [lo, hi]."""
    return max(lo, min(hi, value))


# ---------------------------------------------------------------------------
# Pages
# ---------------------------------------------------------------------------


@bp.get("/")
def index():
    """Serve the main dashboard page."""
    ensure_started()
    return render_template("index.html")


# ---------------------------------------------------------------------------
# Health & metadata
# ---------------------------------------------------------------------------


@bp.get("/api/health")
def api_health():
    """Lightweight health-check endpoint (useful for monitoring)."""
    uptime_s = round(time.monotonic() - _BOOT_TIME, 1)
    return jsonify(
        {
            "status": "ok",
            "app": APP_NAME,
            "version": APP_VERSION,
            "uptime_s": uptime_s,
        }
    )


# ---------------------------------------------------------------------------
# Sensor data
# ---------------------------------------------------------------------------


@bp.get("/api/latest")
def api_latest():
    """Return latest sample / status snapshot."""
    return jsonify(get_latest())


@bp.get("/api/history")
def api_history():
    """Return history for the requested window (seconds).

    Short windows (<=30 min) use in-memory data; longer windows read
    from the SQLite database with automatic down-sampling.
    """
    try:
        seconds = _clamp(int(request.args.get("seconds", "600")), 0, 86400)
    except (ValueError, TypeError):
        seconds = 600

    if seconds <= 0:
        return jsonify([])

    # For windows up to 30 min use fast in-memory history
    if seconds <= 1800:
        hist = get_history()
        cutoff = datetime.now() - timedelta(seconds=seconds)
        filtered: list[dict] = []
        for point in hist:
            try:
                ts = datetime.fromisoformat(point["t"])
            except Exception:
                filtered.append(point)
                continue
            if ts >= cutoff:
                filtered.append(point)
        return jsonify(filtered)

    # Longer windows: pull from database
    return jsonify(fetch_history(seconds))


@bp.get("/api/diagnostics")
def api_diagnostics():
    """Return runtime diagnostics plus database information."""
    uptime_s = round(time.monotonic() - _BOOT_TIME, 1)
    extra = {
        "db_path": db_path_str(),
        "version": APP_VERSION,
        "uptime_s": uptime_s,
    }
    return jsonify(get_diagnostics() | extra)


@bp.get("/api/events")
def api_events():
    """Return recent user events for timeline markers."""
    try:
        limit = _clamp(int(request.args.get("limit", "200")), 1, 2000)
    except (ValueError, TypeError):
        limit = 200
    items = [{"t": ts, "note": note} for ts, note in fetch_events(limit=limit)]
    return jsonify(items)


# ---------------------------------------------------------------------------
# Actions
# ---------------------------------------------------------------------------


@bp.post("/api/logging")
def api_logging():
    """Toggle database logging state."""
    body = request.get_json(silent=True) or {}
    enabled = bool(body.get("enabled", True))
    set_logging(enabled)
    return jsonify({"ok": True, "enabled": enabled})


@bp.post("/api/event")
def api_event():
    """Add a custom user event marker."""
    body = request.get_json(silent=True) or {}
    note = (body.get("note") or "").strip()
    if not note:
        return jsonify({"ok": False, "error": "note is required"}), 400
    add_event(note)
    return jsonify({"ok": True})


@bp.delete("/api/event/latest")
def api_delete_latest_event():
    """Delete the latest event entry."""
    deleted = delete_latest_event()
    return jsonify({"ok": True, "deleted": deleted})


@bp.post("/api/reconnect")
def api_reconnect():
    """Request BLE reconnect cycle."""
    request_reconnect()
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# CSV exports
# ---------------------------------------------------------------------------


@bp.get("/export.csv")
def export_csv():
    """Export recent samples as CSV download."""
    try:
        limit = _clamp(int(request.args.get("limit", "5000")), 1, 50_000)
    except (ValueError, TypeError):
        limit = 5000
    since = request.args.get("since")

    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["ts", "temp_c", "rh_percent", "battery_percent"])

    for ts, tc, rh, bat in fetch_samples(limit=limit, since_ts=since):
        writer.writerow(
            [ts, f"{tc:.3f}", f"{rh:.3f}", "" if bat is None else str(bat)]
        )

    return Response(
        output.getvalue(),
        mimetype="text/csv",
        headers={
            "Content-Disposition": 'attachment; filename="sht40_samples.csv"'
        },
    )


@bp.get("/export_events.csv")
def export_events_csv():
    """Export recent events as CSV download."""
    try:
        limit = _clamp(int(request.args.get("limit", "2000")), 1, 10_000)
    except (ValueError, TypeError):
        limit = 2000
    since = request.args.get("since")

    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["ts", "note"])

    for ts, note in fetch_events(limit=limit, since_ts=since):
        writer.writerow([ts, note])

    return Response(
        output.getvalue(),
        mimetype="text/csv",
        headers={
            "Content-Disposition": 'attachment; filename="sht40_events.csv"'
        },
    )
