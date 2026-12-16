# KIKSMA AI VIDEO STUDIO (Desktop Edition — Python 3.11+ & PyQt6)

Professional AI Video Translation, Khmer Dubbing, Voice Cloning, and Multi-Track Subtitle Desktop Studio.

## 1. Project Structure

```text
kiksma_desktop/
├── main.py                       # Application entry point (1280x920 dark theme)
├── config.py                     # Configuration management & logging setup
├── requirements.txt              # Python dependencies
├── kiksma_studio.spec            # PyInstaller Windows EXE spec
├── .env.example                  # Optional OpenAI-compatible API keys & FFmpeg paths
├── ui/
│   ├── main_window.ui            # Qt Designer Main Window UI
│   ├── voice_clone_dialog.ui     # Qt Designer Voice Cloning UI
│   ├── batch_translation_dialog.ui # Qt Designer Batch Translation & Glossaries UI
│   └── main_window.py            # Main window orchestration & QThreadPool workers
├── widgets/
│   ├── video_preview.py          # 9:16 portrait preview + subtitle overlay + fullscreen
│   ├── transcript_table.py       # 8-col editable QTableWidget + undo/redo + right-click QMenu
│   ├── timeline_widget.py        # 6-track interactive timeline (zoom, drag, resize, drop)
│   ├── voice_clone_dialog.py     # Authorized voice cloning & sample studio
│   ├── batch_translation_dialog.py # Simultaneous batch file/project translation & glossary editor
│   └── settings_dialog.py        # AI model, Whisper, FFmpeg, and TTS settings
├── ai/openai_client.py           # OpenAI-compatible API integration
├── transcription/transcriber.py  # Whisper API, offline faster-whisper, FFmpeg VAD fallback
├── translation/
│   ├── translator.py             # Row Khmer & multi-language translation with glossary enforcement
│   ├── glossary.py               # SQLite custom glossaries, CSV/JSON import/export & term replacement
│   └── batch_translator.py       # Concurrent multi-file & multi-project batch translation engine
├── tts/tts_service.py            # Khmer Natural TTS, emotion prosody, speed/pitch/volume DSP
├── voice_cloning/voice_cloner.py # Consent-gated voice sample manager & synthesizer
├── video/ffmpeg_service.py       # FFmpeg/FFprobe audio extraction, mixing, subtitle burn-in
├── subtitles/subtitle_service.py # SRT, VTT, TXT import/export (Khmer UTF-8)
├── database/                     # SQLite schema & CRUD persistence (projects, voices, glossaries)
├── services/                     # Project lifecycle, autosave, and export services
├── workers/task_workers.py       # Non-blocking QRunnable / QThreadPool workers
├── resources/styles/dark_theme.qss
└── tests/                        # Unit tests for database, subtitles, glossaries, batch translation, FFmpeg
```

## 2. Installation Instructions

### Prerequisites
1. **Python 3.11+** (`python --version`)
2. **FFmpeg & FFprobe** installed and added to system `PATH` (`ffmpeg -version`)

### Setup Virtual Environment & Dependencies
```bash
cd kiksma_desktop
python -m venv .venv
# Windows PowerShell:
.venv\Scripts\Activate.ps1
# macOS / Linux:
# source .venv/bin/activate

pip install --upgrade pip
pip install -r requirements.txt
```

### Run the Desktop Application
```bash
python main.py
```

### Run Unit Tests
```bash
python -m unittest discover -s tests -v
```

## 3. Windows EXE Build Instructions (PyInstaller)

1. Install PyInstaller inside your active virtual environment (`pip install pyinstaller`).
2. Copy `ffmpeg.exe` and `ffprobe.exe` into your system PATH or alongside the output `.exe`.
3. Build using the bundled spec file:
```powershell
pyinstaller kiksma_studio.spec --noconfirm
```
4. Or build a single-file executable:
```powershell
pyinstaller --noconfirm --windowed --onefile ^
  --name "KIKSMA_AI_VIDEO_STUDIO" ^
  --add-data "ui/*.ui;ui" ^
  --add-data "resources/styles/*.qss;resources/styles" ^
  --hidden-import PyQt6.QtMultimedia ^
  --hidden-import PyQt6.QtMultimediaWidgets ^
  main.py
```
5. Find the compiled Windows executable in `dist/KIKSMA_AI_VIDEO_STUDIO/`.
