"""Centralized configuration with environment variable overrides.

All tuneable parameters live here. Override any value by setting
the corresponding environment variable, or by placing a ``.env``
file in the project root (loaded automatically via *python-dotenv*).

Examples::

    # .env
    SHT40_BLE_ADDRESS=AA:BB:CC:DD:EE:FF
    SHT40_POLL_INTERVAL=2.0
    SHT40_HOST=0.0.0.0
    SHT40_PORT=8080
"""

from __future__ import annotations

import os
from pathlib import Path

# Try loading .env (optional dependency)
try:
    from dotenv import load_dotenv

    load_dotenv(Path(__file__).resolve().parent.parent / ".env")
except ModuleNotFoundError:  # python-dotenv not installed
    pass


# ---------------------------------------------------------------------------
# BLE sensor
# ---------------------------------------------------------------------------
BLE_DEVICE_NAME: str = os.getenv("SHT40_BLE_NAME", "SHT40 Gadget")
BLE_ADDRESS: str | None = os.getenv("SHT40_BLE_ADDRESS")  # optional fallback
SCAN_TIMEOUT_S: float = float(os.getenv("SHT40_SCAN_TIMEOUT", "10.0"))
UUID_HUMIDITY: str = os.getenv(
    "SHT40_UUID_HUMIDITY", "00001235-b38d-4985-720e-0f993a68ee41"
)
UUID_TEMPERATURE: str = os.getenv(
    "SHT40_UUID_TEMPERATURE", "00002235-b38d-4985-720e-0f993a68ee41"
)
UUID_BATTERY: str = os.getenv(
    "SHT40_UUID_BATTERY", "00002a19-0000-1000-8000-00805f9b34fb"
)

POLL_INTERVAL_S: float = float(os.getenv("SHT40_POLL_INTERVAL", "1.0"))
HISTORY_SECONDS: int = int(os.getenv("SHT40_HISTORY_SECONDS", "1800"))  # 30 min
READ_TIMEOUT_S: float = float(os.getenv("SHT40_READ_TIMEOUT", "6.0"))
MAX_READ_ERRORS: int = int(os.getenv("SHT40_MAX_READ_ERRORS", "4"))

# Connection timeouts (seconds)
CONNECT_TIMEOUT_CACHED_S: float = float(
    os.getenv("SHT40_CONNECT_TIMEOUT_CACHED", "12.0")
)
CONNECT_TIMEOUT_FRESH_S: float = float(
    os.getenv("SHT40_CONNECT_TIMEOUT_FRESH", "20.0")
)

# ---------------------------------------------------------------------------
# Database
# ---------------------------------------------------------------------------
DB_PATH: Path = Path(
    os.getenv(
        "SHT40_DB_PATH",
        str(Path(__file__).resolve().parent.parent / "sht40.sqlite3"),
    )
)

# ---------------------------------------------------------------------------
# Web server
# ---------------------------------------------------------------------------
HOST: str = os.getenv("SHT40_HOST", "127.0.0.1")
PORT: int = int(os.getenv("SHT40_PORT", "5000"))
DEBUG: bool = os.getenv("SHT40_DEBUG", "0").lower() in ("1", "true", "yes")

# ---------------------------------------------------------------------------
# Application metadata
# ---------------------------------------------------------------------------
APP_NAME: str = "SHT40 Dashboard"
APP_VERSION: str = "2.0.0"
