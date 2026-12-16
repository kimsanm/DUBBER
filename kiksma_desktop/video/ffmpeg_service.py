from __future__ import annotations

import json
import logging
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

from database.models import TranscriptRow
from subtitles.subtitle_service import export_subtitles_file

logger = logging.getLogger(__name__)


@dataclass
class VideoMetadata:
    duration_sec: float
    width: int
    height: int
    has_audio: bool
    codec_name: str
    fps: float


class FFmpegService:
    """Wrapper around FFmpeg and FFprobe with safe subprocess execution."""

    def __init__(self, ffmpeg_path: str = "ffmpeg", ffprobe_path: str = "ffprobe") -> None:
        self.ffmpeg_path = ffmpeg_path
        self.ffprobe_path = ffprobe_path

    def check_available(self) -> tuple[bool, bool]:
        return (
            shutil.which(self.ffmpeg_path) is not None or Path(self.ffmpeg_path).exists(),
            shutil.which(self.ffprobe_path) is not None or Path(self.ffprobe_path).exists(),
        )

    def _run(self, cmd: list[str]) -> subprocess.CompletedProcess[str]:
        logger.debug("Running command: %s", " ".join(cmd))
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"FFmpeg command failed ({proc.returncode}): {proc.stderr.strip()}")
        return proc

    def probe_video(self, video_path: Path | str) -> VideoMetadata:
        src = Path(video_path)
        if not src.exists():
            raise FileNotFoundError(f"Video file not found: {src}")

        cmd = [
            self.ffprobe_path,
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            str(src),
        ]
        proc = self._run(cmd)
        payload = json.loads(proc.stdout or "{}")
        streams = payload.get("streams", [])
        fmt = payload.get("format", {})

        v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
        a_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)

        duration = float(fmt.get("duration") or (v_stream or {}).get("duration") or 0.0)
        width = int((v_stream or {}).get("width") or 1080)
        height = int((v_stream or {}).get("height") or 1920)
        codec_name = str((v_stream or {}).get("codec_name") or "h264")
        fps = 30.0
        rate_str = str((v_stream or {}).get("r_frame_rate") or "30/1")
        if "/" in rate_str:
            num, den = rate_str.split("/", maxsplit=1)
            if float(den or 1) > 0:
                fps = round(float(num or 30) / float(den or 1), 2)

        return VideoMetadata(
            duration_sec=duration,
            width=width,
            height=height,
            has_audio=a_stream is not None,
            codec_name=codec_name,
            fps=fps,
        )

    def get_audio_duration(self, audio_path: Path | str) -> float:
        src = Path(audio_path)
        if not src.exists():
            return 0.0
        cmd = [
            self.ffprobe_path,
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            str(src),
        ]
        proc = self._run(cmd)
        payload = json.loads(proc.stdout or "{}")
        return float((payload.get("format") or {}).get("duration") or 0.0)

    def extract_audio_wav(
        self,
        video_path: Path | str,
        output_wav: Path | str,
        sample_rate: int = 16000,
    ) -> Path:
        out = Path(output_wav)
        out.parent.mkdir(parents=True, exist_ok=True)
        cmd = [
            self.ffmpeg_path,
            "-y",
            "-i",
            str(video_path),
            "-vn",
            "-acodec",
            "pcm_s16le",
            "-ar",
            str(sample_rate),
            "-ac",
            "1",
            str(out),
        ]
        self._run(cmd)
        return out

    def process_audio_dsp(
        self,
        input_audio: Path | str,
        output_wav: Path | str,
        speed: float = 1.0,
        pitch_semitones: float = 0.0,
        volume: float = 1.0,
        target_duration_sec: float | None = None,
    ) -> Path:
        out = Path(output_wav)
        out.parent.mkdir(parents=True, exist_ok=True)

        filters: list[str] = []
        pitch_factor = 2.0 ** (max(-12.0, min(12.0, pitch_semitones)) / 12.0)
        if abs(pitch_factor - 1.0) > 0.01:
            sample_rate = 24000
            filters.append(f"asetrate={int(round(sample_rate * pitch_factor))}")
            filters.append(f"aresample={sample_rate}")
            effective_speed = speed / pitch_factor
        else:
            effective_speed = speed

        if target_duration_sec and target_duration_sec > 0.15:
            actual_dur = self.get_audio_duration(input_audio)
            if actual_dur > target_duration_sec * 1.05:
                effective_speed *= min(1.85, actual_dur / target_duration_sec)

        effective_speed = max(0.5, min(2.2, effective_speed))
        # Chain atempo filters if outside 0.5..2.0
        rem_speed = effective_speed
        while rem_speed > 2.0:
            filters.append("atempo=2.0")
            rem_speed /= 2.0
        while rem_speed < 0.5:
            filters.append("atempo=0.5")
            rem_speed /= 0.5
        if abs(rem_speed - 1.0) > 0.01:
            filters.append(f"atempo={rem_speed:.4f}")

        if abs(volume - 1.0) > 0.01:
            filters.append(f"volume={max(0.0, min(3.0, volume)):.3f}")

        cmd = [self.ffmpeg_path, "-y", "-i", str(input_audio)]
        if filters:
            cmd.extend(["-af", ",".join(filters)])
        cmd.extend(["-ar", "24000", "-ac", "1", "-c:a", "pcm_s16le", str(out)])
        self._run(cmd)
        return out

    def build_synced_voice_track(
        self,
        segment_clips: list[tuple[float, Path]],
        total_duration_sec: float,
        output_wav: Path | str,
    ) -> Path:
        """Place synthesized segment WAV files onto exact subtitle timestamps."""
        out = Path(output_wav)
        out.parent.mkdir(parents=True, exist_ok=True)
        valid = [(max(0.0, start), p) for start, p in segment_clips if p.exists()]
        if not valid:
            # Generate silence track
            cmd = [
                self.ffmpeg_path,
                "-y",
                "-f",
                "lavfi",
                "-i",
                "anullsrc=channel_layout=mono:sample_rate=24000",
                "-t",
                f"{max(1.0, total_duration_sec):.3f}",
                "-c:a",
                "pcm_s16le",
                str(out),
            ]
            self._run(cmd)
            return out

        cmd = [
            self.ffmpeg_path,
            "-y",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=channel_layout=mono:sample_rate=24000",
        ]
        filter_parts: list[str] = ["[0:a]atrim=duration=" + f"{max(1.0, total_duration_sec):.3f}[base]"]
        mix_labels = ["[base]"]

        for idx, (start_sec, clip_path) in enumerate(valid, start=1):
            cmd.extend(["-i", str(clip_path)])
            delay_ms = int(round(start_sec * 1000))
            lbl = f"[seg{idx}]"
            filter_parts.append(f"[{idx}:a]adelay={delay_ms}|{delay_ms}{lbl}")
            mix_labels.append(lbl)

        filter_parts.append(
            f"{''.join(mix_labels)}amix=inputs={len(mix_labels)}:duration=first:normalize=0[outa]"
        )
        cmd.extend(
            [
                "-filter_complex",
                ";".join(filter_parts),
                "-map",
                "[outa]",
                "-ar",
                "24000",
                "-ac",
                "1",
                "-c:a",
                "pcm_s16le",
                str(out),
            ]
        )
        self._run(cmd)
        return out

    def export_video(
        self,
        video_path: Path | str,
        output_path: Path | str,
        dubbed_audio_path: Path | str | None = None,
        bgm_path: Path | str | None = None,
        sfx_path: Path | str | None = None,
        mute_original: bool = True,
        original_volume: float = 0.25,
        dubbed_volume: float = 1.0,
        bgm_volume: float = 0.3,
        sfx_volume: float = 0.8,
        burn_subtitles_rows: list[TranscriptRow] | None = None,
        use_translated_subs: bool = True,
    ) -> Path:
        out = Path(output_path)
        out.parent.mkdir(parents=True, exist_ok=True)
        meta = self.probe_video(video_path)

        cmd = [self.ffmpeg_path, "-y", "-i", str(video_path)]
        audio_inputs: list[tuple[int, float]] = []
        next_idx = 1

        if not mute_original and meta.has_audio:
            audio_inputs.append((0, original_volume))

        if dubbed_audio_path and Path(dubbed_audio_path).exists():
            cmd.extend(["-i", str(dubbed_audio_path)])
            audio_inputs.append((next_idx, dubbed_volume))
            next_idx += 1

        if bgm_path and Path(bgm_path).exists():
            cmd.extend(["-i", str(bgm_path)])
            audio_inputs.append((next_idx, bgm_volume))
            next_idx += 1

        if sfx_path and Path(sfx_path).exists():
            cmd.extend(["-i", str(sfx_path)])
            audio_inputs.append((next_idx, sfx_volume))
            next_idx += 1

        filter_complex_parts: list[str] = []
        video_map = "0:v"

        srt_temp: Path | None = None
        if burn_subtitles_rows:
            srt_temp = out.with_suffix(".burn.srt")
            export_subtitles_file(
                burn_subtitles_rows,
                srt_temp,
                fmt="srt",
                use_translated=use_translated_subs,
            )
            escaped = str(srt_temp).replace("\\", "/").replace(":", "\\:")
            filter_complex_parts.append(
                f"[0:v]subtitles='{escaped}':force_style='FontName=Kantumruy Pro,FontSize=20,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,Outline=2'[vout]"
            )
            video_map = "[vout]"

        if audio_inputs:
            mix_labels: list[str] = []
            for idx, (inp_idx, vol) in enumerate(audio_inputs):
                lbl = f"[a{idx}]"
                filter_complex_parts.append(f"[{inp_idx}:a]volume={vol:.3f}{lbl}")
                mix_labels.append(lbl)
            if len(mix_labels) == 1:
                audio_map = mix_labels[0]
            else:
                filter_complex_parts.append(
                    f"{''.join(mix_labels)}amix=inputs={len(mix_labels)}:duration=first:normalize=0[aout]"
                )
                audio_map = "[aout]"
        else:
            audio_map = "0:a?"

        if filter_complex_parts:
            cmd.extend(["-filter_complex", ";".join(filter_complex_parts)])

        cmd.extend(["-map", video_map, "-map", audio_map])
        cmd.extend(["-c:v", "libx264", "-preset", "medium", "-crf", "20", "-c:a", "aac", "-b:a", "192k"])
        if out.suffix.lower() == ".mp4":
            cmd.extend(["-movflags", "+faststart"])
        cmd.append(str(out))

        try:
            self._run(cmd)
        finally:
            if srt_temp and srt_temp.exists():
                srt_temp.unlink(missing_ok=True)

        return out

    def detect_speech_segments(self, wav_path: Path | str, max_duration: float) -> list[tuple[float, float]]:
        """Use FFmpeg silencedetect to carve speech chunks cleanly for offline fallback."""
        src = Path(wav_path)
        if not src.exists():
            return [(0.0, max(2.0, min(5.0, max_duration or 5.0)))]

        cmd = [
            self.ffmpeg_path,
            "-i",
            str(src),
            "-af",
            "silencedetect=noise=-32dB:d=0.45",
            "-f",
            "null",
            "-",
        ]
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
        silences: list[tuple[float, float]] = []
        last_start: float | None = None
        for line in proc.stderr.splitlines():
            if "silence_start:" in line:
                try:
                    last_start = float(line.split("silence_start:")[-1].strip().split()[0])
                except ValueError:
                    last_start = None
            elif "silence_end:" in line and last_start is not None:
                try:
                    end_part = line.split("silence_end:")[-1].strip().split()[0]
                    silences.append((last_start, float(end_part)))
                except ValueError:
                    pass
                last_start = None

        dur = max_duration or self.get_audio_duration(src) or 5.0
        segments: list[tuple[float, float]] = []
        cursor = 0.0
        for s_start, s_end in silences:
            if s_start - cursor >= 0.45:
                segments.append((round(cursor, 2), round(s_start, 2)))
            cursor = max(cursor, s_end)
        if dur - cursor >= 0.45:
            segments.append((round(cursor, 2), round(dur, 2)))

        if not segments:
            step = 4.0
            t = 0.0
            while t < dur:
                segments.append((round(t, 2), round(min(dur, t + step), 2)))
                t += step
        return segments
