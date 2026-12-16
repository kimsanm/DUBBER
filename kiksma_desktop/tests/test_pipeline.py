from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from ai.openai_client import OpenAICompatibleClient
from config import AppConfig
from database.db import DatabaseManager
from services.export_service import ExportService
from services.project_service import ProjectService
from transcription.transcriber import TranscriptionService
from translation.translator import TranslationService
from tts.tts_service import TTSService
from video.ffmpeg_service import FFmpegService
from voice_cloning.voice_cloner import ConsentRequiredError, VoiceCloningService


class TestEndToEndPipeline(unittest.TestCase):
    def _create_sample_video(self, path: Path) -> None:
        cmd = [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=navy:s=360x640:d=2.2",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=2.2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(path),
        ]
        subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def test_ffmpeg_transcription_tts_cloning_and_export(self) -> None:
        ffmpeg = FFmpegService()
        has_ff, has_fp = ffmpeg.check_available()
        if not (has_ff and has_fp):
            self.skipTest("FFmpeg/FFprobe unavailable")

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            cfg = AppConfig(data_dir=str(tmp_dir / "appdata"))
            db = DatabaseManager(cfg.db_path)
            ai_client = OpenAICompatibleClient(cfg)
            proj_svc = ProjectService(cfg, db, ffmpeg)
            transcriber = TranscriptionService(cfg, ffmpeg, ai_client)
            translator = TranslationService(ai_client)
            tts = TTSService(cfg, ffmpeg, ai_client)
            cloner = VoiceCloningService(cfg, db, ffmpeg, tts)
            exporter = ExportService(ffmpeg)

            sample_mp4 = tmp_dir / "portrait_9_16.mp4"
            self._create_sample_video(sample_mp4)

            project = proj_svc.create_project_from_video(sample_mp4)
            self.assertEqual(project.width, 360)
            self.assertEqual(project.height, 640)
            self.assertGreater(project.duration_sec, 1.5)

            work_dir = proj_svc.get_work_dir(project)
            t_res = transcriber.transcribe_video(sample_mp4, work_dir)
            self.assertGreaterEqual(len(t_res.rows), 1)
            self.assertTrue(Path(t_res.extracted_audio_path).exists())
            self.assertTrue(Path(t_res.srt_path).exists())

            translated_rows, _ = translator.translate_rows(t_res.rows, target_language="km")
            translated_rows[0].translated_text = "សួស្តី នេះជាការសាកល្បង"

            updated_rows, master_wav = tts.synthesize_rows(
                translated_rows,
                target_row_ids=None,
                work_dir=work_dir,
                total_duration_sec=project.duration_sec,
            )
            self.assertTrue(master_wav.exists())
            project.rows = updated_rows
            project.dubbed_audio_path = str(master_wav)
            proj_svc.sync_timeline_from_rows(project)

            # Test voice cloning consent enforcement & profile creation
            with self.assertRaises(ConsentRequiredError):
                cloner.create_or_update_profile(
                    name="Unauthorized",
                    sample_source_path=master_wav,
                    consent_confirmed=False,
                )

            profile = cloner.create_or_update_profile(
                name="Authorized Khmer Voice",
                sample_source_path=master_wav,
                consent_confirmed=True,
            )
            cloned_wav = tmp_dir / "cloned_out.wav"
            cloner.synthesize_with_profile(profile, "តេស្តសំឡេង", cloned_wav)
            self.assertTrue(cloned_wav.exists())

            # Test dubbed video + project zip bundle export
            dubbed_mp4 = tmp_dir / "dubbed_out.mp4"
            exporter.export_dubbed_video(project, dubbed_mp4, burn_subtitles=False)
            self.assertTrue(dubbed_mp4.exists())
            self.assertGreater(dubbed_mp4.stat().st_size, 1000)

            bundle = proj_svc.export_project_bundle(project, tmp_dir / "bundle")
            self.assertTrue(bundle.exists())


if __name__ == "__main__":
    unittest.main()
