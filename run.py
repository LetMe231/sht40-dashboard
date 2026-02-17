"""Application entry-point for the SHT40 Dashboard.

Start the server with::

    python run.py            # defaults from config / .env
    python run.py --port 8080 --host 0.0.0.0
"""

from __future__ import annotations

import argparse

from app import create_app
from app.config import DEBUG, HOST, PORT

app = create_app()


def main() -> None:
    parser = argparse.ArgumentParser(description="SHT40 Dashboard server")
    parser.add_argument("--host", default=HOST, help=f"Bind address (default: {HOST})")
    parser.add_argument("--port", type=int, default=PORT, help=f"Port (default: {PORT})")
    parser.add_argument("--debug", action="store_true", default=DEBUG, help="Enable debug mode")
    args = parser.parse_args()

    app.run(host=args.host, port=args.port, debug=args.debug)


if __name__ == "__main__":
    main()
