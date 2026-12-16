from __future__ import annotations

import json
from typing import Callable

from PyQt6.QtCore import Qt, pyqtSignal
from PyQt6.QtGui import QAction, QColor, QUndoCommand, QUndoStack
from PyQt6.QtWidgets import (
    QAbstractItemView,
    QApplication,
    QHBoxLayout,
    QHeaderView,
    QLabel,
    QLineEdit,
    QMenu,
    QPushButton,
    QTableWidget,
    QTableWidgetItem,
    QVBoxLayout,
    QWidget,
)

from database.models import TranscriptRow, VoiceProfile
from subtitles.subtitle_service import format_vtt_time, parse_timecode
from tts.tts_service import DEFAULT_VOICES

COLUMNS = [
    "ID",
    "Start Time",
    "End Time",
    "Original Transcript",
    "Translated Text",
    "Speaker",
    "Voice",
    "Status",
]


class _RowsSnapshotCommand(QUndoCommand):
    def __init__(
        self,
        table: "TranscriptTableWidget",
        before: list[TranscriptRow],
        after: list[TranscriptRow],
        description: str,
    ) -> None:
        super().__init__(description)
        self.table = table
        self.before = [TranscriptRow(**vars(r)) for r in before]
        self.after = [TranscriptRow(**vars(r)) for r in after]
        self._first_redo = True

    def undo(self) -> None:
        self.table._apply_snapshot(self.before)

    def redo(self) -> None:
        if self._first_redo:
            self._first_redo = False
            return
        self.table._apply_snapshot(self.after)


