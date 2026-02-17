"""BLE acquisition loop and in-memory dashboard state.

Manages the lifecycle of the Bluetooth connection to the SHT40 sensor,
reads temperature / humidity / battery, persists samples, and pushes
updates to all connected WebSocket clients.
"""

from __future__ import annotations

import asyncio
import logging
import struct
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from bleak import BLEDevice, BleakClient, BleakScanner

from .config import (
    BLE_ADDRESS,
    BLE_DEVICE_NAME,
    CONNECT_TIMEOUT_CACHED_S,
    CONNECT_TIMEOUT_FRESH_S,
    HISTORY_SECONDS,
    MAX_READ_ERRORS,
    POLL_INTERVAL_S,
    READ_TIMEOUT_S,
    SCAN_TIMEOUT_S,
    UUID_BATTERY,
    UUID_HUMIDITY,
    UUID_TEMPERATURE,
)
from .db import init_db, insert_event, insert_sample
from .ws import broadcast

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Shared state (thread-safe via _lock)
# ---------------------------------------------------------------------------

_history: deque[dict[str, Any]] = deque(maxlen=HISTORY_SECONDS)

_latest: dict[str, Any] = {
    "status": "starting",
    "time": None,
    "temp_c": None,
    "rh_percent": None,
    "battery_percent": None,
    "mode": None,
}

_diag: dict[str, Any] = {
    "connect_attempts": 0,
    "connect_success": 0,
    "reconnects": 0,
    "last_connect_ms": None,
    "last_disconnect_reason": None,
    "last_read_error": None,
    "logging_enabled": True,
    "device_name": BLE_DEVICE_NAME,
    "address": None,
}

_started = False
_lock = threading.Lock()
_reconnect_requested = threading.Event()

# ---------------------------------------------------------------------------
# Low-level helpers
# ---------------------------------------------------------------------------


async def _read_char(
    client: BleakClient,
    uuid: str,
    timeout_s: float = READ_TIMEOUT_S,
) -> bytes:
    """Read a GATT characteristic with a timeout guard."""
    return await asyncio.wait_for(
        client.read_gatt_char(uuid), timeout=timeout_s
    )


def _f32le(b: bytes) -> float:
    """Decode a little-endian ``float32`` payload."""
    return struct.unpack("<f", b[:4])[0]


def _now_iso() -> str:
    """Return a local ISO-8601 timestamp string (second precision)."""
    return datetime.now().isoformat(timespec="seconds")


# ---------------------------------------------------------------------------
# Public API (called from routes / ws)
# ---------------------------------------------------------------------------


def ensure_started() -> None:
    """Start the BLE worker thread once and initialise persistence."""
    global _started
    if _started:
        return
    _started = True
    init_db()
    threading.Thread(target=_run_event_loop, daemon=True, name="ble-worker").start()
    logger.info("BLE worker thread started – scanning for '%s'", BLE_DEVICE_NAME)


def get_latest() -> dict[str, Any]:
    """Return the latest single sensor reading and status snapshot."""
    ensure_started()
    with _lock:
        return dict(_latest)


def get_history() -> list[dict[str, Any]]:
    """Return in-memory recent history points for chart initialisation."""
    ensure_started()
    with _lock:
        return list(_history)


def get_diagnostics() -> dict[str, Any]:
    """Return internal connection and error diagnostics."""
    ensure_started()
    with _lock:
        return dict(_diag)


def set_logging(enabled: bool) -> None:
    """Enable or disable sample persistence to SQLite."""
    ensure_started()
    with _lock:
        _diag["logging_enabled"] = bool(enabled)
    logger.info("Logging %s", "enabled" if enabled else "disabled")
    broadcast({"type": "diagnostics", "diagnostics": get_diagnostics()})


def add_event(note: str) -> None:
    """Store a manual event note and publish it to connected clients."""
    ensure_started()
    note = (note or "").strip()
    if not note:
        return
    ts = _now_iso()
    insert_event(ts, note)
    logger.info("Event recorded: %s", note)
    broadcast({"type": "event", "event": {"t": ts, "note": note}})


