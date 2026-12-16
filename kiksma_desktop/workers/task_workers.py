from __future__ import annotations

import logging
import traceback
from typing import Any, Callable

from PyQt6.QtCore import QObject, QRunnable, pyqtSignal, pyqtSlot

logger = logging.getLogger(__name__)


class WorkerSignals(QObject):
    progress = pyqtSignal(int, str)
    finished = pyqtSignal(object)
    error = pyqtSignal(str)


class FunctionWorker(QRunnable):
    """Runs long-running AI or FFmpeg jobs off the GUI thread via QThreadPool."""

    def __init__(self, fn: Callable[..., Any], *args: Any, **kwargs: Any) -> None:
        super().__init__()
        self.fn = fn
        self.args = args
        self.kwargs = kwargs
        self.signals = WorkerSignals()

    @pyqtSlot()
    def run(self) -> None:
        try:
            if "progress_cb" in self.kwargs and self.kwargs["progress_cb"] is None:
                self.kwargs["progress_cb"] = self._emit_progress
            result = self.fn(*self.args, **self.kwargs)
            self.signals.finished.emit(result)
        except Exception as exc:
            logger.exception("Background worker error: %s", exc)
            self.signals.error.emit(f"{exc}\n\n{traceback.format_exc(limit=3)}")

    def _emit_progress(self, pct: int, message: str) -> None:
        self.signals.progress.emit(int(pct), str(message))
