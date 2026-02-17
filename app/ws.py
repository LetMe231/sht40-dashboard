"""WebSocket client registry and broadcast helper.

Uses a thread-safe set of connected clients for real-time push updates.
Dead connections are pruned automatically during broadcast.
"""

from __future__ import annotations

import json
import logging
import threading

from flask_sock import Sock

logger = logging.getLogger(__name__)

sock = Sock()

_clients: set = set()
_lock = threading.Lock()


@sock.route("/ws")
def ws_handler(ws) -> None:  # noqa: ANN001  — flask_sock typing
    """Register a client socket and keep it alive until disconnect."""
    with _lock:
        _clients.add(ws)
    logger.debug("WebSocket client connected (%d total)", len(_clients))
    try:
        while True:
            msg = ws.receive()
            if msg is None:
                break
    finally:
        with _lock:
            _clients.discard(ws)
        logger.debug("WebSocket client disconnected (%d remaining)", len(_clients))


def broadcast(payload: dict) -> None:
    """Broadcast a JSON payload to every connected WebSocket client.

    Called from the BLE worker thread.  Dead sockets are discarded
    silently so they don't accumulate.
    """
    msg = json.dumps(payload)
    dead: list = []
    with _lock:
        for ws in list(_clients):
            try:
                ws.send(msg)
            except Exception:
                dead.append(ws)
        for ws in dead:
            _clients.discard(ws)
    if dead:
        logger.debug("Pruned %d dead WebSocket client(s)", len(dead))
