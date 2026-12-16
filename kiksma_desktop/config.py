from __future__ import annotations

import json
import logging
import os
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any


APP_NAME = "KIKSMA AI VIDEO STUDIO"
APP_VERSION = "1.0.0"
DEFAULT_WINDOW_WIDTH = 1280
DEFAULT_WINDOW_HEIGHT = 920


def get_app_root() -> Path:
    return Path(__file__).resolve().parent


def get_workspace_dir() -> Path:
    base = Path(os.environ.get("KIKSMA_DATA_DIR", str(Path.home() / ".kiksma_ai_studio")))
    base.mkdir(parents=True, exist_ok=True)
    return base


@dataclass
class AppConfig:
    openai_api_key: str = ""
    openai_base_url: str = "https://api.openai.com/v1"
    openai_text_model: str = "gpt-4o-mini"
    openai_transcribe_model: str = "whisper-1"
    openai_tts_model: str = "tts-1"
    ffmpeg_path: str = "ffmpeg"
    ffprobe_path: str = "ffprobe"
    whisper_offline_model: str = "small"
    default_source_lang: str = "auto"
    default_target_lang: str = "km"
    default_tts_provider: str = "edge_tts"
    default_voice: str = "km-KH-SreymomNeural"
    speaking_speed: float = 1.0
    pitch_semitones: float = 0.0
    tts_volume: float = 1.0
    auto_save_interval_sec: int = 15
    data_dir: str = field(default_factory=lambda: str(get_workspace_dir()))

    @property
    def db_path(self) -> Path:
        path = Path(self.data_dir) / "kiksma_studio.db"
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def projects_dir(self) -> Path:
        path = Path(self.data_dir) / "projects"
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def voices_dir(self) -> Path:
        path = Path(self.data_dir) / "voices"
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def logs_dir(self) -> Path:
        path = Path(self.data_dir) / "logs"
        path.mkdir(parents=True, exist_ok=True)
        return path


def load_config(config_path: Path | None = None) -> AppConfig:
    cfg = AppConfig()
    target = config_path or (get_workspace_dir() / "config.json")

    if target.exists():
        try:
            raw: dict[str, Any] = json.loads(target.read_text(encoding="utf-8"))
            for key, value in raw.items():
                if hasattr(cfg, key):
                    setattr(cfg, key, value)
        except Exception:
            logging.getLogger(__name__).warning("Failed to read %s; using defaults.", target)

    env_map = {
        "OPENAI_API_KEY": "openai_api_key",
        "OPENAI_BASE_URL": "openai_base_url",
        "OPENAI_TEXT_MODEL": "openai_text_model",
        "OPENAI_TRANSCRIBE_MODEL": "openai_transcribe_model",
        "OPENAI_TTS_MODEL": "openai_tts_model",
        "FFMPEG_PATH": "ffmpeg_path",
        "FFPROBE_PATH": "ffprobe_path",
        "WHISPER_OFFLINE_MODEL": "whisper_offline_model",
    }
    for env_key, attr in env_map.items():
        val = os.environ.get(env_key)
        if val:
            setattr(cfg, attr, val.strip())

    return cfg


def save_config(cfg: AppConfig, config_path: Path | None = None) -> Path:
    target = config_path or (Path(cfg.data_dir) / "config.json")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(asdict(cfg), indent=2, ensure_ascii=False), encoding="utf-8")
    return target


def setup_logging(cfg: AppConfig) -> logging.Logger:
    log_file = cfg.logs_dir / "kiksma_studio.log"
    level_name = os.environ.get("KIKSMA_LOG_LEVEL", "INFO").upper()
    level = getattr(logging, level_name, logging.INFO)

    logging.basicConfig(
        level=level,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        handlers=[
            logging.StreamHandler(),
            logging.FileHandler(log_file, encoding="utf-8"),
        ],
        force=True,
    )
    return logging.getLogger("kiksma")
