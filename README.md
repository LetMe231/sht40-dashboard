# SHT40 Dashboard

Real-time temperature and humidity dashboard for the **Sensirion SHT40** BLE sensor gadget.

![Python 3.12+](https://img.shields.io/badge/python-3.12%2B-blue)
![Flask](https://img.shields.io/badge/flask-3.x-green)
![License](https://img.shields.io/badge/license-MIT-lightgrey)

## Features

- **Live BLE streaming** — connects to a SHT40 Gadget by advertised name, reads temperature, humidity, and battery level at 1 Hz
- **Real-time web dashboard** — WebSocket push updates, Chart.js live chart with time-range selection (2 min – 24 h)
- **Automatic reconnect** — name-based device scanning with cached/fresh fallback strategy
- **SQLite persistence** — all samples are logged to a local database; long-term chart views are served from the DB with automatic down-sampling
- **Data semantics** — derived metrics including dew point, absolute humidity, VPD, wet-bulb temperature, humidex, heat index, comfort class, condensation risk, and mold risk
- **Event markers** — annotate the timeline with custom notes (e.g., "opened window")
- **CSV export** — download samples and events as CSV files
- **Diagnostics tab** — connection stats, error streaks, BLE address, WebSocket state

## Architecture

```
sht40-dashboard/
├── run.py                 # Entry point (Flask server)
├── requirements.txt       # Python dependencies
├── sht40.sqlite3          # Auto-created sample database
├── .env                   # Optional config overrides
└── app/
    ├── __init__.py         # Flask app factory
    ├── config.py           # Centralised configuration
    ├── ble.py              # BLE acquisition loop (Bleak)
    ├── db.py               # SQLite persistence helpers
    ├── routes.py           # HTTP/API endpoints
    ├── ws.py               # WebSocket broadcast
    ├── templates/
    │   ├── base.html       # Layout with navbar
    │   └── index.html      # Dashboard page
    └── static/
        ├── css/style.css   # Custom dark-theme styles
        └── js/
            ├── charts.js   # Chart.js setup and helpers
            └── app.js      # UI wiring and state management
```

## Quick Start

### Prerequisites

- **Python 3.12+**
- **Bluetooth adapter** with BLE support
- A **Sensirion SHT40 Gadget** in range (advertising as "SHT40 Gadget")

### Installation

```bash
cd sht40-dashboard
python -m venv .venv

# Windows
.venv\Scripts\activate

# macOS / Linux
source .venv/bin/activate

pip install -r requirements.txt
```

### Run

```bash
python run.py
```

Open [http://127.0.0.1:5000](http://127.0.0.1:5000) in your browser.

### Command-line options

```
python run.py --host 0.0.0.0 --port 8080 --debug
```

| Flag      | Default     | Description          |
| --------- | ----------- | -------------------- |
| `--host`  | `127.0.0.1` | Bind address         |
| `--port`  | `5000`      | Port number          |
| `--debug` | off         | Enable Flask debug   |

## Configuration

All settings can be overridden via environment variables or a `.env` file in the project root.

| Variable                      | Default                                      | Description                              |
| ----------------------------- | -------------------------------------------- | ---------------------------------------- |
| `SHT40_BLE_NAME`             | `SHT40 Gadget`                               | BLE advertised device name               |
| `SHT40_BLE_ADDRESS`          | *(none)*                                     | Optional static BLE address fallback     |
| `SHT40_SCAN_TIMEOUT`         | `10.0`                                       | BLE scan timeout (seconds)               |
| `SHT40_POLL_INTERVAL`        | `1.0`                                        | Sensor read interval (seconds)           |
| `SHT40_HISTORY_SECONDS`      | `1800`                                       | In-memory history buffer size            |
| `SHT40_READ_TIMEOUT`         | `6.0`                                        | GATT read timeout (seconds)              |
| `SHT40_MAX_READ_ERRORS`      | `4`                                          | Consecutive read errors before reconnect |
| `SHT40_CONNECT_TIMEOUT_CACHED` | `12.0`                                     | Cached-service connect timeout           |
| `SHT40_CONNECT_TIMEOUT_FRESH`  | `20.0`                                     | Fresh-discovery connect timeout          |
| `SHT40_UUID_HUMIDITY`        | `00001235-b38d-4985-720e-0f993a68ee41`       | Humidity characteristic UUID             |
| `SHT40_UUID_TEMPERATURE`     | `00002235-b38d-4985-720e-0f993a68ee41`       | Temperature characteristic UUID          |
| `SHT40_UUID_BATTERY`         | `00002a19-0000-1000-8000-00805f9b34fb`       | Battery level characteristic UUID        |
| `SHT40_DB_PATH`              | `sht40.sqlite3`                              | SQLite database file path                |
| `SHT40_HOST`                 | `127.0.0.1`                                  | Web server bind address                  |
| `SHT40_PORT`                 | `5000`                                       | Web server port                          |
| `SHT40_DEBUG`                | `0`                                          | Debug mode (`1`, `true`, or `yes`)       |

## API Endpoints

| Method   | Path                | Description                          |
| -------- | ------------------- | ------------------------------------ |
| `GET`    | `/`                 | Dashboard HTML page                  |
| `GET`    | `/api/health`       | Health check (status, uptime)        |
| `GET`    | `/api/latest`       | Latest sensor reading + status       |
| `GET`    | `/api/history`      | Chart data (`?seconds=600`)          |
| `GET`    | `/api/diagnostics`  | Connection and runtime diagnostics   |
| `GET`    | `/api/events`       | Recent user event markers            |
| `POST`   | `/api/logging`      | Toggle DB logging (`{enabled: bool}`) |
| `POST`   | `/api/event`        | Add event marker (`{note: string}`)  |
| `DELETE` | `/api/event/latest` | Delete most recent event             |
| `POST`   | `/api/reconnect`    | Force BLE reconnect                  |
| `GET`    | `/export.csv`       | Download samples as CSV              |
| `GET`    | `/export_events.csv`| Download events as CSV               |
| `WS`     | `/ws`               | Real-time WebSocket stream           |

## WebSocket Messages

The `/ws` endpoint pushes JSON messages with these types:

```jsonc
// New sensor sample
{"type": "sample", "latest": {...}, "point": {"t": "...", "temp": 24.3, "rh": 41.5}}

// Status change (scanning, connecting, disconnected, etc.)
{"type": "status", "status": "scanning"}

// User event added
{"type": "event", "event": {"t": "...", "note": "opened window"}}

// Diagnostics update
{"type": "diagnostics", "diagnostics": {...}}
```

## Technology Stack

| Layer      | Technology                                                 |
| ---------- | ---------------------------------------------------------- |
| BLE        | [Bleak](https://github.com/hbldh/bleak) (async, cross-platform) |
| Backend    | [Flask](https://flask.palletsprojects.com/) + [flask-sock](https://github.com/miguelgrinberg/flask-sock) |
| Database   | SQLite 3                                                   |
| Frontend   | Bootstrap 5 (dark theme), Chart.js 4, vanilla JS           |
| Transport  | WebSocket (primary) + HTTP polling (fallback)              |
