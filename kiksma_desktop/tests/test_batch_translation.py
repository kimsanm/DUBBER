from __future__ import annotations

import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from config import AppConfig
from database.db import DatabaseManager
from database.models import GlossaryEntry, ProjectData, TranscriptRow
from services.project_service import ProjectService
from subtitles.subtitle_service import parse_subtitle_file
from translation.batch_translator import BatchTranslationService
from translation.glossary import (
    GlossaryManager,
    apply_glossary_replacements,
    merge_glossary_entries,
)
from translation.translator import TranslationService
from video.ffmpeg_service import FFmpegService


class _StubAIClient:
    """Thread-safe stub implementing the OpenAICompatibleClient interface used by TranslationService."""

    def __init__(self, configured: bool = True) -> None:
        self.is_configured = configured
        self.captured_prompts: list[tuple[str, str]] = []
        self._lock = threading.Lock()

    def chat_json(self, system_prompt: str, user_prompt: str, temperature: float = 0.2) -> dict:
        with self._lock:
            self.captured_prompts.append((system_prompt, user_prompt))
        # Parse payload from user_prompt to mirror IDs deterministically
        marker = "Segments:\n"
        raw_json = user_prompt.split(marker, 1)[1]
        segments = json.loads(raw_json)
        items = [
            {"id": seg["id"], "translated": f"[AI] {seg['text']}"}
            for seg in segments
        ]
        return {"detected_source_language": "en", "items": items}


