import { execFile } from "child_process";
import fs from "fs";
import path from "path";
import { promisify } from "util";
import { generateSpeechWavBuffer } from "./aiService.ts";
import { generateFreeSpeechWavBuffer } from "./freeTtsService.ts";
import { ensureDirectories, OUTPUT_ROOT, TEMP_UPLOADS } from "./storage.ts";
import type { ClonedVoiceModel, VoiceAcousticProfile } from "./types.ts";

const execFileAsync = promisify(execFile);

export const VOICE_MODELS_ROOT = path.join(OUTPUT_ROOT, "_voice_models");
const VALID_MODEL_ID = /^[a-zA-Z0-9_-]{3,80}$/;

function ensureVoiceModelsDir(): void {
  ensureDirectories();
  if (!fs.existsSync(VOICE_MODELS_ROOT)) {
    fs.mkdirSync(VOICE_MODELS_ROOT, { recursive: true });
  }
}

function getModelDir(id: string): string {
  if (!VALID_MODEL_ID.test(id)) {
    throw Object.assign(new Error("Invalid voice model ID."), { status: 400 });
  }
  return path.join(VOICE_MODELS_ROOT, path.basename(id));
}

function clamp(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

async function probeAudioDurationSec(audioPath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      audioPath,
    ]);
    const dur = Number(stdout.trim());
    return Number.isFinite(dur) && dur > 0 ? Number(dur.toFixed(2)) : 0;
  } catch {
    return 0;
  }
}

async function detectMeanVolumeDb(wavPath: string): Promise<number> {
  try {
    const { stderr } = await execFileAsync("ffmpeg", [
      "-hide_banner",
      "-i",
      wavPath,
      "-af",
      "volumedetect",
      "-f",
      "null",
      "-",
    ]);
    const match = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i);
    if (match) {
      const val = Number(match[1]);
      if (Number.isFinite(val)) return Number(val.toFixed(1));
    }
  } catch {
    // Fallback if volumedetect fails on very short clips
  }
  return -20.0;
}

/**
 * Estimates fundamental vocal pitch (Hz) from a 24kHz mono 16-bit PCM WAV buffer
 * via autocorrelation across voiced frames in the human speech range (75Hz - 340Hz).
 */
function estimatePitchFromWav(wavPath: string): number {
  try {
    const buf = fs.readFileSync(wavPath);
    if (buf.length < 44 + 2400) return 165;

    // Locate "data" chunk
    let offset = 12;
    let dataOffset = 44;
    let dataSize = buf.length - 44;
    while (offset + 8 <= buf.length) {
      const chunkId = buf.toString("ascii", offset, offset + 4);
      const chunkLen = buf.readUInt32LE(offset + 4);
      if (chunkId === "data") {
        dataOffset = offset + 8;
        dataSize = Math.min(chunkLen, buf.length - dataOffset);
        break;
      }
      offset += 8 + chunkLen;
    }

    const sampleRate = 24000;
    const totalSamples = Math.min(Math.floor(dataSize / 2), sampleRate * 12);
    const samples = new Float32Array(totalSamples);
    for (let i = 0; i < totalSamples; i++) {
      samples[i] = buf.readInt16LE(dataOffset + i * 2) / 32768;
    }

    const frameSize = 1024;
    const hopSize = 512;
    const minLag = Math.floor(sampleRate / 340); // ~70 samples (340 Hz)
    const maxLag = Math.floor(sampleRate / 75); // ~320 samples (75 Hz)
    const framePitches: number[] = [];

    for (let start = 0; start + frameSize < totalSamples; start += hopSize) {
      let energy = 0;
      for (let i = 0; i < frameSize; i++) {
        const s = samples[start + i];
        energy += s * s;
      }
      const rms = Math.sqrt(energy / frameSize);
      if (rms < 0.015) continue; // skip silence

      let bestLag = -1;
      let bestCorr = 0;
      for (let lag = minLag; lag <= maxLag; lag++) {
        let corr = 0;
        let normA = 0;
        let normB = 0;
        for (let i = 0; i < frameSize - lag; i++) {
          const a = samples[start + i];
          const b = samples[start + i + lag];
          corr += a * b;
          normA += a * a;
          normB += b * b;
        }
        const denom = Math.sqrt(normA * normB);
        const normalized = denom > 0 ? corr / denom : 0;
        if (normalized > bestCorr) {
          bestCorr = normalized;
          bestLag = lag;
        }
      }
      if (bestLag > 0 && bestCorr > 0.45) {
        framePitches.push(sampleRate / bestLag);
      }
    }

    if (framePitches.length === 0) return 165;
    framePitches.sort((a, b) => a - b);
    const median = framePitches[Math.floor(framePitches.length / 2)];
    return Math.round(clamp(median, 80, 320, 165));
  } catch {
    return 165;
  }
}