def request_reconnect() -> None:
    """Trigger a controlled disconnect → reconnect from the UI."""
    ensure_started()
    _reconnect_requested.set()
    logger.info("Manual reconnect requested")
    broadcast({"type": "status", "status": "reconnect_requested"})


# ---------------------------------------------------------------------------
# BLE connection helpers
# ---------------------------------------------------------------------------


def _run_event_loop() -> None:
    """Run the async BLE loop inside a dedicated daemon thread."""
    loop = asyncio.new_event_loop()

    # Suppress harmless WinRT InvalidStateError on stale futures
    _orig_handler = loop.get_exception_handler()

    def _filter_invalid_state(loop: asyncio.AbstractEventLoop, ctx: dict) -> None:
        exc = ctx.get("exception")
        if isinstance(exc, asyncio.InvalidStateError):
            logger.debug("Suppressed InvalidStateError on stale BLE future")
            return
        if _orig_handler:
            _orig_handler(loop, ctx)
        else:
            loop.default_exception_handler(ctx)

    loop.set_exception_handler(_filter_invalid_state)
    loop.run_until_complete(_ble_loop())


async def _scan_for_device() -> BLEDevice:
    """Scan for the device by name and return the BLEDevice object."""
    with _lock:
        _latest["status"] = "scanning"
    broadcast({"type": "status", "status": "scanning"})
    logger.info("Scanning for '%s' ...", BLE_DEVICE_NAME)

    dev = await BleakScanner.find_device_by_name(
        BLE_DEVICE_NAME, timeout=SCAN_TIMEOUT_S
    )
    if dev is None and BLE_ADDRESS:
        # Fallback: try the static address if name scan fails
        logger.info("Name scan failed, trying static address %s", BLE_ADDRESS)
        dev = await BleakScanner.find_device_by_address(
            BLE_ADDRESS, timeout=SCAN_TIMEOUT_S
        )
    if dev is None:
        raise RuntimeError(
            f"Device '{BLE_DEVICE_NAME}' not found after {SCAN_TIMEOUT_S}s scan"
        )

    logger.info("Found '%s' at %s", dev.name, dev.address)
    with _lock:
        _diag["address"] = dev.address
    return dev


async def _connect_once(
    device: BLEDevice, use_cache: bool, timeout_s: float
) -> BleakClient:
    """Open a BLE connection once and record connection time."""
    mode = "cached" if use_cache else "fresh"
    logger.info("Connecting to %s (%s, timeout=%ds) ...", device.address, mode, timeout_s)
    client = BleakClient(
        device, winrt={"use_cached_services": use_cache}
    )
    t0 = time.perf_counter()
    await asyncio.wait_for(client.connect(), timeout=timeout_s)
    dt_ms = int((time.perf_counter() - t0) * 1000)
    await asyncio.sleep(0.25)  # allow service resolution to settle
    with _lock:
        _diag["last_connect_ms"] = dt_ms
    logger.info("Connected (%s) in %d ms", mode, dt_ms)
    return client


async def _connect_fast_then_fresh() -> BleakClient:
    """Scan by name, then try cached → fresh connection."""
    device = await _scan_for_device()

    # --- Attempt 1: cached ---
    with _lock:
        _latest["status"] = "connecting"
        _latest["mode"] = "cached"
        _diag["connect_attempts"] += 1

    try:
        client = await _connect_once(device, True, CONNECT_TIMEOUT_CACHED_S)
        logger.info("Verifying connection with test read ...")
        await _read_char(client, UUID_TEMPERATURE)
        logger.info("Test read OK — connection verified")
        with _lock:
            _latest["status"] = "connected"
            _diag["connect_success"] += 1
        return client
    except Exception as exc:
        logger.warning("Cached connect failed: %s: %s", type(exc).__name__, exc)
        try:
            if "client" in locals() and client.is_connected:
                await client.disconnect()
        except Exception:
            pass

    # --- Attempt 2: fresh discovery ---
    with _lock:
        _latest["status"] = "connecting"
        _latest["mode"] = "fresh"
        _diag["connect_attempts"] += 1

    client = await _connect_once(device, False, CONNECT_TIMEOUT_FRESH_S)
    logger.info("Verifying connection with test read ...")
    await _read_char(client, UUID_TEMPERATURE)
    logger.info("Test read OK — connection verified")
    with _lock:
        _latest["status"] = "connected"
        _diag["connect_success"] += 1
    return client


