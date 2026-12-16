from __future__ import annotations

import csv
import json
import re
import uuid
from pathlib import Path
from typing import Iterable

from database.db import DatabaseManager
from database.models import Glossary, GlossaryEntry


def merge_glossary_entries(
    glossaries: Iterable[Glossary | GlossaryEntry | list[GlossaryEntry]],
) -> list[GlossaryEntry]:
    """Flatten and deduplicate entries from one or more glossaries (later entries override earlier ones)."""
    merged: dict[tuple[str, bool], GlossaryEntry] = {}
    for item in glossaries:
        if isinstance(item, Glossary):
            entries = item.entries
        elif isinstance(item, GlossaryEntry):
            entries = [item]
        else:
            entries = list(item)
        for entry in entries:
            src = entry.source_term.strip()
            tgt = entry.target_term.strip()
            if not src or not tgt:
                continue
            key = (src if entry.case_sensitive else src.lower(), entry.case_sensitive)
            merged[key] = GlossaryEntry(
                source_term=src,
                target_term=tgt,
                case_sensitive=entry.case_sensitive,
                whole_word=entry.whole_word,
                notes=entry.notes.strip(),
            )
    # Sort longest source terms first so multi-word phrases replace before shorter sub-terms
    return sorted(merged.values(), key=lambda e: len(e.source_term), reverse=True)


def apply_glossary_replacements(
    text: str,
    entries: Iterable[GlossaryEntry],
) -> tuple[str, int]:
    """Deterministically apply glossary terms to text, returning (updated_text, replacements_count)."""
    if not text:
        return text, 0

    ordered = sorted(
        (e for e in entries if e.source_term.strip() and e.target_term.strip()),
        key=lambda e: len(e.source_term),
        reverse=True,
    )
    if not ordered:
        return text, 0

    updated = text
    total_hits = 0
    for entry in ordered:
        escaped = re.escape(entry.source_term)
        pattern = rf"(?<!\w){escaped}(?!\w)" if entry.whole_word else escaped
        flags = 0 if entry.case_sensitive else re.IGNORECASE
        updated, count = re.subn(pattern, lambda _m, repl=entry.target_term: repl, updated, flags=flags)
        total_hits += count

    return updated, total_hits


def format_glossary_prompt_block(entries: Iterable[GlossaryEntry]) -> str:
    """Format custom glossary entries into an explicit instruction block for AI prompts."""
    valid = [e for e in entries if e.source_term.strip() and e.target_term.strip()]
    if not valid:
        return ""
    lines = [
        "Mandatory Custom Glossary (you MUST use these exact target terms whenever the source term appears):"
    ]
    for e in valid:
        flags: list[str] = []
        if e.case_sensitive:
            flags.append("case-sensitive")
        if e.whole_word:
            flags.append("whole-word")
        meta = f" [{', '.join(flags)}]" if flags else ""
        note = f" — {e.notes}" if e.notes else ""
        lines.append(f'- "{e.source_term}" => "{e.target_term}"{meta}{note}')
    return "\n".join(lines)


