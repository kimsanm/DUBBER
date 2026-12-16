from __future__ import annotations

import json
import logging
from typing import Callable, Iterable

from ai.openai_client import OpenAICompatibleClient
from database.models import Glossary, GlossaryEntry, TranscriptRow
from translation.glossary import (
    apply_glossary_replacements,
    format_glossary_prompt_block,
    merge_glossary_entries,
)

logger = logging.getLogger(__name__)

LANGUAGE_NAMES = {
    "km": "Khmer (ភាសាខ្មែរ)",
    "en": "English",
    "th": "Thai (ไทย)",
    "vi": "Vietnamese",
    "zh": "Chinese",
    "ja": "Japanese",
    "ko": "Korean",
    "fr": "French",
}

GlossaryInput = Glossary | GlossaryEntry | Iterable[Glossary | GlossaryEntry] | None


def _normalize_glossary_entries(glossary: GlossaryInput) -> list[GlossaryEntry]:
    if glossary is None:
        return []
    if isinstance(glossary, (Glossary, GlossaryEntry)):
        return merge_glossary_entries([glossary])
    return merge_glossary_entries(glossary)


class TranslationService:
    """Translates selected or all transcript rows while preserving timestamps and custom glossaries."""

    def __init__(self, ai_client: OpenAICompatibleClient) -> None:
        self.ai_client = ai_client

    def translate_rows(
        self,
        rows: list[TranscriptRow],
        target_language: str = "km",
        source_language: str = "auto",
        progress_cb: Callable[[int, str], None] | None = None,
        glossary: GlossaryInput = None,
        enforce_glossary_postprocess: bool = True,
    ) -> tuple[list[TranscriptRow], str]:
        if not rows:
            return [], source_language

        glossary_entries = _normalize_glossary_entries(glossary)
        lang_label = LANGUAGE_NAMES.get(target_language, target_language)

        if not self.ai_client.is_configured:
            # Graceful offline preservation + deterministic custom glossary application
            updated: list[TranscriptRow] = []
            for idx, row in enumerate(rows, start=1):
                if progress_cb:
                    progress_cb(
                        int(idx * 100 / len(rows)),
                        f"Preparing row {row.id} for manual translation...",
                    )
                base_text = row.translated_text.strip() or row.original_text
                translated, hits = apply_glossary_replacements(base_text, glossary_entries)
                status = (
                    "Glossary Applied (Offline)"
                    if hits > 0
                    else "Ready to Edit (Offline)"
                )
                updated.append(
                    TranscriptRow(
                        id=row.id,
                        start_sec=row.start_sec,
                        end_sec=row.end_sec,
                        original_text=row.original_text,
                        translated_text=translated,
                        speaker=row.speaker,
                        voice=row.voice,
                        status=status,
                        audio_path=row.audio_path,
                    )
                )
            return updated, (source_language if source_language != "auto" else "en")

        batch_size = 20
        detected_src = source_language
        translated_map: dict[int, str] = {}
        total = len(rows)
        glossary_block = format_glossary_prompt_block(glossary_entries)

        for start in range(0, total, batch_size):
            chunk = rows[start : start + batch_size]
            if progress_cb:
                pct = int((start / total) * 90) + 5
                progress_cb(
                    pct,
                    f"Translating rows {start + 1}-{min(total, start + batch_size)} to {lang_label}...",
                )

            payload = [
                {"id": r.id, "speaker": r.speaker, "text": r.original_text}
                for r in chunk
            ]
            system_prompt = (
                "You are a professional subtitle translator. Translate each item accurately into "
                f"{lang_label}. Keep Khmer natural and conversational. Preserve IDs. "
                'Return strict JSON: {"detected_source_language": "en", "items": [{"id": 1, "translated": "..."}]}.'
            )
            if glossary_block:
                system_prompt = f"{system_prompt}\n\n{glossary_block}"

            user_prompt = (
                f"Source language hint: {source_language}\n"
                f"Segments:\n{json.dumps(payload, ensure_ascii=False)}"
            )
            res = self.ai_client.chat_json(system_prompt, user_prompt, temperature=0.2)
            if res.get("detected_source_language"):
                detected_src = str(res["detected_source_language"])
            for item in res.get("items", []):
                translated_map[int(item["id"])] = str(item.get("translated", "")).strip()

        out_rows: list[TranscriptRow] = []
        for row in rows:
            t_text = translated_map.get(row.id, row.translated_text or row.original_text)
            if enforce_glossary_postprocess and glossary_entries:
                t_text, _ = apply_glossary_replacements(t_text, glossary_entries)
            out_rows.append(
                TranscriptRow(
                    id=row.id,
                    start_sec=row.start_sec,
                    end_sec=row.end_sec,
                    original_text=row.original_text,
                    translated_text=t_text,
                    speaker=row.speaker,
                    voice=row.voice,
                    status="Translated",
                    audio_path=row.audio_path,
                )
            )

        if progress_cb:
            progress_cb(100, f"Translated {len(out_rows)} row(s) to {lang_label}.")
        return out_rows, detected_src
