import "dotenv/config";
import type { ChildProcess } from "child_process";
import dns from "dns/promises";
import express from "express";
import fs from "fs";
import multer from "multer";
import net from "net";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { fileURLToPath } from "url";
import {
  generateSpeechWavBuffer,
  generateStoryRecap,
  regenerateRecapParagraph,
  runWithModelFallback,
  testGeminiConnection,
  testSingleKeySlot,
  transcribeAudioFile,
  translateSubtitleSegments,
  translateTextFreeGoogle,
} from "./server/aiService.ts";
import {
  generateFreeSpeechMp3Buffer,
  generateFreeSpeechWavBuffer,
} from "./server/freeTtsService.ts";
import {
  clearAllKeySlots,
  clearKeySlot,
  getKeyPoolState,
  hasAnyConfiguredKey,
  updateKeyPoolConfig,
} from "./server/keyPoolService.ts";
import {
  adjustWavSpeedAndOffset,
  buildAssContent,
  buildSrtContent,
  buildTxtContent,
  buildVttContent,
  checkFfmpegAvailable,
  convertWavBufferToMp3Buffer,
  convertWavToMp3,
  encodeSubtitleTextBuffer,
  extractAudio,
  extractThumbnail,
  extractWaveformPeaks,
  mixTimedWavClips,
  probeVideo,
  renderFinalVideo,
  type SubtitleEncoding,
  type SubtitleLineEnding,
  type SubtitleTrackMode,
} from "./server/ffmpegService.ts";
import {
  appendProjectLog,
  deleteProjectFolder,
  ensureDirectories,
  findProjectById,
  getProjectDir,
  getStorageSummary,
  listProjects,
  readProjectLog,
  renameProjectFolder,
  sanitizeFolderName,
  saveProjectSettings,
  TEMP_UPLOADS,
} from "./server/storage.ts";
import {
  createVoiceCloneModel,
  deleteVoiceCloneModel,
  getVoiceCloneModel,
  getVoiceCloneSamplePath,
  listVoiceCloneModels,
  synthesizeWithClonedVoiceModel,
  updateVoiceCloneModel,
} from "./server/voiceCloneService.ts";
import type {
  EngineSettings,
  ProjectRecord,
  RenderOptions,
  SubtitleSegment,
  SubtitleStyle,
} from "./server/types.ts";
import { ThinkingLevel } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);

ensureDirectories();

const upload = multer({
  dest: TEMP_UPLOADS,
  limits: {
    fileSize: 500 * 1024 * 1024, // 500 MB max per video upload
  },
});

const activeRenderProcesses = new Map<string, ChildProcess>();
const cancelledProjects = new Set<string>();

function defaultSubtitleStyle(): SubtitleStyle {
  return {
    fontName: "Noto Sans Khmer",
    fontSize: 24,
    fontColor: "#FFFFFF",
    outlineColor: "#000000",
    outlineSize: 2,
    shadowSize: 1,
    backgroundColor: "#000000",
    backgroundOpacity: 0.65,
    bold: false,
    position: "bottom",
    alignment: "center",
  };
}

function defaultRenderOptions(): RenderOptions {
  return {
    resolution: "720p",
    aspectRatio: "original",
    audioMode: "replace",
    voiceVolume: 1.0,
    musicVolume: 0.35,
    burnSubtitles: true,
    codec: "h264",
  };
}

function formatError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  const status =
    typeof err === "object" && err !== null && "status" in err
      ? Number((err as { status?: number }).status) || 500
      : 500;

  if (
    raw.includes("GEMINI_API_KEY") ||
    raw.includes("API_KEY_INVALID") ||
    raw.includes("PERMISSION_DENIED") ||
    status === 403
  ) {
    return {
      status: 403,
      message:
        "Gemini API key missing or invalid. Check Settings > Secrets in AI Studio.",
    };
  }
  if (raw.includes("RESOURCE_EXHAUSTED") || status === 429) {
    return {
      status: 429,
      message: "AI rate limit reached temporarily. Please wait and retry.",
    };
  }
  if (
    status === 503 ||
    /"code"\s*:\s*503\b/.test(raw) ||
    raw.includes("UNAVAILABLE") ||
    raw.toLowerCase().includes("high demand")
  ) {
    return {
      status: 503,
      message:
        "AI model is experiencing temporary high demand (503). Please retry in a few seconds.",
    };
  }
  return {
    status: status >= 400 && status < 600 ? status : 500,
    message: raw || "Server processing error.",
  };
}