# ---------------------------------------------------------------------------
# Main acquisition loop
# ---------------------------------------------------------------------------


async def _ble_loop() -> None:
    """Connect → read → publish → auto-reconnect.  Runs indefinitely."""
    backoff = 1.0
    read_error_streak = 0

    while True:
        client: BleakClient | None = None
        try:
            client = await _connect_fast_then_fresh()
            backoff = 1.0
            read_error_streak = 0
            logger.info("Entering read loop (is_connected=%s)", client.is_connected)

            while client.is_connected:
                # --- manual reconnect button ---
                if _reconnect_requested.is_set():
                    _reconnect_requested.clear()
                    with _lock:
                        _diag["reconnects"] += 1
                        _latest["status"] = "reconnecting"
                    try:
                        await client.disconnect()
                    except Exception:
                        pass
                    break

                # --- read sensors ---
                try:
                    hb = await _read_char(client, UUID_HUMIDITY)
                    tb = await _read_char(client, UUID_TEMPERATURE)
                    rh = float(_f32le(hb))
                    tc = float(_f32le(tb))
                    ts = _now_iso()

                    bat: int | None = None
                    try:
                        bb = await _read_char(client, UUID_BATTERY, timeout_s=3.0)
                        if bb:
                            bat = int(bb[0])
                    except Exception:
                        pass

                    point = {"t": ts, "temp": tc, "rh": rh}

                    with _lock:
                        _latest.update(
                            status="ok",
                            time=ts,
                            temp_c=round(tc, 3),
                            rh_percent=round(rh, 3),
                            battery_percent=bat,
                        )
                        _history.append(point)
                        _diag["last_read_error"] = None
                        logging_enabled = _diag["logging_enabled"]
                        mode = _latest["mode"]
                        read_error_streak = 0

                    if logging_enabled:
                        insert_sample(ts, tc, rh, bat)

                    broadcast(
                        {
                            "type": "sample",
                            "latest": {
                                "status": "ok",
                                "time": ts,
                                "temp_c": round(tc, 3),
                                "rh_percent": round(rh, 3),
                                "battery_percent": bat,
                                "mode": mode,
                                "logging_enabled": logging_enabled,
                            },
                            "point": point,
                        }
                    )

                except Exception as exc:
                    read_error_streak += 1
                    err_msg = f"{type(exc).__name__}: {exc}"
                    logger.warning("Read error #%d: %s", read_error_streak, err_msg)
                    with _lock:
                        _latest["status"] = f"read_error: {type(exc).__name__}"
                        _diag["last_read_error"] = err_msg
                    broadcast({"type": "status", "status": _latest["status"]})

                    if read_error_streak >= MAX_READ_ERRORS:
                        logger.warning(
                            "Read error streak reached %d — forcing reconnect",
                            read_error_streak,
                        )
                        with _lock:
                            _latest["status"] = "reconnecting"
                            _diag["reconnects"] += 1
                        try:
                            await client.disconnect()
                        except Exception:
                            pass
                        break

                await asyncio.sleep(POLL_INTERVAL_S)

        except Exception as exc:
            err_msg = f"{type(exc).__name__}: {exc}"
            logger.error("Connection lost: %s", err_msg)
            with _lock:
                _latest["status"] = f"disconnected: {type(exc).__name__}"
                _diag["last_disconnect_reason"] = err_msg
            broadcast({"type": "status", "status": _latest["status"]})

        finally:
            if client is not None:
                try:
                    await client.disconnect()
                except Exception:
                    pass

        await asyncio.sleep(backoff)
        backoff = min(backoff * 1.5, 8.0)
