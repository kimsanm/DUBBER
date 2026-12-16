from __future__ import annotations

from pathlib import Path

from PyQt6 import uic
from PyQt6.QtCore import QUrl
from PyQt6.QtMultimedia import QAudioOutput, QMediaPlayer
from PyQt6.QtWidgets import QDialog, QFileDialog, QListWidgetItem, QMessageBox, QWidget

from config import get_app_root
from voice_cloning.voice_cloner import ConsentRequiredError, VoiceCloningService


class VoiceCloneDialog(QDialog):
    """Authorized voice cloning dialog loaded from Qt Designer ui/voice_clone_dialog.ui."""

    def __init__(
        self,
        cloner: VoiceCloningService,
        temp_dir: Path,
        parent: QWidget | None = None,
    ) -> None:
        super().__init__(parent)
        self.cloner = cloner
        self.temp_dir = temp_dir
        self.temp_dir.mkdir(parents=True, exist_ok=True)
        self._current_profile_id: str | None = None

        ui_file = get_app_root() / "ui" / "voice_clone_dialog.ui"
        uic.loadUi(str(ui_file), self)

        self.player = QMediaPlayer(self)
        self.audio_out = QAudioOutput(self)
        self.player.setAudioOutput(self.audio_out)

        self.languageCombo.addItems(["km", "en", "th", "vi"])
        self.genderCombo.addItems(["female", "male", "neutral"])

        self.importSampleBtn.clicked.connect(self._import_sample)
        self.recordSampleBtn.clicked.connect(self._record_sample)
        self.saveProfileBtn.clicked.connect(self._save_profile)
        self.deleteProfileBtn.clicked.connect(self._delete_profile)
        self.previewVoiceBtn.clicked.connect(self._preview_voice)
        self.closeBtn.clicked.connect(self.accept)
        self.profileListWidget.itemClicked.connect(self._load_selected_item)

        self._refresh_list()

    def _refresh_list(self) -> None:
        self.profileListWidget.clear()
        for prof in self.cloner.list_profiles():
            item = QListWidgetItem(f"{prof.name} ({prof.language} · {prof.gender})")
            item.setData(256, prof.id)
            self.profileListWidget.addItem(item)

    def _load_selected_item(self, item: QListWidgetItem) -> None:
        pid = item.data(256)
        prof = next((p for p in self.cloner.list_profiles() if p.id == pid), None)
        if not prof:
            return
        self._current_profile_id = prof.id
        self.nameEdit.setText(prof.name)
        self.languageCombo.setCurrentText(prof.language)
        self.genderCombo.setCurrentText(prof.gender)
        self.samplePathEdit.setText(prof.sample_path)
        self.similaritySlider.setValue(int(prof.similarity * 100))
        self.pitchSpinBox.setValue(prof.pitch_shift)
        self.consentCheckBox.setChecked(prof.consent_confirmed)

    def _import_sample(self) -> None:
        path, _ = QFileDialog.getOpenFileName(
            self,
            "Select Authorized Voice Sample",
            "",
            "Audio Files (*.wav *.mp3 *.m4a *.flac *.ogg)",
        )
        if path:
            self.samplePathEdit.setText(path)

    def _record_sample(self) -> None:
        try:
            dest = self.temp_dir / "recorded_voice_sample.wav"
            self.cloner.record_sample_wav(dest, duration_sec=5.0)
            self.samplePathEdit.setText(str(dest))
            QMessageBox.information(self, "Recorded", "5-second sample captured successfully.")
        except Exception as exc:
            QMessageBox.warning(self, "Recording Unavailable", str(exc))

    def _save_profile(self) -> None:
        try:
            prof = self.cloner.create_or_update_profile(
                name=self.nameEdit.text(),
                sample_source_path=self.samplePathEdit.text(),
                consent_confirmed=self.consentCheckBox.isChecked(),
                language=self.languageCombo.currentText(),
                gender=self.genderCombo.currentText(),
                similarity=self.similaritySlider.value() / 100.0,
                pitch_shift=self.pitchSpinBox.value(),
                profile_id=self._current_profile_id,
            )
            self._current_profile_id = prof.id
            self._refresh_list()
            QMessageBox.information(self, "Saved", f"Voice profile '{prof.name}' saved.")
        except ConsentRequiredError as exc:
            QMessageBox.warning(self, "Consent Required", str(exc))
        except Exception as exc:
            QMessageBox.critical(self, "Error", str(exc))

    def _delete_profile(self) -> None:
        if not self._current_profile_id:
            return
        self.cloner.delete_profile(self._current_profile_id)
        self._current_profile_id = None
        self.nameEdit.clear()
        self.samplePathEdit.clear()
        self._refresh_list()

    def _preview_voice(self) -> None:
        try:
            prof = self.cloner.create_or_update_profile(
                name=self.nameEdit.text() or "Preview Voice",
                sample_source_path=self.samplePathEdit.text(),
                consent_confirmed=self.consentCheckBox.isChecked(),
                language=self.languageCombo.currentText(),
                gender=self.genderCombo.currentText(),
                similarity=self.similaritySlider.value() / 100.0,
                pitch_shift=self.pitchSpinBox.value(),
                profile_id=self._current_profile_id,
            )
            self._current_profile_id = prof.id
            self._refresh_list()
            preview_wav = self.temp_dir / "clone_preview.wav"
            self.cloner.synthesize_with_profile(
                prof,
                self.previewTextEdit.text() or "សួស្តី នេះជាសំឡេងសាកល្បង។",
                preview_wav,
            )
            self.player.setSource(QUrl.fromLocalFile(str(preview_wav)))
            self.player.play()
        except Exception as exc:
            QMessageBox.warning(self, "Preview Error", str(exc))
