import fs from "fs";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import type { EngineSettings, StoryRecapData, SubtitleSegment } from "./types.ts";
import {
  getOrderedKeyCandidates,
  getSingleSlotCandidate,
  type KeyCandidate,
  markKeyFailure,
  markKeySuccess,
} from "./keyPoolService.ts";

function createAiClientForKey(apiKey: string, apiVersion?: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    ...(apiVersion ? { apiVersion } : {}),
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

export function getAiClient(): GoogleGenAI {
  const candidates = getOrderedKeyCandidates();
  const first = candidates[0];
  if (!first) {
    throw new Error(
      "GEMINI_API_KEY is not configured. Add keys in the 10-Slot API Key Pool or Settings > Secrets."
    );
  }
  return createAiClientForKey(first.apiKey);
}

function classifyKeyError(
  err: unknown
): "not_found" | "invalid" | "cooldown" | "transient" | "other" {
  const status =
    typeof err === "object" && err !== null && "status" in err
      ? Number((err as { status?: number }).status)
      : 0;
  const msg = err instanceof Error ? err.message : String(err);

  const lowerMsg = msg.toLowerCase();
  if (status === 404 || msg.includes("NOT_FOUND")) {
    return "not_found";
  }
  if (
    status === 401 ||
    status === 403 ||
    /"code"\s*:\s*(401|403)\b/.test(msg) ||
    msg.includes("API_KEY_INVALID") ||
    msg.includes("UNAUTHENTICATED") ||
    msg.includes("PERMISSION_DENIED") ||
    lowerMsg.includes("api key not valid") ||
    lowerMsg.includes("api key expired") ||
    lowerMsg.includes("invalid api key")
  ) {
    return "invalid";
  }
  if (
    status === 429 ||
    /"code"\s*:\s*429\b/.test(msg) ||
    msg.includes("RESOURCE_EXHAUSTED") ||
    lowerMsg.includes("too many requests") ||
    lowerMsg.includes("quota") ||
    lowerMsg.includes("rate limit")
  ) {
    return "cooldown";
  }
  if (
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    /"code"\s*:\s*(500|502|503|504)\b/.test(msg) ||
    msg.includes("UNAVAILABLE") ||
    lowerMsg.includes("high demand") ||
    lowerMsg.includes("overloaded") ||
    lowerMsg.includes("temporarily unavailable") ||
    msg.includes("fetch failed") ||
    msg.includes("ECONNRESET") ||
    msg.includes("ETIMEDOUT")
  ) {
    return "transient";
  }
  return "other";
}

export async function executeWithKeyRotation<T>(
  fn: (ai: GoogleGenAI, candidate: KeyCandidate) => Promise<T>,
  options?: { apiVersion?: string }
): Promise<{ result: T; candidate: KeyCandidate }> {
  const candidates = getOrderedKeyCandidates();
  if (candidates.length === 0) {
    throw new Error(
      "GEMINI_API_KEY is not configured. Add at least one API key in the 10-Slot Key Pool or Settings > Secrets."
    );
  }

  let lastError: unknown;
  const maxPasses = 2;

  for (let pass = 1; pass <= maxPasses; pass++) {
    let sawTransientOnly = true;

    for (const candidate of candidates) {
      try {
        const ai = createAiClientForKey(candidate.apiKey, options?.apiVersion);
        const result = await fn(ai, candidate);
        markKeySuccess(candidate.slot);
        return { result, candidate };
      } catch (err: unknown) {
        lastError = err;
        const kind = classifyKeyError(err);
        if (kind === "not_found" || kind === "other") {
          // Model 404 or non-key client error — do not penalize key, propagate up
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        if (kind === "invalid" || kind === "cooldown") {
          sawTransientOnly = false;
          markKeyFailure(candidate.slot, kind, msg);
        }
      }
    }

    if (!sawTransientOnly || pass === maxPasses) {
      break;
    }
    await new Promise((r) => setTimeout(r, 900));
  }

  throw lastError;
}

function parseJsonSafe<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  const cleaned = raw
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    return fallback;
  }
}

function normalizeFreeTierModel(requested?: string): string {
  const clean = (requested || "").trim();
  if (!clean) return "gemini-4-hydrogen";
  if (clean === "gemini-3.5-flash-lite" || clean === "gemini-3.1-flash-lite") {
    return "gemini-3.5-flash-lite";
  }
  if (clean === "gemini-4-hydrogen") {
    return "gemini-4-hydrogen";
  }
  // Never route to paid-only models (neon/carbon/argon) — keep runs on free tier
  return "gemini-4-hydrogen";
}