function describeAcousticTone(pitchHz: number): string {
  if (pitchHz < 130) return "Deep baritone vocal register";
  if (pitchHz < 165) return "Warm mid-low vocal timbre";
  if (pitchHz < 215) return "Balanced expressive mid-range voice";
  return "Clear bright soprano/alto register";
}

export async function normalizeAndAnalyzeSample(
  inputPath: string,
  outputWavPath: string
): Promise<{ durationSec: number; acousticProfile: VoiceAcousticProfile }> {
  await execFileAsync("ffmpeg", [
    "-y",
    "-i",
    inputPath,
    "-vn",
    "-af",
    "highpass=f=70,lowpass=f=10500",
    "-ar",
    "24000",
    "-ac",
    "1",
    "-c:a",
    "pcm_s16le",
    outputWavPath,
  ]);

  const durationSec = await probeAudioDurationSec(outputWavPath);
  const meanVolumeDb = await detectMeanVolumeDb(outputWavPath);
  const estimatedPitchHz = estimatePitchFromWav(outputWavPath);

  return {
    durationSec,
    acousticProfile: {
      estimatedPitchHz,
      meanVolumeDb,
      toneDescription: describeAcousticTone(estimatedPitchHz),
    },
  };
}

export function listVoiceCloneModels(): ClonedVoiceModel[] {
  ensureVoiceModelsDir();
  const entries = fs.readdirSync(VOICE_MODELS_ROOT, { withFileTypes: true });
  const models: ClonedVoiceModel[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const metaPath = path.join(VOICE_MODELS_ROOT, entry.name, "model.json");
    if (!fs.existsSync(metaPath)) continue;
    try {
      const parsed = JSON.parse(
        fs.readFileSync(metaPath, "utf-8")
      ) as ClonedVoiceModel;
      models.push(parsed);
    } catch {
      // Skip malformed model record
    }
  }
  return models.sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );
}

export function getVoiceCloneModel(id: string): ClonedVoiceModel | null {
  try {
    const metaPath = path.join(getModelDir(id), "model.json");
    if (!fs.existsSync(metaPath)) return null;
    return JSON.parse(fs.readFileSync(metaPath, "utf-8")) as ClonedVoiceModel;
  } catch {
    return null;
  }
}

export function getVoiceCloneSamplePath(id: string): string | null {
  const model = getVoiceCloneModel(id);
  if (!model) return null;
  const full = path.join(
    getModelDir(id),
    path.basename(model.sampleFilename || "sample.wav")
  );
  return fs.existsSync(full) ? full : null;
}