class GlossaryManager:
    """SQLite-backed custom glossary manager with CSV and JSON import/export."""

    def __init__(self, db: DatabaseManager) -> None:
        self.db = db

    def list_glossaries(self) -> list[Glossary]:
        return self.db.list_glossaries()

    def load_glossary(self, glossary_id: str) -> Glossary | None:
        return self.db.load_glossary(glossary_id)

    def create_or_update_glossary(
        self,
        name: str,
        entries: list[GlossaryEntry],
        source_language: str = "auto",
        target_language: str = "km",
        description: str = "",
        glossary_id: str | None = None,
    ) -> Glossary:
        clean_name = name.strip()
        if not clean_name:
            raise ValueError("Glossary name cannot be empty.")

        clean_entries = merge_glossary_entries(entries)
        gid = glossary_id or f"gloss_{uuid.uuid4().hex[:10]}"
        existing = self.db.load_glossary(gid)
        glossary = Glossary(
            id=gid,
            name=clean_name,
            source_language=source_language or "auto",
            target_language=target_language or "km",
            description=description.strip(),
            entries=clean_entries,
            created_at=existing.created_at if existing else "",
        )
        self.db.save_glossary(glossary)
        return glossary

    def delete_glossary(self, glossary_id: str) -> None:
        self.db.delete_glossary(glossary_id)

    def import_csv(
        self,
        csv_path: Path | str,
        name: str | None = None,
        source_language: str = "auto",
        target_language: str = "km",
    ) -> Glossary:
        src = Path(csv_path)
        if not src.exists():
            raise FileNotFoundError(f"Glossary CSV not found: {src}")

        entries: list[GlossaryEntry] = []
        with src.open("r", encoding="utf-8-sig", newline="") as fh:
            reader = csv.reader(fh)
            rows = list(reader)

        if not rows:
            raise ValueError("CSV glossary file is empty.")

        first = [c.strip().lower() for c in rows[0]]
        has_header = len(first) >= 2 and first[0] in {"source", "source_term", "term", "from"}
        data_rows = rows[1:] if has_header else rows

        for row in data_rows:
            if len(row) < 2:
                continue
            source_term = row[0].strip()
            target_term = row[1].strip()
            if not source_term or not target_term:
                continue
            case_sensitive = (
                row[2].strip().lower() in {"1", "true", "yes"} if len(row) > 2 else False
            )
            whole_word = (
                row[3].strip().lower() in {"1", "true", "yes"} if len(row) > 3 else False
            )
            notes = row[4].strip() if len(row) > 4 else ""
            entries.append(
                GlossaryEntry(
                    source_term=source_term,
                    target_term=target_term,
                    case_sensitive=case_sensitive,
                    whole_word=whole_word,
                    notes=notes,
                )
            )

        return self.create_or_update_glossary(
            name=name or src.stem,
            entries=entries,
            source_language=source_language,
            target_language=target_language,
            description=f"Imported from {src.name}",
        )

    def export_csv(self, glossary: Glossary, output_path: Path | str) -> Path:
        dest = Path(output_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open("w", encoding="utf-8-sig", newline="") as fh:
            writer = csv.writer(fh)
            writer.writerow(["source_term", "target_term", "case_sensitive", "whole_word", "notes"])
            for entry in glossary.entries:
                writer.writerow(
                    [
                        entry.source_term,
                        entry.target_term,
                        "true" if entry.case_sensitive else "false",
                        "true" if entry.whole_word else "false",
                        entry.notes,
                    ]
                )
        return dest

    def import_json(self, json_path: Path | str) -> Glossary:
        src = Path(json_path)
        if not src.exists():
            raise FileNotFoundError(f"Glossary JSON not found: {src}")
        raw = json.loads(src.read_text(encoding="utf-8-sig"))
        if isinstance(raw, list):
            entries = [GlossaryEntry.from_dict(item) for item in raw if isinstance(item, dict)]
            return self.create_or_update_glossary(name=src.stem, entries=entries)
        if isinstance(raw, dict):
            raw_entries = raw.get("entries", [])
            entries = [
                GlossaryEntry.from_dict(item)
                for item in raw_entries
                if isinstance(item, dict)
            ]
            return self.create_or_update_glossary(
                name=str(raw.get("name") or src.stem),
                entries=entries,
                source_language=str(raw.get("source_language") or "auto"),
                target_language=str(raw.get("target_language") or "km"),
                description=str(raw.get("description") or ""),
            )
        raise ValueError("Unsupported JSON glossary format.")

    def export_json(self, glossary: Glossary, output_path: Path | str) -> Path:
        dest = Path(output_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "id": glossary.id,
            "name": glossary.name,
            "source_language": glossary.source_language,
            "target_language": glossary.target_language,
            "description": glossary.description,
            "entries": [e.to_dict() for e in glossary.entries],
        }
        dest.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
        return dest