class TestBatchTranslationAndGlossaries(unittest.TestCase):
    def test_glossary_crud_and_csv_json_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            db = DatabaseManager(root / "studio.db")
            mgr = GlossaryManager(db)

            g1 = mgr.create_or_update_glossary(
                name="Khmer Studio Terms",
                source_language="en",
                target_language="km",
                description="Core Khmer branding & UI vocabulary",
                entries=[
                    GlossaryEntry("AI Video Studio", "ស្ទូឌីយោវីដេអូ AI", case_sensitive=False, whole_word=False, notes="Brand"),
                    GlossaryEntry("Studio", "ស្ទូឌីយោ", case_sensitive=False, whole_word=True),
                    GlossaryEntry("PRO", "ប្រូ", case_sensitive=True, whole_word=True),
                ],
            )

            loaded = mgr.load_glossary(g1.id)
            self.assertIsNotNone(loaded)
            assert loaded is not None
            self.assertEqual(loaded.name, "Khmer Studio Terms")
            self.assertEqual(len(loaded.entries), 3)

            # CSV export + re-import
            csv_path = root / "terms.csv"
            mgr.export_csv(loaded, csv_path)
            imported_csv = mgr.import_csv(csv_path, name="CSV Imported", source_language="en", target_language="km")
            self.assertEqual(len(imported_csv.entries), 3)
            pro_entry = next(e for e in imported_csv.entries if e.source_term == "PRO")
            self.assertTrue(pro_entry.case_sensitive)
            self.assertTrue(pro_entry.whole_word)
            self.assertEqual(pro_entry.target_term, "ប្រូ")

            # JSON export + re-import
            json_path = root / "terms.json"
            mgr.export_json(loaded, json_path)
            imported_json = mgr.import_json(json_path)
            self.assertEqual(imported_json.name, "Khmer Studio Terms")
            self.assertEqual(len(imported_json.entries), 3)

            self.assertEqual(len(mgr.list_glossaries()), 3)
            mgr.delete_glossary(imported_csv.id)
            self.assertEqual(len(mgr.list_glossaries()), 2)

    def test_glossary_replacement_and_merge_precedence(self) -> None:
        g_base = [
            GlossaryEntry("Video", "វីដេអូ", whole_word=True),
            GlossaryEntry("AI Video", "វីដេអូបញ្ញាសិប្បនិម្មិត", whole_word=False),
            GlossaryEntry("PRO", "ប្រូ", case_sensitive=True, whole_word=True),
        ]
        g_override = [
            GlossaryEntry("Video", "ភាពយន្ត", whole_word=True),
        ]
        merged = merge_glossary_entries([g_base, g_override])
        # Multi-word "AI Video" must replace before "Video"; "PRO" is case-sensitive; "profile" must not match "PRO"
        text = "Welcome to AI Video and Video editing for PRO profile pro users."
        updated, hits = apply_glossary_replacements(text, merged)
        self.assertIn("វីដេអូបញ្ញាសិប្បនិម្មិត", updated)
        self.assertIn("ភាពយន្ត", updated)
        self.assertIn("ប្រូ", updated)
        self.assertIn("profile", updated)
        self.assertIn("pro users", updated)
        self.assertEqual(hits, 3)

    def test_translator_prompt_injection_and_postprocess(self) -> None:
        stub = _StubAIClient(configured=True)
        translator = TranslationService(stub)  # type: ignore[arg-type]
        entries = [
            GlossaryEntry("KIKSMA", "គីកស្មា", case_sensitive=True, whole_word=True, notes="Studio name"),
        ]
        rows = [
            TranscriptRow(id=1, start_sec=0.0, end_sec=2.5, original_text="Welcome to KIKSMA"),
        ]
        out_rows, detected = translator.translate_rows(
            rows=rows,
            target_language="km",
            source_language="auto",
            glossary=entries,
            enforce_glossary_postprocess=True,
        )
        self.assertEqual(detected, "en")
        self.assertEqual(len(stub.captured_prompts), 1)
        sys_prompt = stub.captured_prompts[0][0]
        self.assertIn("Mandatory Custom Glossary", sys_prompt)
        self.assertIn('"KIKSMA" => "គីកស្មា"', sys_prompt)
        self.assertEqual(out_rows[0].translated_text, "[AI] Welcome to គីកស្មា")
        self.assertEqual(out_rows[0].status, "Translated")

    def test_batch_translate_multiple_subtitle_files_simultaneously(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            in_dir = root / "in"
            out_dir = root / "out"
            in_dir.mkdir()

            srt_file = in_dir / "ep1.srt"
            srt_file.write_text(
                "1\n00:00:00,500 --> 00:00:03,000\nWelcome to KIKSMA Studio.\n\n"
                "2\n00:00:03,200 --> 00:00:06,000\nLet us dub this video.\n",
                encoding="utf-8",
            )
            vtt_file = in_dir / "ep2.vtt"
            vtt_file.write_text(
                "WEBVTT\n\n00:00:01.000 --> 00:00:04.500\nKIKSMA supports Khmer subtitles.\n",
                encoding="utf-8",
            )
            txt_file = in_dir / "ep3.txt"
            txt_file.write_text("First line at KIKSMA\nSecond line\n", encoding="utf-8")
            missing_file = in_dir / "does_not_exist.srt"

            stub = _StubAIClient(configured=False)  # offline deterministic mode
            translator = TranslationService(stub)  # type: ignore[arg-type]
            batch_service = BatchTranslationService(translator)

            glossary = [
                GlossaryEntry("KIKSMA", "គីកស្មា", case_sensitive=False, whole_word=True),
                GlossaryEntry("Studio", "ស្ទូឌីយោ", case_sensitive=False, whole_word=True),
            ]
            progress_events: list[tuple[int, str]] = []

            report = batch_service.translate_subtitle_files(
                file_paths=[srt_file, vtt_file, txt_file, missing_file],
                output_dir=out_dir,
                target_language="km",
                output_format="same",
                glossary=glossary,
                max_workers=3,
                progress_cb=lambda pct, msg: progress_events.append((pct, msg)),
            )

            self.assertEqual(report.total, 4)
            self.assertEqual(report.succeeded, 3)
            self.assertEqual(report.failed, 1)
            self.assertFalse(report.cancelled)
            self.assertTrue(len(progress_events) >= 4)

            # Verify SRT output preserved timestamps & applied Khmer glossary terms
            res_srt = report.results[0]
            self.assertTrue(res_srt.success)
            self.assertEqual(res_srt.glossary_hits, 2)
            out_srt_path = Path(res_srt.output_path)
            self.assertTrue(out_srt_path.exists())
            parsed_srt = parse_subtitle_file(out_srt_path)
            self.assertEqual(len(parsed_srt), 2)
            self.assertAlmostEqual(parsed_srt[0].start_sec, 0.5, places=2)
            self.assertAlmostEqual(parsed_srt[0].end_sec, 3.0, places=2)
            self.assertIn("គីកស្មា ស្ទូឌីយោ", parsed_srt[0].original_text)

            # Verify VTT and TXT outputs
            self.assertTrue(report.results[1].success)
            self.assertTrue(Path(report.results[1].output_path).suffix == ".vtt")
            self.assertIn("គីកស្មា", Path(report.results[1].output_path).read_text(encoding="utf-8"))

            self.assertTrue(report.results[2].success)
            self.assertTrue(Path(report.results[2].output_path).suffix == ".txt")
            self.assertIn("គីកស្មា", Path(report.results[2].output_path).read_text(encoding="utf-8"))

            # Verify missing file failure was isolated without aborting other files
            self.assertFalse(report.results[3].success)
            self.assertTrue(bool(report.results[3].error))

    def test_batch_translate_multiple_projects_skip_and_cancel(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cfg = AppConfig(data_dir=str(root))
            db = DatabaseManager(root / "studio.db")
            proj_service = ProjectService(cfg, db, FFmpegService())
            stub = _StubAIClient(configured=True)
            translator = TranslationService(stub)  # type: ignore[arg-type]
            batch_service = BatchTranslationService(translator, db=db, project_service=proj_service)

            p1 = ProjectData(
                id="proj_1",
                name="Episode 1",
                video_path="/tmp/ep1.mp4",
                duration_sec=10.0,
                rows=[
                    TranscriptRow(id=1, start_sec=0.0, end_sec=3.0, original_text="Hello KIKSMA", translated_text="Already done"),
                    TranscriptRow(id=2, start_sec=3.5, end_sec=7.0, original_text="Welcome to KIKSMA"),
                ],
            )
            p2 = ProjectData(
                id="proj_2",
                name="Episode 2",
                video_path="/tmp/ep2.mp4",
                duration_sec=8.0,
                rows=[
                    TranscriptRow(id=1, start_sec=0.0, end_sec=4.0, original_text="KIKSMA dubbing test"),
                ],
            )
            db.save_project(p1)
            db.save_project(p2)

            glossary = [GlossaryEntry("KIKSMA", "គីកស្មា", case_sensitive=True, whole_word=True)]
            report = batch_service.translate_projects(
                projects_or_ids=["proj_1", "proj_2"],
                target_language="km",
                glossary=glossary,
                max_workers=2,
                skip_already_translated=True,
            )

            self.assertEqual(report.total, 2)
            self.assertEqual(report.succeeded, 2)
            self.assertEqual(report.failed, 0)

            reloaded_p1 = db.load_project("proj_1")
            reloaded_p2 = db.load_project("proj_2")
            assert reloaded_p1 is not None and reloaded_p2 is not None

            # Row 1 of proj_1 was skipped because skip_already_translated=True
            self.assertEqual(reloaded_p1.rows[0].translated_text, "Already done")
            self.assertEqual(reloaded_p1.rows[1].translated_text, "[AI] Welcome to គីកស្មា")
            self.assertEqual(reloaded_p1.target_language, "km")
            self.assertTrue(any(c.track == "subtitle" for c in reloaded_p1.clips))

            self.assertEqual(reloaded_p2.rows[0].translated_text, "[AI] គីកស្មា dubbing test")
            self.assertEqual(reloaded_p2.target_language, "km")

            # Verify cancellation support via threading.Event
            cancel_event = threading.Event()
            cancel_event.set()
            cancelled_report = batch_service.translate_projects(
                projects_or_ids=["proj_1", "proj_2"],
                target_language="th",
                max_workers=2,
                cancel_event=cancel_event,
            )
            self.assertTrue(cancelled_report.cancelled)
            self.assertEqual(cancelled_report.succeeded, 0)
            self.assertEqual(cancelled_report.failed, 2)


if __name__ == "__main__":
    unittest.main()
