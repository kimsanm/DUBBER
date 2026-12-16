from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterable

from database.db import DatabaseManager
from database.models import Glossary, GlossaryEntry, ProjectData, TranscriptRow
from services.project_service import ProjectService
from subtitles.subtitle_service import export_subtitles_file, parse_subtitle_file
from translation.glossary import apply_glossary_replacements, merge_glossary_entries
from translation.translator import GlossaryInput, LANGUAGE_NAMES, TranslationService

logger = logging.getLogger(__name__)


@dataclass
class BatchItemResult:
    target_type: str  # "file" | "project"
    item_id: str
    label: str
    success: bool
    rows_translated: int = 0
    detected_source_language: str = ""
    output_path: str = ""
    glossary_hits: int = 0
    elapsed_sec: float = 0.0
    error: str = ""


@dataclass
class BatchTranslationReport:
    target_language: str
    total: int
    succeeded: int
    failed: int
    cancelled: bool = False
    results: list[BatchItemResult] = field(default_factory=list)


def _count_glossary_matches(rows: Iterable[TranscriptRow], entries: list[GlossaryEntry]) -> int:
    if not entries:
        return 0
    hits = 0
    for r in rows:
        _, count = apply_glossary_replacements(r.original_text, entries)
        hits += count
    return hits


class BatchTranslationService:
    """Simultaneous batch translation engine for multiple subtitle files and SQLite projects with custom glossaries."""

    def __init__(
        self,
        translator: TranslationService,
        db: DatabaseManager | None = None,
        project_service: ProjectService | None = None,
    ) -> None:
        self.translator = translator
        self.db = db
        self.project_service = project_service
        self._db_lock = threading.Lock()

    def _resolve_entries(self, glossary: GlossaryInput) -> list[GlossaryEntry]:
        if glossary is None:
            return []
        if isinstance(glossary, (Glossary, GlossaryEntry)):
            return merge_glossary_entries([glossary])
        return merge_glossary_entries(glossary)

    def translate_subtitle_files(
        self,
        file_paths: Iterable[Path | str],
        output_dir: Path | str,
        target_language: str = "km",
        source_language: str = "auto",
        output_format: str = "same",
        glossary: GlossaryInput = None,
        max_workers: int = 4,
        enforce_glossary_postprocess: bool = True,
        progress_cb: Callable[[int, str], None] | None = None,
        cancel_event: threading.Event | None = None,
    ) -> BatchTranslationReport:
        sources = [Path(p) for p in file_paths]
        dest_root = Path(output_dir)
        dest_root.mkdir(parents=True, exist_ok=True)
        entries = self._resolve_entries(glossary)
        total = len(sources)

        if total == 0:
            return BatchTranslationReport(target_language=target_language, total=0, succeeded=0, failed=0)

        workers = max(1, min(8, int(max_workers), total))
        results_by_idx: dict[int, BatchItemResult] = {}
        completed_count = 0
        progress_lock = threading.Lock()
        lang_label = LANGUAGE_NAMES.get(target_language, target_language)

        if progress_cb:
            progress_cb(
                2,
                f"Starting batch translation of {total} subtitle file(s) -> {lang_label} ({workers} workers)...",
            )

        def _process_one(idx: int, src: Path) -> BatchItemResult:
            started = time.monotonic()
            if cancel_event and cancel_event.is_set():
                return BatchItemResult(
                    target_type="file",
                    item_id=str(src),
                    label=src.name,
                    success=False,
                    error="Cancelled",
                    elapsed_sec=round(time.monotonic() - started, 3),
                )
            try:
                rows = parse_subtitle_file(src)
                if not rows:
                    raise ValueError(f"No subtitle cues found in {src.name}.")
                glossary_hits = _count_glossary_matches(rows, entries)
                translated_rows, detected_src = self.translator.translate_rows(
                    rows=rows,
                    target_language=target_language,
                    source_language=source_language,
                    glossary=entries,
                    enforce_glossary_postprocess=enforce_glossary_postprocess,
                )
                fmt = (
                    src.suffix.lower().lstrip(".")
                    if output_format == "same"
                    else output_format.lower().lstrip(".")
                )
                if fmt not in {"srt", "vtt", "txt"}:
                    fmt = "srt"
                out_file = dest_root / f"{src.stem}_{target_language}.{fmt}"
                export_subtitles_file(
                    translated_rows,
                    out_file,
                    fmt=fmt,
                    use_translated=True,
                )
                return BatchItemResult(
                    target_type="file",
                    item_id=str(src),
                    label=src.name,
                    success=True,
                    rows_translated=len(translated_rows),
                    detected_source_language=detected_src,
                    output_path=str(out_file),
                    glossary_hits=glossary_hits,
                    elapsed_sec=round(time.monotonic() - started, 3),
                )
            except Exception as exc:
                logger.warning("Batch file translation failed for %s: %s", src, exc)
                return BatchItemResult(
                    target_type="file",
                    item_id=str(src),
                    label=src.name,
                    success=False,
                    error=str(exc),
                    elapsed_sec=round(time.monotonic() - started, 3),
                )

        with ThreadPoolExecutor(max_workers=workers) as executor:
            futures = {
                executor.submit(_process_one, i, path): i
                for i, path in enumerate(sources)
            }
            for fut in as_completed(futures):
                idx = futures[fut]
                item_res = fut.result()
                results_by_idx[idx] = item_res
                with progress_lock:
                    completed_count += 1
                    pct = int(completed_count * 100 / total)
                    if progress_cb:
                        status_txt = "Done" if item_res.success else f"Failed ({item_res.error})"
                        progress_cb(
                            pct,
                            f"[{completed_count}/{total}] {item_res.label}: {status_txt}",
                        )

        ordered = [results_by_idx[i] for i in range(total)]
        succeeded = sum(1 for r in ordered if r.success)
        failed = total - succeeded
        cancelled = bool(cancel_event and cancel_event.is_set())
        return BatchTranslationReport(
            target_language=target_language,
            total=total,
            succeeded=succeeded,
            failed=failed,
            cancelled=cancelled,
            results=ordered,
        )

    def translate_projects(
        self,
        projects_or_ids: Iterable[ProjectData | str],
        target_language: str = "km",
        source_language: str = "auto",
        glossary: GlossaryInput = None,
        max_workers: int = 4,
        skip_already_translated: bool = False,
        enforce_glossary_postprocess: bool = True,
        progress_cb: Callable[[int, str], None] | None = None,
        cancel_event: threading.Event | None = None,
    ) -> BatchTranslationReport:
        resolved_projects: list[ProjectData] = []
        missing_results: list[BatchItemResult] = []

        for item in projects_or_ids:
            if isinstance(item, ProjectData):
                resolved_projects.append(item)
            elif self.db is not None:
                loaded = self.db.load_project(item)
                if loaded is not None:
                    resolved_projects.append(loaded)
                else:
                    missing_results.append(
                        BatchItemResult(
                            target_type="project",
                            item_id=item,
                            label=item,
                            success=False,
                            error="Project not found in SQLite database.",
                        )
                    )
            else:
                missing_results.append(
                    BatchItemResult(
                        target_type="project",
                        item_id=str(item),
                        label=str(item),
                        success=False,
                        error="DatabaseManager is required when passing project IDs.",
                    )
                )

        total = len(resolved_projects) + len(missing_results)
        if not resolved_projects:
            return BatchTranslationReport(
                target_language=target_language,
                total=total,
                succeeded=0,
                failed=len(missing_results),
                results=missing_results,
            )

        entries = self._resolve_entries(glossary)
        workers = max(1, min(8, int(max_workers), len(resolved_projects)))
        results_by_idx: dict[int, BatchItemResult] = {}
        completed_count = len(missing_results)
        progress_lock = threading.Lock()
        lang_label = LANGUAGE_NAMES.get(target_language, target_language)

        if progress_cb:
            progress_cb(
                2,
                f"Starting batch translation of {len(resolved_projects)} project(s) -> {lang_label} ({workers} workers)...",
            )

        def _process_project(idx: int, proj: ProjectData) -> BatchItemResult:
            started = time.monotonic()
            if cancel_event and cancel_event.is_set():
                return BatchItemResult(
                    target_type="project",
                    item_id=proj.id,
                    label=proj.name,
                    success=False,
                    error="Cancelled",
                    elapsed_sec=round(time.monotonic() - started, 3),
                )
            try:
                if not proj.rows:
                    raise ValueError("Project has no transcript rows to translate.")

                if skip_already_translated:
                    to_translate = [
                        r for r in proj.rows if not r.translated_text.strip()
                    ]
                else:
                    to_translate = list(proj.rows)

                if not to_translate:
                    return BatchItemResult(
                        target_type="project",
                        item_id=proj.id,
                        label=proj.name,
                        success=True,
                        rows_translated=0,
                        detected_source_language=proj.source_language,
                        elapsed_sec=round(time.monotonic() - started, 3),
                    )

                glossary_hits = _count_glossary_matches(to_translate, entries)
                src_hint = source_language if source_language != "auto" else proj.source_language
                translated_subset, detected_src = self.translator.translate_rows(
                    rows=to_translate,
                    target_language=target_language,
                    source_language=src_hint,
                    glossary=entries,
                    enforce_glossary_postprocess=enforce_glossary_postprocess,
                )

                by_id = {r.id: r for r in translated_subset}
                proj.rows = [by_id.get(r.id, r) for r in proj.rows]
                proj.source_language = detected_src
                proj.target_language = target_language

                with self._db_lock:
                    if self.project_service is not None:
                        self.project_service.sync_timeline_from_rows(proj)
                    elif self.db is not None:
                        self.db.save_project(proj)

                return BatchItemResult(
                    target_type="project",
                    item_id=proj.id,
                    label=proj.name,
                    success=True,
                    rows_translated=len(translated_subset),
                    detected_source_language=detected_src,
                    glossary_hits=glossary_hits,
                    elapsed_sec=round(time.monotonic() - started, 3),
                )
            except Exception as exc:
                logger.warning("Batch project translation failed for %s: %s", proj.name, exc)
                return BatchItemResult(
                    target_type="project",
                    item_id=proj.id,
                    label=proj.name,
                    success=False,
                    error=str(exc),
                    elapsed_sec=round(time.monotonic() - started, 3),
                )

        with ThreadPoolExecutor(max_workers=workers) as executor:
            futures = {
                executor.submit(_process_project, i, proj): i
                for i, proj in enumerate(resolved_projects)
            }
            for fut in as_completed(futures):
                idx = futures[fut]
                item_res = fut.result()
                results_by_idx[idx] = item_res
                with progress_lock:
                    completed_count += 1
                    pct = int(completed_count * 100 / max(1, total))
                    if progress_cb:
                        status_txt = (
                            f"Translated {item_res.rows_translated} rows"
                            if item_res.success
                            else f"Failed ({item_res.error})"
                        )
                        progress_cb(
                            pct,
                            f"[{completed_count}/{total}] {item_res.label}: {status_txt}",
                        )

        ordered = missing_results + [results_by_idx[i] for i in range(len(resolved_projects))]
        succeeded = sum(1 for r in ordered if r.success)
        failed = total - succeeded
        cancelled = bool(cancel_event and cancel_event.is_set())
        return BatchTranslationReport(
            target_language=target_language,
            total=total,
            succeeded=succeeded,
            failed=failed,
            cancelled=cancelled,
            results=ordered,
        )
