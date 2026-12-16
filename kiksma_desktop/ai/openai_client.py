from __future__ import annotations

import json
import logging
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from config import AppConfig

logger = logging.getLogger(__name__)


class OpenAICompatibleClient:
    """OpenAI-compatible REST & SDK client with graceful offline degradation."""

    def __init__(self, cfg: AppConfig) -> None:
        self.cfg = cfg

    @property
    def is_configured(self) -> bool:
        return bool(self.cfg.openai_api_key.strip())

    def chat_json(self, system_prompt: str, user_prompt: str, temperature: float = 0.2) -> dict[str, Any]:
        if not self.is_configured:
            raise RuntimeError("OpenAI-compatible API key is not configured.")

        base = self.cfg.openai_base_url.rstrip("/")
        url = f"{base}/chat/completions"
        payload = {
            "model": self.cfg.openai_text_model,
            "temperature": temperature,
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
        }
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {self.cfg.openai_api_key.strip()}",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"AI API error {exc.code}: {detail}") from exc

        content = data["choices"][0]["message"]["content"]
        return json.loads(content)

    def transcribe_audio_api(self, audio_path: Path, language: str = "auto") -> dict[str, Any]:
        if not self.is_configured:
            raise RuntimeError("OpenAI-compatible API key is not configured.")

        try:
            from openai import OpenAI  # type: ignore

            client = OpenAI(
                api_key=self.cfg.openai_api_key.strip(),
                base_url=self.cfg.openai_base_url.rstrip("/"),
            )
            with audio_path.open("rb") as fh:
                kwargs: dict[str, Any] = {
                    "model": self.cfg.openai_transcribe_model,
                    "file": fh,
                    "response_format": "verbose_json",
                }
                if language and language != "auto":
                    kwargs["language"] = language
                res = client.audio.transcriptions.create(**kwargs)
            return res.model_dump() if hasattr(res, "model_dump") else dict(res)
        except ImportError as exc:
            raise RuntimeError("Install the 'openai' package to use remote Whisper API transcription.") from exc

    def synthesize_tts_api(self, text: str, voice: str, output_mp3: Path) -> Path:
        if not self.is_configured:
            raise RuntimeError("OpenAI-compatible API key is not configured.")
        try:
            from openai import OpenAI  # type: ignore

            client = OpenAI(
                api_key=self.cfg.openai_api_key.strip(),
                base_url=self.cfg.openai_base_url.rstrip("/"),
            )
            response = client.audio.speech.create(
                model=self.cfg.openai_tts_model,
                voice=voice or "alloy",
                input=text,
            )
            output_mp3.parent.mkdir(parents=True, exist_ok=True)
            response.stream_to_file(str(output_mp3))
            return output_mp3
        except ImportError as exc:
            raise RuntimeError("Install the 'openai' package to use OpenAI-compatible TTS.") from exc
