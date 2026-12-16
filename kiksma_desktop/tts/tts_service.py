from __future__ import annotations

import asyncio
import logging
import math
import struct
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from ai.openai_client import OpenAICompatibleClient
from config import AppConfig
from database.models import TranscriptRow
from video.ffmpeg_service import FFmpegService

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class VoicePreset:
    id: str
    label: str
    gender: str
    language: str
    provider: str


DEFAULT_VOICES: list[VoicePreset] = [
    VoicePreset("km-KH-SreymomNeural", "Khmer Natural Female (Sreymom)", "female", "km", "edge_tts"),
    VoicePreset("km-KH-PisethNeural", "Khmer Natural Male (Piseth)", "male", "km", "edge_tts"),
    VoicePreset("en-US-JennyNeural", "English Female (Jenny)", "female", "en", "edge_tts"),
    VoicePreset("en-US-GuyNeural", "English Male (Guy)", "male", "en", "edge_tts"),
    VoicePreset("th-TH-PremwadeeNeural", "Thai Female (Premwadee)", "female", "th", "edge_tts"),
    VoicePreset("alloy", "OpenAI Alloy (Neutral)", "neutral", "multi", "openai"),
    VoicePreset("nova", "OpenAI Nova (Female)", "female", "multi", "openai"),
    VoicePreset("onyx", "OpenAI Onyx (Male)", "male", "multi", "openai"),
]

EMOTION_PROSODY = {
    "Neutral": (1.0, 0.0),
    "Cheerful": (1.06, 1.2),
    "Dramatic": (0.95, -0.8),
    "Calm": (0.92, -0.5),
    "Emotional": (0.97, 0.6),
}