class TranscriptTableWidget(QWidget):
    """Editable 8-column QTableWidget with undo/redo, copy/paste, Khmer Unicode, search, sort, and right-click QMenu."""

    rowsChanged = pyqtSignal(list)
    seekRequested = pyqtSignal(float)
    aiTranscribeRequested = pyqtSignal()
    aiTranslateRequested = pyqtSignal(list, str)  # row_ids (empty = all), target_lang
    openBatchTranslateRequested = pyqtSignal()
    aiVoiceRequested = pyqtSignal(list, str, str)  # row_ids (empty = all), voice_id, emotion
    openCloneDialogRequested = pyqtSignal()
    assignClonedVoiceRequested = pyqtSignal(list, str)  # row_ids, profile_id
    exportRequested = pyqtSignal(str)  # srt | vtt | txt | audio | video | burned | project

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self._rows: list[TranscriptRow] = []
        self._cloned_profiles: list[VoiceProfile] = []
        self._suppress_item_change = False
        self.undo_stack = QUndoStack(self)

        layout = QVBoxLayout(self)
        layout.setContentsMargins(2, 2, 2, 2)
        layout.setSpacing(6)

        # Toolbar: Search + Row Actions + Undo/Redo
        top = QHBoxLayout()
        self.search_edit = QLineEdit()
        self.search_edit.setPlaceholderText("Search transcript or Khmer translation...")
        self.add_row_btn = QPushButton("+ Row")
        self.del_row_btn = QPushButton("Delete")
        self.sort_btn = QPushButton("Sort Time")
        self.copy_btn = QPushButton("Copy")
        self.paste_btn = QPushButton("Paste")
        self.undo_btn = QPushButton("Undo")
        self.redo_btn = QPushButton("Redo")

        top.addWidget(QLabel("Transcript:"))
        top.addWidget(self.search_edit, stretch=1)
        top.addWidget(self.add_row_btn)
        top.addWidget(self.del_row_btn)
        top.addWidget(self.sort_btn)
        top.addWidget(self.copy_btn)
        top.addWidget(self.paste_btn)
        top.addWidget(self.undo_btn)
        top.addWidget(self.redo_btn)
        layout.addLayout(top)

        self.table = QTableWidget(0, len(COLUMNS), self)
        self.table.setHorizontalHeaderLabels(COLUMNS)
        self.table.setAlternatingRowColors(True)
        self.table.setSelectionBehavior(QAbstractItemView.SelectionBehavior.SelectRows)
        self.table.setSelectionMode(QAbstractItemView.SelectionMode.ExtendedSelection)
        self.table.setContextMenuPolicy(Qt.ContextMenuPolicy.CustomContextMenu)

        header = self.table.horizontalHeader()
        header.setSectionResizeMode(0, QHeaderView.ResizeMode.ResizeToContents)
        header.setSectionResizeMode(1, QHeaderView.ResizeMode.ResizeToContents)
        header.setSectionResizeMode(2, QHeaderView.ResizeMode.ResizeToContents)
        header.setSectionResizeMode(3, QHeaderView.ResizeMode.Stretch)
        header.setSectionResizeMode(4, QHeaderView.ResizeMode.Stretch)
        header.setSectionResizeMode(5, QHeaderView.ResizeMode.ResizeToContents)
        header.setSectionResizeMode(6, QHeaderView.ResizeMode.ResizeToContents)
        header.setSectionResizeMode(7, QHeaderView.ResizeMode.ResizeToContents)

        layout.addWidget(self.table, stretch=1)

        # Wire events
        self.search_edit.textChanged.connect(self._apply_search_filter)
        self.add_row_btn.clicked.connect(self.add_row)
        self.del_row_btn.clicked.connect(self.delete_selected_rows)
        self.sort_btn.clicked.connect(self.sort_by_time)
        self.copy_btn.clicked.connect(self.copy_selected_rows)
        self.paste_btn.clicked.connect(self.paste_rows)
        self.undo_btn.clicked.connect(self.undo_stack.undo)
        self.redo_btn.clicked.connect(self.undo_stack.redo)
        self.table.itemChanged.connect(self._on_item_changed)
        self.table.cellDoubleClicked.connect(self._on_cell_double_clicked)
        self.table.customContextMenuRequested.connect(self._show_context_menu)

    def set_cloned_profiles(self, profiles: list[VoiceProfile]) -> None:
        self._cloned_profiles = profiles

    def set_rows(self, rows: list[TranscriptRow], push_undo: bool = False) -> None:
        before = [TranscriptRow(**vars(r)) for r in self._rows]
        next_rows = [TranscriptRow(**vars(r)) for r in rows]
        if push_undo:
            self.undo_stack.push(_RowsSnapshotCommand(self, before, next_rows, "Update rows"))
        self._rows = next_rows
        self._render_table()
        self.rowsChanged.emit(self.get_rows())

    def get_rows(self) -> list[TranscriptRow]:
        return [TranscriptRow(**vars(r)) for r in self._rows]

    def get_selected_row_ids(self) -> list[int]:
        indices = sorted({idx.row() for idx in self.table.selectionModel().selectedRows()})
        ids: list[int] = []
        for r_idx in indices:
            if 0 <= r_idx < len(self._rows):
                ids.append(self._rows[r_idx].id)
        return ids

    def _apply_snapshot(self, rows: list[TranscriptRow]) -> None:
        self._rows = [TranscriptRow(**vars(r)) for r in rows]
        self._render_table()
        self.rowsChanged.emit(self.get_rows())

    def _render_table(self) -> None:
        self._suppress_item_change = True
        try:
            self.table.setRowCount(len(self._rows))
            for r_idx, row in enumerate(self._rows):
                vals = [
                    str(row.id),
                    format_vtt_time(row.start_sec),
                    format_vtt_time(row.end_sec),
                    row.original_text,
                    row.translated_text,
                    row.speaker,
                    row.voice,
                    row.status,
                ]
                for c_idx, val in enumerate(vals):
                    item = QTableWidgetItem(val)
                    if c_idx == 0:
                        item.setFlags(item.flags() & ~Qt.ItemFlag.ItemIsEditable)
                    self.table.setItem(r_idx, c_idx, item)
        finally:
            self._suppress_item_change = False
        self._apply_search_filter(self.search_edit.text())

    def _apply_search_filter(self, query: str) -> None:
        needle = query.strip().lower()
        for r_idx, row in enumerate(self._rows):
            if not needle:
                self.table.setRowHidden(r_idx, False)
                continue
            hay = f"{row.original_text} {row.translated_text} {row.speaker} {row.status}".lower()
            self.table.setRowHidden(r_idx, needle not in hay)

    def _on_item_changed(self, item: QTableWidgetItem) -> None:
        if self._suppress_item_change:
            return
        r_idx = item.row()
        c_idx = item.column()
        if not (0 <= r_idx < len(self._rows)):
            return

        before = [TranscriptRow(**vars(r)) for r in self._rows]
        row = self._rows[r_idx]
        text = item.text()
        try:
            if c_idx == 1:
                row.start_sec = round(parse_timecode(text), 2)
            elif c_idx == 2:
                row.end_sec = round(max(row.start_sec + 0.1, parse_timecode(text)), 2)
            elif c_idx == 3:
                row.original_text = text
            elif c_idx == 4:
                row.translated_text = text
            elif c_idx == 5:
                row.speaker = text.strip() or "Speaker 1"
            elif c_idx == 6:
                row.voice = text.strip() or "km-KH-SreymomNeural"
            elif c_idx == 7:
                row.status = text.strip() or "Edited"
        except ValueError:
            self._render_table()
            return

        after = [TranscriptRow(**vars(r)) for r in self._rows]
        self.undo_stack.push(_RowsSnapshotCommand(self, before, after, "Edit cell"))
        self.rowsChanged.emit(self.get_rows())

    def _on_cell_double_clicked(self, row_idx: int, _col_idx: int) -> None:
        if 0 <= row_idx < len(self._rows):
            self.seekRequested.emit(self._rows[row_idx].start_sec)

    def highlight_time(self, sec: float) -> None:
        for r_idx, row in enumerate(self._rows):
            active = row.start_sec <= sec <= row.end_sec
            bg = QColor("#164E63") if active else QColor(0, 0, 0, 0)
            for c_idx in range(len(COLUMNS)):
                item = self.table.item(r_idx, c_idx)
                if item:
                    item.setBackground(bg)

    def add_row(self) -> None:
        next_id = max((r.id for r in self._rows), default=0) + 1
        last_end = self._rows[-1].end_sec if self._rows else 0.0
        new_row = TranscriptRow(
            id=next_id,
            start_sec=round(last_end, 2),
            end_sec=round(last_end + 3.0, 2),
            original_text="",
            translated_text="",
            speaker="Speaker 1",
            status="Draft",
        )
        self.set_rows([*self._rows, new_row], push_undo=True)

    def delete_selected_rows(self) -> None:
        selected = set(self.get_selected_row_ids())
        if not selected:
            return
        remaining = [r for r in self._rows if r.id not in selected]
        self.set_rows(remaining, push_undo=True)

    def sort_by_time(self) -> None:
        ordered = sorted(self._rows, key=lambda r: (r.start_sec, r.end_sec, r.id))
        self.set_rows(ordered, push_undo=True)

    def copy_selected_rows(self) -> None:
        selected = set(self.get_selected_row_ids())
        chosen = [r.to_dict() for r in self._rows if (not selected or r.id in selected)]
        if chosen:
            QApplication.clipboard().setText(json.dumps(chosen, ensure_ascii=False, indent=2))

    def paste_rows(self) -> None:
        raw = QApplication.clipboard().text().strip()
        if not raw:
            return
        next_id = max((r.id for r in self._rows), default=0) + 1
        added: list[TranscriptRow] = []
        try:
            data = json.loads(raw)
            if isinstance(data, list):
                for item in data:
                    row = TranscriptRow.from_dict(item)
                    row.id = next_id
                    next_id += 1
                    added.append(row)
        except Exception:
            for idx, line in enumerate(raw.splitlines()):
                if line.strip():
                    st = (self._rows[-1].end_sec if self._rows else 0.0) + idx * 3.0
                    added.append(
                        TranscriptRow(
                            id=next_id,
                            start_sec=round(st, 2),
                            end_sec=round(st + 2.8, 2),
                            original_text=line.strip(),
                            status="Pasted",
                        )
                    )
                    next_id += 1
        if added:
            self.set_rows([*self._rows, *added], push_undo=True)

    def _show_context_menu(self, pos) -> None:
        selected_ids = self.get_selected_row_ids()
        menu = QMenu(self)

        # 1. AI Transcript Video
        m_transcribe = menu.addMenu("1. AI Transcript Video")
        act_transcribe = QAction("Extract Audio, Detect Language & Transcribe (SRT)", self)
        act_transcribe.triggered.connect(self.aiTranscribeRequested.emit)
        m_transcribe.addAction(act_transcribe)

        # 2. AI Translation
        m_translate = menu.addMenu("2. AI Translation")
        for lang_code, lang_name in [
            ("km", "Khmer (ភាសាខ្មែរ)"),
            ("en", "English"),
            ("th", "Thai"),
            ("vi", "Vietnamese"),
            ("zh", "Chinese"),
        ]:
            if selected_ids:
                act_sel = QAction(f"Translate Selected Rows -> {lang_name}", self)
                act_sel.triggered.connect(
                    lambda _chk=False, lc=lang_code, ids=list(selected_ids): self.aiTranslateRequested.emit(ids, lc)
                )
                m_translate.addAction(act_sel)
            act_all = QAction(f"Translate All Rows -> {lang_name}", self)
            act_all.triggered.connect(
                lambda _chk=False, lc=lang_code: self.aiTranslateRequested.emit([], lc)
            )
            m_translate.addAction(act_all)
            m_translate.addSeparator()

        act_batch_translate = QAction("Batch Translate Files / Projects (with Glossaries)...", self)
        act_batch_translate.triggered.connect(self.openBatchTranslateRequested.emit)
        m_translate.addAction(act_batch_translate)

        # 3. AI Voice
        m_voice = menu.addMenu("3. AI Voice")
        for emotion in ["Neutral", "Cheerful", "Dramatic", "Calm", "Emotional"]:
            sub_emo = m_voice.addMenu(f"Emotion: {emotion}")
            for vp in DEFAULT_VOICES[:5]:
                if selected_ids:
                    a_sel = QAction(f"Selected Rows · {vp.label}", self)
                    a_sel.triggered.connect(
                        lambda _chk=False, vid=vp.id, emo=emotion, ids=list(selected_ids): self.aiVoiceRequested.emit(ids, vid, emo)
                    )
                    sub_emo.addAction(a_sel)
                a_all = QAction(f"All Rows · {vp.label}", self)
                a_all.triggered.connect(
                    lambda _chk=False, vid=vp.id, emo=emotion: self.aiVoiceRequested.emit([], vid, emo)
                )
                sub_emo.addAction(a_all)
                sub_emo.addSeparator()

        # 4. Clone Voice
        m_clone = menu.addMenu("4. Clone Voice")
        act_manage_clone = QAction("Open Authorized Voice Cloning Studio...", self)
        act_manage_clone.triggered.connect(self.openCloneDialogRequested.emit)
        m_clone.addAction(act_manage_clone)
        if self._cloned_profiles:
            m_clone.addSeparator()
            for prof in self._cloned_profiles:
                act_prof = QAction(f"Apply Cloned Voice: {prof.name}", self)
                act_prof.triggered.connect(
                    lambda _chk=False, pid=prof.id, ids=list(selected_ids): self.assignClonedVoiceRequested.emit(ids, pid)
                )
                m_clone.addAction(act_prof)

        # 5. Export
        m_export = menu.addMenu("5. Export")
        for fmt_id, label in [
            ("srt", "Export SRT"),
            ("vtt", "Export VTT"),
            ("txt", "Export TXT"),
            ("audio", "Export Translated Audio (WAV/MP3)"),
            ("video", "Export Dubbed Video (MP4/MOV/MKV)"),
            ("burned", "Export Video with Burned-in Subtitles"),
            ("project", "Export Project Archive (.zip)"),
        ]:
            act_exp = QAction(label, self)
            act_exp.triggered.connect(lambda _chk=False, f=fmt_id: self.exportRequested.emit(f))
            m_export.addAction(act_exp)

        menu.addSeparator()
        act_add = QAction("Add Row", self)
        act_add.triggered.connect(self.add_row)
        act_del = QAction("Delete Selected Rows", self)
        act_del.triggered.connect(self.delete_selected_rows)
        menu.addAction(act_add)
        menu.addAction(act_del)

        menu.exec(self.table.viewport().mapToGlobal(pos))