export function createApiApp(): express.Express {
  const app = express();
  app.use(express.json({ limit: "30mb" }));

  // ------------------------------------------------------------------
  // 1. Provider & API Key Status (Server-side only; key never exposed)
  // ------------------------------------------------------------------
  app.get("/api/providers/status", async (_req, res) => {
    const tools = await checkFfmpegAvailable();
    const storage = getStorageSummary();
    const pool = getKeyPoolState();
    const ready = hasAnyConfiguredKey();
    res.json({
      geminiConfigured: ready,
      geminiKeysCount: pool.configuredCount,
      healthyKeysCount: pool.healthyCount,
      ffmpeg: tools.ffmpeg,
      ffprobe: tools.ffprobe,
      storage,
      ttsProviders: [
        {
          id: "gemini-tts",
          name: "Gemini 3.8 Flash Lite TTS",
          khmerSupported: true,
          voices: ["Kore", "Puck", "Charon", "Fenrir", "Zephyr"],
          status: ready ? "ready" : "missing_key",
        },
        {
          id: "free-neural-tts",
          name: "AI Voice (Free · Neural & Standard TTS)",
          khmerSupported: true,
          voices: [
            "km-KH-SreymomNeural",
            "km-KH-PisethNeural",
            "en-US-JennyNeural",
            "en-US-GuyNeural",
            "gtts-free",
          ],
          status: "ready",
        },
      ],
    });
  });

  app.post("/api/providers/test", async (_req, res) => {
    try {
      const result = await testGeminiConnection();
      res.json(result);
    } catch (err) {
      const { status, message } = formatError(err);
      res.status(status).json({ ok: false, error: message });
    }
  });

  app.get("/api/providers/keys", (_req, res) => {
    res.json(getKeyPoolState());
  });

  app.post("/api/providers/keys", (req, res) => {
    const body = req.body as {
      rotationMode?: "round_robin" | "failover";
      apiKeys?: string[];
      slots?: Array<{
        slot: number;
        apiKey?: string;
        label?: string;
        enabled?: boolean;
        clear?: boolean;
      }>;
    };
    const nextState = updateKeyPoolConfig(body || {});
    res.json(nextState);
  });

  app.delete("/api/providers/keys", (_req, res) => {
    res.json(clearAllKeySlots());
  });

  app.delete("/api/providers/keys/:slot", (req, res) => {
    const slotNum = Number(req.params.slot);
    if (!Number.isInteger(slotNum) || slotNum < 1 || slotNum > 10) {
      return res.status(400).json({ error: "Slot must be between 1 and 10." });
    }
    res.json(clearKeySlot(slotNum));
  });

  app.post("/api/providers/keys/test", async (req, res) => {
    const { slot } = req.body as { slot?: number };
    if (typeof slot === "number") {
      if (!Number.isInteger(slot) || slot < 1 || slot > 10) {
        return res.status(400).json({ error: "Slot must be between 1 and 10." });
      }
      const result = await testSingleKeySlot(slot);
      return res.json({ results: [result], pool: getKeyPoolState() });
    }

    const current = getKeyPoolState();
    const configuredSlots = current.slots.filter((s) => s.configured);
    const results = [];
    for (const item of configuredSlots) {
      results.push(await testSingleKeySlot(item.slot));
    }
    res.json({ results, pool: getKeyPoolState() });
  });

  // ------------------------------------------------------------------
  // 2. Projects & Output Folder Management (KIKSMA_OUTPUT)
  // ------------------------------------------------------------------
  app.get("/api/projects", (_req, res) => {
    const projects = listProjects();
    const storage = getStorageSummary();
    res.json({ projects, storage });
  });

  app.get("/api/projects/:id", (req, res) => {
    const project = findProjectById(req.params.id);
    if (!project) return res.status(404).json({ error: "Project not found." });
    res.json({ project });
  });

  app.patch("/api/projects/:id", (req, res) => {
    try {
      const { title, speakerVoices, segments, subtitleStyle, renderOptions, targetLanguage } =
        req.body as Partial<ProjectRecord>;
      let project = findProjectById(req.params.id);
      if (!project) return res.status(404).json({ error: "Project not found." });

      if (title && title.trim() && title.trim() !== project.title) {
        project = renameProjectFolder(project.id, title);
      }
      if (speakerVoices) project.speakerVoices = speakerVoices;
      if (segments) project.segments = segments;
      if (subtitleStyle) project.subtitleStyle = subtitleStyle;
      if (renderOptions) project.renderOptions = renderOptions;
      if (targetLanguage) project.targetLanguage = targetLanguage;

      saveProjectSettings(project);
      res.json({ project });
    } catch (err) {
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    }
  });

  app.delete("/api/projects/:id", (req, res) => {
    const proc = activeRenderProcesses.get(req.params.id);
    if (proc) {
      proc.kill("SIGTERM");
      activeRenderProcesses.delete(req.params.id);
    }
    const ok = deleteProjectFolder(req.params.id);
    if (!ok) return res.status(404).json({ error: "Project not found." });
    res.json({ ok: true });
  });

  app.get("/api/projects/:id/log", (req, res) => {
    const project = findProjectById(req.params.id);
    if (!project) return res.status(404).json({ error: "Project not found." });
    res.json({ log: readProjectLog(project.folderName) });
  });

  app.get("/api/projects/:id/files/:filename", (req, res) => {
    const project = findProjectById(req.params.id);
    if (!project) return res.status(404).json({ error: "Project not found." });

    const safeFile = path.basename(req.params.filename);
    const fullPath = path.join(getProjectDir(project.folderName), safeFile);
    if (!fs.existsSync(fullPath)) {
      return res.status(404).json({ error: "File not found." });
    }
    if (req.query.download === "1") {
      return res.download(fullPath, safeFile);
    }
    res.sendFile(fullPath);
  });

  app.get("/api/projects/:id/waveform", async (req, res) => {
    const project = findProjectById(req.params.id);
    if (!project) return res.status(404).json({ error: "Project not found." });

    const requestedTrack = String(req.query.track || "both").toLowerCase();
    const bins = Math.min(
      1600,
      Math.max(120, Number(req.query.bins) || 800)
    );
    const projectDir = getProjectDir(project.folderName);

    const resolveTrack = async (track: "original" | "dubbed") => {
      const candidates =
        track === "original"
          ? [project.files.extractedAudio, project.files.originalVideo]
          : [project.files.khmerVoice, project.files.khmerVoiceMp3];

      for (const candidate of candidates) {
        if (!candidate) continue;
        const safeFile = path.basename(candidate);
        const fullPath = path.join(projectDir, safeFile);
        if (!fs.existsSync(fullPath)) continue;
        try {
          const analysis = await extractWaveformPeaks(fullPath, bins);
          return {
            track,
            filename: safeFile,
            audioUrl: `/api/projects/${encodeURIComponent(project.id)}/files/${encodeURIComponent(
              safeFile
            )}?v=${encodeURIComponent(project.updatedAt)}`,
            ...analysis,
          };
        } catch {
          // Try next candidate if e.g. originalVideo has no audio stream
        }
      }
      return null;
    };

    try {
      const wantOriginal =
        requestedTrack === "both" || requestedTrack === "original";
      const wantDubbed =
        requestedTrack === "both" || requestedTrack === "dubbed";

      const [original, dubbed] = await Promise.all([
        wantOriginal ? resolveTrack("original") : Promise.resolve(null),
        wantDubbed ? resolveTrack("dubbed") : Promise.resolve(null),
      ]);

      const durationSec = Math.max(
        project.videoMeta?.durationSec || 0,
        original?.durationSec || 0,
        dubbed?.durationSec || 0
      );

      res.json({
        projectId: project.id,
        durationSec,
        original,
        dubbed,
      });
    } catch (err) {
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    }
  });

  // ------------------------------------------------------------------
  // 3. Video Upload & FFprobe Inspection
  // ------------------------------------------------------------------
  app.post("/api/videos/upload", upload.array("videos", 10), async (req, res) => {
    const files = (req.files as Express.Multer.File[]) || [];
    if (files.length === 0) {
      return res.status(400).json({ error: "Please select at least one video file." });
    }

    const overwrite = req.body.overwrite === "true";
    const targetLanguage = String(req.body.targetLanguage || "km");
    const createdProjects: ProjectRecord[] = [];
    const conflicts: string[] = [];

    try {
      for (const file of files) {
        const ext = path.extname(file.originalname).toLowerCase() || ".mp4";
        const baseName = path.basename(file.originalname, ext);
        const safeFolder = sanitizeFolderName(baseName);
        let finalFolder = safeFolder;

        if (fs.existsSync(getProjectDir(safeFolder))) {
          if (!overwrite) {
            finalFolder = `${safeFolder}_${Date.now().toString().slice(-4)}`;
            conflicts.push(baseName);
          } else {
            fs.rmSync(getProjectDir(safeFolder), { recursive: true, force: true });
          }
        }

        const projectDir = getProjectDir(finalFolder);
        fs.mkdirSync(projectDir, { recursive: true });

        const originalName = `Original_Video${ext}`;
        const destVideoPath = path.join(projectDir, originalName);
        fs.renameSync(file.path, destVideoPath);

        const meta = await probeVideo(destVideoPath);
        const thumbName = "thumbnail.jpg";
        const thumbOk = await extractThumbnail(
          destVideoPath,
          path.join(projectDir, thumbName),
          meta.durationSec
        );

        const project: ProjectRecord = {
          id: `proj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          folderName: finalFolder,
          title: baseName,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          sourceLanguage: "Auto",
          targetLanguage,
          status: "Waiting",
          progress: 0,
          videoMeta: {
            originalFilename: file.originalname,
            fileSizeBytes: meta.fileSizeBytes,
            durationSec: meta.durationSec,
            width: meta.width,
            height: meta.height,
            resolutionLabel: meta.resolutionLabel,
            hasAudio: meta.hasAudio,
          },
          files: {
            originalVideo: originalName,
            thumbnail: thumbOk ? thumbName : undefined,
          },
          speakerVoices: {
            "Speaker 1": "Kore",
            "Speaker 2": "Puck",
            "Speaker 3": "Charon",
          },
          segments: [],
          subtitleStyle: defaultSubtitleStyle(),
          renderOptions: defaultRenderOptions(),
        };

        saveProjectSettings(project);
        appendProjectLog(
          finalFolder,
          `Imported "${file.originalname}" (${meta.resolutionLabel}, ${meta.durationSec.toFixed(
            1
          )}s)`
        );
        createdProjects.push(project);
      }

      res.json({ projects: createdProjects, renamedConflicts: conflicts });
    } catch (err) {
      for (const f of files) {
        if (fs.existsSync(f.path)) fs.unlinkSync(f.path);
      }
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    }
  });

  // ------------------------------------------------------------------
  // 3a. Direct Video URL Import (SSRF-safe + FFprobe verification)
  // ------------------------------------------------------------------
  function isPrivateOrReservedIp(ip: string): boolean {
    if (net.isIPv4(ip)) {
      const parts = ip.split(".").map(Number);
      if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
      const [a, b] = parts;
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      if (a >= 224) return true;
      return false;
    }
    if (net.isIPv6(ip)) {
      const lower = ip.toLowerCase();
      if (
        lower === "::" ||
        lower === "::1" ||
        lower.startsWith("fe80:") ||
        lower.startsWith("fc") ||
        lower.startsWith("fd") ||
        lower.startsWith("ff")
      ) {
        return true;
      }
      if (lower.startsWith("::ffff:")) {
        return isPrivateOrReservedIp(lower.slice(7));
      }
      return false;
    }
    return true;
  }

  async function assertPublicHttpUrl(rawUrl: string): Promise<URL> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error("Invalid video URL. Please enter a valid http:// or https:// link.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Only http:// and https:// video links are supported.");
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (
      !host ||
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host.endsWith(".internal")
    ) {
      throw new Error("Local or private network URLs cannot be imported.");
    }
    if (net.isIP(host)) {
      if (isPrivateOrReservedIp(host)) {
        throw new Error("Private or reserved IP addresses cannot be imported.");
      }
      return parsed;
    }
    const records = await dns.lookup(host, { all: true });
    if (!records.length || records.some((r) => isPrivateOrReservedIp(r.address))) {
      throw new Error("Target host resolves to a private or disallowed address.");
    }
    return parsed;
  }

  async function fetchPublicVideoWithRedirects(
    initialUrl: string,
    maxRedirects = 5
  ): Promise<{ response: globalThis.Response; finalUrl: URL }> {
    let currentUrl = await assertPublicHttpUrl(initialUrl);
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const response = await fetch(currentUrl.toString(), {
        redirect: "manual",
        signal: AbortSignal.timeout(120000),
        headers: {
          "User-Agent": "PRO-DUBBER/1.0 (+video-importer)",
          Accept: "video/*,application/octet-stream;q=0.9,*/*;q=0.5",
        },
      });
      if (
        response.status >= 300 &&
        response.status < 400 &&
        response.headers.get("location")
      ) {
        const location = response.headers.get("location")!;
        currentUrl = await assertPublicHttpUrl(
          new URL(location, currentUrl).toString()
        );
        continue;
      }
      return { response, finalUrl: currentUrl };
    }
    throw new Error("Too many redirects while fetching video URL.");
  }

  app.post("/api/videos/import-url", async (req, res) => {
    const {
      url,
      title,
      targetLanguage = "km",
    } = req.body as {
      url?: string;
      title?: string;
      targetLanguage?: string;
    };

    const trimmedUrl = String(url || "").trim();
    if (!trimmedUrl) {
      return res.status(400).json({ error: "Please enter a video URL." });
    }

    let projectDirToCleanup: string | null = null;
    try {
      const { response, finalUrl } = await fetchPublicVideoWithRedirects(trimmedUrl);
      if (!response.ok || !response.body) {
        return res.status(400).json({
          error: `Could not download video (HTTP ${response.status}). Make sure the link is a direct, publicly accessible video file.`,
        });
      }

      const contentType = (response.headers.get("content-type") || "").toLowerCase();
      if (contentType.includes("text/html")) {
        return res.status(400).json({
          error:
            "That link points to a web page instead of a direct video file (.mp4, .mov, .webm, .mkv). Please paste a direct video file URL.",
        });
      }

      const maxBytes = 500 * 1024 * 1024;
      const contentLengthHeader = Number(response.headers.get("content-length") || 0);
      if (contentLengthHeader > maxBytes) {
        return res.status(400).json({
          error: "Remote video exceeds the 500 MB upload limit.",
        });
      }

      const rawPathname = decodeURIComponent(finalUrl.pathname || "");
      const pathExt = path.extname(rawPathname).toLowerCase();
      const allowedExts = new Set([".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"]);
      const ext = allowedExts.has(pathExt)
        ? pathExt
        : contentType.includes("webm")
          ? ".webm"
          : contentType.includes("quicktime")
            ? ".mov"
            : contentType.includes("matroska")
              ? ".mkv"
              : ".mp4";

      const urlFileName = path.basename(rawPathname, pathExt) || "Imported_Video";
      const customTitle = String(title || "").trim();
      const baseName = customTitle || urlFileName || "Imported_Video";
      const safeFolder = sanitizeFolderName(baseName);
      let finalFolder = safeFolder;
      if (fs.existsSync(getProjectDir(safeFolder))) {
        finalFolder = `${safeFolder}_${Date.now().toString().slice(-4)}`;
      }

      const projectDir = getProjectDir(finalFolder);
      projectDirToCleanup = projectDir;
      fs.mkdirSync(projectDir, { recursive: true });

      const originalName = `Original_Video${ext}`;
      const destVideoPath = path.join(projectDir, originalName);
      const writeStream = fs.createWriteStream(destVideoPath);
      const webReader = response.body.getReader();
      let downloadedBytes = 0;

      try {
        while (true) {
          const { done, value } = await webReader.read();
          if (done) break;
          if (value) {
            downloadedBytes += value.byteLength;
            if (downloadedBytes > maxBytes) {
              throw new Error("Remote video exceeds the 500 MB upload limit.");
            }
            if (!writeStream.write(value)) {
              await new Promise<void>((resolve) => writeStream.once("drain", resolve));
            }
          }
        }
        await new Promise<void>((resolve, reject) => {
          writeStream.end(() => resolve());
          writeStream.on("error", reject);
        });
      } catch (streamErr) {
        writeStream.destroy();
        throw streamErr;
      }

      if (downloadedBytes < 1024) {
        throw new Error("Downloaded file is too small to be a valid video.");
      }

      const meta = await probeVideo(destVideoPath);
      if (meta.durationSec <= 0 && meta.width <= 0 && !meta.hasAudio) {
        throw new Error(
          "The URL did not return a playable video file (MP4, MOV, WebM, MKV)."
        );
      }

      const thumbName = "thumbnail.jpg";
      const thumbOk = await extractThumbnail(
        destVideoPath,
        path.join(projectDir, thumbName),
        meta.durationSec
      );

      const originalFilename = `${baseName}${ext}`;
      const project: ProjectRecord = {
        id: `proj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        folderName: finalFolder,
        title: baseName,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        sourceLanguage: "Auto",
        targetLanguage: String(targetLanguage || "km"),
        status: "Waiting",
        progress: 0,
        videoMeta: {
          originalFilename,
          fileSizeBytes: meta.fileSizeBytes,
          durationSec: meta.durationSec,
          width: meta.width,
          height: meta.height,
          resolutionLabel: meta.resolutionLabel,
          hasAudio: meta.hasAudio,
        },
        files: {
          originalVideo: originalName,
          thumbnail: thumbOk ? thumbName : undefined,
        },
        speakerVoices: {
          "Speaker 1": "Kore",
          "Speaker 2": "Puck",
          "Speaker 3": "Charon",
        },
        segments: [],
        subtitleStyle: defaultSubtitleStyle(),
        renderOptions: defaultRenderOptions(),
      };

      saveProjectSettings(project);
      appendProjectLog(
        finalFolder,
        `Imported from URL "${finalUrl.hostname}" (${meta.resolutionLabel}, ${meta.durationSec.toFixed(
          1
        )}s)`
      );
      projectDirToCleanup = null;

      res.json({ project });
    } catch (err) {
      if (projectDirToCleanup && fs.existsSync(projectDirToCleanup)) {
        fs.rmSync(projectDirToCleanup, { recursive: true, force: true });
      }
      const message =
        err instanceof Error ? err.message : "Failed to import video from URL.";
      res.status(400).json({ error: message });
    }
  });

  // ------------------------------------------------------------------
  // 3b. Google Drive Import & Export (Client Bearer Token Auth)
  // ------------------------------------------------------------------
  app.post("/api/drive/import", async (req, res) => {
    const authHeader = req.headers.authorization || "";
    if (!authHeader.startsWith("Bearer ")) {
      return res
        .status(401)
        .json({ error: "Missing Google Drive Bearer authorization token." });
    }

    const {
      fileId,
      fileName = "Drive_Video.mp4",
      mimeType = "video/mp4",
      targetLanguage = "km",
    } = req.body as {
      fileId?: string;
      fileName?: string;
      mimeType?: string;
      targetLanguage?: string;
    };

    if (!fileId || !/^[a-zA-Z0-9_-]+$/.test(fileId)) {
      return res.status(400).json({ error: "Invalid Google Drive fileId." });
    }

    try {
      const driveRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          fileId
        )}?alt=media`,
        {
          headers: {
            Authorization: authHeader,
          },
        }
      );

      if (driveRes.status === 401 || driveRes.status === 403) {
        return res
          .status(401)
          .json({ error: "Google Drive authorization expired or insufficient permissions." });
      }
      if (!driveRes.ok || !driveRes.body) {
        const msg = await driveRes.text();
        return res.status(driveRes.status || 502).json({
          error: `Failed to download from Google Drive: ${msg.slice(0, 160)}`,
        });
      }

      const rawExt = path.extname(fileName).toLowerCase();
      const ext =
        rawExt ||
        (mimeType.includes("webm")
          ? ".webm"
          : mimeType.includes("quicktime")
            ? ".mov"
            : ".mp4");
      const baseName = path.basename(fileName, rawExt) || "Drive_Video";
      const safeFolder = sanitizeFolderName(baseName);
      let finalFolder = safeFolder;
      if (fs.existsSync(getProjectDir(safeFolder))) {
        finalFolder = `${safeFolder}_${Date.now().toString().slice(-4)}`;
      }

      const projectDir = getProjectDir(finalFolder);
      fs.mkdirSync(projectDir, { recursive: true });
      const originalName = `Original_Video${ext}`;
      const destVideoPath = path.join(projectDir, originalName);

      await pipeline(
        Readable.fromWeb(
          driveRes.body as unknown as import("stream/web").ReadableStream
        ),
        fs.createWriteStream(destVideoPath)
      );

      const meta = await probeVideo(destVideoPath);
      const thumbName = "thumbnail.jpg";
      const thumbOk = await extractThumbnail(
        destVideoPath,
        path.join(projectDir, thumbName),
        meta.durationSec
      );

      const project: ProjectRecord = {
        id: `proj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        folderName: finalFolder,
        title: baseName,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        sourceLanguage: "Auto",
        targetLanguage,
        status: "Waiting",
        progress: 0,
        videoMeta: {
          originalFilename: fileName,
          fileSizeBytes: meta.fileSizeBytes,
          durationSec: meta.durationSec,
          width: meta.width,
          height: meta.height,
          resolutionLabel: meta.resolutionLabel,
          hasAudio: meta.hasAudio,
        },
        files: {
          originalVideo: originalName,
          thumbnail: thumbOk ? thumbName : undefined,
        },
        speakerVoices: {
          "Speaker 1": "Kore",
          "Speaker 2": "Puck",
          "Speaker 3": "Charon",
        },
        segments: [],
        subtitleStyle: defaultSubtitleStyle(),
        renderOptions: defaultRenderOptions(),
      };

      saveProjectSettings(project);
      appendProjectLog(
        finalFolder,
        `Imported from Google Drive "${fileName}" (${meta.resolutionLabel}, ${meta.durationSec.toFixed(
          1
        )}s)`
      );
      res.json({ project });
    } catch (err) {
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post("/api/drive/export", async (req, res) => {
    const authHeader = req.headers.authorization || "";
    if (!authHeader.startsWith("Bearer ")) {
      return res
        .status(401)
        .json({ error: "Missing Google Drive Bearer authorization token." });
    }

    const { projectId, filename } = req.body as {
      projectId?: string;
      filename?: string;
    };

    if (!projectId || !filename) {
      return res
        .status(400)
        .json({ error: "projectId and filename are required." });
    }

    const project = findProjectById(projectId);
    if (!project) {
      return res.status(404).json({ error: "Project not found." });
    }

    const safeFile = path.basename(filename);
    const fullPath = path.join(getProjectDir(project.folderName), safeFile);
    if (!fs.existsSync(fullPath)) {
      return res.status(404).json({ error: "Deliverable file not found." });
    }

    try {
      const ext = path.extname(safeFile).toLowerCase();
      const mimeType =
        ext === ".mp4"
          ? "video/mp4"
          : ext === ".wav"
            ? "audio/wav"
            : ext === ".mp3"
              ? "audio/mpeg"
              : "text/plain; charset=utf-8";
      const uploadName = `${project.folderName}_${safeFile}`;
      const boundary = `kiksma_${Date.now().toString(16)}`;
      const metadataPart = JSON.stringify({
        name: uploadName,
        mimeType: ext === ".mp4" ? "video/mp4" : undefined,
      });
      const fileBytes = fs.readFileSync(fullPath);

      const headerBuf = Buffer.from(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadataPart}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
        "utf-8"
      );
      const footerBuf = Buffer.from(`\r\n--${boundary}--\r\n`, "utf-8");
      const multipartBody = Buffer.concat([headerBuf, fileBytes, footerBuf]);

      const driveRes = await fetch(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink",
        {
          method: "POST",
          headers: {
            Authorization: authHeader,
            "Content-Type": `multipart/related; boundary=${boundary}`,
          },
          body: multipartBody,
        }
      );

      if (driveRes.status === 401 || driveRes.status === 403) {
        return res
          .status(401)
          .json({ error: "Google Drive authorization expired or insufficient permissions." });
      }
      if (!driveRes.ok) {
        const msg = await driveRes.text();
        return res.status(driveRes.status || 502).json({
          error: `Google Drive upload failed: ${msg.slice(0, 160)}`,
        });
      }

      const uploaded = (await driveRes.json()) as {
        id: string;
        name: string;
        webViewLink?: string;
      };
      appendProjectLog(
        project.folderName,
        `Exported ${safeFile} to Google Drive (${uploaded.name}).`
      );
      res.json({ file: uploaded });
    } catch (err) {
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    }
  });

  // ------------------------------------------------------------------
  // 4. Full End-to-End Video Dubbing Pipeline (Queue Processing)
  // ------------------------------------------------------------------
  app.post("/api/projects/:id/cancel", (req, res) => {
    const project = findProjectById(req.params.id);
    if (!project) return res.status(404).json({ error: "Project not found." });

    cancelledProjects.add(project.id);
    const proc = activeRenderProcesses.get(project.id);
    if (proc) {
      proc.kill("SIGTERM");
      activeRenderProcesses.delete(project.id);
    }
    project.status = "Cancelled";
    saveProjectSettings(project);
    appendProjectLog(project.folderName, "Processing cancelled by user.");
    res.json({ project });
  });

  app.post("/api/projects/:id/process", async (req, res) => {
    const project = findProjectById(req.params.id);
    if (!project) return res.status(404).json({ error: "Project not found." });

    const { settings = {}, resume = false } = req.body as {
      settings?: Partial<EngineSettings>;
      resume?: boolean;
    };
    cancelledProjects.delete(project.id);

    const checkCancel = () => {
      if (cancelledProjects.has(project.id)) {
        throw new Error("CANCELLED");
      }
    };

    try {
      const dir = getProjectDir(project.folderName);
      const videoName = project.files.originalVideo;
      if (!videoName) {
        return res.status(400).json({ error: "Original video missing." });
      }
      const videoPath = path.join(dir, videoName);
      const targetLang = settings.targetLanguage || project.targetLanguage || "km";
      const mp3Name = "extracted_audio.mp3";
      const mp3Path = path.join(dir, mp3Name);

      // Step 1: Extract Audio (reuse if resuming and file exists)
      if (resume && project.files.extractedAudio && fs.existsSync(mp3Path)) {
        appendProjectLog(project.folderName, "Resuming: reusing extracted_audio.mp3.");
      } else {
        project.status = "Extracting Audio";
        project.progress = 12;
        project.errorMessage = undefined;
        saveProjectSettings(project);
        appendProjectLog(project.folderName, "Step 1: Extracting audio via FFmpeg...");

        await extractAudio(videoPath, mp3Path);
        project.files.extractedAudio = mp3Name;
        saveProjectSettings(project);
      }
      checkCancel();

      // Step 2: Transcribe + Diarize (reuse if resuming and segments exist)
      if (resume && project.segments.length > 0) {
        appendProjectLog(
          project.folderName,
          `Resuming: reusing ${project.segments.length} transcribed segments.`
        );
      } else {
        project.status = "Transcribing";
        project.progress = 28;
        saveProjectSettings(project);
        appendProjectLog(
          project.folderName,
          "Step 2: Transcribing speech & detecting speakers..."
        );

        const transcript = await transcribeAudioFile({
          audioPath: mp3Path,
          durationSec: project.videoMeta?.durationSec || 60,
          settings,
        });
        project.sourceLanguage = transcript.detectedLanguage;
        project.segments = transcript.segments;
        saveProjectSettings(project);
        appendProjectLog(
          project.folderName,
          `Detected language: ${transcript.detectedLanguage}, segments: ${transcript.segments.length}`
        );
      }
      checkCancel();

      if (project.segments.length === 0) {
        throw new Error(
          "No spoken dialogue was detected in the video audio track."
        );
      }

      // Step 3: Translate (reuse if resuming and all segments already translated for same target language)
      const allTranslated =
        project.segments.length > 0 &&
        project.segments.every((s) => Boolean(s.translatedText?.trim()));
      if (resume && allTranslated && project.targetLanguage === targetLang) {
        appendProjectLog(
          project.folderName,
          `Resuming: reusing ${project.segments.length} translated segments (${targetLang}).`
        );
      } else {
        project.status = "Translating";
        project.progress = 48;
        saveProjectSettings(project);
        project.targetLanguage = targetLang;
        appendProjectLog(
          project.folderName,
          `Step 3: Translating ${project.segments.length} segments to ${targetLang}...`
        );

        const translated = await translateSubtitleSegments({
          segments: project.segments,
          targetLanguage: targetLang,
          settings,
        });
        project.segments = translated.segments;

        // Save SRT
        const srtName = "Khmer_Subtitles.srt";
        fs.writeFileSync(
          path.join(dir, srtName),
          buildSrtContent(project.segments, true),
          "utf-8"
        );
        project.files.subtitlesSrt = srtName;
        saveProjectSettings(project);
      }
      checkCancel();

      // Step 4: Generate Khmer TTS Voice per speaker (Free AI Voice default + auto-fallback)
      let activeTtsProvider: "gemini" | "free" =
        settings.ttsProvider === "gemini" ? "gemini" : "free";
      project.status = "Generating Voice";
      project.progress = 64;
      project.errorMessage = undefined;
      saveProjectSettings(project);
      appendProjectLog(
        project.folderName,
        `Step 4: Synthesizing dubbed voiceover via ${
          activeTtsProvider === "free" ? "AI Voice (Free)" : "Gemini TTS (Free fallback ready)"
        }...`
      );

      const tempClipsDir = path.join(dir, "_clips");
      if (!fs.existsSync(tempClipsDir)) {
        fs.mkdirSync(tempClipsDir, { recursive: true });
      }

      const segmentsAudioDir = path.join(dir, "tts_segments");
      if (!fs.existsSync(segmentsAudioDir)) {
        fs.mkdirSync(segmentsAudioDir, { recursive: true });
      }

      const timedClips: Array<{
        startSec: number;
        endSec?: number;
        wavPath: string;
      }> = [];
      for (let i = 0; i < project.segments.length; i++) {
        checkCancel();
        const seg = project.segments[i];
        const clipPath = path.join(tempClipsDir, `clip_${i}.wav`);
        const cachedOk =
          resume && fs.existsSync(clipPath) && fs.statSync(clipPath).size > 44;

        if (!cachedOk) {
          const voiceName =
            project.speakerVoices[seg.speaker] ||
            (settings.ttsVoiceGender === "male" ? "Charon" : "Kore");
          const segText = seg.translatedText || seg.originalText;
          const clonedModel = voiceName.startsWith("clone:")
            ? getVoiceCloneModel(voiceName.slice("clone:".length))
            : null;
          let wavBuf: Buffer;
          if (clonedModel) {
            wavBuf = (
              await synthesizeWithClonedVoiceModel({
                model: clonedModel,
                text: segText,
                ttsProvider: activeTtsProvider,
                speed: settings.speakingSpeed || 1.0,
              })
            ).wavBuffer;
          } else if (activeTtsProvider === "free") {
            wavBuf = await generateFreeSpeechWavBuffer({
              text: segText,
              voiceName,
              targetLanguage: project.targetLanguage,
              gender: settings.ttsVoiceGender,
            });
          } else {
            try {
              wavBuf = await generateSpeechWavBuffer({
                text: segText,
                voiceName,
                style: "Natural expressive movie dubbing voice",
              });
            } catch {
              activeTtsProvider = "free";
              appendProjectLog(
                project.folderName,
                "Gemini TTS rate limit/quota reached — automatically switched to AI Voice (Free) for remaining segments."
              );
              wavBuf = await generateFreeSpeechWavBuffer({
                text: segText,
                voiceName,
                targetLanguage: project.targetLanguage,
                gender: settings.ttsVoiceGender,
              });
            }
          }
          fs.writeFileSync(clipPath, wavBuf);
          fs.writeFileSync(
            path.join(
              segmentsAudioDir,
              `seg_${String(i + 1).padStart(3, "0")}.wav`
            ),
            wavBuf
          );
          if (i < project.segments.length - 1) {
            await new Promise((r) =>
              setTimeout(r, activeTtsProvider === "free" ? 40 : 250)
            );
          }
        }
        timedClips.push({
          startSec: seg.startSec,
          endSec: seg.endSec,
          wavPath: clipPath,
        });
      }

      // Step 5: Synchronizing timeline audio
      project.status = "Synchronizing";
      project.progress = 78;
      saveProjectSettings(project);
      appendProjectLog(
        project.folderName,
        "Step 5: Synchronizing dubbed audio timeline..."
      );

      const voiceWavName = "Khmer_Voice.wav";
      const voiceWavPath = path.join(dir, voiceWavName);
      await mixTimedWavClips(
        timedClips,
        voiceWavPath,
        settings.speakingSpeed || 1.0,
        settings.audioOffsetMs || 0,
        settings.timingSync || "auto"
      );
      fs.rmSync(tempClipsDir, { recursive: true, force: true });
      const voiceMp3Name = "Khmer_Voice.mp3";
      const voiceMp3Path = path.join(dir, voiceMp3Name);
      await convertWavToMp3(voiceWavPath, voiceMp3Path);
      project.files.khmerVoice = voiceWavName;
      project.files.khmerVoiceMp3 = voiceMp3Name;
      saveProjectSettings(project);
      checkCancel();

      // Step 6: Render Final MP4 via FFmpeg
      project.status = "Rendering";
      project.progress = 85;
      saveProjectSettings(project);
      appendProjectLog(project.folderName, "Step 6: Rendering final MP4 video...");

      const assPath = path.join(dir, "styled_subtitles.ass");
      fs.writeFileSync(
        assPath,
        buildAssContent(project.segments, project.subtitleStyle, true),
        "utf-8"
      );

      const dubbedName = "Khmer_Dubbed.mp4";
      const dubbedPath = path.join(dir, dubbedName);
      const renderResult = await renderFinalVideo({
        videoPath,
        hasOriginalAudio: Boolean(project.videoMeta?.hasAudio),
        durationSec: project.videoMeta?.durationSec || 10,
        voiceWavPath,
        assPath,
        outputVideoPath: dubbedPath,
        renderOptions: project.renderOptions,
        gpuHardwareAcceleration: Boolean(settings.gpuHardwareAcceleration),
        renderingProfile: settings.renderingProfile || "balanced_cpu",
        onProgress: (pct) => {
          project.progress = Math.min(99, 85 + Math.round(pct * 0.14));
          saveProjectSettings(project);
        },
        onSpawn: (proc) => activeRenderProcesses.set(project.id, proc),
      });
      appendProjectLog(
        project.folderName,
        `Video encoder used: ${renderResult.usedEncoder}`
      );

      activeRenderProcesses.delete(project.id);
      project.files.dubbedVideo = dubbedName;
      project.status = "Completed";
      project.progress = 100;
      saveProjectSettings(project);
      appendProjectLog(project.folderName, "Completed full dubbing & render pipeline.");
      res.json({ project });
    } catch (err) {
      activeRenderProcesses.delete(project.id);
      const rawMsg = err instanceof Error ? err.message : String(err);
      if (rawMsg === "CANCELLED") {
        project.status = "Cancelled";
      } else {
        project.status = "Failed";
        project.errorMessage = formatError(err).message;
      }
      saveProjectSettings(project);
      appendProjectLog(project.folderName, `Error: ${project.errorMessage || rawMsg}`);
      const { status, message } = formatError(err);
      res.status(rawMsg === "CANCELLED" ? 200 : status).json({
        project,
        error: rawMsg === "CANCELLED" ? undefined : message,
      });
    }
  });

  // ------------------------------------------------------------------
  // 5. Individual Pipeline Steps (Transcription, Translation, Subtitles, Render)
  // ------------------------------------------------------------------
  app.post("/api/transcription", async (req, res) => {
    try {
      const { projectId, settings = {} } = req.body as {
        projectId: string;
        settings?: Partial<EngineSettings>;
      };
      const project = findProjectById(projectId);
      if (!project) return res.status(404).json({ error: "Project not found." });

      const dir = getProjectDir(project.folderName);
      const videoPath = path.join(dir, project.files.originalVideo || "");
      if (!fs.existsSync(videoPath)) {
        return res.status(400).json({ error: "Original video missing." });
      }

      const mp3Name = "extracted_audio.mp3";
      const mp3Path = path.join(dir, mp3Name);
      await extractAudio(videoPath, mp3Path);
      project.files.extractedAudio = mp3Name;

      const transcript = await transcribeAudioFile({
        audioPath: mp3Path,
        durationSec: project.videoMeta?.durationSec || 60,
        settings,
      });

      project.sourceLanguage = transcript.detectedLanguage;
      project.segments = transcript.segments;
      const origSrtName = "Original_Subtitles.srt";
      fs.writeFileSync(
        path.join(dir, origSrtName),
        buildSrtContent(project.segments, false),
        "utf-8"
      );
      if (!project.files.subtitlesSrt) {
        project.files.subtitlesSrt = origSrtName;
      }
      saveProjectSettings(project);
      appendProjectLog(
        project.folderName,
        `Transcribed ${transcript.segments.length} segments (${transcript.detectedLanguage}) and generated ${origSrtName}.`
      );
      res.json({ project, rawTranscript: transcript.rawTranscript });
    } catch (err) {
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post("/api/translation", async (req, res) => {
    try {
      const { projectId, targetLanguage, settings = {} } = req.body as {
        projectId: string;
        targetLanguage?: string;
        settings?: Partial<EngineSettings>;
      };
      const project = findProjectById(projectId);
      if (!project) return res.status(404).json({ error: "Project not found." });
      if (project.segments.length === 0) {
        return res
          .status(400)
          .json({ error: "No subtitle segments found. Run transcription first." });
      }

      const lang = targetLanguage || project.targetLanguage || "km";
      const translated = await translateSubtitleSegments({
        segments: project.segments,
        targetLanguage: lang,
        settings,
      });
      project.targetLanguage = lang;
      project.segments = translated.segments;

      const srtName = "Khmer_Subtitles.srt";
      fs.writeFileSync(
        path.join(getProjectDir(project.folderName), srtName),
        buildSrtContent(project.segments, true),
        "utf-8"
      );
      project.files.subtitlesSrt = srtName;
      saveProjectSettings(project);
      appendProjectLog(
        project.folderName,
        `Translated subtitles to ${lang} using ${translated.modelUsed}.`
      );
      res.json({ project, modelUsed: translated.modelUsed });
    } catch (err) {
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post("/api/subtitles/export", (req, res) => {
    const {
      segments = [],
      format = "srt",
      style = defaultSubtitleStyle(),
      useTranslated = true,
      track,
      encoding = "utf-8",
      lineEnding = "lf",
      includeTimestamps = false,
      includeSpeakers = false,
    } = req.body as {
      segments: SubtitleSegment[];
      format: "srt" | "vtt" | "ass" | "txt";
      style?: SubtitleStyle;
      useTranslated?: boolean;
      track?: SubtitleTrackMode;
      encoding?: SubtitleEncoding;
      lineEnding?: SubtitleLineEnding;
      includeTimestamps?: boolean;
      includeSpeakers?: boolean;
    };

    const allowedEncodings = new Set<SubtitleEncoding>([
      "utf-8",
      "utf-8-bom",
      "utf-16le",
      "utf-16be",
      "windows-1252",
      "iso-8859-1",
    ]);
    const safeEncoding: SubtitleEncoding = allowedEncodings.has(encoding)
      ? encoding
      : "utf-8";
    const safeLineEnding: SubtitleLineEnding =
      lineEnding === "crlf" ? "crlf" : "lf";
    const resolvedTrack: SubtitleTrackMode =
      track === "original" || track === "bilingual" || track === "translated"
        ? track
        : useTranslated
          ? "translated"
          : "original";

    const buildOpts = {
      track: resolvedTrack,
      includeTimestamps: Boolean(includeTimestamps),
      includeSpeakers: Boolean(includeSpeakers),
    };

    let rawContent = "";
    if (format === "vtt") {
      rawContent = buildVttContent(segments, resolvedTrack, buildOpts);
    } else if (format === "ass") {
      rawContent = buildAssContent(segments, style, resolvedTrack, buildOpts);
    } else if (format === "txt") {
      rawContent = buildTxtContent(segments, resolvedTrack, buildOpts);
    } else {
      rawContent = buildSrtContent(segments, resolvedTrack, buildOpts);
    }

    const { buffer, normalizedText, unmappedChars } = encodeSubtitleTextBuffer(
      rawContent,
      safeEncoding,
      safeLineEnding
    );

    const mimeBase =
      format === "vtt"
        ? "text/vtt"
        : format === "srt"
          ? "application/x-subrip"
          : "text/plain";
    const charsetParam =
      safeEncoding === "utf-8-bom" ? "utf-8" : safeEncoding;

    res.json({
      content: normalizedText,
      contentBase64: buffer.toString("base64"),
      format,
      encoding: safeEncoding,
      lineEnding: safeLineEnding,
      track: resolvedTrack,
      mimeType: `${mimeBase};charset=${charsetParam}`,
      byteLength: buffer.length,
      unmappedChars,
    });
  });

  app.post("/api/voices/generate", async (req, res) => {
    try {
      const {
        text,
        voiceName = "km-KH-SreymomNeural",
        style = "Clear, expressive Khmer narrator voice",
        speed = 1.0,
        format = "wav",
        ttsProvider = "free",
        targetLanguage = "km",
      } = req.body as {
        text: string;
        voiceName?: string;
        style?: string;
        speed?: number;
        format?: "wav" | "mp3";
        ttsProvider?: "gemini" | "free";
        targetLanguage?: string;
      };

      const clonedModel = voiceName.startsWith("clone:")
        ? getVoiceCloneModel(voiceName.slice("clone:".length))
        : null;
      let wavBuffer: Buffer;
      if (clonedModel) {
        wavBuffer = (
          await synthesizeWithClonedVoiceModel({
            model: clonedModel,
            text,
            ttsProvider,
            speed,
          })
        ).wavBuffer;
      } else if (ttsProvider !== "gemini") {
        const mp3Buffer = await generateFreeSpeechMp3Buffer({
          text,
          voiceName,
          targetLanguage,
        });
        const needsSpeedAdjust = Math.abs((speed || 1.0) - 1.0) > 0.02;
        if (format === "mp3" && !needsSpeedAdjust) {
          return res.json({
            audioBase64: mp3Buffer.toString("base64"),
            mimeType: "audio/mpeg",
            format: "mp3",
          });
        }
        try {
          wavBuffer = await generateFreeSpeechWavBuffer({
            text,
            voiceName,
            targetLanguage,
          });
        } catch {
          // Serverless runtimes without system FFmpeg can return native MP3 directly
          return res.json({
            audioBase64: mp3Buffer.toString("base64"),
            mimeType: "audio/mpeg",
            format: "mp3",
          });
        }
      } else {
        try {
          wavBuffer = await generateSpeechWavBuffer({ text, voiceName, style });
        } catch {
          const mp3Buffer = await generateFreeSpeechMp3Buffer({
            text,
            voiceName,
            targetLanguage,
          });
          try {
            wavBuffer = await generateFreeSpeechWavBuffer({
              text,
              voiceName,
              targetLanguage,
            });
          } catch {
            return res.json({
              audioBase64: mp3Buffer.toString("base64"),
              mimeType: "audio/mpeg",
              format: "mp3",
            });
          }
        }
      }
      if (!clonedModel && Math.abs((speed || 1.0) - 1.0) > 0.02) {
        const tmpIn = path.join(TEMP_UPLOADS, `tts_in_${Date.now()}.wav`);
        const tmpOut = path.join(TEMP_UPLOADS, `tts_out_${Date.now()}.wav`);
        fs.writeFileSync(tmpIn, wavBuffer);
        await adjustWavSpeedAndOffset(tmpIn, tmpOut, speed, 0);
        wavBuffer = fs.readFileSync(tmpOut);
        if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn);
        if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
      }

      if (format === "mp3") {
        const mp3Buffer = await convertWavBufferToMp3Buffer(
          wavBuffer,
          TEMP_UPLOADS
        );
        return res.json({
          audioBase64: mp3Buffer.toString("base64"),
          mimeType: "audio/mpeg",
          format: "mp3",
        });
      }

      res.json({
        audioBase64: wavBuffer.toString("base64"),
        mimeType: "audio/wav",
        format: "wav",
      });
    } catch (err) {
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post("/api/voices/export-audio", async (req, res) => {
    try {
      const {
        audioBase64,
        format = "wav",
        filename = "kiksma_voice",
      } = req.body as {
        audioBase64?: string;
        format?: "wav" | "mp3";
        filename?: string;
      };
      if (!audioBase64 || typeof audioBase64 !== "string") {
        return res.status(400).json({ error: "audioBase64 is required." });
      }

      const rawBase = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, "_");
      const baseName = rawBase.replace(/\.(wav|mp3)$/i, "") || "kiksma_voice";
      const wavBuf = Buffer.from(audioBase64, "base64");

      if (format === "mp3") {
        const mp3Buf = await convertWavBufferToMp3Buffer(wavBuf, TEMP_UPLOADS);
        res.setHeader("Content-Type", "audio/mpeg");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${baseName}.mp3"`
        );
        return res.send(mp3Buf);
      }

      res.setHeader("Content-Type", "audio/wav");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${baseName}.wav"`
      );
      return res.send(wavBuf);
    } catch (err) {
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    }
  });

  async function synthesizeProjectVoiceTrack(params: {
    project: ProjectRecord;
    speakingSpeed: number;
    audioOffsetMs: number;
    timingSync: "auto" | "match_subtitle" | "manual";
    overrideVoiceName?: string;
    ttsVoiceGender?: "auto" | "female" | "male" | "custom";
    onlyTranslated?: boolean;
    ttsProvider?: "gemini" | "free";
  }): Promise<{ project: ProjectRecord; synthesizedCount: number }> {
    const {
      project,
      speakingSpeed,
      audioOffsetMs,
      timingSync,
      overrideVoiceName,
      ttsVoiceGender = "auto",
      onlyTranslated = false,
      ttsProvider = "free",
    } = params;
    let activeProvider: "gemini" | "free" =
      ttsProvider === "gemini" ? "gemini" : "free";

    if (project.segments.length === 0) {
      throw Object.assign(new Error("No dialogue segments available."), {
        status: 400,
      });
    }

    const speakableSegments = project.segments.filter((s) =>
      onlyTranslated
        ? Boolean(s.translatedText?.trim())
        : Boolean((s.translatedText || s.originalText || "").trim())
    );
    if (speakableSegments.length === 0) {
      throw Object.assign(
        new Error(
          onlyTranslated
            ? "No translated subtitle segments available for TTS."
            : "No dialogue text to synthesize."
        ),
        { status: 400 }
      );
    }

    const dir = getProjectDir(project.folderName);
    const tempClipsDir = path.join(dir, "_clips");
    if (fs.existsSync(tempClipsDir)) {
      fs.rmSync(tempClipsDir, { recursive: true, force: true });
    }
    fs.mkdirSync(tempClipsDir, { recursive: true });

    const segmentsAudioDir = path.join(dir, "tts_segments");
    if (fs.existsSync(segmentsAudioDir)) {
      fs.rmSync(segmentsAudioDir, { recursive: true, force: true });
    }
    fs.mkdirSync(segmentsAudioDir, { recursive: true });

    project.status = "Generating Voice";
    project.progress = 10;
    project.errorMessage = undefined;
    saveProjectSettings(project);
    appendProjectLog(
      project.folderName,
      `Synthesizing AI Voice [${activeProvider === "free" ? "FREE" : "Gemini"}] (${speakableSegments.length} segments, timingSync=${timingSync}, speed=${speakingSpeed}x)...`
    );

    const timedClips: Array<{
      startSec: number;
      endSec?: number;
      wavPath: string;
    }> = [];

    for (let i = 0; i < speakableSegments.length; i++) {
      const seg = speakableSegments[i];
      const segOriginalIndex = project.segments.findIndex(
        (item) => item.id === seg.id
      );
      const persistIdx = segOriginalIndex >= 0 ? segOriginalIndex : i;
      const spokenText = (
        onlyTranslated ? seg.translatedText : seg.translatedText || seg.originalText
      ).trim();
      const voiceName =
        overrideVoiceName && overrideVoiceName !== "auto"
          ? overrideVoiceName
          : project.speakerVoices[seg.speaker] ||
            (ttsVoiceGender === "male" ? "Charon" : "Kore");

      const clonedModel = voiceName.startsWith("clone:")
        ? getVoiceCloneModel(voiceName.slice("clone:".length))
        : null;
      let wavBuf: Buffer;
      if (clonedModel) {
        wavBuf = (
          await synthesizeWithClonedVoiceModel({
            model: clonedModel,
            text: spokenText,
            ttsProvider: activeProvider,
            speed: speakingSpeed,
          })
        ).wavBuffer;
      } else if (activeProvider === "free") {
        wavBuf = await generateFreeSpeechWavBuffer({
          text: spokenText,
          voiceName,
          targetLanguage: project.targetLanguage,
          gender: ttsVoiceGender,
        });
      } else {
        try {
          wavBuf = await generateSpeechWavBuffer({
            text: spokenText,
            voiceName,
            style: "Natural expressive movie dubbing voice",
          });
        } catch {
          activeProvider = "free";
          appendProjectLog(
            project.folderName,
            "Gemini TTS rate limit reached — automatically switched to AI Voice (Free) to finish dubbing."
          );
          wavBuf = await generateFreeSpeechWavBuffer({
            text: spokenText,
            voiceName,
            targetLanguage: project.targetLanguage,
            gender: ttsVoiceGender,
          });
        }
      }
      const clipPath = path.join(tempClipsDir, `clip_${i}.wav`);
      fs.writeFileSync(clipPath, wavBuf);
      fs.writeFileSync(
        path.join(
          segmentsAudioDir,
          `seg_${String(persistIdx + 1).padStart(3, "0")}.wav`
        ),
        wavBuf
      );
      timedClips.push({
        startSec: seg.startSec,
        endSec: seg.endSec,
        wavPath: clipPath,
      });

      project.progress = 10 + Math.round(((i + 1) / speakableSegments.length) * 70);
      saveProjectSettings(project);

      if (i < speakableSegments.length - 1) {
        await new Promise((r) =>
          setTimeout(r, activeProvider === "free" ? 40 : 200)
        );
      }
    }

    project.status = "Synchronizing";
    project.progress = 85;
    saveProjectSettings(project);

    const voiceWavName = "Khmer_Voice.wav";
    const voiceWavPath = path.join(dir, voiceWavName);
    await mixTimedWavClips(
      timedClips,
      voiceWavPath,
      speakingSpeed,
      audioOffsetMs,
      timingSync
    );
    fs.rmSync(tempClipsDir, { recursive: true, force: true });

    const voiceMp3Name = "Khmer_Voice.mp3";
    const voiceMp3Path = path.join(dir, voiceMp3Name);
    await convertWavToMp3(voiceWavPath, voiceMp3Path);

    project.files.khmerVoice = voiceWavName;
    project.files.khmerVoiceMp3 = voiceMp3Name;
    project.status = project.files.dubbedVideo ? "Completed" : "Waiting";
    project.progress = project.files.dubbedVideo ? 100 : 88;
    saveProjectSettings(project);
    appendProjectLog(
      project.folderName,
      `Generated timing-synced AI Voice track [${activeProvider === "free" ? "FREE" : "Gemini"}] (${voiceWavName} + ${voiceMp3Name}) for ${timedClips.length} segments.`
    );
    return { project, synthesizedCount: timedClips.length };
  }

  // Export project full TTS track separately as WAV or MP3
  app.get("/api/projects/:id/voice-track/export", async (req, res) => {
    try {
      const project = findProjectById(req.params.id);
      if (!project) return res.status(404).json({ error: "Project not found." });

      const fmt = req.query.format === "mp3" ? "mp3" : "wav";
      const dir = getProjectDir(project.folderName);
      const wavName = project.files.khmerVoice || "Khmer_Voice.wav";
      const wavPath = path.join(dir, wavName);

      if (!fs.existsSync(wavPath)) {
        return res.status(404).json({
          error:
            "Generated TTS voice track not found. Generate AI Voice first.",
        });
      }

      if (fmt === "mp3") {
        const mp3Name = project.files.khmerVoiceMp3 || "Khmer_Voice.mp3";
        const mp3Path = path.join(dir, mp3Name);
        const wavStat = fs.statSync(wavPath);
        const needsConvert =
          !fs.existsSync(mp3Path) || fs.statSync(mp3Path).mtimeMs < wavStat.mtimeMs;
        if (needsConvert) {
          await convertWavToMp3(wavPath, mp3Path);
          project.files.khmerVoiceMp3 = mp3Name;
          saveProjectSettings(project);
        }
        return res.download(mp3Path, `${project.folderName}_TTS_Voice.mp3`);
      }

      return res.download(wavPath, `${project.folderName}_TTS_Voice.wav`);
    } catch (err) {
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    }
  });

  // Export an individual subtitle segment's generated TTS track as WAV or MP3
  app.get(
    "/api/projects/:id/voice-segments/:segmentIndex/export",
    async (req, res) => {
      try {
        const project = findProjectById(req.params.id);
        if (!project)
          return res.status(404).json({ error: "Project not found." });

        const segIndex = Number(req.params.segmentIndex);
        if (
          !Number.isInteger(segIndex) ||
          segIndex < 0 ||
          segIndex >= project.segments.length
        ) {
          return res
            .status(400)
            .json({ error: "Invalid subtitle segment index." });
        }

        const seg = project.segments[segIndex];
        const spokenText = (seg.translatedText || seg.originalText || "").trim();
        if (!spokenText) {
          return res
            .status(400)
            .json({ error: "Selected segment has no dialogue text." });
        }

        const fmt = req.query.format === "mp3" ? "mp3" : "wav";
        const reqProvider = req.query.ttsProvider === "gemini" ? "gemini" : "free";
        const overrideVoice =
          typeof req.query.voiceName === "string" &&
          req.query.voiceName !== "auto"
            ? req.query.voiceName
            : undefined;
        const speedParam = Number(req.query.speed || 1.0);
        const safeSpeed = Number.isFinite(speedParam)
          ? Math.min(2.0, Math.max(0.5, speedParam))
          : 1.0;

        const dir = getProjectDir(project.folderName);
        const segmentsAudioDir = path.join(dir, "tts_segments");
        if (!fs.existsSync(segmentsAudioDir)) {
          fs.mkdirSync(segmentsAudioDir, { recursive: true });
        }

        const padded = String(segIndex + 1).padStart(3, "0");
        const wavPath = path.join(segmentsAudioDir, `seg_${padded}.wav`);
        const mp3Path = path.join(segmentsAudioDir, `seg_${padded}.mp3`);

        if (!fs.existsSync(wavPath) || fs.statSync(wavPath).size <= 44 || overrideVoice) {
          const voiceName =
            overrideVoice || project.speakerVoices[seg.speaker] || "km-KH-SreymomNeural";
          let wavBuf: Buffer;
          if (reqProvider !== "gemini") {
            wavBuf = await generateFreeSpeechWavBuffer({
              text: spokenText,
              voiceName,
              targetLanguage: project.targetLanguage,
            });
          } else {
            try {
              wavBuf = await generateSpeechWavBuffer({
                text: spokenText,
                voiceName,
                style: "Natural expressive movie dubbing voice",
              });
            } catch {
              wavBuf = await generateFreeSpeechWavBuffer({
                text: spokenText,
                voiceName,
                targetLanguage: project.targetLanguage,
              });
            }
          }
          if (Math.abs(safeSpeed - 1.0) > 0.02) {
            const tmpIn = path.join(TEMP_UPLOADS, `seg_in_${Date.now()}.wav`);
            const tmpOut = path.join(TEMP_UPLOADS, `seg_out_${Date.now()}.wav`);
            fs.writeFileSync(tmpIn, wavBuf);
            await adjustWavSpeedAndOffset(tmpIn, tmpOut, safeSpeed, 0);
            wavBuf = fs.readFileSync(tmpOut);
            if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn);
            if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
          }
          fs.writeFileSync(wavPath, wavBuf);
        }

        const downloadBase = `${project.folderName}_Segment_${padded}`;
        if (fmt === "mp3") {
          const wavStat = fs.statSync(wavPath);
          if (
            !fs.existsSync(mp3Path) ||
            fs.statSync(mp3Path).mtimeMs < wavStat.mtimeMs
          ) {
            await convertWavToMp3(wavPath, mp3Path);
          }
          return res.download(mp3Path, `${downloadBase}.mp3`);
        }

        return res.download(wavPath, `${downloadBase}.wav`);
      } catch (err) {
        const { status, message } = formatError(err);
        res.status(status).json({ error: message });
      }
    }
  );

  app.post("/api/voices/dub-project", async (req, res) => {
    const {
      projectId,
      speakingSpeed = 1.0,
      audioOffsetMs = 0,
      timingSync = "auto",
      overrideVoiceName,
      ttsVoiceGender = "auto",
      onlyTranslated = false,
      ttsProvider = "free",
    } = req.body as {
      projectId: string;
      speakingSpeed?: number;
      audioOffsetMs?: number;
      timingSync?: "auto" | "match_subtitle" | "manual";
      overrideVoiceName?: string;
      ttsVoiceGender?: "auto" | "female" | "male" | "custom";
      onlyTranslated?: boolean;
      ttsProvider?: "gemini" | "free";
    };
    const project = findProjectById(projectId);
    if (!project) return res.status(404).json({ error: "Project not found." });

    try {
      const result = await synthesizeProjectVoiceTrack({
        project,
        speakingSpeed,
        audioOffsetMs,
        timingSync,
        overrideVoiceName,
        ttsVoiceGender,
        onlyTranslated,
        ttsProvider,
      });
      res.json(result);
    } catch (err) {
      project.status = "Failed";
      project.errorMessage = formatError(err).message;
      saveProjectSettings(project);
      appendProjectLog(project.folderName, `AI Voice error: ${project.errorMessage}`);
      const { status, message } = formatError(err);
      res.status(status).json({ project, error: message });
    }
  });

  app.post("/api/voices/batch-dub", async (req, res) => {
    const {
      projectIds,
      speakingSpeed = 1.0,
      audioOffsetMs = 0,
      timingSync = "auto",
      overrideVoiceName,
      ttsVoiceGender = "auto",
      onlyTranslated = true,
      ttsProvider = "free",
    } = req.body as {
      projectIds?: string[];
      speakingSpeed?: number;
      audioOffsetMs?: number;
      timingSync?: "auto" | "match_subtitle" | "manual";
      overrideVoiceName?: string;
      ttsVoiceGender?: "auto" | "female" | "male" | "custom";
      onlyTranslated?: boolean;
      ttsProvider?: "gemini" | "free";
    };

    const allProjects = listProjects();
    const targets =
      Array.isArray(projectIds) && projectIds.length > 0
        ? projectIds
            .map((id) => allProjects.find((p) => p.id === id))
            .filter((p): p is ProjectRecord => Boolean(p))
        : allProjects.filter((p) =>
            onlyTranslated
              ? p.segments.some((s) => Boolean(s.translatedText?.trim()))
              : p.segments.length > 0
          );

    if (targets.length === 0) {
      return res.status(400).json({
        error: "No eligible projects with translated subtitle segments found.",
      });
    }

    const results: Array<{
      projectId: string;
      title: string;
      ok: boolean;
      synthesizedCount?: number;
      voiceFile?: string;
      error?: string;
    }> = [];

    for (const proj of targets) {
      try {
        const out = await synthesizeProjectVoiceTrack({
          project: proj,
          speakingSpeed,
          audioOffsetMs,
          timingSync,
          overrideVoiceName,
          ttsVoiceGender,
          onlyTranslated,
          ttsProvider,
        });
        results.push({
          projectId: proj.id,
          title: proj.title,
          ok: true,
          synthesizedCount: out.synthesizedCount,
          voiceFile: out.project.files.khmerVoice,
        });
      } catch (err) {
        proj.status = "Failed";
        proj.errorMessage = formatError(err).message;
        saveProjectSettings(proj);
        results.push({
          projectId: proj.id,
          title: proj.title,
          ok: false,
          error: proj.errorMessage,
        });
      }
    }

    res.json({
      totalProjects: targets.length,
      completedCount: results.filter((r) => r.ok).length,
      failedCount: results.filter((r) => !r.ok).length,
      results,
      projects: listProjects(),
    });
  });

  app.post("/api/render", async (req, res) => {
    const {
      projectId,
      renderOptions,
      subtitleStyle,
      gpuHardwareAcceleration = false,
      renderingProfile = "balanced_cpu",
      mode = "dubbed",
    } = req.body as {
      projectId: string;
      renderOptions?: RenderOptions;
      subtitleStyle?: SubtitleStyle;
      gpuHardwareAcceleration?: boolean;
      renderingProfile?: "balanced_cpu" | "speed_gpu" | "high_quality_cpu";
      mode?: "dubbed" | "recap";
    };

    const project = findProjectById(projectId);
    if (!project) return res.status(404).json({ error: "Project not found." });

    try {
      const dir = getProjectDir(project.folderName);
      const videoPath = path.join(dir, project.files.originalVideo || "");
      if (!fs.existsSync(videoPath)) {
        return res.status(400).json({ error: "Original video file not found." });
      }

      if (renderOptions) project.renderOptions = renderOptions;
      if (subtitleStyle) project.subtitleStyle = subtitleStyle;

      project.status = "Rendering";
      project.progress = 10;
      saveProjectSettings(project);

      const assPath = path.join(dir, "styled_subtitles.ass");
      if (project.segments.length > 0) {
        fs.writeFileSync(
          assPath,
          buildAssContent(project.segments, project.subtitleStyle, true),
          "utf-8"
        );
      }

      const voiceWavPath = project.files.khmerVoice
        ? path.join(dir, project.files.khmerVoice)
        : undefined;
      const outName = mode === "recap" ? "Story_Recap.mp4" : "Khmer_Dubbed.mp4";
      const outPath = path.join(dir, outName);

      const renderResult = await renderFinalVideo({
        videoPath,
        hasOriginalAudio: Boolean(project.videoMeta?.hasAudio),
        durationSec: project.videoMeta?.durationSec || 10,
        voiceWavPath,
        assPath: project.segments.length > 0 ? assPath : undefined,
        outputVideoPath: outPath,
        renderOptions: project.renderOptions,
        gpuHardwareAcceleration: Boolean(gpuHardwareAcceleration),
        renderingProfile,
        onProgress: (pct) => {
          project.progress = pct;
          saveProjectSettings(project);
        },
        onSpawn: (proc) => activeRenderProcesses.set(project.id, proc),
      });

      activeRenderProcesses.delete(project.id);
      if (mode === "recap") project.files.recapVideo = outName;
      else project.files.dubbedVideo = outName;

      project.status = "Completed";
      project.progress = 100;
      saveProjectSettings(project);
      appendProjectLog(
        project.folderName,
        `Rendered ${outName} successfully (${renderResult.usedEncoder}).`
      );
      res.json({ project });
    } catch (err) {
      activeRenderProcesses.delete(project.id);
      const rawMsg = err instanceof Error ? err.message : String(err);
      project.status = rawMsg === "CANCELLED" ? "Cancelled" : "Failed";
      project.errorMessage = rawMsg === "CANCELLED" ? undefined : formatError(err).message;
      saveProjectSettings(project);
      const { status, message } = formatError(err);
      res.status(rawMsg === "CANCELLED" ? 200 : status).json({
        project,
        error: rawMsg === "CANCELLED" ? undefined : message,
      });
    }
  });

  // ------------------------------------------------------------------
  // 6. AI Story Recap Studio (Project-based or Standalone Text)
  // ------------------------------------------------------------------
  app.post("/api/recap", async (req, res) => {
    try {
      const {
        projectId,
        sourceText = "",
        style = "Movie Summary",
        length = "medium",
        customMinutes,
        targetLanguage = "km",
        settings = {},
      } = req.body as {
        projectId?: string;
        sourceText?: string;
        style?: string;
        length?: string;
        customMinutes?: number;
        targetLanguage?: string;
        settings?: Partial<EngineSettings>;
      };

      let inputMaterial = sourceText.trim();
      let project: ProjectRecord | null = null;

      if (projectId) {
        project = findProjectById(projectId);
        if (!project) return res.status(404).json({ error: "Project not found." });

        if (!inputMaterial) {
          if (project.segments.length > 0) {
            inputMaterial = project.segments
              .map((s) => `[${s.speaker}] ${s.originalText}`)
              .join("\n");
          } else if (project.files.originalVideo) {
            const dir = getProjectDir(project.folderName);
            const mp3Path = path.join(dir, "extracted_audio.mp3");
            if (!fs.existsSync(mp3Path)) {
              await extractAudio(path.join(dir, project.files.originalVideo), mp3Path);
              project.files.extractedAudio = "extracted_audio.mp3";
            }
            const tr = await transcribeAudioFile({
              audioPath: mp3Path,
              durationSec: project.videoMeta?.durationSec || 60,
              settings,
            });
            project.segments = tr.segments;
            project.sourceLanguage = tr.detectedLanguage;
            inputMaterial = tr.rawTranscript;
          }
        }
      }

      if (!inputMaterial) {
        return res
          .status(400)
          .json({ error: "Provide story text or select a video project with audio." });
      }

      const { recap, modelUsed } = await generateStoryRecap({
        sourceText: inputMaterial,
        style,
        length,
        customMinutes,
        targetLanguage,
        settings,
      });

      if (project) {
        project.recap = recap;
        const scriptName = "Story_Recap_Script.txt";
        fs.writeFileSync(
          path.join(getProjectDir(project.folderName), scriptName),
          `${recap.title}\n\n${recap.fullScript}`,
          "utf-8"
        );
        project.files.recapScript = scriptName;
        saveProjectSettings(project);
        appendProjectLog(
          project.folderName,
          `Generated Story Recap (${style}, ${length}) using ${modelUsed}.`
        );
      }

      res.json({ recap, project, modelUsed });
    } catch (err) {
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post("/api/recap/regenerate-paragraph", async (req, res) => {
    try {
      const {
        fullContext,
        heading,
        currentText,
        instruction,
        targetLanguage = "km",
      } = req.body as {
        fullContext: string;
        heading: string;
        currentText: string;
        instruction: string;
        targetLanguage?: string;
      };
      const updatedText = await regenerateRecapParagraph({
        fullContext,
        heading,
        currentText,
        instruction,
        targetLanguage,
      });
      res.json({ text: updatedText });
    } catch (err) {
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post("/api/recap/synthesize-voice", async (req, res) => {
    try {
      const {
        projectId,
        scriptText,
        voiceName = "km-KH-SreymomNeural",
        speakingSpeed = 1.0,
        ttsProvider = "free",
      } = req.body as {
        projectId: string;
        scriptText: string;
        voiceName?: string;
        speakingSpeed?: number;
        ttsProvider?: "gemini" | "free";
      };
      const project = findProjectById(projectId);
      if (!project) return res.status(404).json({ error: "Project not found." });

      let wavBuf: Buffer;
      if (ttsProvider !== "gemini") {
        wavBuf = await generateFreeSpeechWavBuffer({
          text: scriptText,
          voiceName,
          targetLanguage: project.targetLanguage,
        });
      } else {
        try {
          wavBuf = await generateSpeechWavBuffer({
            text: scriptText,
            voiceName,
            style: "Engaging dramatic Khmer movie recap narrator",
          });
        } catch {
          wavBuf = await generateFreeSpeechWavBuffer({
            text: scriptText,
            voiceName,
            targetLanguage: project.targetLanguage,
          });
        }
      }

      const dir = getProjectDir(project.folderName);
      const voiceNameFile = "Khmer_Voice.wav";
      const voiceMp3File = "Khmer_Voice.mp3";
      const outPath = path.join(dir, voiceNameFile);
      const outMp3Path = path.join(dir, voiceMp3File);
      const tmpIn = path.join(TEMP_UPLOADS, `recap_tts_${Date.now()}.wav`);
      fs.writeFileSync(tmpIn, wavBuf);
      await adjustWavSpeedAndOffset(tmpIn, outPath, speakingSpeed, 0);
      if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn);
      await convertWavToMp3(outPath, outMp3Path);

      project.files.khmerVoice = voiceNameFile;
      project.files.khmerVoiceMp3 = voiceMp3File;
      saveProjectSettings(project);
      appendProjectLog(
        project.folderName,
        "Generated Khmer Story Recap voiceover (WAV + MP3)."
      );
      res.json({ project });
    } catch (err) {
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    }
  });

  // Standalone quick text translator (Gemini free-tier with automatic Free Translate fallback)
  app.post("/api/translate-text", async (req, res) => {
    try {
      const { text, targetLanguage = "km", mode = "natural" } = req.body as {
        text: string;
        targetLanguage?: string;
        mode?: string;
      };
      if (!text?.trim()) {
        return res.status(400).json({ error: "Input text is required." });
      }
      try {
        const { result: resp } = await runWithModelFallback({}, (model, ai) =>
          ai.models.generateContent({
            model,
            contents: `Translate the following text into ${targetLanguage} (${mode} style):\n\n${text}`,
            config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } },
          })
        );
        res.json({ translatedText: (resp.text || "").trim() });
      } catch {
        const translatedText = await translateTextFreeGoogle(text, targetLanguage);
        res.json({ translatedText, provider: "free-translate" });
      }
    } catch (err) {
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    }
  });

  // ------------------------------------------------------------------
  // 7. Voice Cloning Studio API (Record/Upload Samples, Preview, Similarity)
  // ------------------------------------------------------------------
  app.get("/api/voice-clones", (_req, res) => {
    res.json({ models: listVoiceCloneModels() });
  });

  app.post("/api/voice-clones", upload.single("sample"), async (req, res) => {
    const file = req.file;
    if (!file) {
      return res
        .status(400)
        .json({ error: "Please record or upload a voice audio sample first." });
    }
    try {
      const body = req.body as Record<string, string | undefined>;
      const model = await createVoiceCloneModel({
        name: body.name || "",
        language: body.language || "km",
        gender: body.gender === "male" ? "male" : "female",
        baseVoice: body.baseVoice,
        similarity: body.similarity ? Number(body.similarity) : undefined,
        stability: body.stability ? Number(body.stability) : undefined,
        pitchShiftSemitones: body.pitchShiftSemitones
          ? Number(body.pitchShiftSemitones)
          : undefined,
        styleExaggeration: body.styleExaggeration
          ? Number(body.styleExaggeration)
          : undefined,
        consentConfirmed: body.consentConfirmed === "true",
        uploadedTempPath: file.path,
      });
      res.status(201).json({ model });
    } catch (err) {
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    } finally {
      if (fs.existsSync(file.path)) {
        fs.unlinkSync(file.path);
      }
    }
  });

  app.patch("/api/voice-clones/:id", upload.single("sample"), async (req, res) => {
    const file = req.file;
    try {
      const body = req.body as Record<string, unknown>;
      const parseNum = (val: unknown): number | undefined => {
        if (val === undefined || val === null || val === "") return undefined;
        const n = Number(val);
        return Number.isFinite(n) ? n : undefined;
      };
      const model = await updateVoiceCloneModel(req.params.id, {
        name: typeof body.name === "string" ? body.name : undefined,
        language: typeof body.language === "string" ? body.language : undefined,
        gender:
          body.gender === "male" || body.gender === "female"
            ? body.gender
            : undefined,
        baseVoice: typeof body.baseVoice === "string" ? body.baseVoice : undefined,
        similarity: parseNum(body.similarity),
        stability: parseNum(body.stability),
        pitchShiftSemitones: parseNum(body.pitchShiftSemitones),
        styleExaggeration: parseNum(body.styleExaggeration),
        uploadedTempPath: file?.path,
      });
      res.json({ model });
    } catch (err) {
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    } finally {
      if (file && fs.existsSync(file.path)) {
        fs.unlinkSync(file.path);
      }
    }
  });

  app.delete("/api/voice-clones/:id", (req, res) => {
    const ok = deleteVoiceCloneModel(req.params.id);
    if (!ok) {
      return res.status(404).json({ error: "Voice model not found." });
    }
    res.json({ ok: true });
  });

  app.get("/api/voice-clones/:id/sample", (req, res) => {
    const samplePath = getVoiceCloneSamplePath(req.params.id);
    if (!samplePath) {
      return res.status(404).json({ error: "Voice sample not found." });
    }
    res.sendFile(samplePath);
  });

  app.post("/api/voice-clones/:id/preview", async (req, res) => {
    try {
      const model = getVoiceCloneModel(req.params.id);
      if (!model) {
        return res.status(404).json({ error: "Voice model not found." });
      }
      const {
        text,
        ttsProvider = "free",
        similarity,
        stability,
        pitchShiftSemitones,
        styleExaggeration,
        baseVoice,
        speed = 1.0,
      } = req.body as {
        text?: string;
        ttsProvider?: "gemini" | "free";
        similarity?: number;
        stability?: number;
        pitchShiftSemitones?: number;
        styleExaggeration?: number;
        baseVoice?: string;
        speed?: number;
      };
      if (!text?.trim()) {
        return res
          .status(400)
          .json({ error: "Enter a preview script to synthesize." });
      }

      const { wavBuffer, durationSec } = await synthesizeWithClonedVoiceModel({
        model,
        text,
        ttsProvider,
        similarity,
        stability,
        pitchShiftSemitones,
        styleExaggeration,
        baseVoice,
        speed,
      });

      res.json({
        audioBase64: wavBuffer.toString("base64"),
        mimeType: "audio/wav",
        durationSec,
      });
    } catch (err) {
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    }
  });

  // Guarantee all unmatched /api/* routes and middleware errors return JSON (never HTML)
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found." });
  });

  app.use(
    "/api",
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const { status, message } = formatError(err);
      res.status(status).json({ error: message });
    }
  );

  return app;
}

export const app = createApiApp();

async function startServer() {
  // Mount Vite asynchronously in dev so /api/* routes listen immediately on restart
  if (process.env.NODE_ENV !== "production") {
    const viteModule = "vite";
    const vitePromise = import(viteModule).then(
      ({ createServer: createViteServer }) =>
        createViteServer({
          server: { middlewareMode: true },
          appType: "spa",
        })
    );
    app.use((req, res, next) => {
      vitePromise
        .then((vite) => vite.middlewares(req, res, next))
        .catch(next);
    });
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      const indexFile = path.join(distDir, "index.html");
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send("Build artifacts not found.");
      }
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`KIKSMA AI VIDEO STUDIO running on http://localhost:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  startServer().catch((err) => {
    console.error("Failed to start server:", err);
    process.exit(1);
  });
}

export default app;
