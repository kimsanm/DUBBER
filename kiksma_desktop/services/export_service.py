from __future__ import annotations

import shutil
from pathlib import Path

from database.models import ProjectData
from subtitles.subtitle_service import export_subtitles_file
from video.ffmpeg_service import FFmpegService


class ExportService:
    """Unified exporter for subtitles (SRT/VTT/TXT), translated audio, dubbed MP4/MOV/MKV, and burned-in subtitles."""

    def __init__(self, ffmpeg: FFmpegService) -> None:
        self.ffmpeg = ffmpeg

    def export_subtitles(
        self,
        project: ProjectData,
        output_path: Path | str,
        fmt: str = "srt",
        use_translated: bool = True,
    ) -> Path:
        return export_subtitles_file(
            project.rows,
            output_path,
            fmt=fmt,
            use_translated=use_translated,
        )

    def export_translated_audio(self, project: ProjectData, output_path: Path | str) -> Path:
        if not project.dubbed_audio_path or not Path(project.dubbed_audio_path).exists():
            raise FileNotFoundError("No generated AI voice audio track yet. Generate AI Voice first.")
        dest = Path(output_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.suffix.lower() == ".wav":
            shutil.copy2(project.dubbed_audio_path, dest)
            return dest
        cmd = [
            self.ffmpeg.ffmpeg_path,
            "-y",
            "-i",
            project.dubbed_audio_path,
            "-b:a",
            "192k",
            str(dest),
        ]
        self.ffmpeg._run(cmd)
        return dest

    def export_dubbed_video(
        self,
        project: ProjectData,
        output_path: Path | str,
        burn_subtitles: bool = False,
        mute_original: bool = True,
    ) -> Path:
        return self.ffmpeg.export_video(
            video_path=project.video_path,
            output_path=output_path,
            dubbed_audio_path=project.dubbed_audio_path or None,
            bgm_path=project.bgm_path or None,
            sfx_path=project.sfx_path or None,
            mute_original=mute_original,
            burn_subtitles_rows=project.rows if burn_subtitles else None,
            use_translated_subs=True,
        )
