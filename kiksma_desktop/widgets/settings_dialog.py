from __future__ import annotations

from PyQt6.QtWidgets import (
    QComboBox,
    QDialog,
    QDialogButtonBox,
    QDoubleSpinBox,
    QFormLayout,
    QLineEdit,
    QVBoxLayout,
    QWidget,
)

from config import AppConfig, save_config
from tts.tts_service import DEFAULT_VOICES


class SettingsDialog(QDialog):
    """Application settings dialog for AI models, FFmpeg paths, languages, and TTS defaults."""

    def __init__(self, cfg: AppConfig, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.cfg = cfg
        self.setWindowTitle("Settings — KIKSMA AI VIDEO STUDIO")
        self.resize(520, 420)

        layout = QVBoxLayout(self)
        form = QFormLayout()

        self.api_key_edit = QLineEdit(cfg.openai_api_key)
        self.api_key_edit.setEchoMode(QLineEdit.EchoMode.Password)
        self.base_url_edit = QLineEdit(cfg.openai_base_url)
        self.text_model_edit = QLineEdit(cfg.openai_text_model)
        self.whisper_combo = QComboBox()
        self.whisper_combo.addItems(["tiny", "base", "small", "medium", "large-v3"])
        self.whisper_combo.setCurrentText(cfg.whisper_offline_model)

        self.ffmpeg_edit = QLineEdit(cfg.ffmpeg_path)
        self.target_lang_combo = QComboBox()
        self.target_lang_combo.addItems(["km", "en", "th", "vi", "zh", "ja", "ko", "fr"])
        self.target_lang_combo.setCurrentText(cfg.default_target_lang)

        self.voice_combo = QComboBox()
        for v in DEFAULT_VOICES:
            self.voice_combo.addItem(f"{v.label} ({v.id})", v.id)
        idx = self.voice_combo.findData(cfg.default_voice)
        if idx >= 0:
            self.voice_combo.setCurrentIndex(idx)

        self.speed_spin = QDoubleSpinBox()
        self.speed_spin.setRange(0.5, 2.0)
        self.speed_spin.setSingleStep(0.05)
        self.speed_spin.setValue(cfg.speaking_speed)

        self.pitch_spin = QDoubleSpinBox()
        self.pitch_spin.setRange(-12.0, 12.0)
        self.pitch_spin.setSingleStep(0.5)
        self.pitch_spin.setValue(cfg.pitch_semitones)

        self.volume_spin = QDoubleSpinBox()
        self.volume_spin.setRange(0.1, 3.0)
        self.volume_spin.setSingleStep(0.1)
        self.volume_spin.setValue(cfg.tts_volume)

        form.addRow("OpenAI-Compatible API Key:", self.api_key_edit)
        form.addRow("API Base URL:", self.base_url_edit)
        form.addRow("Text Translation Model:", self.text_model_edit)
        form.addRow("Offline Whisper Model:", self.whisper_combo)
        form.addRow("FFmpeg Executable:", self.ffmpeg_edit)
        form.addRow("Default Target Language:", self.target_lang_combo)
        form.addRow("Default AI Voice:", self.voice_combo)
        form.addRow("TTS Speed (x):", self.speed_spin)
        form.addRow("TTS Pitch (semitones):", self.pitch_spin)
        form.addRow("TTS Volume:", self.volume_spin)
        layout.addLayout(form)

        buttons = QDialogButtonBox(
            QDialogButtonBox.StandardButton.Save | QDialogButtonBox.StandardButton.Cancel
        )
        buttons.accepted.connect(self._save)
        buttons.rejected.connect(self.reject)
        layout.addWidget(buttons)

    def _save(self) -> None:
        self.cfg.openai_api_key = self.api_key_edit.text().strip()
        self.cfg.openai_base_url = self.base_url_edit.text().strip() or "https://api.openai.com/v1"
        self.cfg.openai_text_model = self.text_model_edit.text().strip() or "gpt-4o-mini"
        self.cfg.whisper_offline_model = self.whisper_combo.currentText()
        self.cfg.ffmpeg_path = self.ffmpeg_edit.text().strip() or "ffmpeg"
        self.cfg.default_target_lang = self.target_lang_combo.currentText()
        self.cfg.default_voice = str(self.voice_combo.currentData() or "km-KH-SreymomNeural")
        self.cfg.speaking_speed = float(self.speed_spin.value())
        self.cfg.pitch_semitones = float(self.pitch_spin.value())
        self.cfg.tts_volume = float(self.volume_spin.value())
        save_config(self.cfg)
        self.accept()