class TTSService:
    """Text-to-Speech synthesis with Khmer Natural TTS, emotion-aware prosody, speed/pitch/volume DSP, and subtitle timing sync."""

    def __init__(
        self,
        cfg: AppConfig,
        ffmpeg: FFmpegService,
        ai_client: OpenAICompatibleClient,
    ) -> None:
        self.cfg = cfg
        self.ffmpeg = ffmpeg
        self.ai_client = ai_client

    def list_voices(self) -> list[VoicePreset]:
        return list(DEFAULT_VOICES)

    def _write_fallback_tone_wav(self, text: str, output_wav: Path) -> Path:
        """Offline safe fallback when neither edge-tts nor OpenAI TTS is reachable."""
        output_wav.parent.mkdir(parents=True, exist_ok=True)
        duration = max(0.8, min(8.0, len(text.split()) * 0.42))
        sr = 24000
        n_samples = int(sr * duration)
        with wave.open(str(output_wav), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(sr)
            frames = bytearray()
            for i in range(n_samples):
                t = i / sr
                env = min(1.0, t * 8.0) * min(1.0, (duration - t) * 8.0)
                val = int(1200 * env * math.sin(2 * math.pi * 220 * t))
                frames.extend(struct.pack("<h", val))
            wf.writeframes(bytes(frames))
        return output_wav

    def _synthesize_edge_tts_mp3(self, text: str, voice_id: str, output_mp3: Path) -> Path:
        import edge_tts  # type: ignore

        output_mp3.parent.mkdir(parents=True, exist_ok=True)

        async def _run() -> None:
            communicate = edge_tts.Communicate(text, voice_id)
            await communicate.save(str(output_mp3))

        loop = asyncio.new_event_loop()
        try:
            loop.run_until_complete(_run())
        finally:
            loop.close()
        return output_mp3

    def synthesize_text(
        self,
        text: str,
        output_wav: Path,
        voice_id: str = "km-KH-SreymomNeural",
        emotion: str = "Neutral",
        speed: float = 1.0,
        pitch_semitones: float = 0.0,
        volume: float = 1.0,
        target_duration_sec: float | None = None,
    ) -> Path:
        clean_text = text.strip()
        if not clean_text:
            raise ValueError("Cannot synthesize empty text.")

        emo_speed, emo_pitch = EMOTION_PROSODY.get(emotion, (1.0, 0.0))
        final_speed = speed * emo_speed
        final_pitch = pitch_semitones + emo_pitch

        raw_audio = output_wav.with_suffix(".raw.mp3")
        raw_ready = False

        if voice_id in {"alloy", "nova", "onyx", "shimmer", "echo", "fable"} and self.ai_client.is_configured:
            try:
                self.ai_client.synthesize_tts_api(clean_text, voice_id, raw_audio)
                raw_ready = raw_audio.exists()
            except Exception as exc:
                logger.warning("OpenAI TTS failed (%s), falling back to Edge TTS.", exc)

        if not raw_ready:
            edge_voice = voice_id if "Neural" in voice_id else self.cfg.default_voice
            try:
                self._synthesize_edge_tts_mp3(clean_text, edge_voice, raw_audio)
                raw_ready = raw_audio.exists() and raw_audio.stat().st_size > 0
            except Exception as exc:
                logger.warning("Edge TTS failed (%s), using offline fallback waveform.", exc)

        if not raw_ready:
            raw_wav = output_wav.with_suffix(".fallback.wav")
            self._write_fallback_tone_wav(clean_text, raw_wav)
            source_for_dsp = raw_wav
        else:
            source_for_dsp = raw_audio

        try:
            self.ffmpeg.process_audio_dsp(
                source_for_dsp,
                output_wav,
                speed=final_speed,
                pitch_semitones=final_pitch,
                volume=volume,
                target_duration_sec=target_duration_sec,
            )
        finally:
            if raw_audio.exists():
                raw_audio.unlink(missing_ok=True)
            fb = output_wav.with_suffix(".fallback.wav")
            if fb.exists():
                fb.unlink(missing_ok=True)

        return output_wav

    def synthesize_rows(
        self,
        all_rows: list[TranscriptRow],
        target_row_ids: set[int] | None,
        work_dir: Path,
        total_duration_sec: float,
        default_voice: str = "km-KH-SreymomNeural",
        emotion: str = "Neutral",
        speed: float = 1.0,
        pitch_semitones: float = 0.0,
        volume: float = 1.0,
        sync_timing: bool = True,
        progress_cb: Callable[[int, str], None] | None = None,
    ) -> tuple[list[TranscriptRow], Path]:
        clips_dir = work_dir / "voice_clips"
        clips_dir.mkdir(parents=True, exist_ok=True)

        selected = [
            r
            for r in all_rows
            if target_row_ids is None or r.id in target_row_ids
        ]
        total = max(1, len(selected))

        for idx, row in enumerate(selected, start=1):
            text = (row.translated_text or row.original_text).strip()
            if not text:
                continue
            if progress_cb:
                progress_cb(int((idx - 1) * 85 / total), f"Synthesizing voice for row #{row.id}...")
            clip_path = clips_dir / f"row_{row.id:04d}.wav"
            slot_dur = max(0.3, row.end_sec - row.start_sec) if sync_timing else None
            voice_to_use = row.voice or default_voice
            self.synthesize_text(
                text=text,
                output_wav=clip_path,
                voice_id=voice_to_use,
                emotion=emotion,
                speed=speed,
                pitch_semitones=pitch_semitones,
                volume=volume,
                target_duration_sec=slot_dur,
            )
            row.audio_path = str(clip_path)
            row.status = "Voice Ready"

        if progress_cb:
            progress_cb(90, "Mixing synchronized AI voice track...")

        segment_clips = [
            (r.start_sec, Path(r.audio_path))
            for r in all_rows
            if r.audio_path and Path(r.audio_path).exists()
        ]
        max_end = max([total_duration_sec] + [r.end_sec for r in all_rows] + [1.0])
        master_voice_wav = work_dir / "master_ai_voice.wav"
        self.ffmpeg.build_synced_voice_track(segment_clips, max_end, master_voice_wav)

        if progress_cb:
            progress_cb(100, "AI voice track synchronized.")

        return all_rows, master_voice_wav
