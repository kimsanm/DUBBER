import { useEffect, useRef, useState } from "react";
import {
  AudioWaveform,
  BookOpen,
  Captions,
  Check,
  Clapperboard,
  CloudUpload,
  Download,
  Film,
  Languages,
  Loader2,
  Mic,
  Play,
  RefreshCw,
  Scissors,
  Sparkles,
  Volume2,
} from "lucide-react";
import {
  FREE_VOICE_CATALOG,
  TARGET_LANGUAGES,
  UI_COPY,
  VOICE_CATALOG,
} from "../i18n/strings";
import { exportProjectFileToDrive } from "../services/googleDrive";
import {
  ClonedVoiceModel,
  EngineSettings,
  ProjectRecord,
  RenderOptions,
  StoryRecapData,
  StudioSubTab,
  SubtitleSegment,
  SubtitleStyle,
  UiLang,
} from "../types";
import { fetchJsonWithRetry } from "../utils/safeFetchJson";
import {
  base64ToUint8Array,
  SUBTITLE_ENCODING_OPTIONS,
  triggerBinaryDownload,
  type SubtitleExportOptions,
} from "../utils/subtitleEncoding";
import { AudioWaveformTimeline } from "./AudioWaveformTimeline";
import { GoogleSignInButton } from "./GoogleSignInButton";
import { SubtitleExportDropdown } from "./SubtitleExportDropdown";
import { VoiceCloningTab } from "./VoiceCloningTab";

interface AiStudioViewProps {
  uiLang: UiLang;
  subTab: StudioSubTab;
  onSelectSubTab: (tab: StudioSubTab) => void;
  projects: ProjectRecord[];
  activeProject: ProjectRecord | null;
  onSelectProject: (id: string) => void;
  onUpdateProject: (proj: ProjectRecord) => void;
  settings: EngineSettings;
  onChangeSettings?: (next: EngineSettings) => void;
  onGoToProjects: () => void;
  onJobStarted?: () => void;
  driveAccessToken?: string | null;
  onRequestGoogleSignIn?: () => Promise<void>;
  onDriveExported?: (project: ProjectRecord, driveFileId: string) => void;
}

const RECAP_STYLES = [
  "Movie Summary",
  "Dramatic Storytelling",
  "Professional Narration",
  "Emotional Storytelling",
  "Documentary Style",
];

