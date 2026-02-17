"""SQLite persistence helpers for samples and user events.

Uses context managers for connection handling and proper type annotations.
Thread-safety is ensured via a reentrant lock.
"""

from __future__ import annotations

import logging
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timedelta
from typing import Iterator

from .config import DB_PATH

logger = logging.getLogger(__name__)

_lock = threading.Lock()

# ---------------------------------------------------------------------------
# Connection helper
# ---------------------------------------------------------------------------

@contextmanager
def _connect() -> Iterator[sqlite3.Connection]:
    """Yield a SQLite connection that auto-closes on exit."""
    con = sqlite3.connect(DB_PATH)
    try:
        yield con
    finally:
        con.close()


# ---------------------------------------------------------------------------
# Schema management
# ---------------------------------------------------------------------------

_SCHEMA_SQL = """\
CREATE TABLE IF NOT EXISTS samples (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    ts              TEXT    NOT NULL,
    temp_c          REAL    NOT NULL,
    rh_percent      REAL    NOT NULL,
    battery_percent INTEGER
);
CREATE INDEX IF NOT EXISTS idx_samples_ts ON samples(ts);

CREATE TABLE IF NOT EXISTS events (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    ts   TEXT    NOT NULL,
    note TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
"""


def init_db() -> None:
    """Create required tables and indexes when missing."""
    with _lock, _connect() as con:
        con.executescript(_SCHEMA_SQL)
        con.commit()
    logger.info("Database initialised at %s", DB_PATH)


# ---------------------------------------------------------------------------
# Sample CRUD
# ---------------------------------------------------------------------------

def insert_sample(
    ts: str,
    temp_c: float,
    rh_percent: float,
    battery_percent: int | None,
) -> None:
    """Insert one measured sensor sample."""
    with _lock, _connect() as con:
        con.execute(
            "INSERT INTO samples(ts, temp_c, rh_percent, battery_percent) "
            "VALUES (?, ?, ?, ?)",
            (ts, temp_c, rh_percent, battery_percent),
        )
        con.commit()


def fetch_samples(
    limit: int = 600,
    since_ts: str | None = None,
) -> list[tuple[str, float, float, int | None]]:
    """Return recent samples in chronological order."""
    with _lock, _connect() as con:
        if since_ts:
            rows = con.execute(
                "SELECT ts, temp_c, rh_percent, battery_percent "
                "FROM samples WHERE ts >= ? ORDER BY id DESC LIMIT ?",
                (since_ts, limit),
            ).fetchall()
        else:
            rows = con.execute(
                "SELECT ts, temp_c, rh_percent, battery_percent "
                "FROM samples ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
    return list(reversed(rows))


# ---------------------------------------------------------------------------
# Event CRUD
# ---------------------------------------------------------------------------

def insert_event(ts: str, note: str) -> None:
    """Insert one user-defined timeline event."""
    with _lock, _connect() as con:
        con.execute("INSERT INTO events(ts, note) VALUES (?, ?)", (ts, note))
        con.commit()


def delete_latest_event() -> bool:
    """Delete the most recent event. Returns ``True`` when one was removed."""
    with _lock, _connect() as con:
        row = con.execute(
            "SELECT id FROM events ORDER BY id DESC LIMIT 1"
        ).fetchone()
        if not row:
            return False
        con.execute("DELETE FROM events WHERE id = ?", (row[0],))
        con.commit()
        return True


def fetch_events(
    limit: int = 200,
    since_ts: str | None = None,
) -> list[tuple[str, str]]:
    """Return recent events in chronological order."""
    with _lock, _connect() as con:
        if since_ts:
            rows = con.execute(
                "SELECT ts, note FROM events "
                "WHERE ts >= ? ORDER BY id DESC LIMIT ?",
                (since_ts, limit),
            ).fetchall()
        else:
            rows = con.execute(
                "SELECT ts, note FROM events ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
    return list(reversed(rows))


def db_path_str() -> str:
    """Expose database path for the diagnostics UI."""
    return str(DB_PATH)


def fetch_history(seconds: int, max_points: int = 3600) -> list[dict]:
    """Return {t, temp, rh} dicts from the DB for the last *seconds*.

    For large windows the data is down-sampled by skipping rows so
    the chart stays responsive.
    """
    cutoff = (datetime.now() - timedelta(seconds=seconds)).isoformat(timespec="seconds")
    with _lock, _connect() as con:
        total = con.execute(
            "SELECT COUNT(*) FROM samples WHERE ts >= ?", (cutoff,)
        ).fetchone()[0]
        step = max(1, total // max_points)
        rows = con.execute(
            "SELECT ts, temp_c, rh_percent FROM samples "
            "WHERE ts >= ? AND (id % ?) = 0 ORDER BY id",
            (cutoff, step),
        ).fetchall()
    return [{"t": ts, "temp": tc, "rh": rh} for ts, tc, rh in rows]
