from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from ai.openai_client import OpenAICompatibleClient
from config import AppConfig
from database.models import TranscriptRow
from subtitles.subtitle_service import export_subtitles_file
from video.ffmpeg_service import FFmpegService

logger = logging.getLogger(__name__)


@dataclass
class TranscriptionResult:
    rows: list[TranscriptRow]
    detected_language: str
    extracted_audio_path: str
    srt_path: str
    engine_used: str


class TranscriptionService:
    """Speech-to-Text service supporting offline faster-whisper, OpenAI Whisper API, and FFmpeg VAD fallback."""

    def __init__(
        self,
        cfg: AppConfig,
        ffmpeg: FFmpegService,
        ai_client: OpenAICompatibleClient,
    ) -> None:
        self.cfg = cfg
        self.ffmpeg = ffmpeg
        self.ai_client = ai_client

    def transcribe_video(
        self,
        video_path: Path | str,
        work_dir: Path,
        source_language: str = "auto",
        progress_cb: Callable[[int, str], None] | None = None,
    ) -> TranscriptionResult:
        src = Path(video_path)
        work_dir.mkdir(parents=True, exist_ok=True)
        wav_path = work_dir / f"{src.stem}_audio_16k.wav"

        if progress_cb:
            progress_cb(15, "Extracting audio with FFmpeg...")
        meta = self.ffmpeg.probe_video(src)
        self.ffmpeg.extract_audio_wav(src, wav_path, sample_rate=16000)

        rows: list[TranscriptRow] = []
        detected_lang = source_language if source_language != "auto" else "en"
        engine_used = "offline_vad"

        # 1. Try OpenAI-compatible transcription API if configured
        if self.ai_client.is_configured:
            try:
                if progress_cb:
                    progress_cb(45, "Running AI Speech-to-Text...")
                data = self.ai_client.transcribe_audio_api(wav_path, language=source_language)
                detected_lang = str(data.get("language") or detected_lang)
                segs = data.get("segments") or []
                for idx, seg in enumerate(segs, start=1):
                    speaker = f"Speaker {((idx - 1) % 2) + 1}"
                    rows.append(
                        TranscriptRow(
                            id=idx,
                            start_sec=round(float(seg.get("start", 0.0)), 2),
                            end_sec=round(float(seg.get("end", 0.0)), 2),
                            original_text=str(seg.get("text", "")).strip(),
                            speaker=speaker,
                            status="Transcribed",
                        )
                    )
                if not rows and data.get("text"):
                    rows.append(
                        TranscriptRow(
                            id=1,
                            start_sec=0.0,
                            end_sec=round(meta.duration_sec or 5.0, 2),
                            original_text=str(data["text"]).strip(),
                            speaker="Speaker 1",
                            status="Transcribed",
                        )
                    )
                engine_used = "openai_whisper_api"
            except Exception as exc:
                logger.warning("Remote Whisper API unavailable (%s); trying offline model.", exc)

        # 2. Try offline faster-whisper if installed
        if not rows:
            try:
                from faster_whisper import WhisperModel  # type: ignore

                if progress_cb:
                    progress_cb(50, f"Loading offline Whisper ({self.cfg.whisper_offline_model})...")
                model = WhisperModel(self.cfg.whisper_offline_model, device="cpu", compute_type="int8")
                lang_arg = None if source_language == "auto" else source_language
                seg_iter, info = model.transcribe(str(wav_path), language=lang_arg, vad_filter=True)
                detected_lang = getattr(info, "language", detected_lang) or detected_lang
                for idx, seg in enumerate(seg_iter, start=1):
                    rows.append(
                        TranscriptRow(
                            id=idx,
                            start_sec=round(float(seg.start), 2),
                            end_sec=round(float(seg.end), 2),
                            original_text=seg.text.strip(),
                            speaker=f"Speaker {((idx - 1) % 2) + 1}",
                            status="Transcribed",
                        )
                    )
                engine_used = "faster_whisper_offline"
            except ImportError:
                logger.info("faster-whisper not installed; using FFmpeg speech segmentation.")
            except Exception as exc:
                logger.warning("Offline faster-whisper error: %s", exc)

        # 3. Deterministic FFmpeg VAD timeline segmentation fallback (always succeeds offline)
        if not rows:
            if progress_cb:
                progress_cb(65, "Detecting speech timestamps via FFmpeg VAD...")
            spans = self.ffmpeg.detect_speech_segments(wav_path, meta.duration_sec)
            for idx, (st, en) in enumerate(spans, start=1):
                rows.append(
                    TranscriptRow(
                        id=idx,
                        start_sec=st,
                        end_sec=en,
                        original_text=f"[Speech segment {idx} · {st:.1f}s - {en:.1f}s]",
                        speaker=f"Speaker {((idx - 1) % 2) + 1}",
                        status="Needs Edit",
                    )
                )
            engine_used = "ffmpeg_vad_offline"

        srt_path = work_dir / f"{src.stem}.srt"
        export_subtitles_file(rows, srt_path, fmt="srt", use_translated=False)
        if progress_cb:
            progress_cb(100, f"Transcribed {len(rows)} row(s) via {engine_used}.")

        return TranscriptionResult(
            rows=rows,
            detected_language=detected_lang,
            extracted_audio_path=str(wav_path),
            srt_path=str(srt_path),
            engine_used=engine_used,
        )
