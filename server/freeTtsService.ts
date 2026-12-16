import googleTTS from "google-tts-api";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import { convertAudioBufferToWavBuffer } from "./ffmpegService.ts";
import { TEMP_UPLOADS } from "./storage.ts";

export interface FreeSpeechOptions {
  text: string;
  voiceName?: string;
  targetLanguage?: string;
  gender?: "auto" | "female" | "male" | "custom";
}

const NEURAL_VOICE_IDS = new Set([
  "km-KH-SreymomNeural",
  "km-KH-PisethNeural",
  "en-US-JennyNeural",
  "en-US-GuyNeural",
  "th-TH-PremwadeeNeural",
  "th-TH-NiwatNeural",
  "vi-VN-HoaiMyNeural",
  "vi-VN-NamMinhNeural",
  "zh-CN-XiaoxiaoNeural",
  "zh-CN-YunxiNeural",
  "ja-JP-NanamiNeural",
  "ja-JP-KeitaNeural",
  "ko-KR-SunHiNeural",
  "ko-KR-InJoonNeural",
]);

function detectLangFromTextOrHint(text: string, hintLang?: string): string {
  if (/[\u1780-\u17FF]/.test(text)) return "km";
  if (/[\u0E00-\u0E7F]/.test(text)) return "th";
  if (/[\u3040-\u30FF]/.test(text)) return "ja";
  if (/[\uAC00-\uD7AF]/.test(text)) return "ko";
  if (/[\u4E00-\u9FFF]/.test(text)) return "zh-CN";
  const cleanHint = (hintLang || "km").toLowerCase();
  if (cleanHint === "zh") return "zh-CN";
  return cleanHint || "km";
}

function resolveNeuralVoice(options: FreeSpeechOptions): string {
  const { voiceName, text, targetLanguage, gender } = options;
  if (voiceName && NEURAL_VOICE_IDS.has(voiceName)) {
    return voiceName;
  }

  // Map Gemini voice names or auto gender hints cleanly to Free Neural equivalents
  const isMale =
    gender === "male" ||
    voiceName === "Puck" ||
    voiceName === "Charon" ||
    voiceName === "Fenrir";

  const lang = detectLangFromTextOrHint(text, targetLanguage);
  switch (lang) {
    case "km":
      return isMale ? "km-KH-PisethNeural" : "km-KH-SreymomNeural";
    case "en":
      return isMale ? "en-US-GuyNeural" : "en-US-JennyNeural";
    case "th":
      return isMale ? "th-TH-NiwatNeural" : "th-TH-PremwadeeNeural";
    case "vi":
      return isMale ? "vi-VN-NamMinhNeural" : "vi-VN-HoaiMyNeural";
    case "zh-CN":
    case "zh":
      return isMale ? "zh-CN-YunxiNeural" : "zh-CN-XiaoxiaoNeural";
    case "ja":
      return isMale ? "ja-JP-KeitaNeural" : "ja-JP-NanamiNeural";
    case "ko":
      return isMale ? "ko-KR-InJoonNeural" : "ko-KR-SunHiNeural";
    default:
      return isMale ? "km-KH-PisethNeural" : "km-KH-SreymomNeural";
  }
}

function splitTextChunks(text: string, maxLen = 1200): string[] {
  const clean = text.trim();
  if (clean.length <= maxLen) return [clean];
  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < clean.length) {
    if (cursor + maxLen >= clean.length) {
      chunks.push(clean.slice(cursor).trim());
      break;
    }
    const slice = clean.slice(cursor, cursor + maxLen);
    const breakIdx = Math.max(
      slice.lastIndexOf("។"),
      slice.lastIndexOf("."),
      slice.lastIndexOf("\n"),
      slice.lastIndexOf(" ")
    );
    const end = breakIdx > maxLen * 0.4 ? cursor + breakIdx + 1 : cursor + maxLen;
    const part = clean.slice(cursor, end).trim();
    if (part) chunks.push(part);
    cursor = end;
  }
  return chunks.filter(Boolean);
}

async function synthesizeEdgeChunkMp3(
  text: string,
  neuralVoice: string
): Promise<Buffer> {
  const tts = new MsEdgeTTS();
  try {
    await tts.setMetadata(
      neuralVoice,
      OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3
    );
    const { audioStream } = tts.toStream(text);
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("Free Neural TTS request timed out."));
      }, 12000);
      audioStream.on("data", (chunk: Buffer) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      audioStream.on("end", () => {
        clearTimeout(timer);
        resolve();
      });
      audioStream.on("close", () => {
        clearTimeout(timer);
        resolve();
      });
      audioStream.on("error", (err: Error) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    const combined = Buffer.concat(chunks);
    if (combined.length < 128) {
      throw new Error("Free Neural TTS returned empty audio stream.");
    }
    return combined;
  } finally {
    try {
      tts.close();
    } catch {
      // ignore socket close cleanup error
    }
  }
}

async function synthesizeGoogleFreeMp3(
  text: string,
  langHint?: string
): Promise<Buffer> {
  const lang = detectLangFromTextOrHint(text, langHint);
  const parts = await googleTTS.getAllAudioBase64(text, {
    lang,
    slow: false,
    host: "https://translate.google.com",
    timeout: 10000,
    splitPunct: ",.?!។\n",
  });
  const buffers = parts.map((p) => Buffer.from(p.base64, "base64"));
  const combined = Buffer.concat(buffers);
  if (combined.length < 128) {
    throw new Error("Google Free TTS returned empty audio.");
  }
  return combined;
}

export async function generateFreeSpeechMp3Buffer(
  options: FreeSpeechOptions
): Promise<Buffer> {
  const cleaned = options.text.trim().slice(0, 6000);
  if (!cleaned) {
    throw new Error("No text provided for Free AI Voice synthesis.");
  }

  let mp3Buffer: Buffer | null = null;

  if (options.voiceName !== "gtts-free") {
    const neuralVoice = resolveNeuralVoice(options);
    try {
      const textChunks = splitTextChunks(cleaned, 1200);
      const audioParts: Buffer[] = [];
      for (const chunk of textChunks) {
        audioParts.push(await synthesizeEdgeChunkMp3(chunk, neuralVoice));
      }
      mp3Buffer = Buffer.concat(audioParts);
    } catch {
      // Automatic fallback to Google Free TTS if Edge Neural TTS fails
      mp3Buffer = null;
    }
  }

  if (!mp3Buffer) {
    mp3Buffer = await synthesizeGoogleFreeMp3(cleaned, options.targetLanguage);
  }

  return mp3Buffer;
}

export async function generateFreeSpeechWavBuffer(
  options: FreeSpeechOptions
): Promise<Buffer> {
  const mp3Buffer = await generateFreeSpeechMp3Buffer(options);
  return convertAudioBufferToWavBuffer(mp3Buffer, ".mp3", TEMP_UPLOADS);
}
