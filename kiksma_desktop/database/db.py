from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable

from database.models import (
    Glossary,
    GlossaryEntry,
    ProjectData,
    TimelineClip,
    TranscriptRow,
    VoiceProfile,
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


class DatabaseManager:
    """Thread-safe SQLite manager for KIKSMA AI VIDEO STUDIO."""

    def __init__(self, db_path: Path | str) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=15.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        return conn

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS projects (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    video_path TEXT NOT NULL,
                    source_language TEXT NOT NULL DEFAULT 'auto',
                    target_language TEXT NOT NULL DEFAULT 'km',
                    duration_sec REAL NOT NULL DEFAULT 0.0,
                    width INTEGER NOT NULL DEFAULT 1080,
                    height INTEGER NOT NULL DEFAULT 1920,
                    extracted_audio_path TEXT NOT NULL DEFAULT '',
                    dubbed_audio_path TEXT NOT NULL DEFAULT '',
                    bgm_path TEXT NOT NULL DEFAULT '',
                    sfx_path TEXT NOT NULL DEFAULT '',
                    clips_json TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS transcript_rows (
                    project_id TEXT NOT NULL,
                    row_id INTEGER NOT NULL,
                    start_sec REAL NOT NULL,
                    end_sec REAL NOT NULL,
                    original_text TEXT NOT NULL DEFAULT '',
                    translated_text TEXT NOT NULL DEFAULT '',
                    speaker TEXT NOT NULL DEFAULT 'Speaker 1',
                    voice TEXT NOT NULL DEFAULT 'km-KH-SreymomNeural',
                    status TEXT NOT NULL DEFAULT 'Draft',
                    audio_path TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (project_id, row_id),
                    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS voice_profiles (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    sample_path TEXT NOT NULL,
                    language TEXT NOT NULL DEFAULT 'km',
                    gender TEXT NOT NULL DEFAULT 'female',
                    similarity REAL NOT NULL DEFAULT 0.85,
                    pitch_shift REAL NOT NULL DEFAULT 0.0,
                    consent_confirmed INTEGER NOT NULL DEFAULT 0,
                    consent_timestamp TEXT NOT NULL DEFAULT '',
                    notes TEXT NOT NULL DEFAULT ''
                );

                CREATE TABLE IF NOT EXISTS app_settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS glossaries (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    source_language TEXT NOT NULL DEFAULT 'auto',
                    target_language TEXT NOT NULL DEFAULT 'km',
                    description TEXT NOT NULL DEFAULT '',
                    entries_json TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                """
            )

    def save_project(self, project: ProjectData) -> None:
        now = _utc_now()
        if not project.created_at:
            project.created_at = now
        project.updated_at = now
        clips_json = json.dumps([vars(c) for c in project.clips], ensure_ascii=False)

        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO projects (
                    id, name, video_path, source_language, target_language,
                    duration_sec, width, height, extracted_audio_path,
                    dubbed_audio_path, bgm_path, sfx_path, clips_json,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    video_path = excluded.video_path,
                    source_language = excluded.source_language,
                    target_language = excluded.target_language,
                    duration_sec = excluded.duration_sec,
                    width = excluded.width,
                    height = excluded.height,
                    extracted_audio_path = excluded.extracted_audio_path,
                    dubbed_audio_path = excluded.dubbed_audio_path,
                    bgm_path = excluded.bgm_path,
                    sfx_path = excluded.sfx_path,
                    clips_json = excluded.clips_json,
                    updated_at = excluded.updated_at
                """,
                (
                    project.id,
                    project.name,
                    project.video_path,
                    project.source_language,
                    project.target_language,
                    project.duration_sec,
                    project.width,
                    project.height,
                    project.extracted_audio_path,
                    project.dubbed_audio_path,
                    project.bgm_path,
                    project.sfx_path,
                    clips_json,
                    project.created_at,
                    project.updated_at,
                ),
            )
            self._replace_rows_in_tx(conn, project.id, project.rows)

    def _replace_rows_in_tx(
        self,
        conn: sqlite3.Connection,
        project_id: str,
        rows: Iterable[TranscriptRow],
    ) -> None:
        conn.execute("DELETE FROM transcript_rows WHERE project_id = ?", (project_id,))
        conn.executemany(
            """
            INSERT INTO transcript_rows (
                project_id, row_id, start_sec, end_sec, original_text,
                translated_text, speaker, voice, status, audio_path
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    project_id,
                    r.id,
                    r.start_sec,
                    r.end_sec,
                    r.original_text,
                    r.translated_text,
                    r.speaker,
                    r.voice,
                    r.status,
                    r.audio_path,
                )
                for r in rows
            ],
        )

    def load_project(self, project_id: str) -> ProjectData | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM projects WHERE id = ?", (project_id,)
            ).fetchone()
            if not row:
                return None

            t_rows = conn.execute(
                "SELECT * FROM transcript_rows WHERE project_id = ? ORDER BY start_sec ASC, row_id ASC",
                (project_id,),
            ).fetchall()

        clips_raw = json.loads(row["clips_json"] or "[]")
        clips = [TimelineClip(**item) for item in clips_raw]
        rows = [
            TranscriptRow(
                id=int(r["row_id"]),
                start_sec=float(r["start_sec"]),
                end_sec=float(r["end_sec"]),
                original_text=r["original_text"],
                translated_text=r["translated_text"],
                speaker=r["speaker"],
                voice=r["voice"],
                status=r["status"],
                audio_path=r["audio_path"],
            )
            for r in t_rows
        ]
        return ProjectData(
            id=row["id"],
            name=row["name"],
            video_path=row["video_path"],
            source_language=row["source_language"],
            target_language=row["target_language"],
            duration_sec=float(row["duration_sec"]),
            width=int(row["width"]),
            height=int(row["height"]),
            extracted_audio_path=row["extracted_audio_path"],
            dubbed_audio_path=row["dubbed_audio_path"],
            bgm_path=row["bgm_path"],
            sfx_path=row["sfx_path"],
            rows=rows,
            clips=clips,
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    def list_projects(self) -> list[ProjectData]:
        with self._connect() as conn:
            ids = [
                r["id"]
                for r in conn.execute(
                    "SELECT id FROM projects ORDER BY updated_at DESC"
                ).fetchall()
            ]
        return [p for pid in ids if (p := self.load_project(pid)) is not None]

    def delete_project(self, project_id: str) -> None:
        with self._connect() as conn:
            conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))

    def save_voice_profile(self, profile: VoiceProfile) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO voice_profiles (
                    id, name, sample_path, language, gender, similarity,
                    pitch_shift, consent_confirmed, consent_timestamp, notes
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    sample_path = excluded.sample_path,
                    language = excluded.language,
                    gender = excluded.gender,
                    similarity = excluded.similarity,
                    pitch_shift = excluded.pitch_shift,
                    consent_confirmed = excluded.consent_confirmed,
                    consent_timestamp = excluded.consent_timestamp,
                    notes = excluded.notes
                """,
                (
                    profile.id,
                    profile.name,
                    profile.sample_path,
                    profile.language,
                    profile.gender,
                    profile.similarity,
                    profile.pitch_shift,
                    1 if profile.consent_confirmed else 0,
                    profile.consent_timestamp,
                    profile.notes,
                ),
            )

    def list_voice_profiles(self) -> list[VoiceProfile]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM voice_profiles ORDER BY name ASC"
            ).fetchall()
        return [
            VoiceProfile(
                id=r["id"],
                name=r["name"],
                sample_path=r["sample_path"],
                language=r["language"],
                gender=r["gender"],
                similarity=float(r["similarity"]),
                pitch_shift=float(r["pitch_shift"]),
                consent_confirmed=bool(r["consent_confirmed"]),
                consent_timestamp=r["consent_timestamp"],
                notes=r["notes"],
            )
            for r in rows
        ]

    def delete_voice_profile(self, profile_id: str) -> None:
        with self._connect() as conn:
            conn.execute("DELETE FROM voice_profiles WHERE id = ?", (profile_id,))

    def set_setting(self, key: str, value: str) -> None:
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO app_settings(key, value) VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, value),
            )

    def get_setting(self, key: str, default: str = "") -> str:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT value FROM app_settings WHERE key = ?", (key,)
            ).fetchone()
        return row["value"] if row else default

    def save_glossary(self, glossary: Glossary) -> None:
        now = _utc_now()
        if not glossary.created_at:
            glossary.created_at = now
        glossary.updated_at = now
        entries_json = json.dumps(
            [e.to_dict() for e in glossary.entries], ensure_ascii=False
        )
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO glossaries (
                    id, name, source_language, target_language,
                    description, entries_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    source_language = excluded.source_language,
                    target_language = excluded.target_language,
                    description = excluded.description,
                    entries_json = excluded.entries_json,
                    updated_at = excluded.updated_at
                """,
                (
                    glossary.id,
                    glossary.name,
                    glossary.source_language,
                    glossary.target_language,
                    glossary.description,
                    entries_json,
                    glossary.created_at,
                    glossary.updated_at,
                ),
            )

    def load_glossary(self, glossary_id: str) -> Glossary | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM glossaries WHERE id = ?", (glossary_id,)
            ).fetchone()
        if not row:
            return None
        raw_entries = json.loads(row["entries_json"] or "[]")
        entries = [GlossaryEntry.from_dict(item) for item in raw_entries]
        return Glossary(
            id=row["id"],
            name=row["name"],
            source_language=row["source_language"],
            target_language=row["target_language"],
            description=row["description"],
            entries=entries,
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    def list_glossaries(self) -> list[Glossary]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM glossaries ORDER BY updated_at DESC, name ASC"
            ).fetchall()
        result: list[Glossary] = []
        for row in rows:
            raw_entries = json.loads(row["entries_json"] or "[]")
            entries = [GlossaryEntry.from_dict(item) for item in raw_entries]
            result.append(
                Glossary(
                    id=row["id"],
                    name=row["name"],
                    source_language=row["source_language"],
                    target_language=row["target_language"],
                    description=row["description"],
                    entries=entries,
                    created_at=row["created_at"],
                    updated_at=row["updated_at"],
                )
            )
        return result

    def delete_glossary(self, glossary_id: str) -> None:
        with self._connect() as conn:
            conn.execute("DELETE FROM glossaries WHERE id = ?", (glossary_id,))
