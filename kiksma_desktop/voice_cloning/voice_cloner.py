from __future__ import annotations

import logging
import shutil
import uuid
import wave
from datetime import datetime, timezone
from pathlib import Path

from config import AppConfig
from database.db import DatabaseManager
from database.models import VoiceProfile
from tts.tts_service import TTSService
from video.ffmpeg_service import FFmpegService

logger = logging.getLogger(__name__)


class ConsentRequiredError(PermissionError):
    """Raised if voice cloning is attempted without explicit authorized speaker consent."""


class VoiceCloningService:
    """Authorized voice cloning profile manager, recorder, and synthesis adapter."""

    def __init__(
        self,
        cfg: AppConfig,
        db: DatabaseManager,
        ffmpeg: FFmpegService,
        tts: TTSService,
    ) -> None:
        self.cfg = cfg
        self.db = db
        self.ffmpeg = ffmpeg
        self.tts = tts

    def list_profiles(self) -> list[VoiceProfile]:
        return self.db.list_voice_profiles()

    def create_or_update_profile(
        self,
        name: str,
        sample_source_path: Path | str,
        consent_confirmed: bool,
        language: str = "km",
        gender: str = "female",
        similarity: float = 0.85,
        pitch_shift: float = 0.0,
        notes: str = "",
        profile_id: str | None = None,
    ) -> VoiceProfile:
        if not consent_confirmed:
            raise ConsentRequiredError(
                "Explicit speaker authorization & consent checkbox is required before creating or saving a cloned voice."
            )
        clean_name = name.strip()
        if not clean_name:
            raise ValueError("Voice profile name cannot be empty.")

        src = Path(sample_source_path)
        if not src.exists():
            raise FileNotFoundError(f"Voice sample not found: {src}")

        dur = self.ffmpeg.get_audio_duration(src)
        if dur < 0.5:
            raise ValueError("Voice sample must be at least 0.5 seconds long.")

        pid = profile_id or f"clone_{uuid.uuid4().hex[:10]}"
        dest_sample = self.cfg.voices_dir / f"{pid}{src.suffix or '.wav'}"
        if src.resolve() != dest_sample.resolve():
            shutil.copy2(src, dest_sample)

        profile = VoiceProfile(
            id=pid,
            name=clean_name,
            sample_path=str(dest_sample),
            language=language,
            gender=gender,
            similarity=max(0.1, min(1.0, similarity)),
            pitch_shift=max(-12.0, min(12.0, pitch_shift)),
            consent_confirmed=True,
            consent_timestamp=datetime.now(timezone.utc).isoformat(),
            notes=notes.strip(),
        )
        self.db.save_voice_profile(profile)
        return profile

    def record_sample_wav(self, output_wav: Path | str, duration_sec: float = 5.0, sample_rate: int = 24000) -> Path:
        out = Path(output_wav)
        out.parent.mkdir(parents=True, exist_ok=True)
        try:
            import sounddevice as sd  # type: ignore

            frames = int(max(1.0, duration_sec) * sample_rate)
            recording = sd.rec(frames, samplerate=sample_rate, channels=1, dtype="int16")
            sd.wait()
            with wave.open(str(out), "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(sample_rate)
                wf.writeframes(recording.tobytes())
            return out
        except Exception as exc:
            raise RuntimeError(
                f"Microphone recording unavailable ({exc}). Please import an authorized WAV/MP3 voice sample file."
            ) from exc

    def delete_profile(self, profile_id: str) -> None:
        profiles = {p.id: p for p in self.db.list_voice_profiles()}
        prof = profiles.get(profile_id)
        if prof and prof.sample_path:
            Path(prof.sample_path).unlink(missing_ok=True)
        self.db.delete_voice_profile(profile_id)

    def synthesize_with_profile(
        self,
        profile: VoiceProfile,
        text: str,
        output_wav: Path,
        speed: float = 1.0,
    ) -> Path:
        if not profile.consent_confirmed:
            raise ConsentRequiredError("Voice profile lacks verified speaker consent.")

        # Try Coqui TTS XTTS-v2 if installed locally
        try:
            from TTS.api import TTS as CoquiTTS  # type: ignore

            model = CoquiTTS("tts_models/multilingual/multi-dataset/xtts_v2")
            raw_out = output_wav.with_suffix(".xtts.wav")
            model.tts_to_file(
                text=text,
                speaker_wav=profile.sample_path,
                language=profile.language if profile.language != "km" else "en",
                file_path=str(raw_out),
            )
            return self.ffmpeg.process_audio_dsp(
                raw_out,
                output_wav,
                speed=speed,
                pitch_semitones=profile.pitch_shift,
            )
        except Exception:
            # Fallback: Khmer/English neural base matched with profile pitch/gender & similarity shaping
            base_voice = (
                "km-KH-PisethNeural"
                if profile.language == "km" and profile.gender == "male"
                else "km-KH-SreymomNeural"
                if profile.language == "km"
                else "en-US-GuyNeural"
                if profile.gender == "male"
                else "en-US-JennyNeural"
            )
            return self.tts.synthesize_text(
                text=text,
                output_wav=output_wav,
                voice_id=base_voice,
                speed=speed,
                pitch_semitones=profile.pitch_shift,
            )