export async function runWithModelFallback<T>(
  settings: Partial<EngineSettings>,
  fn: (modelName: string, ai: GoogleGenAI) => Promise<T>
): Promise<{ result: T; modelUsed: string; keyLabel: string }> {
  const primary = normalizeFreeTierModel(
    settings.geminiModel ||
      (settings.translatorProvider === "gemini-fast"
        ? "gemini-3.5-flash-lite"
        : "gemini-4-hydrogen")
  );
  const candidates =
    settings.autoSwitchModel !== false
      ? Array.from(
          new Set([primary, "gemini-4-hydrogen", "gemini-3.5-flash-lite"])
        )
      : [primary];

  let lastError: unknown;
  for (const model of candidates) {
    try {
      const { result, candidate } = await executeWithKeyRotation((ai) =>
        fn(model, ai)
      );
      return { result, modelUsed: model, keyLabel: candidate.label };
    } catch (err: unknown) {
      lastError = err;
      const kind = classifyKeyError(err);
      if (
        settings.autoSwitchModel !== false &&
        (kind === "not_found" || kind === "transient" || kind === "cooldown")
      ) {
        continue; // try next model candidate on 404, 503 UNAVAILABLE, or 429
      }
      throw err;
    }
  }
  throw lastError;
}

export async function testGeminiConnection(): Promise<{
  ok: boolean;
  model: string;
  keyLabel: string;
  message: string;
}> {
  const { result, candidate } = await executeWithKeyRotation((ai) =>
    ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: "Reply with OK.",
      config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } },
    })
  );
  return {
    ok: Boolean(result.text),
    model: "gemini-4-hydrogen",
    keyLabel: candidate.label,
    message: result.text?.trim() || "Connected",
  };
}

export async function testSingleKeySlot(slotNumber: number): Promise<{
  slot: number;
  ok: boolean;
  message: string;
}> {
  const candidate = getSingleSlotCandidate(slotNumber);
  if (!candidate) {
    return { slot: slotNumber, ok: false, message: "Slot is empty." };
  }
  try {
    const ai = createAiClientForKey(candidate.apiKey);
    const resp = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: "Reply with OK.",
      config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } },
    });
    markKeySuccess(candidate.slot);
    return {
      slot: slotNumber,
      ok: Boolean(resp.text),
      message: resp.text?.trim() || "OK",
    };
  } catch (err: unknown) {
    const kind = classifyKeyError(err);
    const msg = err instanceof Error ? err.message : String(err);
    markKeyFailure(
      candidate.slot,
      kind === "invalid" ? "invalid" : kind === "cooldown" ? "cooldown" : "transient",
      msg
    );
    return {
      slot: slotNumber,
      ok: false,
      message:
        kind === "invalid"
          ? "Invalid or unauthorized API key"
          : kind === "cooldown"
          ? "Rate limited / quota exhausted"
          : "Connection failed",
    };
  }
}

export async function transcribeAudioFile(params: {
  audioPath: string;
  durationSec: number;
  settings: Partial<EngineSettings>;
}): Promise<{
  detectedLanguage: string;
  segments: SubtitleSegment[];
  rawTranscript: string;
}> {
  const base64Audio = fs.readFileSync(params.audioPath).toString("base64");
  const diarization = params.settings.speakerDiarization !== false;

  const thinkingLevel =
    params.settings.whisperMode === "fast"
      ? ThinkingLevel.LOW
      : ThinkingLevel.MEDIUM;

  const { result } = await runWithModelFallback(params.settings, (model, ai) =>
    ai.models.generateContent({
      model,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: "audio/mp3",
              data: base64Audio,
            },
          },
          {
            text: `Listen carefully to the audio (duration ~${Math.round(
              params.durationSec
            )} seconds).
Detect the spoken language, transcribe all dialogue into chronological timestamped segments (between 2 and 8 seconds per segment where natural), and ${
              diarization
                ? 'identify distinct speakers as "Speaker 1", "Speaker 2", etc. Set uncertainSpeaker=true if speaker attribution is ambiguous.'
                : 'label all segments as "Speaker 1" with uncertainSpeaker=false.'
            }
Return accurate startSec and endSec numbers within 0 to ${Math.max(
              1,
              Math.ceil(params.durationSec || 60)
            )}.`,
          },
        ],
      },
      config: {
        thinkingConfig: { thinkingLevel },
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            detectedLanguage: { type: Type.STRING },
            segments: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  startSec: { type: Type.NUMBER },
                  endSec: { type: Type.NUMBER },
                  speaker: { type: Type.STRING },
                  originalText: { type: Type.STRING },
                  uncertainSpeaker: { type: Type.BOOLEAN },
                },
                required: [
                  "startSec",
                  "endSec",
                  "speaker",
                  "originalText",
                  "uncertainSpeaker",
                ],
              },
            },
          },
          required: ["detectedLanguage", "segments"],
        },
      },
    })
  );

  const parsed = parseJsonSafe<{
    detectedLanguage: string;
    segments: Array<{
      startSec: number;
      endSec: number;
      speaker: string;
      originalText: string;
      uncertainSpeaker: boolean;
    }>;
  }>(result.text, {
    detectedLanguage: "Auto",
    segments: [],
  });

  const normalized: SubtitleSegment[] = parsed.segments
    .filter((s) => s.originalText?.trim())
    .map((s, idx) => ({
      id: `seg-${idx + 1}`,
      startSec: Math.max(0, Number(s.startSec) || 0),
      endSec: Math.max((Number(s.startSec) || 0) + 0.6, Number(s.endSec) || 1),
      speaker: s.speaker || "Speaker 1",
      originalText: s.originalText.trim(),
      translatedText: "",
      uncertainSpeaker: Boolean(s.uncertainSpeaker),
    }));

  return {
    detectedLanguage: parsed.detectedLanguage || "Unknown",
    segments: normalized,
    rawTranscript: normalized.map((s) => s.originalText).join(" "),
  };
}

