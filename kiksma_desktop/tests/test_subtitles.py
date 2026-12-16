from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from database.models import TranscriptRow
from subtitles.subtitle_service import (
    export_subtitles_file,
    format_srt_time,
    generate_srt,
    generate_txt,
    generate_vtt,
    parse_srt,
    parse_timecode,
)


class TestSubtitleService(unittest.TestCase):
    def test_srt_roundtrip_and_formats(self) -> None:
        rows = [
            TranscriptRow(
                id=1,
                start_sec=1.25,
                end_sec=4.5,
                original_text="Welcome to the studio",
                translated_text="សូមស្វាគមន៍មកកាន់ស្ទូឌីយោ",
                speaker="Narrator",
            )
        ]
        self.assertEqual(format_srt_time(1.25), "00:00:01,250")
        self.assertAlmostEqual(parse_timecode("00:00:01,250"), 1.25, places=2)

        srt = generate_srt(rows, use_translated=True)
        self.assertIn("សូមស្វាគមន៍មកកាន់ស្ទូឌីយោ", srt)
        vtt = generate_vtt(rows, use_translated=True)
        self.assertTrue(vtt.startswith("WEBVTT"))
        txt = generate_txt(rows, use_translated=True)
        self.assertIn("Narrator:", txt)

        parsed = parse_srt(srt)
        self.assertEqual(len(parsed), 1)
        self.assertEqual(parsed[0].original_text, "សូមស្វាគមន៍មកកាន់ស្ទូឌីយោ")

        with tempfile.TemporaryDirectory() as tmp:
            out = export_subtitles_file(rows, Path(tmp) / "out.srt", fmt="srt")
            self.assertTrue(out.exists())
            self.assertIn("សូមស្វាគមន៍", out.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
