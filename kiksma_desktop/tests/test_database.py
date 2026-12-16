from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from database.db import DatabaseManager
from database.models import ProjectData, TimelineClip, TranscriptRow, VoiceProfile


class TestDatabaseManager(unittest.TestCase):
    def test_project_and_voice_profile_crud(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db = DatabaseManager(Path(tmp) / "test.db")
            proj = ProjectData(
                id="p1",
                name="Khmer Portrait Clip",
                video_path="/tmp/demo.mp4",
                rows=[
                    TranscriptRow(
                        id=1,
                        start_sec=0.5,
                        end_sec=3.2,
                        original_text="Hello world",
                        translated_text="សួស្តីពិភពលោក",
                        speaker="Speaker 1",
                        voice="km-KH-SreymomNeural",
                        status="Translated",
                    )
                ],
                clips=[
                    TimelineClip(
                        id="c1",
                        track="video",
                        label="demo.mp4",
                        start_sec=0.0,
                        end_sec=5.0,
                    )
                ],
            )
            db.save_project(proj)
            loaded = db.load_project("p1")
            self.assertIsNotNone(loaded)
            assert loaded is not None
            self.assertEqual(loaded.name, "Khmer Portrait Clip")
            self.assertEqual(len(loaded.rows), 1)
            self.assertEqual(loaded.rows[0].translated_text, "សួស្តីពិភពលោក")
            self.assertEqual(len(loaded.clips), 1)

            profile = VoiceProfile(
                id="vp1",
                name="Sreymom Clone",
                sample_path="/tmp/sample.wav",
                consent_confirmed=True,
                consent_timestamp="2026-12-12T00:00:00Z",
            )
            db.save_voice_profile(profile)
            profiles = db.list_voice_profiles()
            self.assertEqual(len(profiles), 1)
            self.assertTrue(profiles[0].consent_confirmed)

            db.set_setting("target_lang", "km")
            self.assertEqual(db.get_setting("target_lang"), "km")
            db.delete_project("p1")
            self.assertIsNone(db.load_project("p1"))


if __name__ == "__main__":
    unittest.main()