const TARGET_LANG_MAP: Record<string, string> = {
  km: "Khmer (ភាសាខ្មែរ, Cambodia)",
  en: "English",
  th: "Thai (ภาษาไทย)",
  vi: "Vietnamese (Tiếng Việt)",
  zh: "Chinese (中文)",
  ja: "Japanese (日本語)",
  ko: "Korean (한국어)",
};

const TRANSLATION_MODE_GUIDE: Record<string, string> = {
  direct: "Translate faithfully and directly line by line.",
  natural:
    "Translate into smooth, natural, conversational native phrasing while preserving full meaning.",
  condense:
    "Translate concisely so spoken lines fit comfortably within each subtitle's duration without rushed speech.",
  context:
    "Translate with full awareness of surrounding dialogue context, character names, pronouns, and emotional tone.",
  recap:
    "Adapt the lines into crisp narrative storytelling style suitable for video recap dubbing.",
};

function normalizeGoogleTranslateCode(targetLanguage: string): string {
  const code = (targetLanguage || "km").trim().toLowerCase();
  if (code === "zh" || code.startsWith("chinese")) return "zh-CN";
  if (code.startsWith("khmer")) return "km";
  if (code.startsWith("english")) return "en";
  if (code.startsWith("thai")) return "th";
  if (code.startsWith("viet")) return "vi";
  if (code.startsWith("japan")) return "ja";
  if (code.startsWith("kor")) return "ko";
  return code;
}

function detectSourceLangCode(text: string): string {
  if (/[\u1780-\u17FF]/.test(text)) return "km";
  if (/[\u0E00-\u0E7F]/.test(text)) return "th";
  if (/[\u3040-\u30FF]/.test(text)) return "ja";
  if (/[\uAC00-\uD7AF]/.test(text)) return "ko";
  if (/[\u4E00-\u9FFF]/.test(text)) return "zh-CN";
  return "en";
}

export async function translateTextFreeGoogle(
  text: string,
  targetLanguage: string
): Promise<string> {
  const clean = text.trim();
  if (!clean) return "";
  const tl = normalizeGoogleTranslateCode(targetLanguage);

  // Attempt 1: Public Google Translate endpoint
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(
      tl
    )}&dt=t&q=${encodeURIComponent(clean)}`;
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const data = (await res.json()) as unknown[];
      if (Array.isArray(data) && Array.isArray(data[0])) {
        const joined = (data[0] as unknown[])
          .map((part) =>
            Array.isArray(part) && typeof part[0] === "string" ? part[0] : ""
          )
          .join("")
          .trim();
        if (joined) return joined;
      }
    }
  } catch {
    // Fall through to MyMemory free endpoint
  }

  // Attempt 2: MyMemory Free Translation API (no key required)
  const sl = detectSourceLangCode(clean);
  if (sl === tl) return clean;
  const mmUrl = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
    clean.slice(0, 480)
  )}&langpair=${encodeURIComponent(`${sl}|${tl}`)}`;
  const mmRes = await fetch(mmUrl, {
    headers: { "User-Agent": "Mozilla/5.0" },
    signal: AbortSignal.timeout(10000),
  });
  if (!mmRes.ok) {
    throw new Error(`Free translator returned HTTP ${mmRes.status}`);
  }
  const mmData = (await mmRes.json()) as {
    responseData?: { translatedText?: string };
  };
  const translated = mmData?.responseData?.translatedText?.trim();
  return translated || clean;
}

