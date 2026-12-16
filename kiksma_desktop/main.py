from __future__ import annotations

import sys
from pathlib import Path

from PyQt6.QtWidgets import QApplication

from config import APP_NAME, get_app_root, load_config, setup_logging
from database.db import DatabaseManager
from ui.main_window import MainWindow


def main() -> int:
    cfg = load_config()
    logger = setup_logging(cfg)
    logger.info("Starting %s", APP_NAME)

    app = QApplication(sys.argv)
    app.setApplicationName(APP_NAME)

    qss_path: Path = get_app_root() / "resources" / "styles" / "dark_theme.qss"
    if qss_path.exists():
        app.setStyleSheet(qss_path.read_text(encoding="utf-8"))

    db = DatabaseManager(cfg.db_path)
    window = MainWindow(cfg, db)
    window.show()
    return app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