export function AiStudioView({
  uiLang,
  subTab,
  onSelectSubTab,
  projects,
  activeProject,
  onSelectProject,
  onUpdateProject,
  settings,
  onChangeSettings,
  onGoToProjects,
  onJobStarted,
  driveAccessToken = null,
  onRequestGoogleSignIn,
  onDriveExported,
}: AiStudioViewProps) {
  const copy = UI_COPY[uiLang];
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<"original" | "dubbed" | "recap">(
    "original"
  );

  // Story Recap Studio local state
  const [recapSourceText, setRecapSourceText] = useState("");
  const [recapStyle, setRecapStyle] = useState("Movie Summary");
  const [recapLength, setRecapLength] = useState("medium");
  const [customMinutes, setCustomMinutes] = useState(3);
  const [standaloneRecap, setStandaloneRecap] = useState<StoryRecapData | null>(
    null
  );
  const [regenTargetId, setRegenTargetId] = useState<string | null>(null);
  const [regenInstruction, setRegenInstruction] = useState("");

  // Khmer Voice Studio local state
  const [voiceInputText, setVoiceInputText] = useState(
    "សួស្តីអ្នកទាំងអស់គ្នា ថ្ងៃនេះយើងនឹងមកតាមដានដំណើររឿងដ៏ជក់ចិត្តមួយ។"
  );
  // Quick AI Voice (Text-to-Speech + Timing Sync) synchronized with EngineSettings
  const ttsProvider: "gemini" | "free" = settings.ttsProvider || "free";
  const [selectedVoice, setSelectedVoice] = useState(
    ttsProvider === "free" ? "km-KH-SreymomNeural" : "Kore"
  );
  const [voiceEmotion, setVoiceEmotion] = useState(
    "Clear, expressive Khmer narrator voice"
  );
  const [voiceSpeed, setVoiceSpeed] = useState(settings.speakingSpeed || 1.0);
  const [generatedAudioB64, setGeneratedAudioB64] = useState<string | null>(
    null
  );

  // Subtitle saving indicator
  const [subSaved, setSubSaved] = useState(false);

  const aiTimingSync: "auto" | "match_subtitle" | "manual" =
    settings.timingSync || "auto";
  const [aiVoiceSelect, setAiVoiceSelect] = useState<string>("auto");
  const [exportingAudioKey, setExportingAudioKey] = useState<string | null>(
    null
  );
  const [clonedModels, setClonedModels] = useState<ClonedVoiceModel[]>([]);
  const [loadingClonedModels, setLoadingClonedModels] = useState(false);

  // Waveform timeline & video playback sync
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const [videoTimeSec, setVideoTimeSec] = useState(0);
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoadingClonedModels(true);
    fetchJsonWithRetry<{ models?: ClonedVoiceModel[] }>("/api/voice-clones")
      .then(({ res, data }) => {
        if (!cancelled && res.ok && Array.isArray(data.models)) {
          setClonedModels(data.models);
        }
      })
      .catch(() => {
        // Non-fatal: Voice Cloning tab allows creating/refreshing models
      })
      .finally(() => {
        if (!cancelled) setLoadingClonedModels(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function switchTtsProvider(next: "gemini" | "free") {
    onChangeSettings?.({ ...settings, ttsProvider: next });
    setAiVoiceSelect("auto");
    setSelectedVoice(
      next === "free" ? "km-KH-SreymomNeural" : "Kore"
    );
  }

  function updateTimingSync(next: "auto" | "match_subtitle" | "manual") {
    onChangeSettings?.({ ...settings, timingSync: next });
  }

  const activeVoiceCatalog =
    ttsProvider === "free" ? FREE_VOICE_CATALOG : VOICE_CATALOG;

  // Explicit Google Drive export confirmation state
  const [driveExportModal, setDriveExportModal] = useState<{
    project: ProjectRecord;
    filename: string;
  } | null>(null);
  const [driveUploading, setDriveUploading] = useState(false);

  const activeRecap = activeProject?.recap || standaloneRecap;

  function notifySuccess(msg: string) {
    setSuccessMsg(msg);
    setErrorMsg(null);
    setTimeout(() => setSuccessMsg(null), 3200);
  }

  async function handleConfirmDriveUpload() {
    if (!driveExportModal || !driveAccessToken) return;
    setDriveUploading(true);
    setErrorMsg(null);
    try {
      const uploaded = await exportProjectFileToDrive(
        driveAccessToken,
        driveExportModal.project.id,
        driveExportModal.filename
      );
      onDriveExported?.(driveExportModal.project, uploaded.id);
      notifySuccess(
        uiLang === "km"
          ? `បានបញ្ជូន "${uploaded.name}" ទៅ Google Drive រួចរាល់!`
          : `Saved "${uploaded.name}" to your Google Drive!`
      );
      setDriveExportModal(null);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to save file to Google Drive."
      );
      setDriveExportModal(null);
    } finally {
      setDriveUploading(false);
    }
  }

  async function runApiStep(
    actionId: string,
    url: string,
    body: Record<string, unknown>,
    successLabel: string
  ) {
    setBusyAction(actionId);
    setErrorMsg(null);
    if (
      url.includes("/render") ||
      url.includes("/process") ||
      url.includes("/voices/dub-project")
    ) {
      onJobStarted?.();
    }
    try {
      const { res, data } = await fetchJsonWithRetry<{
        project?: ProjectRecord;
        error?: string;
        audioBase64?: string;
        recap?: StoryRecapData;
        text?: string;
        translatedText?: string;
      }>(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        throw new Error(data.error || "Operation failed.");
      }
      if (data.project) {
        onUpdateProject(data.project as ProjectRecord);
      }
      notifySuccess(successLabel);
      return data;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Operation failed.");
      return null;
    } finally {
      setBusyAction(null);
    }
  }

  async function persistProjectPatch(patch: Partial<ProjectRecord>) {
    if (!activeProject) return;
    try {
      const { res, data } = await fetchJsonWithRetry<{
        project?: ProjectRecord;
      }>(`/api/projects/${activeProject.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok && data.project) {
        onUpdateProject(data.project as ProjectRecord);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save project.");
    }
  }

  async function handleGenerateStandaloneOrProjectVoice() {
    if (!voiceInputText.trim()) return;
    const data = await runApiStep(
      "tts-preview",
      "/api/voices/generate",
      {
        text: voiceInputText,
        voiceName: selectedVoice,
        style: voiceEmotion,
        speed: voiceSpeed,
        ttsProvider,
        targetLanguage: settings.targetLanguage || "km",
      },
      ttsProvider === "free"
        ? uiLang === "km"
          ? "បានបង្កើតសំឡេង AI Voice (Free) រួចរាល់"
          : "Free AI Voice audio generated"
        : uiLang === "km"
          ? "បានបង្កើតសំឡេងរួចរាល់"
          : "Voice audio generated"
    );
    if (data?.audioBase64) {
      setGeneratedAudioB64(data.audioBase64);
    }
  }

  function downloadBase64WavFile(b64: string, filename: string) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: "audio/wav" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  async function downloadBase64AudioAsFormat(
    b64: string,
    filenameBase: string,
    format: "wav" | "mp3"
  ) {
    if (format === "wav") {
      downloadBase64WavFile(b64, `${filenameBase}.wav`);
      return;
    }
    setExportingAudioKey(`standalone-${format}`);
    setErrorMsg(null);
    try {
      const resp = await fetch("/api/voices/export-audio", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          audioBase64: b64,
          format,
          filename: filenameBase,
        }),
      });
      if (!resp.ok) {
        const errText = await resp.text();
        let msg = "MP3 export failed.";
        try {
          msg = (JSON.parse(errText) as { error?: string }).error || msg;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${filenameBase}.mp3`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      notifySuccess(
        uiLang === "km"
          ? "បានទាញយកឯកសារសំឡេង MP3 រួចរាល់"
          : "Exported TTS audio as MP3"
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "MP3 export failed.");
    } finally {
      setExportingAudioKey(null);
    }
  }

  async function handleExportSegmentAudio(
    segIndex: number,
    format: "wav" | "mp3"
  ) {
    if (!activeProject) return;
    const key = `seg-${segIndex}-${format}`;
    setExportingAudioKey(key);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams({
        format,
        speed: String(settings.speakingSpeed || 1.0),
        ttsProvider,
      });
      if (aiVoiceSelect && aiVoiceSelect !== "auto") {
        params.set("voiceName", aiVoiceSelect);
      }
      const url = `/api/projects/${encodeURIComponent(
        activeProject.id
      )}/voice-segments/${segIndex}/export?${params.toString()}`;
      const resp = await fetch(url);
      if (!resp.ok) {
        const errText = await resp.text();
        let msg = `Failed to export segment ${segIndex + 1} audio.`;
        try {
          msg = (JSON.parse(errText) as { error?: string }).error || msg;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }
      const blob = await resp.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = `${activeProject.folderName}_Segment_${String(
        segIndex + 1
      ).padStart(3, "0")}.${format}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(blobUrl);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Audio export failed.");
    } finally {
      setExportingAudioKey(null);
    }
  }

  async function handleGenerateRecap() {
    const data = await runApiStep(
      "recap-gen",
      "/api/recap",
      {
        projectId: activeProject?.id,
        sourceText: recapSourceText,
        style: recapStyle,
        length: recapLength,
        customMinutes: recapLength === "custom" ? customMinutes : undefined,
        targetLanguage: settings.targetLanguage || "km",
        settings,
      },
      uiLang === "km"
        ? "បានបង្កើតសម្រាយរឿងរួចរាល់"
        : "Story recap generated"
    );
    if (data?.recap) {
      setStandaloneRecap(data.recap as StoryRecapData);
    }
  }

  async function handleRegenerateParagraph(paraId: string) {
    if (!activeRecap) return;
    const target = activeRecap.paragraphs.find((p) => p.id === paraId);
    if (!target) return;
    setRegenTargetId(paraId);
    const data = await runApiStep(
      `regen-${paraId}`,
      "/api/recap/regenerate-paragraph",
      {
        fullContext: activeRecap.fullScript,
        heading: target.heading,
        currentText: target.text,
        instruction: regenInstruction,
        targetLanguage: settings.targetLanguage || "km",
      },
      uiLang === "km" ? "បានកែសម្រួលកថាខណ្ឌរួចរាល់" : "Paragraph regenerated"
    );
    const nextText = data?.text;
    if (nextText) {
      const updatedParas = activeRecap.paragraphs.map((p) =>
        p.id === paraId ? { ...p, text: nextText } : p
      );
      const updatedRecap: StoryRecapData = {
        ...activeRecap,
        paragraphs: updatedParas,
        fullScript: updatedParas.map((p) => `${p.heading}\n${p.text}`).join("\n\n"),
      };
      setStandaloneRecap(updatedRecap);
      if (activeProject) {
        onUpdateProject({ ...activeProject, recap: updatedRecap });
      }
    }
    setRegenTargetId(null);
    setRegenInstruction("");
  }

  function updateSegment(index: number, patch: Partial<SubtitleSegment>) {
    if (!activeProject) return;
    const next = activeProject.segments.map((s, idx) =>
      idx === index ? { ...s, ...patch } : s
    );
    onUpdateProject({ ...activeProject, segments: next });
  }

  function mergeWithNext(index: number) {
    if (!activeProject || index >= activeProject.segments.length - 1) return;
    const curr = activeProject.segments[index];
    const nextSeg = activeProject.segments[index + 1];
    const merged: SubtitleSegment = {
      ...curr,
      endSec: nextSeg.endSec,
      originalText: `${curr.originalText} ${nextSeg.originalText}`.trim(),
      translatedText: `${curr.translatedText} ${nextSeg.translatedText}`.trim(),
    };
    const nextList = [
      ...activeProject.segments.slice(0, index),
      merged,
      ...activeProject.segments.slice(index + 2),
    ];
    onUpdateProject({ ...activeProject, segments: nextList });
  }

  function handleTimelineSegmentsUpdate(
    nextSegments: SubtitleSegment[],
    notice?: string
  ) {
    if (!activeProject) return;
    onUpdateProject({ ...activeProject, segments: nextSegments });
    void persistProjectPatch({ segments: nextSegments });
    if (notice) notifySuccess(notice);
  }

  function splitSegment(index: number, customSplitSec?: number) {
    if (!activeProject) return;
    const seg = activeProject.segments[index];
    if (!seg) return;
    const rawMid =
      typeof customSplitSec === "number" &&
      customSplitSec > seg.startSec + 0.15 &&
      customSplitSec < seg.endSec - 0.15
        ? customSplitSec
        : (seg.startSec + seg.endSec) / 2;
    const mid = Number(rawMid.toFixed(2));
    const ratio =
      seg.endSec > seg.startSec
        ? Math.min(0.85, Math.max(0.15, (mid - seg.startSec) / (seg.endSec - seg.startSec)))
        : 0.5;

    const origWords = seg.originalText.split(" ");
    const halfOrig = Math.max(1, Math.round(origWords.length * ratio));
    const transWords = (seg.translatedText || "").split(" ");
    const halfTrans = Math.max(1, Math.round(transWords.length * ratio));

    const first: SubtitleSegment = {
      ...seg,
      endSec: mid,
      originalText: origWords.slice(0, halfOrig).join(" "),
      translatedText: transWords.slice(0, halfTrans).join(" "),
    };
    const second: SubtitleSegment = {
      ...seg,
      id: `${seg.id}-b-${Date.now().toString().slice(-3)}`,
      startSec: mid,
      originalText: origWords.slice(halfOrig).join(" ") || seg.originalText,
      translatedText: transWords.slice(halfTrans).join(" "),
    };

    const nextList = [
      ...activeProject.segments.slice(0, index),
      first,
      second,
      ...activeProject.segments.slice(index + 1),
    ];
    onUpdateProject({ ...activeProject, segments: nextList });
    if (typeof customSplitSec === "number") {
      void persistProjectPatch({ segments: nextList });
      notifySuccess(
        uiLang === "km"
          ? `បានបំបែកផ្នែក #${index + 1} ត្រង់ចន្លោះស្ងាត់ (${mid.toFixed(2)}s)!`
          : `Split segment #${index + 1} at silent interval (${mid.toFixed(2)}s).`
      );
    }
  }

  async function handleExportSubtitles(options: SubtitleExportOptions) {
    if (!activeProject) return;
    setErrorMsg(null);
    try {
      const { res, data } = await fetchJsonWithRetry<{
        content?: string;
        contentBase64?: string;
        mimeType?: string;
        unmappedChars?: number;
        error?: string;
      }>("/api/subtitles/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          segments: activeProject.segments,
          format: options.format,
          style: activeProject.subtitleStyle,
          useTranslated: options.track !== "original",
          track: options.track,
          encoding: options.encoding,
          lineEnding: options.lineEnding,
          includeTimestamps: options.includeTimestamps,
          includeSpeakers: options.includeSpeakers,
        }),
      });
      if (!res.ok) {
        throw new Error(data.error || "Subtitle export failed.");
      }

      const filename = `${activeProject.folderName}_${options.track}.${options.format}`;
      const mimeType = data.mimeType || "text/plain;charset=utf-8";

      if (data.contentBase64) {
        const bytes = base64ToUint8Array(data.contentBase64);
        triggerBinaryDownload(bytes, filename, mimeType);
      } else if (data.content) {
        const blob = new Blob([data.content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }

      const encLabel =
        SUBTITLE_ENCODING_OPTIONS.find((e) => e.value === options.encoding)
          ?.label || options.encoding.toUpperCase();
      const unmappedNote =
        data.unmappedChars && data.unmappedChars > 0
          ? uiLang === "km"
            ? ` (មានអក្សរ ${data.unmappedChars} ត្រូវបានជំនួសដោយ '?' ក្នុង ${encLabel})`
            : ` (${data.unmappedChars} non-Latin chars replaced with '?' in ${encLabel})`
          : "";
      notifySuccess(
        uiLang === "km"
          ? `បាននាំចេញ ${filename} (${encLabel}, ${options.lineEnding.toUpperCase()})${unmappedNote}`
          : `Exported ${filename} (${encLabel}, ${options.lineEnding.toUpperCase()})${unmappedNote}`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Export failed.");
    }
  }

  const subTabs: Array<{ id: StudioSubTab; label: string; icon: typeof Languages }> =
    [
      { id: "translate", label: copy.studioTabs.translate, icon: Languages },
      { id: "recap", label: copy.studioTabs.recap, icon: BookOpen },
      { id: "voice", label: copy.studioTabs.voice, icon: Mic },
      { id: "clone", label: copy.studioTabs.clone, icon: AudioWaveform },
      { id: "subtitles", label: copy.studioTabs.subtitles, icon: Captions },
      { id: "render", label: copy.studioTabs.render, icon: Film },
    ];

  const uniqueSpeakers = Array.from(
    new Set(activeProject?.segments.map((s) => s.speaker) || [])
  );

  const activeVideoUrl = activeProject
    ? previewMode === "dubbed" && activeProject.files.dubbedVideo
      ? `/api/projects/${activeProject.id}/files/${activeProject.files.dubbedVideo}`
      : previewMode === "recap" && activeProject.files.recapVideo
        ? `/api/projects/${activeProject.id}/files/${activeProject.files.recapVideo}`
        : activeProject.files.originalVideo
          ? `/api/projects/${activeProject.id}/files/${activeProject.files.originalVideo}`
          : null
    : null;

  return (
    <div className="space-y-5">
      {/* Studio Sub-Navigation + Active Project Selector */}
      <div className="flex flex-col gap-3 rounded-2xl border border-[#1E3252] bg-[#0D182C] p-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 lg:pb-0">
          {subTabs.map((t) => {
            const Icon = t.icon;
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onSelectSubTab(t.id)}
                className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? "bg-[#15243D] text-cyan-300 border border-cyan-400/40"
                    : "text-slate-300 hover:bg-[#15243D]/60 hover:text-white border border-transparent"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <label htmlFor="studio-proj-select" className="text-xs text-slate-400">
            {uiLang === "km" ? "គម្រោង៖" : "Project:"}
          </label>
          <select
            id="studio-proj-select"
            value={activeProject?.id || ""}
            onChange={(e) => onSelectProject(e.target.value)}
            className="max-w-[220px] rounded-xl border border-[#243B61] bg-[#15243D] px-3 py-2 text-xs font-semibold text-white focus:border-cyan-400 focus:outline-none"
          >
            {projects.length === 0 && (
              <option value="">
                {uiLang === "km" ? "មិនទាន់មានវីដេអូ" : "No video imported"}
              </option>
            )}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Feedback Alerts */}
      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-xs font-medium text-rose-200"
        >
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-3 text-xs font-medium text-emerald-200">
          {successMsg}
        </div>
      )}

      {/* ============================================================ */}
      {/* TAB 1: VIDEO TRANSLATION & DUBBING PIPELINE                  */}
      {/* ============================================================ */}
      {subTab === "translate" && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left: Video Player & Pipeline Steps */}
          <div className="lg:col-span-5 space-y-4">
            <div className="overflow-hidden rounded-2xl border border-[#1E3252] bg-[#0D182C] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-white">
                  {uiLang === "km" ? "មើលវីដេអូ" : "Video Preview"}
                </span>
                <div className="flex items-center gap-1 rounded-lg bg-[#15243D] p-1 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setPreviewMode("original")}
                    className={`rounded px-2.5 py-1 font-medium ${
                      previewMode === "original"
                        ? "bg-cyan-500/20 text-cyan-200"
                        : "text-slate-400"
                    }`}
                  >
                    Original
                  </button>
                  <button
                    type="button"
                    disabled={!activeProject?.files.dubbedVideo}
                    onClick={() => setPreviewMode("dubbed")}
                    className={`rounded px-2.5 py-1 font-medium disabled:opacity-40 ${
                      previewMode === "dubbed"
                        ? "bg-emerald-500/20 text-emerald-300"
                        : "text-slate-400"
                    }`}
                  >
                    Khmer Dubbed
                  </button>
                </div>
              </div>

              {activeVideoUrl ? (
                <video
                  ref={previewVideoRef}
                  key={activeVideoUrl}
                  src={activeVideoUrl}
                  controls
                  onTimeUpdate={(e) =>
                    setVideoTimeSec(e.currentTarget.currentTime)
                  }
                  className="aspect-video w-full rounded-xl bg-black"
                />
              ) : (
                <div className="flex aspect-video flex-col items-center justify-center rounded-xl border border-dashed border-[#243B61] bg-[#070E1B] text-center p-4">
                  <Clapperboard className="h-7 w-7 text-slate-500 mb-2" />
                  <p className="text-xs text-slate-400">
                    {uiLang === "km"
                      ? "សូមនាំចូលវីដេអូនៅផ្ទាំងគម្រោងជាមុនសិន"
                      : "Import a video in Projects to start dubbing"}
                  </p>
                  <button
                    type="button"
                    onClick={onGoToProjects}
                    className="mt-3 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950"
                  >
                    {uiLang === "km" ? "ទៅនាំចូលវីដេអូ" : "Go to Projects"}
                  </button>
                </div>
              )}

              {activeProject && (
                <div className="space-y-2.5 pt-2 border-t border-[#1E3252]">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      runApiStep(
                        "full-auto",
                        `/api/projects/${activeProject.id}/process`,
                        { settings },
                        uiLang === "km"
                          ? "ដំណើរការបកប្រែ និងផលិតវីដេអូបានបញ្ចប់!"
                          : "Full dubbing pipeline completed!"
                      )
                    }
                    className="flex w-full min-h-[46px] items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition-colors hover:bg-emerald-400 disabled:opacity-50"
                  >
                    {busyAction === "full-auto" ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles className="h-4 w-4" />
                    )}
                    <span>
                      {busyAction === "full-auto"
                        ? uiLang === "km"
                          ? "កំពុងដំណើរការស្វ័យប្រវត្តិ..."
                          : "Running Full Pipeline..."
                        : uiLang === "km"
                          ? "ដំណើរការស្វ័យប្រវត្តិទាំងអស់ (១ ចុច)"
                          : "Run Full Auto Dubbing Pipeline"}
                    </span>
                  </button>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        runApiStep(
                          "transcribe",
                          "/api/transcription",
                          { projectId: activeProject.id, settings },
                          "Audio extracted & transcribed"
                        )
                      }
                      className="min-h-[40px] rounded-xl border border-[#243B61] bg-[#15243D] px-3 py-2 text-xs font-semibold text-cyan-200 hover:border-cyan-400/50 disabled:opacity-50"
                    >
                      {busyAction === "transcribe"
                        ? "Transcribing..."
                        : "1. Transcribe"}
                    </button>
                    <button
                      type="button"
                      disabled={
                        busyAction !== null || activeProject.segments.length === 0
                      }
                      onClick={() =>
                        runApiStep(
                          "translate",
                          "/api/translation",
                          {
                            projectId: activeProject.id,
                            targetLanguage: settings.targetLanguage,
                            settings,
                          },
                          "Dialogue translated"
                        )
                      }
                      className="min-h-[40px] rounded-xl border border-[#243B61] bg-[#15243D] px-3 py-2 text-xs font-semibold text-cyan-200 hover:border-cyan-400/50 disabled:opacity-50"
                    >
                      {busyAction === "translate"
                        ? "Translating..."
                        : "2. Translate"}
                    </button>
                    <button
                      type="button"
                      disabled={
                        busyAction !== null || activeProject.segments.length === 0
                      }
                      onClick={() =>
                        runApiStep(
                          "dub-voice",
                          "/api/voices/dub-project",
                          {
                            projectId: activeProject.id,
                            speakingSpeed: settings.speakingSpeed,
                            audioOffsetMs: settings.audioOffsetMs,
                            timingSync: aiTimingSync,
                            overrideVoiceName: aiVoiceSelect,
                            ttsVoiceGender: settings.ttsVoiceGender,
                            ttsProvider,
                          },
                          ttsProvider === "free"
                            ? uiLang === "km"
                              ? "បានបង្កើតសំឡេង AI Voice (Free) ស៊ីគ្នានឹងវីដេអូរួចរាល់!"
                              : "AI Voice (Free) synthesized!"
                            : uiLang === "km"
                              ? "បានបង្កើតសំឡេង AI Voice ស៊ីគ្នានឹងវីដេអូរួចរាល់!"
                              : "AI Voice (Khmer_Voice.wav) synthesized"
                        )
                      }
                      className={`min-h-[40px] rounded-xl border px-3 py-2 text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap tabular-nums ${
                        ttsProvider === "free"
                          ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
                          : "border-cyan-400/40 bg-[#15243D] text-cyan-200 hover:border-cyan-400/70"
                      }`}
                    >
                      {busyAction === "dub-voice"
                        ? uiLang === "km"
                          ? `កំពុងបង្កើត (${activeProject.progress}%)...`
                          : `Voice (${activeProject.progress}%)...`
                        : ttsProvider === "free"
                          ? "3. AI Voice (Free)"
                          : "3. AI Voice"}
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        runApiStep(
                          "render-mp4",
                          "/api/render",
                          {
                            projectId: activeProject.id,
                            renderOptions: activeProject.renderOptions,
                            subtitleStyle: activeProject.subtitleStyle,
                            gpuHardwareAcceleration:
                              settings.gpuHardwareAcceleration,
                            renderingProfile: settings.renderingProfile,
                            mode: "dubbed",
                          },
                          "Khmer_Dubbed.mp4 rendered!"
                        )
                      }
                      className="min-h-[40px] rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50 whitespace-nowrap"
                    >
                      {busyAction === "render-mp4"
                        ? "Rendering..."
                        : "4. Render MP4"}
                    </button>
                  </div>

                  {/* Dedicated AI Voice (Gemini TTS + AI Voice Free) */}
                  <div className="space-y-2.5 border-t border-[#1E3252] pt-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-300">
                        {uiLang === "km" ? "ប្រព័ន្ធសំឡេង AI Voice" : "AI Voice Engine"}
                      </span>
                      <div className="inline-flex rounded-lg border border-[#243B61] bg-[#091221] p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => switchTtsProvider("gemini")}
                          className={`rounded-md px-2.5 py-1 font-semibold whitespace-nowrap ${
                            ttsProvider === "gemini"
                              ? "bg-cyan-500/25 text-cyan-200"
                              : "text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          Gemini Pro TTS
                        </button>
                        <button
                          type="button"
                          onClick={() => switchTtsProvider("free")}
                          className={`rounded-md px-2.5 py-1 font-semibold whitespace-nowrap ${
                            ttsProvider === "free"
                              ? "bg-emerald-500/25 text-emerald-200"
                              : "text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          {uiLang === "km" ? "AI Voice (Free)" : "AI Voice (Free)"}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label
                          htmlFor="ai-voice-select"
                          className="mb-1 block text-[11px] font-medium text-slate-400"
                        >
                          {uiLang === "km" ? "សំឡេង AI" : "AI Voice"}
                        </label>
                        <select
                          id="ai-voice-select"
                          value={aiVoiceSelect}
                          onChange={(e) => setAiVoiceSelect(e.target.value)}
                          className="w-full rounded-lg border border-[#243B61] bg-[#15243D] px-2.5 py-1.5 text-xs text-white focus:border-cyan-400 focus:outline-none"
                        >
                          <option value="auto">
                            {uiLang === "km"
                              ? "តាមតួអង្គស្វ័យប្រវត្តិ"
                              : "Auto by Speaker"}
                          </option>
                          {activeVoiceCatalog.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.name}
                            </option>
                          ))}
                          {clonedModels.length > 0 && (
                            <optgroup
                              label={
                                uiLang === "km"
                                  ? "សំឡេងដែលបានចម្លង (Cloned)"
                                  : "Cloned Voice Models"
                              }
                            >
                              {clonedModels.map((m) => (
                                <option key={m.id} value={`clone:${m.id}`}>
                                  {m.name} ({Math.round(m.similarity * 100)}%)
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                      </div>
                      <div>
                        <label
                          htmlFor="ai-timing-select"
                          className="mb-1 block text-[11px] font-medium text-slate-400"
                        >
                          {uiLang === "km" ? "ការស៊ីចន្លោះពេល" : "Timing Sync"}
                        </label>
                        <select
                          id="ai-timing-select"
                          value={aiTimingSync}
                          onChange={(e) =>
                            updateTimingSync(
                              e.target.value as "auto" | "match_subtitle" | "manual"
                            )
                          }
                          className="w-full rounded-lg border border-[#243B61] bg-[#15243D] px-2.5 py-1.5 text-xs text-white focus:border-cyan-400 focus:outline-none"
                        >
                          <option value="auto">
                            {uiLang === "km"
                              ? "ស៊ីគ្នាស្វ័យប្រវត្តិ (Auto)"
                              : "Auto Match Video"}
                          </option>
                          <option value="match_subtitle">
                            {uiLang === "km"
                              ? "តម្រឹមចន្លោះពេលតឹងរ៉ឹង"
                              : "Strict Subtitle Timing"}
                          </option>
                          <option value="manual">
                            {uiLang === "km"
                              ? "រក្សាល្បឿនដើម (Manual)"
                              : "Manual Offset Only"}
                          </option>
                        </select>
                      </div>
                    </div>

                    <p className="text-[11px] leading-relaxed text-slate-400">
                      {ttsProvider === "free"
                        ? uiLang === "km"
                          ? "ប្រើម៉ាស៊ីន AI Voice (Free) ឥតគិតថ្លៃ ១០០% មិនប្រើ Gemini API Key ឬកំណត់ចំនួនឡើយ ហើយនៅតែរក្សា Timing ស៊ីគ្នាជាមួយវីដេអូ។"
                          : "100% Free Neural & Standard Khmer TTS (no Gemini API key or quota used), synchronized with video segment timing."
                        : uiLang === "km"
                          ? "បំប្លែងអត្ថបទដែលបានបកប្រែទៅជាសំឡេង ដោយព្យាយាមរក្សាចន្លោះពេល (Timing) ឱ្យស៊ីគ្នាជាមួយវីដេអូ។"
                          : "Converts translated dialogue into speech while keeping segment timing synced with the video."}
                    </p>

                    {activeProject.files.khmerVoice && (
                      <div className="space-y-2 pt-1">
                        <audio
                          key={`${activeProject.files.khmerVoice}-${activeProject.updatedAt}`}
                          controls
                          src={`/api/projects/${activeProject.id}/files/${encodeURIComponent(
                            activeProject.files.khmerVoice
                          )}?v=${encodeURIComponent(activeProject.updatedAt)}`}
                          className="h-9 w-full rounded-lg"
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className="truncate text-slate-400">
                            {uiLang === "km"
                              ? "នាំចេញសំឡេង TTS ដាច់ដោយឡែក៖"
                              : "Export TTS audio separately:"}
                          </span>
                          <div className="flex items-center gap-2 shrink-0">
                            <a
                              href={`/api/projects/${encodeURIComponent(
                                activeProject.id
                              )}/voice-track/export?format=wav`}
                              className="inline-flex items-center gap-1 rounded-lg border border-[#243B61] bg-[#15243D] px-2.5 py-1 font-semibold text-cyan-200 hover:border-cyan-400/50 whitespace-nowrap"
                            >
                              <Download className="h-3 w-3" />
                              <span>WAV</span>
                            </a>
                            <a
                              href={`/api/projects/${encodeURIComponent(
                                activeProject.id
                              )}/voice-track/export?format=mp3`}
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 font-semibold text-emerald-200 hover:bg-emerald-500/25 whitespace-nowrap"
                            >
                              <Download className="h-3 w-3" />
                              <span>MP3</span>
                            </a>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Quick Original Audio Mute & MP4 Download */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                    <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={activeProject.renderOptions.audioMode === "replace"}
                        onChange={(e) => {
                          const nextMode = e.target.checked ? "replace" : "mix";
                          const nextOpts = {
                            ...activeProject.renderOptions,
                            audioMode: nextMode as "replace" | "mix",
                          };
                          onUpdateProject({
                            ...activeProject,
                            renderOptions: nextOpts,
                          });
                          void persistProjectPatch({ renderOptions: nextOpts });
                        }}
                        className="h-3.5 w-3.5 rounded accent-cyan-400"
                      />
                      <span>
                        {uiLang === "km"
                          ? "បិទសំឡេងដើម (Mute Original)"
                          : "Mute Original Audio"}
                      </span>
                    </label>

                    {activeProject.files.dubbedVideo && (
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={`/api/projects/${activeProject.id}/files/${encodeURIComponent(
                            activeProject.files.dubbedVideo
                          )}?download=1`}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 border border-emerald-400/40 px-3 py-1.5 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/30"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>
                            {uiLang === "km" ? "ទាញយក MP4" : "Download MP4"}
                          </span>
                        </a>
                        <button
                          type="button"
                          onClick={() =>
                            setDriveExportModal({
                              project: activeProject,
                              filename: activeProject.files.dubbedVideo!,
                            })
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-3 py-1.5 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25"
                        >
                          <CloudUpload className="h-3.5 w-3.5" />
                          <span>
                            {uiLang === "km" ? "រក្សាទុកក្នុង Drive" : "Save to Drive"}
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right: Detected Dialogue & Translations */}
          <div className="lg:col-span-7 rounded-2xl border border-[#1E3252] bg-[#0D182C] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E3252] pb-3">
              <div>
                <h2 className="text-sm font-bold text-white">
                  {uiLang === "km"
                    ? "អត្ថបទសន្ទនា និងការបកប្រែ"
                    : "Transcribed Dialogue & Translation"}
                </h2>
                <p className="text-xs text-slate-400">
                  {activeProject
                    ? `${activeProject.sourceLanguage} → ${activeProject.targetLanguage.toUpperCase()} · ${activeProject.segments.length} segments`
                    : "Select a project"}
                </p>
              </div>
              {activeProject && activeProject.segments.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <SubtitleExportDropdown
                    segments={activeProject.segments}
                    uiLang={uiLang}
                    onExport={handleExportSubtitles}
                  />
                  <button
                    type="button"
                    onClick={() => onSelectSubTab("subtitles")}
                    className="text-xs font-semibold text-cyan-400 hover:text-cyan-300 pl-1 whitespace-nowrap"
                  >
                    {uiLang === "km" ? "កែសម្រួលលម្អិត" : "Edit Timeline"}
                  </button>
                </div>
              )}
            </div>

            {!activeProject || activeProject.segments.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-400">
                {uiLang === "km"
                  ? "ចុច «1. Transcribe» ឬ «ដំណើរការស្វ័យប្រវត្តិទាំងអស់» ដើម្បីបម្លែងសំឡេងពីវីដេអូទៅជាអក្សរ និងបកប្រែ។"
                  : "Run Transcribe or Full Auto Pipeline to extract dialogue segments and speaker labels."}
              </div>
            ) : (
              <div className="max-h-[460px] space-y-2.5 overflow-y-auto pr-1">
                {activeProject.segments.map((seg, idx) => (
                  <div
                    key={seg.id}
                    onClick={() => setSelectedSegmentId(seg.id)}
                    className={`rounded-xl border p-3.5 space-y-2 transition-colors ${
                      selectedSegmentId === seg.id
                        ? "border-cyan-400/60 bg-[#182B49]"
                        : "border-[#1E3252] bg-[#15243D]"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-mono-num text-cyan-300">
                        #{idx + 1} · {seg.startSec.toFixed(1)}s → {seg.endSec.toFixed(1)}s
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-200">
                          {seg.speaker}
                          {seg.uncertainSpeaker ? " (Verify)" : ""}
                        </span>
                        <button
                          type="button"
                          disabled={
                            exportingAudioKey !== null ||
                            !(seg.translatedText || seg.originalText || "").trim()
                          }
                          onClick={() => void handleExportSegmentAudio(idx, "wav")}
                          title="Export this segment TTS audio as WAV"
                          className="inline-flex items-center gap-1 rounded border border-[#243B61] bg-[#0D182C] px-2 py-0.5 text-[10px] font-semibold text-cyan-200 hover:border-cyan-400/50 disabled:opacity-45 whitespace-nowrap"
                        >
                          {exportingAudioKey === `seg-${idx}-wav` ? (
                            <Loader2 className="h-2.5 w-2.5 animate-spin" />
                          ) : (
                            <Download className="h-2.5 w-2.5" />
                          )}
                          <span>WAV</span>
                        </button>
                        <button
                          type="button"
                          disabled={
                            exportingAudioKey !== null ||
                            !(seg.translatedText || seg.originalText || "").trim()
                          }
                          onClick={() => void handleExportSegmentAudio(idx, "mp3")}
                          title="Export this segment TTS audio as MP3"
                          className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-45 whitespace-nowrap"
                        >
                          {exportingAudioKey === `seg-${idx}-mp3` ? (
                            <Loader2 className="h-2.5 w-2.5 animate-spin" />
                          ) : (
                            <Download className="h-2.5 w-2.5" />
                          )}
                          <span>MP3</span>
                        </button>
                      </div>
                    </div>
                    <p className="text-xs text-slate-300">{seg.originalText}</p>
                    <textarea
                      rows={2}
                      value={seg.translatedText}
                      onChange={(e) =>
                        updateSegment(idx, { translatedText: e.target.value })
                      }
                      onBlur={() =>
                        persistProjectPatch({ segments: activeProject.segments })
                      }
                      placeholder="Translated Khmer dialogue..."
                      className="w-full rounded-lg border border-[#243B61] bg-[#070E1B] px-3 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none"
                    />
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Full-width Interactive Audio Waveform & Silence Inspector */}
          {activeProject && (
            <div className="lg:col-span-12">
              <AudioWaveformTimeline
                uiLang={uiLang}
                project={activeProject}
                segments={activeProject.segments}
                selectedSegmentId={selectedSegmentId}
                onSelectSegment={(seg) => {
                  setSelectedSegmentId(seg.id);
                  if (previewVideoRef.current) {
                    previewVideoRef.current.currentTime = seg.startSec;
                  }
                }}
                onUpdateSegments={handleTimelineSegmentsUpdate}
                onSplitSegmentAtTime={(idx, splitSec) =>
                  splitSegment(idx, splitSec)
                }
                externalCurrentTimeSec={videoTimeSec}
                onSeekExternalMedia={(sec) => {
                  setVideoTimeSec(sec);
                  if (previewVideoRef.current) {
                    previewVideoRef.current.currentTime = sec;
                  }
                }}
                compact
              />
            </div>
          )}
        </div>
      )}

      {/* ============================================================ */}
      {/* TAB 2: AI STORY RECAP STUDIO                                 */}
      {/* ============================================================ */}
      {subTab === "recap" && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Controls & Source Input */}
          <div className="lg:col-span-5 rounded-2xl border border-[#1E3252] bg-[#0D182C] p-5 space-y-4">
            <h2 className="text-sm font-bold text-white">
              {uiLang === "km"
                ? "កំណត់រចនាបថសម្រាយរឿង"
                : "Story Recap Configuration"}
            </h2>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  {uiLang === "km" ? "រចនាបថ" : "Recap Style"}
                </label>
                <select
                  value={recapStyle}
                  onChange={(e) => setRecapStyle(e.target.value)}
                  className="w-full rounded-xl border border-[#243B61] bg-[#15243D] px-3 py-2 text-xs text-white"
                >
                  {RECAP_STYLES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  {uiLang === "km" ? "ប្រវែង" : "Recap Length"}
                </label>
                <select
                  value={recapLength}
                  onChange={(e) => setRecapLength(e.target.value)}
                  className="w-full rounded-xl border border-[#243B61] bg-[#15243D] px-3 py-2 text-xs text-white"
                >
                  <option value="short">Short Recap</option>
                  <option value="medium">Medium Recap</option>
                  <option value="long">Long Recap</option>
                  <option value="custom">Custom Duration</option>
                </select>
              </div>
            </div>

            {recapLength === "custom" && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Custom Duration (Minutes): {customMinutes} min
                </label>
                <input
                  type="range"
                  min={1}
                  max={15}
                  value={customMinutes}
                  onChange={(e) => setCustomMinutes(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
              </div>
            )}

            <div>
              <label className="block text-xs text-slate-400 mb-1.5">
                {uiLang === "km"
                  ? "បញ្ចូលអត្ថបទរឿង ឬទុកទទេដើម្បីប្រើសំឡេងពីវីដេអូគម្រោង"
                  : "Paste plot/transcript (or leave blank to analyze active video project)"}
              </label>
              <textarea
                rows={7}
                value={recapSourceText}
                onChange={(e) => setRecapSourceText(e.target.value)}
                placeholder={
                  activeProject
                    ? `Active video: ${activeProject.title} (will auto-extract transcript if blank)`
                    : "Paste movie transcript, story plot, or subtitle text..."
                }
                className="w-full rounded-xl border border-[#243B61] bg-[#070E1B] p-3 text-xs leading-relaxed text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
              />
            </div>

            <button
              type="button"
              disabled={
                busyAction !== null || (!recapSourceText.trim() && !activeProject)
              }
              onClick={handleGenerateRecap}
              className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-45"
            >
              {busyAction === "recap-gen" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              <span>
                {busyAction === "recap-gen"
                  ? uiLang === "km"
                    ? "កំពុងវិភាគ និងសម្រាយរឿង..."
                    : "Generating Story Recap..."
                  : uiLang === "km"
                    ? "បង្កើតសម្រាយរឿង"
                    : "Generate Story Recap"}
              </span>
            </button>
          </div>

          {/* Right: Recap Script, Paragraph Regeneration, Voice & Render */}
          <div className="lg:col-span-7 rounded-2xl border border-[#1E3252] bg-[#0D182C] p-5 space-y-4">
            {!activeRecap ? (
              <div className="py-16 text-center text-xs text-slate-400">
                {uiLang === "km"
                  ? "លទ្ធផលសម្រាយរឿង តួអង្គ និងស្គ្រីបនិទាននឹងបង្ហាញនៅទីនេះ។"
                  : "Generated Khmer story recap, characters, and editable script will appear here."}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#1E3252] pb-3">
                  <div>
                    <p className="text-xs font-semibold text-cyan-300">
                      {activeRecap.genre} · {activeRecap.style}
                    </p>
                    <h3 className="mt-1 text-lg font-bold text-white">
                      {activeRecap.title}
                    </h3>
                  </div>

                  {activeProject && (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() =>
                          runApiStep(
                            "recap-tts",
                            "/api/recap/synthesize-voice",
                            {
                              projectId: activeProject.id,
                              scriptText: activeRecap.fullScript,
                              voiceName: selectedVoice,
                              speakingSpeed: settings.speakingSpeed,
                              ttsProvider,
                            },
                            ttsProvider === "free"
                              ? "Free Khmer narrator voiceover saved!"
                              : "Khmer narrator voiceover saved!"
                          )
                        }
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#15243D] border border-cyan-400/40 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
                      >
                        <Volume2 className="h-3.5 w-3.5" />
                        <span>
                          {busyAction === "recap-tts"
                            ? "Synthesizing..."
                            : ttsProvider === "free"
                              ? "Narrator Voice (Free)"
                              : "Narrator Voice"}
                        </span>
                      </button>

                      {activeProject.files.khmerVoice && (
                        <>
                          <a
                            href={`/api/projects/${encodeURIComponent(
                              activeProject.id
                            )}/voice-track/export?format=wav`}
                            className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-[#243B61] bg-[#15243D] px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:border-cyan-400/50 whitespace-nowrap"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>WAV</span>
                          </a>
                          <a
                            href={`/api/projects/${encodeURIComponent(
                              activeProject.id
                            )}/voice-track/export?format=mp3`}
                            className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 whitespace-nowrap"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>MP3</span>
                          </a>
                        </>
                      )}

                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() =>
                          runApiStep(
                            "recap-render",
                            "/api/render",
                            {
                              projectId: activeProject.id,
                              renderOptions: activeProject.renderOptions,
                              subtitleStyle: activeProject.subtitleStyle,
                              gpuHardwareAcceleration:
                                settings.gpuHardwareAcceleration,
                              renderingProfile: settings.renderingProfile,
                              mode: "recap",
                            },
                            "Story_Recap.mp4 rendered!"
                          )
                        }
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                      >
                        <Film className="h-3.5 w-3.5" />
                        <span>
                          {busyAction === "recap-render"
                            ? "Rendering..."
                            : "Render Recap MP4"}
                        </span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Characters */}
                {activeRecap.characters.length > 0 && (
                  <div className="space-y-2">
                    <h4 className="text-xs font-bold text-cyan-300">
                      Main Characters
                    </h4>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {activeRecap.characters.map((c, idx) => (
                        <div
                          key={idx}
                          className="rounded-xl border border-[#1E3252] bg-[#15243D] p-3 text-xs"
                        >
                          <p className="font-bold text-white">
                            {c.name}{" "}
                            <span className="font-normal text-cyan-300">
                              · {c.role}
                            </span>
                          </p>
                          <p className="mt-1 text-slate-300">{c.description}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Editable Paragraphs + Per-Paragraph Regeneration */}
                <div className="space-y-3">
                  {activeRecap.paragraphs.map((para) => (
                    <div
                      key={para.id}
                      className="rounded-xl border border-[#1E3252] bg-[#15243D] p-3.5 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-white">
                          {para.heading}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRegenerateParagraph(para.id)}
                          disabled={busyAction !== null}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-cyan-300 hover:text-cyan-200 disabled:opacity-40"
                        >
                          <RefreshCw
                            className={`h-3 w-3 ${
                              regenTargetId === para.id ? "animate-spin" : ""
                            }`}
                          />
                          <span>Regenerate</span>
                        </button>
                      </div>
                      <textarea
                        rows={3}
                        value={para.text}
                        onChange={(e) => {
                          const nextParas = activeRecap.paragraphs.map((p) =>
                            p.id === para.id ? { ...p, text: e.target.value } : p
                          );
                          const updated: StoryRecapData = {
                            ...activeRecap,
                            paragraphs: nextParas,
                            fullScript: nextParas
                              .map((p) => `${p.heading}\n${p.text}`)
                              .join("\n\n"),
                          };
                          setStandaloneRecap(updated);
                          if (activeProject) {
                            onUpdateProject({ ...activeProject, recap: updated });
                          }
                        }}
                        className="w-full rounded-lg border border-[#243B61] bg-[#070E1B] p-2.5 text-xs leading-relaxed text-slate-100 focus:border-cyan-400 focus:outline-none"
                      />
                    </div>
                  ))}
                </div>

                {activeRecap.moralOrTakeaway && (
                  <div className="rounded-xl border border-[#1E3252] bg-[#15243D] p-3.5 text-xs text-slate-200">
                    <span className="font-bold text-cyan-300">Takeaway: </span>
                    {activeRecap.moralOrTakeaway}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* TAB 3: KHMER AI VOICE STUDIO & CHARACTER ASSIGNMENT          */}
      {/* ============================================================ */}
      {subTab === "voice" && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Voice Preview & Export */}
          <div className="lg:col-span-7 rounded-2xl border border-[#1E3252] bg-[#0D182C] p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-white">
                  {uiLang === "km"
                    ? "ស្ទូឌីយោបង្កើតសំឡេង AI ខ្មែរ"
                    : "Khmer AI Voice Generator"}
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  {ttsProvider === "free"
                    ? "Provider: AI Voice (Free · Neural & Standard Khmer TTS · No API Key)"
                    : "Provider: Gemini 3.8 Flash Lite TTS (Real WAV/MP3 Output · Khmer Supported)"}
                </p>
              </div>
              <div className="inline-flex rounded-xl border border-[#243B61] bg-[#091221] p-1 text-xs shrink-0">
                <button
                  type="button"
                  onClick={() => switchTtsProvider("gemini")}
                  className={`rounded-lg px-3 py-1 font-semibold whitespace-nowrap ${
                    ttsProvider === "gemini"
                      ? "bg-cyan-500/25 text-cyan-200"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Gemini TTS
                </button>
                <button
                  type="button"
                  onClick={() => switchTtsProvider("free")}
                  className={`rounded-lg px-3 py-1 font-semibold whitespace-nowrap ${
                    ttsProvider === "free"
                      ? "bg-emerald-500/25 text-emerald-200"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  AI Voice (Free)
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Voice Character
                </label>
                <select
                  value={selectedVoice}
                  onChange={(e) => setSelectedVoice(e.target.value)}
                  className="w-full rounded-xl border border-[#243B61] bg-[#15243D] px-3 py-2 text-xs text-white"
                >
                  {activeVoiceCatalog.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                  {clonedModels.length > 0 && (
                    <optgroup
                      label={
                        uiLang === "km"
                          ? "សំឡេងដែលបានចម្លង (Cloned)"
                          : "Cloned Voice Models"
                      }
                    >
                      {clonedModels.map((m) => (
                        <option key={m.id} value={`clone:${m.id}`}>
                          {m.name} ({Math.round(m.similarity * 100)}%)
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Emotion & Style
                </label>
                <select
                  value={voiceEmotion}
                  onChange={(e) => setVoiceEmotion(e.target.value)}
                  className="w-full rounded-xl border border-[#243B61] bg-[#15243D] px-3 py-2 text-xs text-white"
                >
                  <option value="Clear, expressive Khmer narrator voice">
                    Expressive Narrator
                  </option>
                  <option value="Dramatic, intense cinema trailer voice">
                    Dramatic Cinema
                  </option>
                  <option value="Warm, gentle, friendly storytelling voice">
                    Warm Storytelling
                  </option>
                  <option value="Calm, professional documentary voice">
                    Documentary
                  </option>
                </select>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
                <span>Speaking Speed</span>
                <span className="font-mono-num text-cyan-300">
                  {voiceSpeed.toFixed(2)}x
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {[0.75, 0.85, 1.0, 1.15, 1.25, 1.5].map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => setVoiceSpeed(spd)}
                    className={`rounded-lg px-3 py-1.5 font-mono-num text-xs font-semibold ${
                      Math.abs(voiceSpeed - spd) < 0.01
                        ? "bg-cyan-500/20 text-cyan-200 border border-cyan-400/50"
                        : "bg-[#15243D] text-slate-300 border border-[#243B61]"
                    }`}
                  >
                    {spd}x
                  </button>
                ))}
              </div>
            </div>

            <textarea
              rows={5}
              value={voiceInputText}
              onChange={(e) => setVoiceInputText(e.target.value)}
              placeholder="Enter Khmer or English script to synthesize..."
              className="w-full rounded-xl border border-[#243B61] bg-[#070E1B] p-3.5 text-sm text-white focus:border-cyan-400 focus:outline-none"
            />

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={busyAction !== null || !voiceInputText.trim()}
                onClick={handleGenerateStandaloneOrProjectVoice}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                {busyAction === "tts-preview" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
                <span>
                  {generatedAudioB64
                    ? uiLang === "km"
                      ? "បង្កើតសំឡេងម្តងទៀត"
                      : "Regenerate Voice"
                    : uiLang === "km"
                      ? "បង្កើតសំឡេង"
                      : "Generate Voice"}
                </span>
              </button>

              {generatedAudioB64 && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      void downloadBase64AudioAsFormat(
                        generatedAudioB64,
                        `produbber_voice_${selectedVoice.toLowerCase()}`,
                        "wav"
                      )
                    }
                    className="inline-flex min-h-[42px] items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#243B61] bg-[#15243D] px-4 py-2 text-xs font-semibold text-cyan-200 hover:border-cyan-400/50"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Export WAV</span>
                  </button>
                  <button
                    type="button"
                    disabled={exportingAudioKey === "standalone-mp3"}
                    onClick={() =>
                      void downloadBase64AudioAsFormat(
                        generatedAudioB64,
                        `produbber_voice_${selectedVoice.toLowerCase()}`,
                        "mp3"
                      )
                    }
                    className="inline-flex min-h-[42px] items-center gap-1.5 whitespace-nowrap rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                  >
                    {exportingAudioKey === "standalone-mp3" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    <span>Export MP3</span>
                  </button>
                </>
              )}
            </div>

            {generatedAudioB64 && (
              <audio
                controls
                src={`data:audio/wav;base64,${generatedAudioB64}`}
                className="w-full h-10 rounded-xl"
              />
            )}

            {activeProject?.files.khmerVoice && (
              <div className="border-t border-[#1E3252] pt-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-bold text-white">
                      {uiLang === "km"
                        ? "ឯកសារសំឡេង TTS របស់គម្រោង (ដាច់ដោយឡែកពី MP4)"
                        : "Project Generated TTS Track (Separate from Video Render)"}
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      {activeProject.title} · {activeProject.files.khmerVoice}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <a
                      href={`/api/projects/${encodeURIComponent(
                        activeProject.id
                      )}/voice-track/export?format=wav`}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#243B61] bg-[#15243D] px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:border-cyan-400/50 whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Export WAV</span>
                    </a>
                    <a
                      href={`/api/projects/${encodeURIComponent(
                        activeProject.id
                      )}/voice-track/export?format=mp3`}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Export MP3</span>
                    </a>
                  </div>
                </div>
                <audio
                  key={`${activeProject.files.khmerVoice}-${activeProject.updatedAt}-studio`}
                  controls
                  src={`/api/projects/${activeProject.id}/files/${encodeURIComponent(
                    activeProject.files.khmerVoice
                  )}?v=${encodeURIComponent(activeProject.updatedAt)}`}
                  className="w-full h-9 rounded-lg"
                />
              </div>
            )}
          </div>

          {/* Character / Speaker Assignment */}
          <div className="lg:col-span-5 rounded-2xl border border-[#1E3252] bg-[#0D182C] p-5 space-y-4">
            <h2 className="text-sm font-bold text-white">
              {uiLang === "km"
                ? "កំណត់សំឡេងតាមតួអង្គ (Speaker Assignment)"
                : "Character Speaker Assignment"}
            </h2>
            <p className="text-xs text-slate-400">
              {uiLang === "km"
                ? "រក្សាសំឡេងតួអង្គនីមួយៗឱ្យដូចគ្នាពេញមួយវីដេអូ។"
                : "Assign consistent Khmer AI voices to every detected speaker."}
            </p>

            {!activeProject ? (
              <p className="text-xs text-slate-400 py-8 text-center">
                Select a video project to assign speaker voices.
              </p>
            ) : (
              <div className="space-y-3">
                {(uniqueSpeakers.length > 0
                  ? uniqueSpeakers
                  : Object.keys(activeProject.speakerVoices)
                ).map((spk) => (
                  <div
                    key={spk}
                    className="flex items-center justify-between gap-3 rounded-xl border border-[#1E3252] bg-[#15243D] p-3"
                  >
                    <span className="text-xs font-bold text-white">{spk}</span>
                    <select
                      value={activeProject.speakerVoices[spk] || "Kore"}
                      onChange={async (e) => {
                        const updated = {
                          ...activeProject.speakerVoices,
                          [spk]: e.target.value,
                        };
                        onUpdateProject({
                          ...activeProject,
                          speakerVoices: updated,
                        });
                        await persistProjectPatch({ speakerVoices: updated });
                      }}
                      className="rounded-lg border border-[#243B61] bg-[#070E1B] px-2.5 py-1.5 text-xs text-cyan-200"
                    >
                      {activeVoiceCatalog.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name}
                        </option>
                      ))}
                      {clonedModels.length > 0 && (
                        <optgroup
                          label={
                            uiLang === "km"
                              ? "សំឡេងដែលបានចម្លង (Cloned)"
                              : "Cloned Voice Models"
                          }
                        >
                          {clonedModels.map((m) => (
                            <option key={m.id} value={`clone:${m.id}`}>
                              {m.name} ({Math.round(m.similarity * 100)}%)
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* TAB 3B: VOICE CLONING STUDIO                                 */}
      {/* ============================================================ */}
      {subTab === "clone" && (
        <VoiceCloningTab
          uiLang={uiLang}
          settings={settings}
          ttsProvider={ttsProvider}
          onSwitchTtsProvider={switchTtsProvider}
          activeProject={activeProject}
          onAssignClonedVoiceToSpeaker={async (speaker, clonedVoiceValue) => {
            if (!activeProject) return;
            const updated = {
              ...activeProject.speakerVoices,
              [speaker]: clonedVoiceValue,
            };
            onUpdateProject({ ...activeProject, speakerVoices: updated });
            await persistProjectPatch({ speakerVoices: updated });
          }}
          models={clonedModels}
          loadingModels={loadingClonedModels}
          onModelsChanged={setClonedModels}
          onNotifySuccess={notifySuccess}
          onNotifyError={setErrorMsg}
          onExportAudio={downloadBase64AudioAsFormat}
          exportingAudioKey={exportingAudioKey}
        />
      )}

      {/* ============================================================ */}
      {/* TAB 4: SUBTITLE STUDIO                                       */}
      {/* ============================================================ */}
      {subTab === "subtitles" && (
        <div className="space-y-4">
          {/* Styling & Export Controls */}
          <div className="rounded-2xl border border-[#1E3252] bg-[#0D182C] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1E3252] pb-3">
              <h2 className="text-sm font-bold text-white">
                {uiLang === "km"
                  ? "ស្ទូឌីយោអក្សររត់ និងការកំណត់រូបរាង"
                  : "Subtitle Timeline & Styling Studio"}
              </h2>
              {activeProject && (
                <div className="flex flex-wrap items-center gap-2">
                  <SubtitleExportDropdown
                    segments={activeProject.segments}
                    uiLang={uiLang}
                    showAssOption
                    onExport={handleExportSubtitles}
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      await persistProjectPatch({
                        segments: activeProject.segments,
                        subtitleStyle: activeProject.subtitleStyle,
                      });
                      setSubSaved(true);
                      setTimeout(() => setSubSaved(false), 1800);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-slate-950"
                  >
                    {subSaved && <Check className="h-3.5 w-3.5" />}
                    <span>{subSaved ? "Saved" : "Save"}</span>
                  </button>
                </div>
              )}
            </div>

            {activeProject && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Font Size
                  </label>
                  <input
                    type="number"
                    min={12}
                    max={48}
                    value={activeProject.subtitleStyle.fontSize}
                    onChange={(e) => {
                      const nextStyle: SubtitleStyle = {
                        ...activeProject.subtitleStyle,
                        fontSize: Number(e.target.value) || 22,
                      };
                      onUpdateProject({
                        ...activeProject,
                        subtitleStyle: nextStyle,
                      });
                    }}
                    className="w-full rounded-lg border border-[#243B61] bg-[#15243D] px-2.5 py-1.5 font-mono-num text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Color
                  </label>
                  <input
                    type="color"
                    value={activeProject.subtitleStyle.fontColor}
                    onChange={(e) => {
                      const nextStyle: SubtitleStyle = {
                        ...activeProject.subtitleStyle,
                        fontColor: e.target.value,
                      };
                      onUpdateProject({
                        ...activeProject,
                        subtitleStyle: nextStyle,
                      });
                    }}
                    className="h-8 w-full rounded-lg border border-[#243B61] bg-[#15243D] p-1"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Outline
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={6}
                    value={activeProject.subtitleStyle.outlineSize}
                    onChange={(e) => {
                      const nextStyle: SubtitleStyle = {
                        ...activeProject.subtitleStyle,
                        outlineSize: Number(e.target.value) || 0,
                      };
                      onUpdateProject({
                        ...activeProject,
                        subtitleStyle: nextStyle,
                      });
                    }}
                    className="w-full rounded-lg border border-[#243B61] bg-[#15243D] px-2.5 py-1.5 font-mono-num text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Position
                  </label>
                  <select
                    value={activeProject.subtitleStyle.position}
                    onChange={(e) => {
                      const nextStyle: SubtitleStyle = {
                        ...activeProject.subtitleStyle,
                        position: e.target.value as SubtitleStyle["position"],
                      };
                      onUpdateProject({
                        ...activeProject,
                        subtitleStyle: nextStyle,
                      });
                    }}
                    className="w-full rounded-lg border border-[#243B61] bg-[#15243D] px-2.5 py-1.5 text-xs text-white"
                  >
                    <option value="bottom">Bottom</option>
                    <option value="middle">Middle</option>
                    <option value="top">Top</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Alignment
                  </label>
                  <select
                    value={activeProject.subtitleStyle.alignment}
                    onChange={(e) => {
                      const nextStyle: SubtitleStyle = {
                        ...activeProject.subtitleStyle,
                        alignment: e.target.value as SubtitleStyle["alignment"],
                      };
                      onUpdateProject({
                        ...activeProject,
                        subtitleStyle: nextStyle,
                      });
                    }}
                    className="w-full rounded-lg border border-[#243B61] bg-[#15243D] px-2.5 py-1.5 text-xs text-white"
                  >
                    <option value="center">Center</option>
                    <option value="left">Left</option>
                    <option value="right">Right</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          {/* Interactive Audio Waveform & Silence Timeline */}
          {activeProject && (
            <AudioWaveformTimeline
              uiLang={uiLang}
              project={activeProject}
              segments={activeProject.segments}
              selectedSegmentId={selectedSegmentId}
              onSelectSegment={(seg) => setSelectedSegmentId(seg.id)}
              onUpdateSegments={handleTimelineSegmentsUpdate}
              onSplitSegmentAtTime={(idx, splitSec) =>
                splitSegment(idx, splitSec)
              }
            />
          )}

          {/* Timeline Segment List */}
          {!activeProject || activeProject.segments.length === 0 ? (
            <div className="rounded-2xl border border-[#1E3252] bg-[#0D182C] p-12 text-center text-xs text-slate-400">
              No subtitle segments yet. Transcribe a video first.
            </div>
          ) : (
            <div className="space-y-2.5">
              {activeProject.segments.map((seg, idx) => (
                <div
                  key={seg.id}
                  onClick={() => setSelectedSegmentId(seg.id)}
                  className={`rounded-2xl border p-4 space-y-2.5 transition-colors ${
                    selectedSegmentId === seg.id
                      ? "border-cyan-400/60 bg-[#12223C]"
                      : "border-[#1E3252] bg-[#0D182C]"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono-num text-cyan-300 font-bold">
                        #{idx + 1}
                      </span>
                      <input
                        type="number"
                        step="0.1"
                        value={seg.startSec}
                        onChange={(e) =>
                          updateSegment(idx, {
                            startSec: Number(e.target.value) || 0,
                          })
                        }
                        className="w-20 rounded-lg border border-[#243B61] bg-[#15243D] px-2 py-1 font-mono-num text-xs text-white"
                      />
                      <span className="text-slate-400">→</span>
                      <input
                        type="number"
                        step="0.1"
                        value={seg.endSec}
                        onChange={(e) =>
                          updateSegment(idx, {
                            endSec: Number(e.target.value) || 0,
                          })
                        }
                        className="w-20 rounded-lg border border-[#243B61] bg-[#15243D] px-2 py-1 font-mono-num text-xs text-white"
                      />
                      <input
                        type="text"
                        value={seg.speaker}
                        onChange={(e) =>
                          updateSegment(idx, { speaker: e.target.value })
                        }
                        className="w-28 rounded-lg border border-[#243B61] bg-[#15243D] px-2 py-1 text-xs text-cyan-200"
                      />
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => splitSegment(idx)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#243B61] bg-[#15243D] px-2.5 py-1 text-[11px] text-slate-200 hover:border-cyan-400/50"
                      >
                        <Scissors className="h-3 w-3" />
                        <span>Split</span>
                      </button>
                      {idx < activeProject.segments.length - 1 && (
                        <button
                          type="button"
                          onClick={() => mergeWithNext(idx)}
                          className="rounded-lg border border-[#243B61] bg-[#15243D] px-2.5 py-1 text-[11px] text-slate-200 hover:border-cyan-400/50"
                        >
                          Merge Next
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                    <textarea
                      rows={2}
                      value={seg.originalText}
                      onChange={(e) =>
                        updateSegment(idx, { originalText: e.target.value })
                      }
                      className="w-full rounded-xl border border-[#243B61] bg-[#070E1B] p-2.5 text-xs text-slate-300"
                    />
                    <textarea
                      rows={2}
                      value={seg.translatedText}
                      onChange={(e) =>
                        updateSegment(idx, { translatedText: e.target.value })
                      }
                      className="w-full rounded-xl border border-[#243B61] bg-[#070E1B] p-2.5 text-xs text-white"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ============================================================ */}
      {/* TAB 5: VIDEO RENDERING ENGINE                                */}
      {/* ============================================================ */}
      {subTab === "render" && (
        <div className="rounded-2xl border border-[#1E3252] bg-[#0D182C] p-6 space-y-5">
          <div className="border-b border-[#1E3252] pb-4">
            <h2 className="text-base font-bold text-white">
              {uiLang === "km"
                ? "ម៉ាស៊ីនបង្កើត និងនាំចេញវីដេអូ FFmpeg (MP4)"
                : "FFmpeg Video Rendering Engine"}
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              H.264 / AAC · Custom Aspect Ratio · Audio Mixing · Burned Subtitles
            </p>
          </div>

          {!activeProject ? (
            <p className="py-10 text-center text-xs text-slate-400">
              Select a project first.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              <div className="space-y-4">
                <div>
                  <label className="block text-xs text-slate-400 mb-1.5">
                    Output Resolution
                  </label>
                  <div className="grid grid-cols-4 gap-2">
                    {(["original", "480p", "720p", "1080p"] as const).map(
                      (res) => (
                        <button
                          key={res}
                          type="button"
                          onClick={() =>
                            onUpdateProject({
                              ...activeProject,
                              renderOptions: {
                                ...activeProject.renderOptions,
                                resolution: res,
                              },
                            })
                          }
                          className={`rounded-xl py-2 font-mono-num text-xs font-semibold border ${
                            activeProject.renderOptions.resolution === res
                              ? "border-cyan-400 bg-cyan-500/20 text-cyan-200"
                              : "border-[#243B61] bg-[#15243D] text-slate-300"
                          }`}
                        >
                          {res}
                        </button>
                      )
                    )}
                  </div>
                </div>

                <div>
                  <label className="block text-xs text-slate-400 mb-1.5">
                    Aspect Ratio
                  </label>
                  <div className="grid grid-cols-4 gap-2">
                    {(["original", "16:9", "9:16", "1:1"] as const).map((ar) => (
                      <button
                        key={ar}
                        type="button"
                        onClick={() =>
                          onUpdateProject({
                            ...activeProject,
                            renderOptions: {
                              ...activeProject.renderOptions,
                              aspectRatio: ar,
                            },
                          })
                        }
                        className={`rounded-xl py-2 font-mono-num text-xs font-semibold border ${
                          activeProject.renderOptions.aspectRatio === ar
                            ? "border-cyan-400 bg-cyan-500/20 text-cyan-200"
                            : "border-[#243B61] bg-[#15243D] text-slate-300"
                        }`}
                      >
                        {ar}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs text-slate-400 mb-1.5">
                    Audio Mix Mode
                  </label>
                  <select
                    value={activeProject.renderOptions.audioMode}
                    onChange={(e) =>
                      onUpdateProject({
                        ...activeProject,
                        renderOptions: {
                          ...activeProject.renderOptions,
                          audioMode: e.target.value as RenderOptions["audioMode"],
                        },
                      })
                    }
                    className="w-full rounded-xl border border-[#243B61] bg-[#15243D] px-3 py-2.5 text-xs text-white"
                  >
                    <option value="replace">Replace Original Voice</option>
                    <option value="mix">Mix Dubbed Voice + Original Music</option>
                    <option value="keep_original">Keep Original Audio Only</option>
                  </select>
                </div>
              </div>

              <div className="space-y-4">
                <div>
                  <div className="flex justify-between text-xs text-slate-300 mb-1">
                    <span>Dubbed Voice Volume</span>
                    <span className="font-mono-num text-cyan-300">
                      {Math.round(activeProject.renderOptions.voiceVolume * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    value={activeProject.renderOptions.voiceVolume}
                    onChange={(e) =>
                      onUpdateProject({
                        ...activeProject,
                        renderOptions: {
                          ...activeProject.renderOptions,
                          voiceVolume: Number(e.target.value),
                        },
                      })
                    }
                    className="w-full accent-cyan-400"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-xs text-slate-300 mb-1">
                    <span>Original Background Music Volume</span>
                    <span className="font-mono-num text-cyan-300">
                      {Math.round(activeProject.renderOptions.musicVolume * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.05}
                    value={activeProject.renderOptions.musicVolume}
                    onChange={(e) =>
                      onUpdateProject({
                        ...activeProject,
                        renderOptions: {
                          ...activeProject.renderOptions,
                          musicVolume: Number(e.target.value),
                        },
                      })
                    }
                    className="w-full accent-cyan-400"
                  />
                </div>

                <label className="flex items-center gap-2.5 text-xs font-medium text-slate-200 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={activeProject.renderOptions.burnSubtitles}
                    onChange={(e) =>
                      onUpdateProject({
                        ...activeProject,
                        renderOptions: {
                          ...activeProject.renderOptions,
                          burnSubtitles: e.target.checked,
                        },
                      })
                    }
                    className="h-4 w-4 rounded accent-cyan-400"
                  />
                  <span>Burn Styled Subtitles onto MP4 Video</span>
                </label>

                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    runApiStep(
                      "render-final",
                      "/api/render",
                      {
                        projectId: activeProject.id,
                        renderOptions: activeProject.renderOptions,
                        subtitleStyle: activeProject.subtitleStyle,
                        gpuHardwareAcceleration:
                          settings.gpuHardwareAcceleration,
                        renderingProfile: settings.renderingProfile,
                        mode: "dubbed",
                      },
                      "MP4 rendered & saved in KIKSMA_OUTPUT!"
                    )
                  }
                  className="flex w-full min-h-[46px] items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  {busyAction === "render-final" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Film className="h-4 w-4" />
                  )}
                  <span>
                    {busyAction === "render-final"
                      ? `Rendering (${activeProject.progress}%)...`
                      : "Render Final MP4"}
                  </span>
                </button>

                {(activeProject.files.dubbedVideo || activeProject.files.recapVideo) && (
                  <button
                    type="button"
                    onClick={() => {
                      const fname =
                        activeProject.files.dubbedVideo ||
                        activeProject.files.recapVideo;
                      if (fname) {
                        setDriveExportModal({
                          project: activeProject,
                          filename: fname,
                        });
                      }
                    }}
                    className="flex w-full min-h-[42px] items-center justify-center gap-2 rounded-xl border border-cyan-400/40 bg-cyan-500/15 px-4 py-2 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25"
                  >
                    <CloudUpload className="h-4 w-4" />
                    <span>
                      {uiLang === "km"
                        ? "រក្សាទុកវីដេអូទៅ Google Drive"
                        : "Save Rendered MP4 to Google Drive"}
                    </span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Explicit Confirmation Modal for Saving Rendered File to Google Drive */}
      {driveExportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-[#1E3252] bg-[#0D182C] p-5 space-y-4">
            <div className="flex items-center gap-2.5 border-b border-[#1E3252] pb-3">
              <CloudUpload className="h-5 w-5 text-cyan-400" />
              <h3 className="text-sm font-bold text-white">
                {uiLang === "km"
                  ? "បញ្ជាក់ការផ្ទុកទៅ Google Drive"
                  : "Confirm Upload to Google Drive"}
              </h3>
            </div>
            <p className="text-xs leading-relaxed text-slate-300">
              {uiLang === "km"
                ? `តើអ្នកចង់ផ្ទុកឯកសារ "${driveExportModal.filename}" ទៅកាន់ Google Drive របស់អ្នកដែរឬទេ?`
                : `Upload "${driveExportModal.filename}" to your Google Drive?`}
            </p>
            {!driveAccessToken ? (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-2.5">
                <p className="text-[11px] text-amber-200">
                  {uiLang === "km"
                    ? "សូមចូលគណនី Google ជាមុនសិន ដើម្បីរក្សាទុកទៅ Google Drive។"
                    : "Sign in with Google first to authorize uploading to Google Drive."}
                </p>
                {onRequestGoogleSignIn && (
                  <GoogleSignInButton onClick={() => void onRequestGoogleSignIn()} />
                )}
              </div>
            ) : null}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={driveUploading}
                onClick={() => setDriveExportModal(null)}
                className="rounded-xl border border-[#243B61] bg-[#15243D] px-4 py-2 text-xs font-semibold text-slate-200 hover:text-white"
              >
                Cancel
              </button>
              {driveAccessToken && (
                <button
                  type="button"
                  disabled={driveUploading}
                  onClick={() => void handleConfirmDriveUpload()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  {driveUploading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>Confirm Upload</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