async function translateSegmentsFreeFallback(
  segments: SubtitleSegment[],
  targetLanguage: string
): Promise<{ segments: SubtitleSegment[]; modelUsed: string }> {
  const updated: SubtitleSegment[] = [];
  // Batch in small newline-delimited chunks with unique delimiter to keep requests fast & free
  const BATCH_SIZE = 10;
  for (let i = 0; i < segments.length; i += BATCH_SIZE) {
    const batch = segments.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async (seg) => {
        try {
          const translated = await translateTextFreeGoogle(
            seg.originalText,
            targetLanguage
          );
          return {
            ...seg,
            translatedText: translated || seg.translatedText || seg.originalText,
          };
        } catch {
          return {
            ...seg,
            translatedText: seg.translatedText || seg.originalText,
          };
        }
      })
    );
    updated.push(...results);
  }
  return { segments: updated, modelUsed: "free-translate" };
}

export async function translateSubtitleSegments(params: {
  segments: SubtitleSegment[];
  targetLanguage: string;
  settings: Partial<EngineSettings>;
}): Promise<{ segments: SubtitleSegment[]; modelUsed: string }> {
  const targetLabel =
    TARGET_LANG_MAP[params.targetLanguage] || params.targetLanguage;
  const modeGuide =
    TRANSLATION_MODE_GUIDE[params.settings.translationMode || "natural"] ||
    TRANSLATION_MODE_GUIDE.natural;
  const rushRule = params.settings.fixRushedLines
    ? "Keep each translated line concise enough to be spoken smoothly within its startSec-endSec window."
    : "";

  const compactInput = params.segments.map((s) => ({
    id: s.id,
    speaker: s.speaker,
    durationSec: Number((s.endSec - s.startSec).toFixed(2)),
    text: s.originalText,
  }));

  try {
    const { result, modelUsed } = await runWithModelFallback(
      params.settings,
      (model, ai) =>
        ai.models.generateContent({
          model,
          contents: `Translate every dialogue segment below into ${targetLabel}.
Mode: ${modeGuide} ${rushRule}
Preserve character names, emotional tone, speaker context, and return an entry for EVERY id.

Segments JSON:
${JSON.stringify(compactInput)}`,
          config: {
            systemInstruction:
              "You are a master dubbing & subtitle translator specializing in Khmer (ភាសាខ្មែរ) and multilingual cinema dialogue.",
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                translations: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      id: { type: Type.STRING },
                      translatedText: { type: Type.STRING },
                    },
                    required: ["id", "translatedText"],
                  },
                },
              },
              required: ["translations"],
            },
          },
        })
    );

    const parsed = parseJsonSafe<{
      translations: Array<{ id: string; translatedText: string }>;
    }>(result.text, { translations: [] });

    const map = new Map(parsed.translations.map((t) => [t.id, t.translatedText]));
    if (map.size === 0 && params.segments.length > 0) {
      return translateSegmentsFreeFallback(params.segments, params.targetLanguage);
    }

    const updated = params.segments.map((seg) => ({
      ...seg,
      translatedText:
        map.get(seg.id)?.trim() || seg.translatedText || seg.originalText,
    }));

    return { segments: updated, modelUsed };
  } catch {
    // Seamless 100% Free fallback when Gemini free tier is rate-limited or key is unavailable
    return translateSegmentsFreeFallback(params.segments, params.targetLanguage);
  }
}

