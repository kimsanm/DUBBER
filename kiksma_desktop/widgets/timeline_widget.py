from __future__ import annotations

from pathlib import Path

from PyQt6.QtCore import QRectF, Qt, pyqtSignal
from PyQt6.QtGui import QBrush, QColor, QMouseEvent, QPainter, QPen
from PyQt6.QtWidgets import (
    QHBoxLayout,
    QLabel,
    QPushButton,
    QScrollArea,
    QVBoxLayout,
    QWidget,
)

from database.models import TimelineClip

TRACK_ORDER = [
    ("video", "Video Track", QColor("#1D4ED8")),
    ("original_audio", "Original Audio Track", QColor("#0284C7")),
    ("ai_voice", "Generated AI Voice Track", QColor("#10B981")),
    ("bgm", "Background Music Track", QColor("#8B5CF6")),
    ("sfx", "Sound Effects Track", QColor("#F59E0B")),
    ("subtitle", "Subtitle Track", QColor("#06B6D4")),
]


class TimelineCanvas(QWidget):
    """Interactive QPainter canvas supporting drag, clip duration resize, zoom, scrub, and drag-and-drop."""

    seekRequested = pyqtSignal(float)
    subtitleClipChanged = pyqtSignal(int, float, float)  # row_id, start_sec, end_sec
    audioFileDropped = pyqtSignal(str, str, float)  # track_id, file_path, drop_sec

    HEADER_WIDTH = 175
    RULER_HEIGHT = 28
    TRACK_HEIGHT = 34

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.clips: list[TimelineClip] = []
        self.duration_sec: float = 30.0
        self.playhead_sec: float = 0.0
        self.px_per_sec: float = 28.0
        self._drag_mode: str | None = None  # scrub | move | resize_right
        self._drag_clip: TimelineClip | None = None
        self._drag_offset_sec: float = 0.0
        self.setAcceptDrops(True)
        self.setMouseTracking(True)
        self._update_size()

    def set_data(self, clips: list[TimelineClip], duration_sec: float) -> None:
        self.clips = clips
        self.duration_sec = max(10.0, duration_sec, max((c.end_sec for c in clips), default=10.0))
        self._update_size()
        self.update()

    def set_playhead(self, sec: float) -> None:
        self.playhead_sec = max(0.0, sec)
        self.update()

    def set_zoom(self, px_per_sec: float) -> None:
        self.px_per_sec = max(8.0, min(140.0, px_per_sec))
        self._update_size()
        self.update()

    def _update_size(self) -> None:
        width = int(self.HEADER_WIDTH + self.duration_sec * self.px_per_sec + 120)
        height = self.RULER_HEIGHT + len(TRACK_ORDER) * self.TRACK_HEIGHT + 12
        self.setMinimumSize(width, height)

    def _sec_to_x(self, sec: float) -> float:
        return self.HEADER_WIDTH + sec * self.px_per_sec

    def _x_to_sec(self, x: float) -> float:
        return max(0.0, (x - self.HEADER_WIDTH) / self.px_per_sec)

    def _track_y(self, track_id: str) -> int:
        for idx, (tid, _, _) in enumerate(TRACK_ORDER):
            if tid == track_id:
                return self.RULER_HEIGHT + idx * self.TRACK_HEIGHT
        return self.RULER_HEIGHT

    def _y_to_track(self, y: float) -> str:
        idx = int((y - self.RULER_HEIGHT) // self.TRACK_HEIGHT)
        if 0 <= idx < len(TRACK_ORDER):
            return TRACK_ORDER[idx][0]
        return "subtitle"

    def _clip_rect(self, clip: TimelineClip) -> QRectF:
        x = self._sec_to_x(clip.start_sec)
        w = max(14.0, (clip.end_sec - clip.start_sec) * self.px_per_sec)
        y = self._track_y(clip.track) + 4
        return QRectF(x, y, w, self.TRACK_HEIGHT - 8)

    def paintEvent(self, event) -> None:  # type: ignore[override]
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        painter.fillRect(self.rect(), QColor("#070E1B"))

        # Ruler bar
        painter.fillRect(0, 0, self.width(), self.RULER_HEIGHT, QColor("#0F172A"))
        painter.setPen(QPen(QColor("#334155")))
        painter.drawLine(0, self.RULER_HEIGHT, self.width(), self.RULER_HEIGHT)

        step = 1 if self.px_per_sec >= 40 else (5 if self.px_per_sec >= 16 else 10)
        t = 0
        while t <= int(self.duration_sec) + step:
            x = int(self._sec_to_x(float(t)))
            painter.setPen(QPen(QColor("#475569")))
            painter.drawLine(x, self.RULER_HEIGHT - 8, x, self.RULER_HEIGHT)
            painter.setPen(QPen(QColor("#94A3B8")))
            painter.drawText(x + 3, 17, f"{t}s")
            t += step

        # Track lanes & headers
        for idx, (tid, title, color) in enumerate(TRACK_ORDER):
            y = self.RULER_HEIGHT + idx * self.TRACK_HEIGHT
            lane_bg = QColor("#0B1324") if idx % 2 == 0 else QColor("#0E182D")
            painter.fillRect(0, y, self.width(), self.TRACK_HEIGHT, lane_bg)
            painter.fillRect(0, y, self.HEADER_WIDTH, self.TRACK_HEIGHT, QColor("#111C33"))

            painter.setPen(QPen(QColor("#1E293B")))
            painter.drawLine(0, y + self.TRACK_HEIGHT, self.width(), y + self.TRACK_HEIGHT)
            painter.drawLine(self.HEADER_WIDTH, y, self.HEADER_WIDTH, y + self.TRACK_HEIGHT)

            painter.fillRect(6, y + 8, 4, self.TRACK_HEIGHT - 16, color)
            painter.setPen(QPen(QColor("#E2E8F0")))
            painter.drawText(16, y + 22, title)

        # Clips
        color_map = {tid: col for tid, _, col in TRACK_ORDER}
        for clip in self.clips:
            rect = self._clip_rect(clip)
            base_col = color_map.get(clip.track, QColor("#38BDF8"))
            fill = QColor(base_col.red(), base_col.green(), base_col.blue(), 190)
            painter.setBrush(QBrush(fill))
            painter.setPen(QPen(base_col.lighter(135), 1))
            painter.drawRoundedRect(rect, 5, 5)

            painter.setPen(QPen(QColor("#F8FAFC")))
            painter.drawText(
                rect.adjusted(6, 0, -6, 0),
                Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignLeft,
                clip.label,
            )

        # Playhead line
        px = self._sec_to_x(self.playhead_sec)
        painter.setPen(QPen(QColor("#F43F5E"), 2))
        painter.drawLine(int(px), 0, int(px), self.height())

    def mousePressEvent(self, event: QMouseEvent) -> None:
        pos = event.position()
        if pos.x() <= self.HEADER_WIDTH:
            return
        if pos.y() <= self.RULER_HEIGHT:
            self._drag_mode = "scrub"
            sec = self._x_to_sec(pos.x())
            self.set_playhead(sec)
            self.seekRequested.emit(sec)
            return

        # Hit-test editable subtitle clips (right edge resize or move)
        for clip in reversed(self.clips):
            if clip.track != "subtitle":
                continue
            rect = self._clip_rect(clip)
            if rect.contains(pos):
                self._drag_clip = clip
                if pos.x() >= rect.right() - 8:
                    self._drag_mode = "resize_right"
                else:
                    self._drag_mode = "move"
                    self._drag_offset_sec = self._x_to_sec(pos.x()) - clip.start_sec
                return

        sec = self._x_to_sec(pos.x())
        self._drag_mode = "scrub"
        self.set_playhead(sec)
        self.seekRequested.emit(sec)

    def mouseMoveEvent(self, event: QMouseEvent) -> None:
        pos = event.position()
        if self._drag_mode == "scrub":
            sec = self._x_to_sec(pos.x())
            self.set_playhead(sec)
            self.seekRequested.emit(sec)
        elif self._drag_mode == "move" and self._drag_clip:
            span = max(0.3, self._drag_clip.end_sec - self._drag_clip.start_sec)
            new_start = max(0.0, round(self._x_to_sec(pos.x()) - self._drag_offset_sec, 2))
            self._drag_clip.start_sec = new_start
            self._drag_clip.end_sec = round(new_start + span, 2)
            self.update()
        elif self._drag_mode == "resize_right" and self._drag_clip:
            new_end = max(self._drag_clip.start_sec + 0.3, round(self._x_to_sec(pos.x()), 2))
            self._drag_clip.end_sec = new_end
            self.update()

    def mouseReleaseEvent(self, event: QMouseEvent) -> None:
        if self._drag_clip and self._drag_clip.row_id is not None and self._drag_mode in {"move", "resize_right"}:
            self.subtitleClipChanged.emit(
                self._drag_clip.row_id,
                self._drag_clip.start_sec,
                self._drag_clip.end_sec,
            )
        self._drag_mode = None
        self._drag_clip = None

    def dragEnterEvent(self, event) -> None:  # type: ignore[override]
        if event.mimeData().hasUrls():
            event.acceptProposedAction()

    def dropEvent(self, event) -> None:  # type: ignore[override]
        urls = event.mimeData().urls()
        if not urls:
            return
        file_path = urls[0].toLocalFile()
        if not file_path or not Path(file_path).exists():
            return
        pos = event.position()
        track_id = self._y_to_track(pos.y())
        drop_sec = self._x_to_sec(pos.x())
        self.audioFileDropped.emit(track_id, file_path, round(drop_sec, 2))


class TimelineWidget(QWidget):
    """6-track multi-track timeline container with zoom controls."""

    seekRequested = pyqtSignal(float)
    subtitleClipChanged = pyqtSignal(int, float, float)
    audioFileDropped = pyqtSignal(str, str, float)

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(2, 2, 2, 2)
        layout.setSpacing(6)

        bar = QHBoxLayout()
        lbl = QLabel("Timeline (6 Tracks · Drag clips or drop BGM/SFX/Subtitles)")
        lbl.setStyleSheet("font-weight: 700; color: #38BDF8; font-size: 12px;")
        self.zoom_out_btn = QPushButton("Zoom -")
        self.zoom_in_btn = QPushButton("Zoom +")
        self.zoom_lbl = QLabel("28 px/s")
        bar.addWidget(lbl)
        bar.addStretch(1)
        bar.addWidget(self.zoom_lbl)
        bar.addWidget(self.zoom_out_btn)
        bar.addWidget(self.zoom_in_btn)
        layout.addLayout(bar)

        self.canvas = TimelineCanvas(self)
        self.scroll = QScrollArea(self)
        self.scroll.setWidgetResizable(False)
        self.scroll.setWidget(self.canvas)
        layout.addWidget(self.scroll, stretch=1)

        self.zoom_in_btn.clicked.connect(lambda: self._adjust_zoom(1.25))
        self.zoom_out_btn.clicked.connect(lambda: self._adjust_zoom(0.8))

        self.canvas.seekRequested.connect(self.seekRequested.emit)
        self.canvas.subtitleClipChanged.connect(self.subtitleClipChanged.emit)
        self.canvas.audioFileDropped.connect(self.audioFileDropped.emit)

    def _adjust_zoom(self, factor: float) -> None:
        next_z = max(8.0, min(140.0, self.canvas.px_per_sec * factor))
        self.canvas.set_zoom(next_z)
        self.zoom_lbl.setText(f"{int(round(next_z))} px/s")

    def set_data(self, clips: list[TimelineClip], duration_sec: float) -> None:
        self.canvas.set_data(clips, duration_sec)

    def set_playhead(self, sec: float) -> None:
        self.canvas.set_playhead(sec)
