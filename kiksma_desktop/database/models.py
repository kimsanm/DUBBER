from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any


@dataclass
class TranscriptRow:
    id: int
    start_sec: float
    end_sec: float
    original_text: str = ""
    translated_text: str = ""
    speaker: str = "Speaker 1"
    voice: str = "km-KH-SreymomNeural"
    status: str = "Draft"
    audio_path: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "TranscriptRow":
        return cls(
            id=int(data.get("id", 0)),
            start_sec=float(data.get("start_sec", 0.0)),
            end_sec=float(data.get("end_sec", 0.0)),
            original_text=str(data.get("original_text", "")),
            translated_text=str(data.get("translated_text", "")),
            speaker=str(data.get("speaker", "Speaker 1")),
            voice=str(data.get("voice", "km-KH-SreymomNeural")),
            status=str(data.get("status", "Draft")),
            audio_path=str(data.get("audio_path", "")),
        )


@dataclass
class VoiceProfile:
    id: str
    name: str
    sample_path: str
    language: str = "km"
    gender: str = "female"
    similarity: float = 0.85
    pitch_shift: float = 0.0
    consent_confirmed: bool = False
    consent_timestamp: str = ""
    notes: str = ""


@dataclass
class TimelineClip:
    id: str
    track: str  # video | original_audio | ai_voice | bgm | sfx | subtitle
    label: str
    start_sec: float
    end_sec: float
    source_path: str = ""
    volume: float = 1.0
    row_id: int | None = None


@dataclass
class ProjectData:
    id: str
    name: str
    video_path: str
    source_language: str = "auto"
    target_language: str = "km"
    duration_sec: float = 0.0
    width: int = 1080
    height: int = 1920
    extracted_audio_path: str = ""
    dubbed_audio_path: str = ""
    bgm_path: str = ""
    sfx_path: str = ""
    rows: list[TranscriptRow] = field(default_factory=list)
    clips: list[TimelineClip] = field(default_factory=list)
    created_at: str = ""
    updated_at: str = ""


@dataclass
class GlossaryEntry:
    source_term: str
    target_term: str
    case_sensitive: bool = False
    whole_word: bool = False
    notes: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "GlossaryEntry":
        return cls(
            source_term=str(data.get("source_term", "")).strip(),
            target_term=str(data.get("target_term", "")).strip(),
            case_sensitive=bool(data.get("case_sensitive", False)),
            whole_word=bool(data.get("whole_word", False)),
            notes=str(data.get("notes", "")).strip(),
        )


@dataclass
class Glossary:
    id: str
    name: str
    source_language: str = "auto"
    target_language: str = "km"
    entries: list[GlossaryEntry] = field(default_factory=list)
    description: str = ""
    created_at: str = ""
    updated_at: str = ""

