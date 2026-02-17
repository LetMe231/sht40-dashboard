"""Flask application factory and app-level setup.

Configures structured logging, registers blueprints, and initialises
the WebSocket extension.
"""

from __future__ import annotations

import logging
import sys

from flask import Flask

from .config import APP_NAME, APP_VERSION, DEBUG


def _configure_logging() -> None:
    """Set up a consistent log format for the entire application."""
    root = logging.getLogger()
    if root.handlers:
        return  # already configured (e.g. by a test runner)

    level = logging.DEBUG if DEBUG else logging.INFO
    fmt = "%(asctime)s  %(levelname)-8s  %(name)-22s  %(message)s"
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(logging.Formatter(fmt, datefmt="%H:%M:%S"))
    root.addHandler(handler)
    root.setLevel(level)

    # Suppress noisy Werkzeug request logs in development.
    logging.getLogger("werkzeug").setLevel(logging.WARNING)


def create_app() -> Flask:
    """Create and configure the Flask application instance."""
    _configure_logging()

    app = Flask(__name__)
    app.config["APP_NAME"] = APP_NAME
    app.config["APP_VERSION"] = APP_VERSION

    from .routes import bp as routes_bp
    from .ws import sock

    app.register_blueprint(routes_bp)
    sock.init_app(app)

    logger = logging.getLogger(__name__)
    logger.info("%s v%s ready", APP_NAME, APP_VERSION)

    return app
