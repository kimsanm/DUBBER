from __future__ import annotations

import logging
from pathlib import Path

from PyQt6 import uic
from PyQt6.QtCore import QThreadPool, QTimer
from PyQt6.QtGui import QAction
from PyQt6.QtWidgets import (
    QFileDialog,
    QLabel,
    QMainWindow,
    QMessageBox,
    QProgressBar,
)

from ai.openai_client import OpenAICompatibleClient
from config import APP_NAME, DEFAULT_WINDOW_HEIGHT, DEFAULT_WINDOW_WIDTH, AppConfig, get_app_root
from database.db import DatabaseManager
from database.models import ProjectData, TimelineClip, TranscriptRow
from services.export_service import ExportService
from services.project_service import ProjectService
from subtitles.subtitle_service import parse_srt
from transcription.transcriber import TranscriptionResult, TranscriptionService
from translation.batch_translator import BatchTranslationService
from translation.glossary import GlossaryManager
from translation.translator import TranslationService
from tts.tts_service import TTSService
from video.ffmpeg_service import FFmpegService
from voice_cloning.voice_cloner import VoiceCloningService
from widgets.batch_translation_dialog import BatchTranslationDialog
from widgets.settings_dialog import SettingsDialog
from widgets.timeline_widget import TimelineWidget
from widgets.transcript_table import TranscriptTableWidget
from widgets.video_preview import VideoPreviewWidget
from widgets.voice_clone_dialog import VoiceCloneDialog
from workers.task_workers import FunctionWorker

logger = logging.getLogger(__name__)


