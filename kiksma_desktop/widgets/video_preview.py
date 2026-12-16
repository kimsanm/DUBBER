from __future__ import annotations

from pathlib import Path

from PyQt6.QtCore import Qt, QUrl, pyqtSignal
from PyQt6.QtMultimedia import QAudioOutput, QMediaPlayer
from PyQt6.QtMultimediaWidgets import QVideoWidget
from PyQt6.QtWidgets import (
    QFrame,
    QHBoxLayout,
    QLabel,
    QPushButton,
    QSizePolicy,
    QSlider,
    QVBoxLayout,
    QWidget,
)

from database.models import TranscriptRow


def _fmt_mmss(ms: int) -> str:
    sec = max(0, ms // 1000)
    m, s = divmod(sec, 60)
    h, m = divmod(m, 60)
    if h > 0:
        return f"{h:02d}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"


class AspectRatioContainer(QFrame):
    """Maintains strict 9:16 portrait preview viewport without distorting the video."""

    def __init__(self, ratio_w: int = 9, ratio_h: int = 16, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.ratio_w = ratio_w
        self.ratio_h = ratio_h
        self.setStyleSheet("background-color: #020617; border: 1px solid #1E293B; border-radius: 8px;")
        self.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Expanding)
        self.inner: QWidget | None = None
        self.overlay_label: QLabel | None = None

    def set_widgets(self, video_widget: QWidget, overlay_label: QLabel) -> None:
        self.inner = video_widget
        self.overlay_label = overlay_label
        video_widget.setParent(self)
        overlay_label.setParent(self)
        self._relayout()

    def resizeEvent(self, event) -> None:  # type: ignore[override]
        super().resizeEvent(event)
        self._relayout()

    def _relayout(self) -> None:
        if not self.inner:
            return
        w = max(1, self.width() - 4)
        h = max(1, self.height() - 4)
        target_ratio = self.ratio_w / self.ratio_h
        if w / h > target_ratio:
            box_h = h
            box_w = int(box_h * target_ratio)
        else:
            box_w = w
            box_h = int(box_w / target_ratio)
        x = (self.width() - box_w) // 2
        y = (self.height() - box_h) // 2
        self.inner.setGeometry(x, y, box_w, box_h)
        if self.overlay_label:
            ov_h = min(110, max(54, int(box_h * 0.22)))
            self.overlay_label.setGeometry(x + 8, y + box_h - ov_h - 14, max(40, box_w - 16), ov_h)
            self.overlay_label.raise_()


class VideoPreviewWidget(QWidget):
    """Left-panel 9:16 portrait video preview with transport controls, volume, subtitle overlay, and fullscreen."""

    positionChangedSec = pyqtSignal(float)

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self._rows: list[TranscriptRow] = []
        self._is_fullscreen = False
        self._seeking = False

        self.player = QMediaPlayer(self)
        self.audio_output = QAudioOutput(self)
        self.audio_output.setVolume(0.85)
        self.player.setAudioOutput(self.audio_output)

        self.video_widget = QVideoWidget(self)
        self.video_widget.setAspectRatioMode(Qt.AspectRatioMode.KeepAspectRatio)
        self.player.setVideoOutput(self.video_widget)

        self.subtitle_overlay = QLabel("")
        self.subtitle_overlay.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.subtitle_overlay.setWordWrap(True)
        self.subtitle_overlay.setStyleSheet(
            "background-color: rgba(2, 6, 23, 175); color: #FFFFFF; "
            "border-radius: 6px; padding: 6px 10px; font-size: 14px; font-weight: 600;"
        )
        self.subtitle_overlay.hide()

        layout = QVBoxLayout(self)
        layout.setContentsMargins(2, 2, 2, 2)
        layout.setSpacing(8)

        title = QLabel("Portrait Preview (9:16)")
        title.setStyleSheet("font-weight: 700; color: #38BDF8; font-size: 12px;")
        layout.addWidget(title)

        self.viewport = AspectRatioContainer(9, 16, self)
        self.viewport.set_widgets(self.video_widget, self.subtitle_overlay)
        layout.addWidget(self.viewport, stretch=1)

        # Seek slider + time readout
        time_row = QHBoxLayout()
        self.current_time_lbl = QLabel("00:00")
        self.total_time_lbl = QLabel("00:00")
        self.seek_slider = QSlider(Qt.Orientation.Horizontal)
        self.seek_slider.setRange(0, 0)
        time_row.addWidget(self.current_time_lbl)
        time_row.addWidget(self.seek_slider, stretch=1)
        time_row.addWidget(self.total_time_lbl)
        layout.addLayout(time_row)

        # Transport & volume row
        ctrl_row = QHBoxLayout()
        self.play_btn = QPushButton("Play")
        self.pause_btn = QPushButton("Pause")
        self.stop_btn = QPushButton("Stop")
        self.fullscreen_btn = QPushButton("Full")
        self.vol_slider = QSlider(Qt.Orientation.Horizontal)
        self.vol_slider.setRange(0, 100)
        self.vol_slider.setValue(85)
        self.vol_slider.setFixedWidth(80)

        ctrl_row.addWidget(self.play_btn)
        ctrl_row.addWidget(self.pause_btn)
        ctrl_row.addWidget(self.stop_btn)
        ctrl_row.addWidget(QLabel("Vol"))
        ctrl_row.addWidget(self.vol_slider)
        ctrl_row.addWidget(self.fullscreen_btn)
        layout.addLayout(ctrl_row)

        # Wire events
        self.play_btn.clicked.connect(self.player.play)
        self.pause_btn.clicked.connect(self.player.pause)
        self.stop_btn.clicked.connect(self.stop)
        self.fullscreen_btn.clicked.connect(self.toggle_fullscreen)
        self.vol_slider.valueChanged.connect(lambda v: self.audio_output.setVolume(v / 100.0))

        self.seek_slider.sliderPressed.connect(lambda: setattr(self, "_seeking", True))
        self.seek_slider.sliderReleased.connect(self._finish_seek)
        self.seek_slider.sliderMoved.connect(self._on_slider_moved)

        self.player.positionChanged.connect(self._on_position_changed)
        self.player.durationChanged.connect(self._on_duration_changed)

    def load_video(self, path: Path | str) -> None:
        self.player.stop()
        self.player.setSource(QUrl.fromLocalFile(str(Path(path).resolve())))
        self.subtitle_overlay.setText("")
        self.subtitle_overlay.hide()

    def set_transcript_rows(self, rows: list[TranscriptRow]) -> None:
        self._rows = rows
        self._update_overlay(self.player.position() / 1000.0)

    def seek_seconds(self, seconds: float, autoplay: bool = False) -> None:
        ms = max(0, int(seconds * 1000))
        self.player.setPosition(ms)
        if autoplay:
            self.player.play()

    def stop(self) -> None:
        self.player.stop()
        self.seek_slider.setValue(0)
        self.current_time_lbl.setText("00:00")
        self.subtitle_overlay.hide()

    def toggle_fullscreen(self) -> None:
        self._is_fullscreen = not self._is_fullscreen
        self.video_widget.setFullScreen(self._is_fullscreen)

    def _finish_seek(self) -> None:
        self._seeking = False
        self.player.setPosition(self.seek_slider.value())

    def _on_slider_moved(self, ms: int) -> None:
        self.current_time_lbl.setText(_fmt_mmss(ms))
        self._update_overlay(ms / 1000.0)

    def _on_duration_changed(self, ms: int) -> None:
        self.seek_slider.setRange(0, max(0, ms))
        self.total_time_lbl.setText(_fmt_mmss(ms))

    def _on_position_changed(self, ms: int) -> None:
        if not self._seeking:
            self.seek_slider.setValue(ms)
            self.current_time_lbl.setText(_fmt_mmss(ms))
        sec = ms / 1000.0
        self._update_overlay(sec)
        self.positionChangedSec.emit(sec)

    def _update_overlay(self, sec: float) -> None:
        active = next(
            (r for r in self._rows if r.start_sec <= sec <= r.end_sec),
            None,
        )
        if active:
            text = (active.translated_text or active.original_text).strip()
            if text:
                self.subtitle_overlay.setText(text)
                self.subtitle_overlay.show()
                return
        self.subtitle_overlay.hide()