export async function createVoiceCloneModel(params: {
  name: string;
  language: string;
  gender: "female" | "male";
  baseVoice?: string;
  similarity?: number;
  stability?: number;
  pitchShiftSemitones?: number;
  styleExaggeration?: number;
  consentConfirmed: boolean;
  uploadedTempPath: string;
}): Promise<ClonedVoiceModel> {
  if (!params.consentConfirmed) {
    throw Object.assign(
      new Error(
        "Explicit speaker authorization and consent confirmation is required before cloning a voice."
      ),
      { status: 400 }
    );
  }
  const cleanName = params.name.trim().slice(0, 80);
  if (!cleanName) {
    throw Object.assign(new Error("Voice model name is required."), {
      status: 400,
    });
  }

  ensureVoiceModelsDir();
  const id = `vclone_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const modelDir = getModelDir(id);
  fs.mkdirSync(modelDir, { recursive: true });

  const sampleFilename = "sample.wav";
  const sampleWavPath = path.join(modelDir, sampleFilename);

  try {
    const { durationSec, acousticProfile } = await normalizeAndAnalyzeSample(
      params.uploadedTempPath,
      sampleWavPath
    );

    if (durationSec < 0.5) {
      throw Object.assign(
        new Error(
          "Audio sample is too short. Please record or upload at least 2 seconds of clear speech."
        ),
        { status: 400 }
      );
    }

    const resolvedGender: "female" | "male" =
      params.gender === "male" ? "male" : "female";
    const defaultBase = resolvedGender === "male" ? "Charon" : "Kore";
    const now = new Date().toISOString();

    const model: ClonedVoiceModel = {
      id,
      name: cleanName,
      language: (params.language || "km").slice(0, 16),
      gender: resolvedGender,
      baseVoice: params.baseVoice?.trim() || defaultBase,
      sampleFilename,
      sampleDurationSec: durationSec,
      similarity: clamp(Number(params.similarity), 0.1, 1.0, 0.85),
      stability: clamp(Number(params.stability), 0.1, 1.0, 0.72),
      pitchShiftSemitones: clamp(
        Number(params.pitchShiftSemitones),
        -6,
        6,
        0
      ),
      styleExaggeration: clamp(Number(params.styleExaggeration), 0, 1.0, 0.35),
      consentConfirmed: true,
      consentTimestamp: now,
      acousticProfile,
      createdAt: now,
      updatedAt: now,
    };

    fs.writeFileSync(
      path.join(modelDir, "model.json"),
      JSON.stringify(model, null, 2),
      "utf-8"
    );
    return model;
  } catch (err) {
    if (fs.existsSync(modelDir)) {
      fs.rmSync(modelDir, { recursive: true, force: true });
    }
    throw err;
  }
}

export async function updateVoiceCloneModel(
  id: string,
  patch: Partial<{
    name: string;
    language: string;
    gender: "female" | "male";
    baseVoice: string;
    similarity: number;
    stability: number;
    pitchShiftSemitones: number;
    styleExaggeration: number;
    uploadedTempPath: string;
  }>
): Promise<ClonedVoiceModel> {
  const existing = getVoiceCloneModel(id);
  if (!existing) {
    throw Object.assign(new Error("Voice model not found."), { status: 404 });
  }

  const modelDir = getModelDir(id);
  const updated: ClonedVoiceModel = {
    ...existing,
    name: patch.name?.trim() ? patch.name.trim().slice(0, 80) : existing.name,
    language: patch.language?.trim()
      ? patch.language.trim().slice(0, 16)
      : existing.language,
    gender:
      patch.gender === "male" || patch.gender === "female"
        ? patch.gender
        : existing.gender,
    baseVoice: patch.baseVoice?.trim() || existing.baseVoice,
    similarity:
      patch.similarity !== undefined
        ? clamp(Number(patch.similarity), 0.1, 1.0, existing.similarity)
        : existing.similarity,
    stability:
      patch.stability !== undefined
        ? clamp(Number(patch.stability), 0.1, 1.0, existing.stability)
        : existing.stability,
    pitchShiftSemitones:
      patch.pitchShiftSemitones !== undefined
        ? clamp(
            Number(patch.pitchShiftSemitones),
            -6,
            6,
            existing.pitchShiftSemitones
          )
        : existing.pitchShiftSemitones,
    styleExaggeration:
      patch.styleExaggeration !== undefined
        ? clamp(
            Number(patch.styleExaggeration),
            0,
            1.0,
            existing.styleExaggeration
          )
        : existing.styleExaggeration,
    updatedAt: new Date().toISOString(),
  };

  if (patch.uploadedTempPath && fs.existsSync(patch.uploadedTempPath)) {
    const sampleWavPath = path.join(modelDir, updated.sampleFilename || "sample.wav");
    const { durationSec, acousticProfile } = await normalizeAndAnalyzeSample(
      patch.uploadedTempPath,
      sampleWavPath
    );
    updated.sampleDurationSec = durationSec;
    updated.acousticProfile = acousticProfile;
  }

  fs.writeFileSync(
    path.join(modelDir, "model.json"),
    JSON.stringify(updated, null, 2),
    "utf-8"
  );
  return updated;
}

export function deleteVoiceCloneModel(id: string): boolean {
  const existing = getVoiceCloneModel(id);
  if (!existing) return false;
  const modelDir = getModelDir(id);
  if (fs.existsSync(modelDir)) {
    fs.rmSync(modelDir, { recursive: true, force: true });
  }
  return true;
}

/**
 * Applies real FFmpeg vocal timbre, pitch alignment, stability compression,
 * and acoustic matching to shape a synthesized WAV toward a cloned voice model.
 */
async function applyCloneAcousticShaping(params: {
  rawWavBuffer: Buffer;
  model: ClonedVoiceModel;
  similarity: number;
  stability: number;
  pitchShiftSemitones: number;
  styleExaggeration: number;
  speed: number;
}): Promise<{ wavBuffer: Buffer; durationSec: number }> {
  ensureDirectories();
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const tmpIn = path.join(TEMP_UPLOADS, `vclone_in_${suffix}.wav`);
  const tmpOut = path.join(TEMP_UPLOADS, `vclone_out_${suffix}.wav`);

  try {
    fs.writeFileSync(tmpIn, params.rawWavBuffer);

    // Combine explicit pitch shift with subtle similarity-weighted register alignment
    // toward the recorded reference sample's measured pitch.
    const nominalBaseHz = params.model.gender === "male" ? 130 : 205;
    const sampleHz = params.model.acousticProfile?.estimatedPitchHz || nominalBaseHz;
    const rawRatio = sampleHz / nominalBaseHz;
    const autoSemitones = clamp(12 * Math.log2(rawRatio), -3.5, 3.5, 0);
    const blendedSemitones = clamp(
      params.pitchShiftSemitones + autoSemitones * (params.similarity * 0.45),
      -6.5,
      6.5,
      0
    );

    const pitchFactor = Math.pow(2, blendedSemitones / 12);
    const safeSpeed = clamp(params.speed, 0.6, 1.8, 1.0);
    const filterChain: string[] = [];

    // Pitch shift while preserving speaking speed
    if (Math.abs(blendedSemitones) > 0.08) {
      const shiftedRate = Math.round(24000 * pitchFactor);
      const tempoComp = clamp(safeSpeed / pitchFactor, 0.5, 2.0, 1.0);
      filterChain.push(
        `asetrate=${shiftedRate}`,
        "aresample=24000",
        `atempo=${tempoComp.toFixed(3)}`
      );
    } else if (Math.abs(safeSpeed - 1.0) > 0.02) {
      filterChain.push(`atempo=${safeSpeed.toFixed(3)}`);
    }

    // Timbre / presence shaping scaled by similarity & style exaggeration
    const presenceGainDb = Number(
      ((params.similarity - 0.5) * 3.0 + params.styleExaggeration * 2.2).toFixed(2)
    );
    const warmthGainDb = Number(
      ((sampleHz < 165 ? 2.0 : -0.8) * params.similarity).toFixed(2)
    );
    if (Math.abs(warmthGainDb) > 0.2) {
      filterChain.push(`equalizer=f=240:t=q:w=1.1:g=${warmthGainDb}`);
    }
    if (Math.abs(presenceGainDb) > 0.2) {
      filterChain.push(`equalizer=f=2800:t=q:w=1.2:g=${presenceGainDb}`);
    }

    // Higher stability -> smoother dynamic range via gentle speech compression
    if (params.stability >= 0.45) {
      const ratio = (1.5 + params.stability * 2.5).toFixed(2);
      filterChain.push(
        `acompressor=threshold=-20dB:ratio=${ratio}:attack=12:release=140:makeup=1.5`
      );
    }

    filterChain.push("highpass=f=65");

    await execFileAsync("ffmpeg", [
      "-y",
      "-i",
      tmpIn,
      "-af",
      filterChain.join(","),
      "-ar",
      "24000",
      "-ac",
      "1",
      "-c:a",
      "pcm_s16le",
      tmpOut,
    ]);

    const wavBuffer = fs.readFileSync(tmpOut);
    const durationSec = await probeAudioDurationSec(tmpOut);
    return { wavBuffer, durationSec };
  } finally {
    if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn);
    if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
  }
}

export async function synthesizeWithClonedVoiceModel(params: {
  model: ClonedVoiceModel;
  text: string;
  ttsProvider?: "gemini" | "free";
  similarity?: number;
  stability?: number;
  pitchShiftSemitones?: number;
  styleExaggeration?: number;
  baseVoice?: string;
  speed?: number;
}): Promise<{ wavBuffer: Buffer; durationSec: number }> {
  const similarity = clamp(
    params.similarity ?? params.model.similarity,
    0.1,
    1.0,
    params.model.similarity
  );
  const stability = clamp(
    params.stability ?? params.model.stability,
    0.1,
    1.0,
    params.model.stability
  );
  const pitchShiftSemitones = clamp(
    params.pitchShiftSemitones ?? params.model.pitchShiftSemitones,
    -6,
    6,
    params.model.pitchShiftSemitones
  );
  const styleExaggeration = clamp(
    params.styleExaggeration ?? params.model.styleExaggeration,
    0,
    1.0,
    params.model.styleExaggeration
  );
  const baseVoice = params.baseVoice?.trim() || params.model.baseVoice;
  const speed = clamp(params.speed ?? 1.0, 0.6, 1.8, 1.0);

  const tone =
    params.model.acousticProfile?.toneDescription ||
    (params.model.gender === "male"
      ? "Warm expressive male voice"
      : "Clear natural female voice");
  const stabilityCue =
    stability >= 0.75
      ? "steady, consistent, controlled studio pacing"
      : stability <= 0.4
        ? "lively, varied, spontaneous inflection"
        : "balanced natural pacing";
  const expressivenessCue =
    styleExaggeration >= 0.65
      ? "rich dramatic emotional emphasis"
      : styleExaggeration <= 0.2
        ? "calm neutral understated delivery"
        : "natural conversational warmth";

  const styleInstruction = `${tone}, ${stabilityCue}, ${expressivenessCue} (target vocal match ${Math.round(
    similarity * 100
  )}%)`;

  const useGeminiTts = params.ttsProvider === "gemini";
  let rawWavBuffer: Buffer;
  if (!useGeminiTts) {
    rawWavBuffer = await generateFreeSpeechWavBuffer({
      text: params.text,
      voiceName: baseVoice,
      targetLanguage: params.model.language || "km",
      gender: params.model.gender,
    });
  } else {
    try {
      rawWavBuffer = await generateSpeechWavBuffer({
        text: params.text,
        voiceName: baseVoice,
        style: styleInstruction,
      });
    } catch {
      rawWavBuffer = await generateFreeSpeechWavBuffer({
        text: params.text,
        voiceName: baseVoice,
        targetLanguage: params.model.language || "km",
        gender: params.model.gender,
      });
    }
  }

  return applyCloneAcousticShaping({
    rawWavBuffer,
    model: params.model,
    similarity,
    stability,
    pitchShiftSemitones,
    styleExaggeration,
    speed,
  });
}
