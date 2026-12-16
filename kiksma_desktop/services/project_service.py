from __future__ import annotations

import json
import shutil
import uuid
from pathlib import Path

from config import AppConfig
from database.db import DatabaseManager
from database.models import ProjectData, TimelineClip, TranscriptRow
from video.ffmpeg_service import FFmpegService


class ProjectService:
    """Manages project creation, timeline synchronization, and SQLite auto-saving."""

    def __init__(self, cfg: AppConfig, db: DatabaseManager, ffmpeg: FFmpegService) -> None:
        self.cfg = cfg
        self.db = db
        self.ffmpeg = ffmpeg

    def create_project_from_video(self, video_path: Path | str) -> ProjectData:
        src = Path(video_path)
        if not src.exists():
            raise FileNotFoundError(f"Video file not found: {src}")

        meta = self.ffmpeg.probe_video(src)
        pid = uuid.uuid4().hex[:12]
        work_dir = self.cfg.projects_dir / pid
        work_dir.mkdir(parents=True, exist_ok=True)

        clips = [
            TimelineClip(
                id="clip-video-main",
                track="video",
                label=src.name,
                start_sec=0.0,
                end_sec=meta.duration_sec,
                source_path=str(src),
            ),
        ]
        if meta.has_audio:
            clips.append(
                TimelineClip(
                    id="clip-orig-audio",
                    track="original_audio",
                    label="Original Audio",
                    start_sec=0.0,
                    end_sec=meta.duration_sec,
                    source_path=str(src),
                    volume=1.0,
                )
            )

        project = ProjectData(
            id=pid,
            name=src.stem,
            video_path=str(src),
            source_language=self.cfg.default_source_lang,
            target_language=self.cfg.default_target_lang,
            duration_sec=meta.duration_sec,
            width=meta.width,
            height=meta.height,
            clips=clips,
        )
        self.db.save_project(project)
        return project

    def sync_timeline_from_rows(self, project: ProjectData) -> ProjectData:
        """Keep subtitle and AI voice timeline clips synchronized with transcript rows."""
        preserved = [
            c for c in project.clips if c.track not in {"subtitle", "ai_voice"}
        ]
        for row in project.rows:
            sub_label = (row.translated_text or row.original_text or f"Line {row.id}").strip()
            preserved.append(
                TimelineClip(
                    id=f"sub-{row.id}",
                    track="subtitle",
                    label=sub_label[:48],
                    start_sec=row.start_sec,
                    end_sec=max(row.start_sec + 0.2, row.end_sec),
                    row_id=row.id,
                )
            )
            if row.audio_path and Path(row.audio_path).exists():
                preserved.append(
                    TimelineClip(
                        id=f"aiv-{row.id}",
                        track="ai_voice",
                        label=f"{row.speaker} #{row.id}",
                        start_sec=row.start_sec,
                        end_sec=max(row.start_sec + 0.2, row.end_sec),
                        source_path=row.audio_path,
                        row_id=row.id,
                    )
                )

        project.clips = preserved
        self.save_project(project)
        return project

    def save_project(self, project: ProjectData) -> None:
        self.db.save_project(project)
        work_dir = self.cfg.projects_dir / project.id
        work_dir.mkdir(parents=True, exist_ok=True)
        snapshot = work_dir / "project_autosave.json"
        payload = {
            "id": project.id,
            "name": project.name,
            "video_path": project.video_path,
            "source_language": project.source_language,
            "target_language": project.target_language,
            "duration_sec": project.duration_sec,
            "rows": [r.to_dict() for r in project.rows],
            "clips": [vars(c) for c in project.clips],
        }
        snapshot.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")

    def export_project_bundle(self, project: ProjectData, dest_zip_base: Path | str) -> Path:
        work_dir = self.cfg.projects_dir / project.id
        self.save_project(project)
        archive_path = shutil.make_archive(str(dest_zip_base), "zip", root_dir=str(work_dir))
        return Path(archive_path)

    def get_work_dir(self, project: ProjectData) -> Path:
        work_dir = self.cfg.projects_dir / project.id
        work_dir.mkdir(parents=True, exist_ok=True)
        return work_dir

    def next_row_id(self, rows: list[TranscriptRow]) -> int:
        return max((r.id for r in rows), default=0) + 1