class MainWindow(QMainWindow):
    """Main desktop studio window loading ui/main_window.ui."""

    def __init__(self, cfg: AppConfig, db: DatabaseManager) -> None:
        super().__init__()
        self.cfg = cfg
        self.db = db
        self.thread_pool = QThreadPool.globalInstance()
        self.current_project: ProjectData | None = None

        # Services
        self.ffmpeg = FFmpegService(cfg.ffmpeg_path, cfg.ffprobe_path)
        self.ai_client = OpenAICompatibleClient(cfg)
        self.project_service = ProjectService(cfg, db, self.ffmpeg)
        self.transcriber = TranscriptionService(cfg, self.ffmpeg, self.ai_client)
        self.translator = TranslationService(self.ai_client)
        self.glossary_manager = GlossaryManager(db)
        self.batch_translator = BatchTranslationService(
            self.translator,
            db=db,
            project_service=self.project_service,
        )
        self.tts_service = TTSService(cfg, self.ffmpeg, self.ai_client)
        self.voice_cloner = VoiceCloningService(cfg, db, self.ffmpeg, self.tts_service)
        self.exporter = ExportService(self.ffmpeg)

        ui_path = get_app_root() / "ui" / "main_window.ui"
        uic.loadUi(str(ui_path), self)
        self.resize(DEFAULT_WINDOW_WIDTH, DEFAULT_WINDOW_HEIGHT)
        self.setWindowTitle(APP_NAME)

        # Workspace Widgets
        self.preview_widget = VideoPreviewWidget(self)
        self.previewHostLayout.addWidget(self.preview_widget)

        self.transcript_table = TranscriptTableWidget(self)
        self.transcript_table.set_cloned_profiles(self.voice_cloner.list_profiles())
        self.tableHostLayout.addWidget(self.transcript_table)

        self.timeline_widget = TimelineWidget(self)
        self.timelineHostLayout.addWidget(self.timeline_widget)

        # Statusbar Progress & Label
        self.status_label = QLabel("Ready")
        self.progress_bar = QProgressBar()
        self.progress_bar.setMaximumWidth(240)
        self.progress_bar.setRange(0, 100)
        self.progress_bar.setValue(0)
        self.statusbar.addWidget(self.status_label, stretch=1)
        self.statusbar.addPermanentWidget(self.progress_bar)

        self._build_menus_and_toolbar()
        self._connect_signals()

        # Auto-save timer (every cfg.auto_save_interval_sec seconds)
        self.autosave_timer = QTimer(self)
        self.autosave_timer.timeout.connect(self._autosave_project)
        self.autosave_timer.start(max(5, cfg.auto_save_interval_sec) * 1000)

        # Load most recent project if available
        existing = self.db.list_projects()
        if existing:
            self._set_active_project(existing[0])
        self._check_dependencies_banner()

    def _check_dependencies_banner(self) -> None:
        has_ff, has_fp = self.ffmpeg.check_available()
        if not has_ff or not has_fp:
            self.status_label.setText("Warning: FFmpeg/FFprobe not detected in PATH. Configure in Settings.")

    def _build_menus_and_toolbar(self) -> None:
        file_menu = self.menubar.addMenu("&File")
        ai_menu = self.menubar.addMenu("&AI Studio")
        export_menu = self.menubar.addMenu("&Export")
        tools_menu = self.menubar.addMenu("&Tools")

        act_import_video = QAction("Import Video (MP4/MOV/MKV)...", self)
        act_import_srt = QAction("Import SRT Subtitles...", self)
        act_save = QAction("Save Project", self)
        act_exit = QAction("Exit", self)

        act_transcribe = QAction("1. AI Transcript Video", self)
        act_translate_all = QAction("2. AI Translate All to Target Language", self)
        act_batch_translate = QAction("2b. Batch Translation & Glossaries...", self)
        act_voice_all = QAction("3. Generate AI Voice (All Rows)", self)
        act_clone = QAction("4. Voice Cloning Studio...", self)

        act_exp_srt = QAction("Export SRT...", self)
        act_exp_vtt = QAction("Export VTT...", self)
        act_exp_txt = QAction("Export TXT...", self)
        act_exp_audio = QAction("Export Translated Audio...", self)
        act_exp_video = QAction("Export Dubbed Video...", self)
        act_exp_burned = QAction("Export Video (Burned-in Subtitles)...", self)
        act_exp_bundle = QAction("Export Project (.zip)...", self)

        act_settings = QAction("Settings...", self)

        file_menu.addAction(act_import_video)
        file_menu.addAction(act_import_srt)
        file_menu.addAction(act_save)
        file_menu.addSeparator()
        file_menu.addAction(act_exit)

        ai_menu.addAction(act_transcribe)
        ai_menu.addAction(act_translate_all)
        ai_menu.addAction(act_batch_translate)
        ai_menu.addAction(act_voice_all)
        ai_menu.addAction(act_clone)

        export_menu.addAction(act_exp_srt)
        export_menu.addAction(act_exp_vtt)
        export_menu.addAction(act_exp_txt)
        export_menu.addSeparator()
        export_menu.addAction(act_exp_audio)
        export_menu.addAction(act_exp_video)
        export_menu.addAction(act_exp_burned)
        export_menu.addAction(act_exp_bundle)

        tools_menu.addAction(act_settings)

        # Toolbar buttons
        for act in [
            act_import_video,
            act_transcribe,
            act_translate_all,
            act_batch_translate,
            act_voice_all,
            act_clone,
            act_exp_burned,
            act_settings,
        ]:
            self.mainToolBar.addAction(act)

        act_import_video.triggered.connect(self._import_video_dialog)
        act_import_srt.triggered.connect(self._import_srt_dialog)
        act_save.triggered.connect(self._autosave_project)
        act_exit.triggered.connect(self.close)

        act_transcribe.triggered.connect(self._run_transcription)
        act_translate_all.triggered.connect(
            lambda: self._run_translation([], self.cfg.default_target_lang)
        )
        act_batch_translate.triggered.connect(self._open_batch_translation_dialog)
        act_voice_all.triggered.connect(
            lambda: self._run_voice_synthesis([], self.cfg.default_voice, "Neutral")
        )
        act_clone.triggered.connect(self._open_voice_clone_dialog)

        act_exp_srt.triggered.connect(lambda: self._handle_export("srt"))
        act_exp_vtt.triggered.connect(lambda: self._handle_export("vtt"))
        act_exp_txt.triggered.connect(lambda: self._handle_export("txt"))
        act_exp_audio.triggered.connect(lambda: self._handle_export("audio"))
        act_exp_video.triggered.connect(lambda: self._handle_export("video"))
        act_exp_burned.triggered.connect(lambda: self._handle_export("burned"))
        act_exp_bundle.triggered.connect(lambda: self._handle_export("project"))
        act_settings.triggered.connect(self._open_settings)

    def _connect_signals(self) -> None:
        self.preview_widget.positionChangedSec.connect(self._on_playback_tick)
        self.timeline_widget.seekRequested.connect(lambda s: self.preview_widget.seek_seconds(s))
        self.timeline_widget.subtitleClipChanged.connect(self._on_timeline_clip_changed)
        self.timeline_widget.audioFileDropped.connect(self._on_timeline_file_dropped)

        self.transcript_table.seekRequested.connect(
            lambda s: self.preview_widget.seek_seconds(s, autoplay=True)
        )
        self.transcript_table.rowsChanged.connect(self._on_table_rows_changed)
        self.transcript_table.aiTranscribeRequested.connect(self._run_transcription)
        self.transcript_table.aiTranslateRequested.connect(self._run_translation)
        self.transcript_table.openBatchTranslateRequested.connect(self._open_batch_translation_dialog)
        self.transcript_table.aiVoiceRequested.connect(self._run_voice_synthesis)
        self.transcript_table.openCloneDialogRequested.connect(self._open_voice_clone_dialog)
        self.transcript_table.assignClonedVoiceRequested.connect(self._run_cloned_voice_for_rows)
        self.transcript_table.exportRequested.connect(self._handle_export)

    def _set_active_project(self, project: ProjectData) -> None:
        self.current_project = project
        if project.video_path and Path(project.video_path).exists():
            self.preview_widget.load_video(project.video_path)
        self.transcript_table.set_rows(project.rows, push_undo=False)
        self.preview_widget.set_transcript_rows(project.rows)
        self.timeline_widget.set_data(project.clips, project.duration_sec)
        self.status_label.setText(f"Loaded project: {project.name}")

    def _on_playback_tick(self, sec: float) -> None:
        self.timeline_widget.set_playhead(sec)
        self.transcript_table.highlight_time(sec)

    def _on_table_rows_changed(self, rows: list[TranscriptRow]) -> None:
        if not self.current_project:
            return
        self.current_project.rows = rows
        self.preview_widget.set_transcript_rows(rows)
        self.project_service.sync_timeline_from_rows(self.current_project)
        self.timeline_widget.set_data(
            self.current_project.clips,
            self.current_project.duration_sec,
        )

    def _on_timeline_clip_changed(self, row_id: int, start_sec: float, end_sec: float) -> None:
        if not self.current_project:
            return
        for row in self.current_project.rows:
            if row.id == row_id:
                row.start_sec = round(start_sec, 2)
                row.end_sec = round(end_sec, 2)
                break
        self.transcript_table.set_rows(self.current_project.rows, push_undo=True)

    def _on_timeline_file_dropped(self, track_id: str, file_path: str, drop_sec: float) -> None:
        if not self.current_project:
            QMessageBox.information(self, "Import Video First", "Please import a video project before dropping tracks.")
            return
        ext = Path(file_path).suffix.lower()
        if track_id == "subtitle" or ext == ".srt":
            content = Path(file_path).read_text(encoding="utf-8", errors="replace")
            rows = parse_srt(content)
            if rows:
                self.transcript_table.set_rows(rows, push_undo=True)
                self.status_label.setText(f"Imported {len(rows)} SRT row(s) onto timeline.")
            return

        dur = max(1.0, self.ffmpeg.get_audio_duration(file_path))
        clip = TimelineClip(
            id=f"drop-{track_id}-{len(self.current_project.clips) + 1}",
            track=track_id if track_id in {"bgm", "sfx", "ai_voice"} else "bgm",
            label=Path(file_path).name,
            start_sec=drop_sec,
            end_sec=round(drop_sec + dur, 2),
            source_path=file_path,
        )
        if clip.track == "bgm":
            self.current_project.bgm_path = file_path
        elif clip.track == "sfx":
            self.current_project.sfx_path = file_path
        self.current_project.clips.append(clip)
        self.project_service.save_project(self.current_project)
        self.timeline_widget.set_data(self.current_project.clips, self.current_project.duration_sec)
        self.status_label.setText(f"Added {Path(file_path).name} to {clip.track} track.")

    def _autosave_project(self) -> None:
        if self.current_project:
            self.project_service.save_project(self.current_project)

    def _run_background(
        self,
        label: str,
        fn,
        on_done,
        *args,
        **kwargs,
    ) -> None:
        self.status_label.setText(label)
        self.progress_bar.setValue(5)
        kwargs["progress_cb"] = None
        worker = FunctionWorker(fn, *args, **kwargs)
        worker.signals.progress.connect(self._on_worker_progress)
        worker.signals.finished.connect(on_done)
        worker.signals.error.connect(self._on_worker_error)
        self.thread_pool.start(worker)

    def _on_worker_progress(self, pct: int, message: str) -> None:
        self.progress_bar.setValue(max(0, min(100, pct)))
        self.status_label.setText(message)

    def _on_worker_error(self, error_msg: str) -> None:
        self.progress_bar.setValue(0)
        self.status_label.setText("Error encountered.")
        QMessageBox.critical(self, "Processing Error", error_msg)

    def _import_video_dialog(self) -> None:
        path, _ = QFileDialog.getOpenFileName(
            self,
            "Import Video",
            "",
            "Video Files (*.mp4 *.mov *.mkv)",
        )
        if not path:
            return
        try:
            proj = self.project_service.create_project_from_video(path)
            self._set_active_project(proj)
        except Exception as exc:
            QMessageBox.critical(self, "Video Import Failed", str(exc))

    def _import_srt_dialog(self) -> None:
        if not self.current_project:
            QMessageBox.information(self, "No Project", "Import a video first.")
            return
        path, _ = QFileDialog.getOpenFileName(self, "Import SRT", "", "SRT Subtitles (*.srt)")
        if not path:
            return
        rows = parse_srt(Path(path).read_text(encoding="utf-8", errors="replace"))
        self.transcript_table.set_rows(rows, push_undo=True)

    def _run_transcription(self) -> None:
        if not self.current_project:
            QMessageBox.information(self, "Import Video", "Please import a video first.")
            return
        proj = self.current_project
        work_dir = self.project_service.get_work_dir(proj)

        def _done(res: TranscriptionResult) -> None:
            proj.extracted_audio_path = res.extracted_audio_path
            proj.source_language = res.detected_language
            self.transcript_table.set_rows(res.rows, push_undo=True)
            self.progress_bar.setValue(100)
            self.status_label.setText(
                f"Transcribed {len(res.rows)} rows ({res.detected_language}, {res.engine_used})."
            )

        self._run_background(
            "Starting AI Video Transcription...",
            self.transcriber.transcribe_video,
            _done,
            proj.video_path,
            work_dir,
            proj.source_language,
        )

    def _run_translation(self, row_ids: list[int], target_lang: str) -> None:
        if not self.current_project or not self.current_project.rows:
            QMessageBox.information(self, "No Rows", "Transcribe or add subtitle rows first.")
            return
        proj = self.current_project
        target_set = set(row_ids)
        chosen = [r for r in proj.rows if not target_set or r.id in target_set]

        def _done(result: tuple[list[TranscriptRow], str]) -> None:
            translated_rows, detected_src = result
            by_id = {r.id: r for r in translated_rows}
            merged = [by_id.get(r.id, r) for r in proj.rows]
            proj.source_language = detected_src
            proj.target_language = target_lang
            self.transcript_table.set_rows(merged, push_undo=True)
            self.progress_bar.setValue(100)
            self.status_label.setText(f"Translated {len(translated_rows)} row(s) -> {target_lang}.")

        matching_glossaries = [
            g for g in self.glossary_manager.list_glossaries()
            if g.target_language in {"auto", target_lang}
        ]

        self._run_background(
            f"Translating to {target_lang}...",
            self.translator.translate_rows,
            _done,
            chosen,
            target_lang,
            proj.source_language,
            glossary=matching_glossaries or None,
        )

    def _run_voice_synthesis(self, row_ids: list[int], voice_id: str, emotion: str) -> None:
        if not self.current_project or not self.current_project.rows:
            QMessageBox.information(self, "No Rows", "Add or transcribe dialogue rows first.")
            return
        proj = self.current_project
        work_dir = self.project_service.get_work_dir(proj)
        target_set = set(row_ids) if row_ids else None
        for row in proj.rows:
            if target_set is None or row.id in target_set:
                row.voice = voice_id

        def _done(result: tuple[list[TranscriptRow], Path]) -> None:
            updated_rows, master_wav = result
            proj.dubbed_audio_path = str(master_wav)
            self.transcript_table.set_rows(updated_rows, push_undo=True)
            self.progress_bar.setValue(100)
            self.status_label.setText("AI Voice generated & synchronized to timeline.")

        self._run_background(
            f"Generating AI Voice ({voice_id} · {emotion})...",
            self.tts_service.synthesize_rows,
            _done,
            proj.rows,
            target_set,
            work_dir,
            proj.duration_sec,
            voice_id,
            emotion,
            self.cfg.speaking_speed,
            self.cfg.pitch_semitones,
            self.cfg.tts_volume,
            True,
        )

    def _run_cloned_voice_for_rows(self, row_ids: list[int], profile_id: str) -> None:
        if not self.current_project or not self.current_project.rows:
            return
        prof = next((p for p in self.voice_cloner.list_profiles() if p.id == profile_id), None)
        if not prof:
            return
        proj = self.current_project
        work_dir = self.project_service.get_work_dir(proj)
        clips_dir = work_dir / "voice_clips"
        clips_dir.mkdir(parents=True, exist_ok=True)
        target_set = set(row_ids) if row_ids else None

        def _task(progress_cb=None) -> Path:
            targets = [r for r in proj.rows if target_set is None or r.id in target_set]
            for idx, row in enumerate(targets, start=1):
                if progress_cb:
                    progress_cb(int((idx - 1) * 85 / max(1, len(targets))), f"Cloning speech for row #{row.id}...")
                text = (row.translated_text or row.original_text).strip()
                if not text:
                    continue
                out_wav = clips_dir / f"row_{row.id:04d}.wav"
                self.voice_cloner.synthesize_with_profile(prof, text, out_wav, speed=self.cfg.speaking_speed)
                row.voice = prof.name
                row.audio_path = str(out_wav)
                row.status = "Cloned Voice Ready"

            segs = [(r.start_sec, Path(r.audio_path)) for r in proj.rows if r.audio_path and Path(r.audio_path).exists()]
            master = work_dir / "master_ai_voice.wav"
            return self.ffmpeg.build_synced_voice_track(segs, proj.duration_sec, master)

        def _done(master_wav: Path) -> None:
            proj.dubbed_audio_path = str(master_wav)
            self.transcript_table.set_rows(proj.rows, push_undo=True)
            self.progress_bar.setValue(100)
            self.status_label.setText(f"Cloned voice '{prof.name}' synthesized and synced.")

        self._run_background(f"Synthesizing cloned voice '{prof.name}'...", _task, _done)

    def _open_voice_clone_dialog(self) -> None:
        temp_dir = Path(self.cfg.data_dir) / "tmp_clone"
        dlg = VoiceCloneDialog(self.voice_cloner, temp_dir, self)
        dlg.exec()
        self.transcript_table.set_cloned_profiles(self.voice_cloner.list_profiles())

    def _open_batch_translation_dialog(self) -> None:
        default_out = Path(self.cfg.data_dir) / "batch_translations"
        dlg = BatchTranslationDialog(
            batch_service=self.batch_translator,
            glossary_manager=self.glossary_manager,
            db=self.db,
            default_output_dir=default_out,
            default_target_lang=self.cfg.default_target_lang,
            parent=self,
        )
        dlg.projectsUpdated.connect(self._reload_active_project)
        dlg.exec()

    def _reload_active_project(self) -> None:
        if not self.current_project:
            return
        reloaded = self.db.load_project(self.current_project.id)
        if reloaded is not None:
            self._set_active_project(reloaded)

    def _open_settings(self) -> None:
        dlg = SettingsDialog(self.cfg, self)
        if dlg.exec():
            self.ffmpeg = FFmpegService(self.cfg.ffmpeg_path, self.cfg.ffprobe_path)
            self.ai_client = OpenAICompatibleClient(self.cfg)
            self.transcriber.ai_client = self.ai_client
            self.translator.ai_client = self.ai_client
            self.tts_service.ai_client = self.ai_client
            self.status_label.setText("Settings saved.")

    def _handle_export(self, mode: str) -> None:
        if not self.current_project:
            QMessageBox.information(self, "No Project", "Import a video project first.")
            return
        proj = self.current_project

        if mode in {"srt", "vtt", "txt"}:
            out, _ = QFileDialog.getSaveFileName(
                self,
                f"Export {mode.upper()}",
                f"{proj.name}.{mode}",
                f"{mode.upper()} Files (*.{mode})",
            )
            if out:
                self.exporter.export_subtitles(proj, out, fmt=mode, use_translated=True)
                self.status_label.setText(f"Exported {out}")
            return

        if mode == "audio":
            out, _ = QFileDialog.getSaveFileName(
                self,
                "Export Translated Audio",
                f"{proj.name}_dubbed.wav",
                "Audio (*.wav *.mp3)",
            )
            if out:
                self._run_background(
                    "Exporting translated audio...",
                    lambda progress_cb=None: self.exporter.export_translated_audio(proj, out),
                    lambda p: self.status_label.setText(f"Exported audio: {p}"),
                )
            return

        if mode in {"video", "burned"}:
            burn = mode == "burned"
            out, _ = QFileDialog.getSaveFileName(
                self,
                "Export Video",
                f"{proj.name}_{'subtitled' if burn else 'dubbed'}.mp4",
                "Video Files (*.mp4 *.mov *.mkv)",
            )
            if out:
                self._run_background(
                    "Rendering final video via FFmpeg...",
                    lambda progress_cb=None: self.exporter.export_dubbed_video(
                        proj,
                        out,
                        burn_subtitles=burn,
                        mute_original=True,
                    ),
                    lambda p: (
                        self.progress_bar.setValue(100),
                        self.status_label.setText(f"Exported video: {p}"),
                    ),
                )
            return

        if mode == "project":
            out, _ = QFileDialog.getSaveFileName(
                self,
                "Export Project Archive",
                f"{proj.name}_project.zip",
                "ZIP Archive (*.zip)",
            )
            if out:
                base = str(Path(out).with_suffix(""))
                zip_path = self.project_service.export_project_bundle(proj, base)
                self.status_label.setText(f"Exported project bundle: {zip_path}")
