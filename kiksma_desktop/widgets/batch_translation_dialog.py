from __future__ import annotations

import threading
from pathlib import Path

from PyQt6 import uic
from PyQt6.QtCore import Qt, QThreadPool, pyqtSignal
from PyQt6.QtWidgets import (
    QDialog,
    QFileDialog,
    QHeaderView,
    QListWidget,
    QListWidgetItem,
    QMessageBox,
    QTableWidgetItem,
    QWidget,
)

from config import get_app_root
from database.db import DatabaseManager
from database.models import Glossary, GlossaryEntry
from translation.batch_translator import BatchTranslationReport, BatchTranslationService
from translation.glossary import GlossaryManager
from translation.translator import LANGUAGE_NAMES
from workers.task_workers import FunctionWorker


class BatchTranslationDialog(QDialog):
    """PyQt6 dialog for simultaneous batch subtitle/project translation and custom glossary management."""

    projectsUpdated = pyqtSignal()

    def __init__(
        self,
        batch_service: BatchTranslationService,
        glossary_manager: GlossaryManager,
        db: DatabaseManager,
        default_output_dir: Path,
        default_target_lang: str = "km",
        parent: QWidget | None = None,
    ) -> None:
        super().__init__(parent)
        self.batch_service = batch_service
        self.glossary_manager = glossary_manager
        self.db = db
        self.default_output_dir = Path(default_output_dir)
        self.default_target_lang = default_target_lang
        self.thread_pool = QThreadPool.globalInstance()
        self._cancel_event: threading.Event | None = None
        self._running = False
        self._editing_glossary_id: str | None = None
        self._glossaries: list[Glossary] = []

        ui_path = get_app_root() / "ui" / "batch_translation_dialog.ui"
        uic.loadUi(str(ui_path), self)

        self._init_controls()
        self._wire_signals()
        self._reload_glossaries()
        self._reload_projects()

    def _init_controls(self) -> None:
        self.outputDirEdit.setText(str(self.default_output_dir))

        # Populate source & target language combos
        source_options = [("auto", "Auto-Detect")] + list(LANGUAGE_NAMES.items())
        for combo in (self.fileSourceLangCombo, self.glossSourceLangCombo):
            combo.clear()
            for code, label in source_options:
                combo.addItem(f"{label} ({code})", code)

        for combo in (self.fileTargetLangCombo, self.projTargetLangCombo, self.glossTargetLangCombo):
            combo.clear()
            for code, label in LANGUAGE_NAMES.items():
                combo.addItem(f"{label} ({code})", code)
            idx = combo.findData(self.default_target_lang)
            if idx >= 0:
                combo.setCurrentIndex(idx)

        self.outputFormatCombo.clear()
        for fmt_code, fmt_label in [
            ("same", "Keep Original Format"),
            ("srt", "SRT (.srt)"),
            ("vtt", "WebVTT (.vtt)"),
            ("txt", "Plain Text (.txt)"),
        ]:
            self.outputFormatCombo.addItem(fmt_label, fmt_code)

        # Configure glossary terms table headers
        terms_header = self.glossaryTermsTable.horizontalHeader()
        terms_header.setSectionResizeMode(0, QHeaderView.ResizeMode.Stretch)
        terms_header.setSectionResizeMode(1, QHeaderView.ResizeMode.Stretch)
        terms_header.setSectionResizeMode(2, QHeaderView.ResizeMode.ResizeToContents)
        terms_header.setSectionResizeMode(3, QHeaderView.ResizeMode.ResizeToContents)
        terms_header.setSectionResizeMode(4, QHeaderView.ResizeMode.Stretch)

        # Configure results table headers
        res_header = self.resultsTable.horizontalHeader()
        res_header.setSectionResizeMode(0, QHeaderView.ResizeMode.ResizeToContents)
        res_header.setSectionResizeMode(1, QHeaderView.ResizeMode.ResizeToContents)
        res_header.setSectionResizeMode(2, QHeaderView.ResizeMode.ResizeToContents)
        res_header.setSectionResizeMode(3, QHeaderView.ResizeMode.Stretch)

    def _wire_signals(self) -> None:
        # Tab 1: Subtitle files
        self.addFilesBtn.clicked.connect(self._add_subtitle_files)
        self.removeFilesBtn.clicked.connect(self._remove_selected_files)
        self.clearFilesBtn.clicked.connect(self.fileListWidget.clear)
        self.browseOutputDirBtn.clicked.connect(self._browse_output_dir)
        self.startFilesBatchBtn.clicked.connect(self._start_files_batch)

        # Tab 2: Projects
        self.refreshProjectsBtn.clicked.connect(self._reload_projects)
        self.selectAllProjectsBtn.clicked.connect(lambda: self._set_all_checked(self.projectListWidget, True))
        self.clearProjectsBtn.clicked.connect(lambda: self._set_all_checked(self.projectListWidget, False))
        self.startProjectsBatchBtn.clicked.connect(self._start_projects_batch)

        # Tab 3: Glossaries
        self.glossaryListWidget.currentItemChanged.connect(self._on_glossary_selected)
        self.newGlossaryBtn.clicked.connect(self._new_glossary_form)
        self.deleteGlossaryBtn.clicked.connect(self._delete_selected_glossary)
        self.importCsvBtn.clicked.connect(self._import_csv_glossary)
        self.exportCsvBtn.clicked.connect(self._export_csv_glossary)
        self.importJsonBtn.clicked.connect(self._import_json_glossary)
        self.exportJsonBtn.clicked.connect(self._export_json_glossary)
        self.addTermBtn.clicked.connect(self._add_glossary_term_row)
        self.removeTermBtn.clicked.connect(self._remove_selected_term_rows)
        self.saveGlossaryBtn.clicked.connect(self._save_glossary)

        # Footer & cancellation
        self.cancelBatchBtn.clicked.connect(self._cancel_batch)
        self.closeDialogBtn.clicked.connect(self.accept)

    def _set_all_checked(self, widget: QListWidget, checked: bool) -> None:
        state = Qt.CheckState.Checked if checked else Qt.CheckState.Unchecked
        for i in range(widget.count()):
            item = widget.item(i)
            if item is not None:
                item.setCheckState(state)

    def _reload_projects(self) -> None:
        self.projectListWidget.clear()
        for proj in self.db.list_projects():
            label = f"{proj.name} ({len(proj.rows)} rows · {proj.source_language} -> {proj.target_language})"
            item = QListWidgetItem(label)
            item.setFlags(item.flags() | Qt.ItemFlag.ItemIsUserCheckable)
            item.setCheckState(Qt.CheckState.Checked)
            item.setData(Qt.ItemDataRole.UserRole, proj.id)
            self.projectListWidget.addItem(item)

    def _reload_glossaries(self, select_id: str | None = None) -> None:
        self._glossaries = self.glossary_manager.list_glossaries()

        checked_file_ids = self._get_checked_ids(self.fileGlossaryListWidget)
        checked_proj_ids = self._get_checked_ids(self.projGlossaryListWidget)

        self.glossaryListWidget.clear()
        self.fileGlossaryListWidget.clear()
        self.projGlossaryListWidget.clear()

        select_row = -1
        for idx, gloss in enumerate(self._glossaries):
            summary = f"{gloss.name} ({len(gloss.entries)} terms · {gloss.source_language}->{gloss.target_language})"
            item = QListWidgetItem(summary)
            item.setData(Qt.ItemDataRole.UserRole, gloss.id)
            self.glossaryListWidget.addItem(item)
            if select_id and gloss.id == select_id:
                select_row = idx

            for list_widget, prev_checked in (
                (self.fileGlossaryListWidget, checked_file_ids),
                (self.projGlossaryListWidget, checked_proj_ids),
            ):
                chk_item = QListWidgetItem(summary)
                chk_item.setFlags(chk_item.flags() | Qt.ItemFlag.ItemIsUserCheckable)
                chk_item.setCheckState(
                    Qt.CheckState.Checked if gloss.id in prev_checked else Qt.CheckState.Unchecked
                )
                chk_item.setData(Qt.ItemDataRole.UserRole, gloss.id)
                list_widget.addItem(chk_item)

        if select_row >= 0:
            self.glossaryListWidget.setCurrentRow(select_row)
        elif self._glossaries and self._editing_glossary_id is None:
            self.glossaryListWidget.setCurrentRow(0)

    def _get_checked_ids(self, list_widget: QListWidget) -> set[str]:
        selected: set[str] = set()
        for i in range(list_widget.count()):
            item = list_widget.item(i)
            if item is not None and item.checkState() == Qt.CheckState.Checked:
                val = item.data(Qt.ItemDataRole.UserRole)
                if val:
                    selected.add(str(val))
        return selected

    def _get_selected_glossaries(self, list_widget: QListWidget) -> list[Glossary]:
        chosen_ids = self._get_checked_ids(list_widget)
        return [g for g in self._glossaries if g.id in chosen_ids]

    # --- Tab 1: Subtitle Files ---
    def _add_subtitle_files(self) -> None:
        paths, _ = QFileDialog.getOpenFileNames(
            self,
            "Select Subtitle Files for Batch Translation",
            "",
            "Subtitle Files (*.srt *.vtt *.txt);;All Files (*)",
        )
        existing = {
            self.fileListWidget.item(i).data(Qt.ItemDataRole.UserRole)
            for i in range(self.fileListWidget.count())
        }
        for path in paths:
            if path in existing:
                continue
            item = QListWidgetItem(f"{Path(path).name}  —  {path}")
            item.setData(Qt.ItemDataRole.UserRole, path)
            self.fileListWidget.addItem(item)

    def _remove_selected_files(self) -> None:
        for item in self.fileListWidget.selectedItems():
            row = self.fileListWidget.row(item)
            self.fileListWidget.takeItem(row)

    def _browse_output_dir(self) -> None:
        chosen = QFileDialog.getExistingDirectory(
            self,
            "Select Output Directory for Translated Subtitles",
            self.outputDirEdit.text().strip() or str(self.default_output_dir),
        )
        if chosen:
            self.outputDirEdit.setText(chosen)

    def _start_files_batch(self) -> None:
        if self._running:
            return
        file_paths = [
            str(self.fileListWidget.item(i).data(Qt.ItemDataRole.UserRole))
            for i in range(self.fileListWidget.count())
        ]
        if not file_paths:
            QMessageBox.information(self, "No Files Selected", "Add one or more .srt, .vtt, or .txt files first.")
            return
        out_dir = Path(self.outputDirEdit.text().strip() or str(self.default_output_dir))
        source_lang = str(self.fileSourceLangCombo.currentData() or "auto")
        target_lang = str(self.fileTargetLangCombo.currentData() or "km")
        out_fmt = str(self.outputFormatCombo.currentData() or "same")
        workers = int(self.fileWorkersSpin.value())
        enforce = self.fileEnforceGlossaryCheck.isChecked()
        glossaries = self._get_selected_glossaries(self.fileGlossaryListWidget)

        self._run_batch_worker(
            self.batch_service.translate_subtitle_files,
            file_paths,
            out_dir,
            target_language=target_lang,
            source_language=source_lang,
            output_format=out_fmt,
            glossary=glossaries,
            max_workers=workers,
            enforce_glossary_postprocess=enforce,
            emit_projects_updated=False,
        )

    # --- Tab 2: Projects ---
    def _start_projects_batch(self) -> None:
        if self._running:
            return
        project_ids = list(self._get_checked_ids(self.projectListWidget))
        if not project_ids:
            QMessageBox.information(self, "No Projects Checked", "Check one or more SQLite projects to translate.")
            return
        target_lang = str(self.projTargetLangCombo.currentData() or "km")
        workers = int(self.projWorkersSpin.value())
        skip_translated = self.skipTranslatedCheck.isChecked()
        enforce = self.projEnforceGlossaryCheck.isChecked()
        glossaries = self._get_selected_glossaries(self.projGlossaryListWidget)

        self._run_batch_worker(
            self.batch_service.translate_projects,
            project_ids,
            target_language=target_lang,
            source_language="auto",
            glossary=glossaries,
            max_workers=workers,
            skip_already_translated=skip_translated,
            enforce_glossary_postprocess=enforce,
            emit_projects_updated=True,
        )

    # --- Tab 3: Custom Glossaries ---
    def _new_glossary_form(self) -> None:
        self._editing_glossary_id = None
        self.glossaryListWidget.clearSelection()
        self.glossaryNameEdit.clear()
        self.glossaryDescEdit.clear()
        self.glossaryTermsTable.setRowCount(0)
        self._add_glossary_term_row()

    def _on_glossary_selected(self, current: QListWidgetItem | None, _previous: QListWidgetItem | None) -> None:
        if current is None:
            return
        gid = str(current.data(Qt.ItemDataRole.UserRole) or "")
        gloss = self.glossary_manager.load_glossary(gid)
        if gloss is None:
            return
        self._editing_glossary_id = gloss.id
        self.glossaryNameEdit.setText(gloss.name)
        self.glossaryDescEdit.setText(gloss.description)

        src_idx = self.glossSourceLangCombo.findData(gloss.source_language)
        if src_idx >= 0:
            self.glossSourceLangCombo.setCurrentIndex(src_idx)
        tgt_idx = self.glossTargetLangCombo.findData(gloss.target_language)
        if tgt_idx >= 0:
            self.glossTargetLangCombo.setCurrentIndex(tgt_idx)

        self.glossaryTermsTable.setRowCount(0)
        for entry in gloss.entries:
            self._append_term_row(entry)

    def _append_term_row(self, entry: GlossaryEntry | None = None) -> None:
        row_idx = self.glossaryTermsTable.rowCount()
        self.glossaryTermsTable.insertRow(row_idx)

        src_item = QTableWidgetItem(entry.source_term if entry else "")
        tgt_item = QTableWidgetItem(entry.target_term if entry else "")

        cs_item = QTableWidgetItem("")
        cs_item.setFlags(Qt.ItemFlag.ItemIsEnabled | Qt.ItemFlag.ItemIsSelectable | Qt.ItemFlag.ItemIsUserCheckable)
        cs_item.setCheckState(
            Qt.CheckState.Checked if (entry and entry.case_sensitive) else Qt.CheckState.Unchecked
        )

        ww_item = QTableWidgetItem("")
        ww_item.setFlags(Qt.ItemFlag.ItemIsEnabled | Qt.ItemFlag.ItemIsSelectable | Qt.ItemFlag.ItemIsUserCheckable)
        ww_item.setCheckState(
            Qt.CheckState.Checked if (entry and entry.whole_word) else Qt.CheckState.Unchecked
        )

        note_item = QTableWidgetItem(entry.notes if entry else "")

        self.glossaryTermsTable.setItem(row_idx, 0, src_item)
        self.glossaryTermsTable.setItem(row_idx, 1, tgt_item)
        self.glossaryTermsTable.setItem(row_idx, 2, cs_item)
        self.glossaryTermsTable.setItem(row_idx, 3, ww_item)
        self.glossaryTermsTable.setItem(row_idx, 4, note_item)

    def _add_glossary_term_row(self) -> None:
        self._append_term_row(None)

    def _remove_selected_term_rows(self) -> None:
        rows = sorted({idx.row() for idx in self.glossaryTermsTable.selectedIndexes()}, reverse=True)
        for r in rows:
            self.glossaryTermsTable.removeRow(r)

    def _collect_entries_from_table(self) -> list[GlossaryEntry]:
        entries: list[GlossaryEntry] = []
        for r in range(self.glossaryTermsTable.rowCount()):
            src_item = self.glossaryTermsTable.item(r, 0)
            tgt_item = self.glossaryTermsTable.item(r, 1)
            cs_item = self.glossaryTermsTable.item(r, 2)
            ww_item = self.glossaryTermsTable.item(r, 3)
            note_item = self.glossaryTermsTable.item(r, 4)

            src = src_item.text().strip() if src_item else ""
            tgt = tgt_item.text().strip() if tgt_item else ""
            if not src or not tgt:
                continue
            entries.append(
                GlossaryEntry(
                    source_term=src,
                    target_term=tgt,
                    case_sensitive=bool(cs_item and cs_item.checkState() == Qt.CheckState.Checked),
                    whole_word=bool(ww_item and ww_item.checkState() == Qt.CheckState.Checked),
                    notes=note_item.text().strip() if note_item else "",
                )
            )
        return entries

    def _save_glossary(self) -> None:
        name = self.glossaryNameEdit.text().strip()
        if not name:
            QMessageBox.warning(self, "Missing Name", "Please enter a glossary name before saving.")
            return
        entries = self._collect_entries_from_table()
        if not entries:
            QMessageBox.warning(self, "No Terms", "Add at least one Source Term -> Target Term row.")
            return
        try:
            saved = self.glossary_manager.create_or_update_glossary(
                name=name,
                entries=entries,
                source_language=str(self.glossSourceLangCombo.currentData() or "auto"),
                target_language=str(self.glossTargetLangCombo.currentData() or "km"),
                description=self.glossaryDescEdit.text().strip(),
                glossary_id=self._editing_glossary_id,
            )
            self._editing_glossary_id = saved.id
            self._reload_glossaries(select_id=saved.id)
            self.batchStatusLabel.setText(f"Saved glossary '{saved.name}' ({len(saved.entries)} terms).")
        except Exception as exc:
            QMessageBox.critical(self, "Save Glossary Failed", str(exc))

    def _delete_selected_glossary(self) -> None:
        item = self.glossaryListWidget.currentItem()
        if item is None:
            return
        gid = str(item.data(Qt.ItemDataRole.UserRole) or "")
        if not gid:
            return
        self.glossary_manager.delete_glossary(gid)
        self._editing_glossary_id = None
        self._reload_glossaries()
        self.batchStatusLabel.setText("Deleted selected glossary.")

    def _import_csv_glossary(self) -> None:
        path, _ = QFileDialog.getOpenFileName(self, "Import Glossary CSV", "", "CSV Files (*.csv)")
        if not path:
            return
        try:
            gloss = self.glossary_manager.import_csv(
                path,
                source_language=str(self.glossSourceLangCombo.currentData() or "auto"),
                target_language=str(self.glossTargetLangCombo.currentData() or "km"),
            )
            self._reload_glossaries(select_id=gloss.id)
            self.batchStatusLabel.setText(f"Imported CSV glossary '{gloss.name}' ({len(gloss.entries)} terms).")
        except Exception as exc:
            QMessageBox.critical(self, "CSV Import Failed", str(exc))

    def _export_csv_glossary(self) -> None:
        if not self._editing_glossary_id:
            QMessageBox.information(self, "Select Glossary", "Select or save a glossary first.")
            return
        gloss = self.glossary_manager.load_glossary(self._editing_glossary_id)
        if not gloss:
            return
        path, _ = QFileDialog.getSaveFileName(self, "Export Glossary CSV", f"{gloss.name}.csv", "CSV Files (*.csv)")
        if path:
            self.glossary_manager.export_csv(gloss, path)
            self.batchStatusLabel.setText(f"Exported glossary CSV to {path}")

    def _import_json_glossary(self) -> None:
        path, _ = QFileDialog.getOpenFileName(self, "Import Glossary JSON", "", "JSON Files (*.json)")
        if not path:
            return
        try:
            gloss = self.glossary_manager.import_json(path)
            self._reload_glossaries(select_id=gloss.id)
            self.batchStatusLabel.setText(f"Imported JSON glossary '{gloss.name}' ({len(gloss.entries)} terms).")
        except Exception as exc:
            QMessageBox.critical(self, "JSON Import Failed", str(exc))

    def _export_json_glossary(self) -> None:
        if not self._editing_glossary_id:
            QMessageBox.information(self, "Select Glossary", "Select or save a glossary first.")
            return
        gloss = self.glossary_manager.load_glossary(self._editing_glossary_id)
        if not gloss:
            return
        path, _ = QFileDialog.getSaveFileName(self, "Export Glossary JSON", f"{gloss.name}.json", "JSON Files (*.json)")
        if path:
            self.glossary_manager.export_json(gloss, path)
            self.batchStatusLabel.setText(f"Exported glossary JSON to {path}")

    # --- Background Worker Execution ---
    def _set_running_state(self, running: bool) -> None:
        self._running = running
        self.startFilesBatchBtn.setEnabled(not running)
        self.startProjectsBatchBtn.setEnabled(not running)
        self.cancelBatchBtn.setEnabled(running)

    def _run_batch_worker(self, fn, *args, emit_projects_updated: bool = False, **kwargs) -> None:
        self._cancel_event = threading.Event()
        self._set_running_state(True)
        self.batchProgressBar.setValue(0)
        self.resultsTable.setRowCount(0)
        self.batchStatusLabel.setText("Starting simultaneous batch translation...")

        kwargs["progress_cb"] = None
        kwargs["cancel_event"] = self._cancel_event

        worker = FunctionWorker(fn, *args, **kwargs)
        worker.signals.progress.connect(self._on_progress)
        worker.signals.finished.connect(
            lambda report: self._on_batch_finished(report, emit_projects_updated)
        )
        worker.signals.error.connect(self._on_batch_error)
        self.thread_pool.start(worker)

    def _cancel_batch(self) -> None:
        if self._cancel_event is not None:
            self._cancel_event.set()
            self.batchStatusLabel.setText("Cancelling remaining batch items...")

    def _on_progress(self, pct: int, message: str) -> None:
        self.batchProgressBar.setValue(max(0, min(100, pct)))
        self.batchStatusLabel.setText(message)

    def _on_batch_finished(self, report: BatchTranslationReport, emit_projects_updated: bool) -> None:
        self._set_running_state(False)
        self.batchProgressBar.setValue(100)
        self._populate_results(report)
        state = "Cancelled" if report.cancelled else "Completed"
        self.batchStatusLabel.setText(
            f"{state}: {report.succeeded}/{report.total} succeeded, {report.failed} failed (-> {report.target_language})."
        )
        if emit_projects_updated and report.succeeded > 0:
            self._reload_projects()
            self.projectsUpdated.emit()

    def _on_batch_error(self, error_msg: str) -> None:
        self._set_running_state(False)
        self.batchProgressBar.setValue(0)
        self.batchStatusLabel.setText("Batch translation encountered an error.")
        QMessageBox.critical(self, "Batch Translation Error", error_msg)

    def _populate_results(self, report: BatchTranslationReport) -> None:
        self.resultsTable.setRowCount(len(report.results))
        for idx, item in enumerate(report.results):
            status = "Success" if item.success else "Failed"
            stats = f"{item.rows_translated} rows · {item.glossary_hits} glossary hits"
            details = item.output_path or (
                f"Saved to SQLite ({item.elapsed_sec:.2f}s)" if item.success else item.error
            )
            self.resultsTable.setItem(idx, 0, QTableWidgetItem(item.label))
            self.resultsTable.setItem(idx, 1, QTableWidgetItem(status))
            self.resultsTable.setItem(idx, 2, QTableWidgetItem(stats))
            self.resultsTable.setItem(idx, 3, QTableWidgetItem(details))
