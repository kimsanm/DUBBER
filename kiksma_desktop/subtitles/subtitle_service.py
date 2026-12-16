from __future__ import annotations

import re
from pathlib import Path
from typing import Iterable

from database.models import TranscriptRow


def format_srt_time(seconds: float) -> str:
    ms_total = max(0, int(round(seconds * 1000)))
    hours, rem = divmod(ms_total, 3_600_000)
    minutes, rem = divmod(rem, 60_000)
    secs, ms = divmod(rem, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{ms:03d}"


def format_vtt_time(seconds: float) -> str:
    return format_srt_time(seconds).replace(",", ".")


def parse_timecode(raw: str) -> float:
    cleaned = raw.strip().replace(",", ".")
    parts = cleaned.split(":")
    if len(parts) == 3:
        h, m, s = float(parts[0]), float(parts[1]), float(parts[2])
        return h * 3600.0 + m * 60.0 + s
    if len(parts) == 2:
        m, s = float(parts[0]), float(parts[1])
        return m * 60.0 + s
    return max(0.0, float(cleaned))


def generate_srt(rows: Iterable[TranscriptRow], use_translated: bool = True) -> str:
    blocks: list[str] = []
    for idx, row in enumerate(rows, start=1):
        text = (row.translated_text if use_translated else row.original_text).strip()
        if not text:
            text = (row.original_text or row.translated_text or "...").strip()
        blocks.append(
            f"{idx}\n{format_srt_time(row.start_sec)} --> {format_srt_time(row.end_sec)}\n{text}"
        )
    return "\n\n".join(blocks) + ("\n" if blocks else "")


def generate_vtt(rows: Iterable[TranscriptRow], use_translated: bool = True) -> str:
    blocks = ["WEBVTT"]
    for idx, row in enumerate(rows, start=1):
        text = (row.translated_text if use_translated else row.original_text).strip()
        if not text:
            text = (row.original_text or row.translated_text or "...").strip()
        blocks.append(
            f"{idx}\n{format_vtt_time(row.start_sec)} --> {format_vtt_time(row.end_sec)}\n{text}"
        )
    return "\n\n".join(blocks) + "\n"


def generate_txt(rows: Iterable[TranscriptRow], use_translated: bool = True) -> str:
    lines: list[str] = []
    for row in rows:
        text = (row.translated_text if use_translated else row.original_text).strip()
        if text:
            lines.append(
                f"[{format_vtt_time(row.start_sec)} - {format_vtt_time(row.end_sec)}] {row.speaker}: {text}"
            )
    return "\n".join(lines) + ("\n" if lines else "")


def parse_srt(content: str) -> list[TranscriptRow]:
    normalized = content.replace("\r\n", "\n").strip()
    if not normalized:
        return []
    blocks = re.split(r"\n{2,}", normalized)
    parsed: list[TranscriptRow] = []
    for idx, block in enumerate(blocks, start=1):
        lines = [line.strip() for line in block.split("\n") if line.strip()]
        if len(lines) < 2:
            continue
        time_idx = 1 if "-->" in lines[1] else (0 if "-->" in lines[0] else -1)
        if time_idx == -1:
            continue
        start_raw, end_raw = [p.strip() for p in lines[time_idx].split("-->", maxsplit=1)]
        text = "\n".join(lines[time_idx + 1 :]).strip()
        parsed.append(
            TranscriptRow(
                id=idx,
                start_sec=parse_timecode(start_raw),
                end_sec=parse_timecode(end_raw),
                original_text=text,
                status="Imported",
            )
        )
    return parsed


def parse_vtt(content: str) -> list[TranscriptRow]:
    normalized = content.replace("\r\n", "\n").strip()
    if normalized.startswith("\ufeff"):
        normalized = normalized[1:]
    if normalized.upper().startswith("WEBVTT"):
        parts = normalized.split("\n", maxsplit=1)
        normalized = parts[1].strip() if len(parts) > 1 else ""
    if not normalized:
        return []
    blocks = re.split(r"\n{2,}", normalized)
    parsed: list[TranscriptRow] = []
    next_id = 1
    for block in blocks:
        lines = [line.strip() for line in block.split("\n") if line.strip()]
        if not lines or lines[0].upper().startswith("NOTE"):
            continue
        time_idx = next((i for i, ln in enumerate(lines) if "-->" in ln), -1)
        if time_idx == -1:
            continue
        time_line = lines[time_idx]
        start_raw, rest = [p.strip() for p in time_line.split("-->", maxsplit=1)]
        end_raw = rest.split()[0]
        text = "\n".join(lines[time_idx + 1 :]).strip()
        if not text:
            continue
        parsed.append(
            TranscriptRow(
                id=next_id,
                start_sec=parse_timecode(start_raw),
                end_sec=parse_timecode(end_raw),
                original_text=text,
                status="Imported",
            )
        )
        next_id += 1
    return parsed


def parse_txt(content: str) -> list[TranscriptRow]:
    normalized = content.replace("\r\n", "\n").strip()
    if not normalized:
        return []
    ts_pattern = re.compile(
        r"^\[(?P<start>[0-9:.,]+)\s*-\s*(?P<end>[0-9:.,]+)\]\s*(?:(?P<speaker>[^:]+):\s*)?(?P<text>.+)$"
    )
    parsed: list[TranscriptRow] = []
    cursor = 0.0
    for idx, raw_line in enumerate(normalized.splitlines(), start=1):
        line = raw_line.strip()
        if not line:
            continue
        match = ts_pattern.match(line)
        if match:
            start_s = parse_timecode(match.group("start"))
            end_s = max(start_s + 0.2, parse_timecode(match.group("end")))
            speaker = (match.group("speaker") or "Speaker 1").strip()
            text = match.group("text").strip()
        else:
            start_s = round(cursor, 2)
            end_s = round(cursor + 3.0, 2)
            speaker = "Speaker 1"
            text = line
        cursor = end_s
        parsed.append(
            TranscriptRow(
                id=idx,
                start_sec=start_s,
                end_sec=end_s,
                original_text=text,
                speaker=speaker,
                status="Imported",
            )
        )
    return parsed


def parse_subtitle_file(path: Path | str) -> list[TranscriptRow]:
    src = Path(path)
    if not src.exists():
        raise FileNotFoundError(f"Subtitle file not found: {src}")
    content = src.read_text(encoding="utf-8-sig", errors="replace")
    ext = src.suffix.lower().lstrip(".")
    if ext == "vtt":
        return parse_vtt(content)
    if ext == "txt":
        return parse_txt(content)
    return parse_srt(content)


def export_subtitles_file(
    rows: Iterable[TranscriptRow],
    output_path: Path | str,
    fmt: str = "srt",
    use_translated: bool = True,
) -> Path:
    dest = Path(output_path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    fmt_clean = fmt.lower().lstrip(".")
    if fmt_clean == "srt":
        content = generate_srt(rows, use_translated=use_translated)
    elif fmt_clean == "vtt":
        content = generate_vtt(rows, use_translated=use_translated)
    elif fmt_clean == "txt":
        content = generate_txt(rows, use_translated=use_translated)
    else:
        raise ValueError(f"Unsupported subtitle format: {fmt}")

    dest.write_text(content, encoding="utf-8")
    return dest