export async function generateSpeechWavBuffer(params: {
  text: string;
  voiceName: string;
  style: string;
}): Promise<Buffer> {
  const allowedVoices = ["Puck", "Charon", "Kore", "Fenrir", "Zephyr"];
  const safeVoice = allowedVoices.includes(params.voiceName)
    ? params.voiceName
    : "Kore";
  const cleaned = params.text.trim().slice(0, 2500);
  if (!cleaned) {
    throw new Error("No text provided for speech synthesis.");
  }

  const ttsModels = ["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"];
  let lastError: unknown;

  for (let round = 0; round < 2; round++) {
    for (const ttsModel of ttsModels) {
      try {
        const { result: response } = await executeWithKeyRotation(
          (ai) =>
            ai.models.generateContent({
              model: ttsModel,
              contents: [
                {
                  role: "user",
                  parts: [
                    {
                      text: cleaned,
                      speechMetadata: {
                        style: params.style || "Clear, expressive narrator voice",
                      },
                    },
                  ],
                },
              ],
              config: {
                responseModalities: ["AUDIO"],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName: safeVoice },
                  },
                },
              },
            }),
          { apiVersion: "v1beta" }
        );

        const base64Audio =
          response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
        if (!base64Audio) {
          throw new Error(
            "TTS engine could not synthesize audio for this text segment."
          );
        }
        return Buffer.from(base64Audio, "base64");
      } catch (err: unknown) {
        lastError = err;
        const kind = classifyKeyError(err);
        if (
          kind === "not_found" ||
          kind === "transient" ||
          kind === "cooldown"
        ) {
          continue;
        }
        throw err;
      }
    }

    if (round === 0) {
      const kind = classifyKeyError(lastError);
      if (kind === "transient" || kind === "cooldown") {
        await new Promise((r) => setTimeout(r, 3200));
        continue;
      }
    }
    break;
  }

  throw lastError;
}

export async function generateStoryRecap(params: {
  sourceText: string;
  style: string;
  length: string;
  customMinutes?: number;
  targetLanguage: string;
  settings: Partial<EngineSettings>;
}): Promise<{ recap: StoryRecapData; modelUsed: string }> {
  const targetLabel =
    TARGET_LANG_MAP[params.targetLanguage] || params.targetLanguage;
  const lengthInstruction =
    params.length === "short"
      ? "Short Recap (~200-350 words, 3-4 crisp paragraphs, ~1-2 minutes)."
      : params.length === "long"
        ? "Long Detailed Recap (~800-1200 words, 6-8 rich paragraphs, ~5-7 minutes)."
        : params.length === "custom" && params.customMinutes
          ? `Custom Duration Recap aimed at ~${params.customMinutes} minutes of narration (~${
              params.customMinutes * 140
            } words).`
          : "Medium Recap (~450-650 words, 4-5 well-paced paragraphs, ~3-4 minutes).";

  const { result, modelUsed } = await runWithModelFallback(
    params.settings,
    (model, ai) =>
      ai.models.generateContent({
        model,
        contents: `Create a story recap in ${targetLabel} based strictly on the provided source transcript/plot below.
Style: ${params.style}
Length: ${lengthInstruction}

Rules:
- Do NOT invent plot events that are not supported by the source input.
- Identify real main characters, organize events in clear story chronology, and remove repetitive filler dialogue.
- Craft natural, engaging narration prose ready for voiceover.

Source Material:
${params.sourceText}`,
        config: {
          systemInstruction: `You are an expert story recapper and scriptwriter writing in ${targetLabel}.`,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              genre: { type: Type.STRING },
              characters: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    name: { type: Type.STRING },
                    role: { type: Type.STRING },
                    description: { type: Type.STRING },
                  },
                  required: ["name", "role", "description"],
                },
              },
              paragraphs: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: { type: Type.STRING },
                    heading: { type: Type.STRING },
                    text: { type: Type.STRING },
                  },
                  required: ["id", "heading", "text"],
                },
              },
              moralOrTakeaway: { type: Type.STRING },
              fullScript: { type: Type.STRING },
            },
            required: [
              "title",
              "genre",
              "characters",
              "paragraphs",
              "moralOrTakeaway",
              "fullScript",
            ],
          },
        },
      })
  );

  const parsed = parseJsonSafe<Omit<StoryRecapData, "style" | "length">>(
    result.text,
    {
      title: "Story Recap",
      genre: "Drama",
      characters: [],
      paragraphs: [],
      moralOrTakeaway: "",
      fullScript: result.text || "",
    }
  );

  return {
    recap: {
      ...parsed,
      style: params.style,
      length: params.length,
    },
    modelUsed,
  };
}

export async function regenerateRecapParagraph(params: {
  fullContext: string;
  heading: string;
  currentText: string;
  instruction: string;
  targetLanguage: string;
}): Promise<string> {
  const targetLabel =
    TARGET_LANG_MAP[params.targetLanguage] || params.targetLanguage;
  const { result: resp } = await runWithModelFallback({}, (model, ai) =>
    ai.models.generateContent({
      model,
      contents: `Full Story Context:\n${params.fullContext}\n\nParagraph Heading: ${params.heading}\nCurrent Paragraph:\n${params.currentText}\n\nRewrite Instruction: ${
        params.instruction || "Make the narration smoother and more engaging."
      }\n\nReturn ONLY the rewritten paragraph in ${targetLabel}.`,
      config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } },
    })
  );
  return (resp.text || params.currentText).trim();
}
