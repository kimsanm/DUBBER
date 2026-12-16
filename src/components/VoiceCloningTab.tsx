import { useCallback, useEffect, useRef, useState } from "react";
import {
  AudioWaveform,
  Check,
  Download,
  Loader2,
  Mic,
  Play,
  RotateCcw,
  Save,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
  UserCheck,
  Volume2,
} from "lucide-react";
import {
  FREE_VOICE_CATALOG,
  TARGET_LANGUAGES,
  VOICE_CATALOG,
} from "../i18n/strings";
import {
  ClonedVoiceModel,
  EngineSettings,
  ProjectRecord,
  UiLang,
} from "../types";
import { fetchJsonWithRetry } from "../utils/safeFetchJson";

interface VoiceCloningTabProps {
  uiLang: UiLang;
  settings: EngineSettings;
  ttsProvider: "gemini" | "free";
  onSwitchTtsProvider: (next: "gemini" | "free") => void;
  activeProject: ProjectRecord | null;
  onAssignClonedVoiceToSpeaker?: (
    speaker: string,
    clonedVoiceValue: string
  ) => Promise<void>;
  models: ClonedVoiceModel[];
  loadingModels: boolean;
  onModelsChanged: (next: ClonedVoiceModel[]) => void;
  onNotifySuccess: (msg: string) => void;
  onNotifyError: (msg: string) => void;
  onExportAudio: (
    base64Wav: string,
    filenameBase: string,
    format: "wav" | "mp3"
  ) => Promise<void>;
  exportingAudioKey: string | null;
}

const SAMPLE_PROMPTS = {
  km: "សួស្តីអ្នកទាំងអស់គ្នា នេះជាសំឡេងគំរូរបស់ខ្ញុំសម្រាប់ស្ទូឌីយោបកប្រែវីដេអូ។ សូមអានដោយច្បាស់ និងធម្មជាតិ។",
  en: "Hello everyone, this is my authorized voice sample for studio dubbing. Speaking clearly at a natural, steady pace.",
};

const PREVIEW_PRESETS: Array<{
  id: string;
  labelKm: string;
  labelEn: string;
  textKm: string;
  textEn: string;
}> = [
  {
    id: "story",
    labelKm: "និទានរឿង",
    labelEn: "Storytelling",
    textKm:
      "នៅយប់ដ៏ស្ងប់ស្ងាត់មួយ រឿងរ៉ាវដែលគ្មាននរណាធ្លាប់ដឹងបានចាប់ផ្តើមបង្ហាញការពិត។",
    textEn:
      "On a quiet evening, the hidden truth behind the journey finally began to unfold.",
  },
  {
    id: "dialogue",
    labelKm: "សន្ទនាធម្មជាតិ",
    labelEn: "Dialogue",
    textKm:
      "សួស្តី! តើអ្នកត្រៀមខ្លួនរួចរាល់ហើយឬនៅសម្រាប់គម្រោងវីដេអូថ្មីរបស់យើង?",
    textEn:
      "Hey there! Are you ready to launch our next dubbed video project together?",
  },
  {
    id: "doc",
    labelKm: "ឯកសារ / ព័ត៌មាន",
    labelEn: "Documentary",
    textKm:
      "បច្ចេកវិទ្យាសំឡេង AI ជួយឱ្យអ្នកផលិតមាតិកាបកប្រែវីដេអូបានលឿន និងរក្សាសំឡេងដើម។",
    textEn:
      "Modern voice synthesis helps creators localize video stories while preserving authentic vocal character.",
  },
];

function formatTimer(ms: number): string {
  const totalSec = Math.max(0, ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  const tenths = Math.floor((totalSec - Math.floor(totalSec)) * 10);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(
    2,
    "0"
  )}.${tenths}`;
}

export function VoiceCloningTab({
  uiLang,
  settings,
  ttsProvider,
  onSwitchTtsProvider,
  activeProject,
  onAssignClonedVoiceToSpeaker,
  models,
  loadingModels,
  onModelsChanged,
  onNotifySuccess,
  onNotifyError,
  onExportAudio,
  exportingAudioKey,
}: VoiceCloningTabProps) {
  // Sample recording / upload state
  const [isRecording, setIsRecording] = useState(false);
  const [recordingMs, setRecordingMs] = useState(0);
  const [draftBlob, setDraftBlob] = useState<Blob | null>(null);
  const [draftFileName, setDraftFileName] = useState<string>("");
  const [draftPreviewUrl, setDraftPreviewUrl] = useState<string | null>(null);
  const [waveformPeaks, setWaveformPeaks] = useState<number[]>([]);
  const [micError, setMicError] = useState<string | null>(null);

  // New voice model form state
  const [modelName, setModelName] = useState("");
  const [modelLanguage, setModelLanguage] = useState(
    settings.targetLanguage || "km"
  );
  const [modelGender, setModelGender] = useState<"female" | "male">("female");
  const [modelBaseVoice, setModelBaseVoice] = useState(
    ttsProvider === "free" ? "km-KH-SreymomNeural" : "Kore"
  );
  const [initialSimilarity, setInitialSimilarity] = useState(0.85);
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [creatingModel, setCreatingModel] = useState(false);

  // Selected model inspection, tuning, and live preview state
  const [selectedId, setSelectedId] = useState<string | null>(
    models[0]?.id || null
  );
  const [editSimilarity, setEditSimilarity] = useState(0.85);
  const [editStability, setEditStability] = useState(0.72);
  const [editPitch, setEditPitch] = useState(0);
  const [editStyleExaggeration, setEditStyleExaggeration] = useState(0.35);
  const [editBaseVoice, setEditBaseVoice] = useState("Kore");
  const [savingSettings, setSavingSettings] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Preview synthesis state
  const [previewText, setPreviewText] = useState(
    uiLang === "km" ? PREVIEW_PRESETS[0].textKm : PREVIEW_PRESETS[0].textEn
  );
  const [previewSpeed, setPreviewSpeed] = useState(
    settings.speakingSpeed || 1.0
  );
  const [previewing, setPreviewing] = useState(false);
  const [previewAudioB64, setPreviewAudioB64] = useState<string | null>(null);
  const [previewDurationSec, setPreviewDurationSec] = useState<number | null>(
    null
  );
  const [targetSpeaker, setTargetSpeaker] = useState("Speaker 1");
  const [assigningSpeaker, setAssigningSpeaker] = useState(false);

  // Refs for Web Audio + MediaRecorder + Canvas
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const fileUploadRef = useRef<HTMLInputElement | null>(null);

  const activeCatalog =
    ttsProvider === "free" ? FREE_VOICE_CATALOG : VOICE_CATALOG;

  const selectedModel =
    models.find((m) => m.id === selectedId) || models[0] || null;

  // Keep selectedId aligned with list updates
  useEffect(() => {
    if (models.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !models.some((m) => m.id === selectedId)) {
      setSelectedId(models[0].id);
    }
  }, [models, selectedId]);

  // Sync tuning sliders whenever selected model changes
  useEffect(() => {
    if (!selectedModel) return;
    setEditSimilarity(selectedModel.similarity);
    setEditStability(selectedModel.stability);
    setEditPitch(selectedModel.pitchShiftSemitones);
    setEditStyleExaggeration(selectedModel.styleExaggeration);
    setEditBaseVoice(selectedModel.baseVoice);
    setPreviewAudioB64(null);
    setPreviewDurationSec(null);
  }, [selectedModel?.id]);

  // Sync default base voice when switching provider in form
  useEffect(() => {
    const valid = activeCatalog.some((v) => v.id === modelBaseVoice);
    if (!valid && activeCatalog.length > 0) {
      const genderMatch = activeCatalog.find((v) => v.gender === modelGender);
      setModelBaseVoice((genderMatch || activeCatalog[0]).id);
    }
  }, [ttsProvider, modelGender, activeCatalog, modelBaseVoice]);

  // Cleanup object URLs & recorder on unmount
  useEffect(() => {
    return () => {
      if (draftPreviewUrl) URL.revokeObjectURL(draftPreviewUrl);
      if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
      if (timerRef.current) window.clearInterval(timerRef.current);
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      if (audioCtxRef.current && audioCtxRef.current.state !== "closed") {
        void audioCtxRef.current.close();
      }
    };
  }, [draftPreviewUrl]);

  // Draw static waveform whenever waveformPeaks change and not actively recording
  const drawStaticWaveform = useCallback((peaks: number[]) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    ctx.clearRect(0, 0, width, height);

    // Subtle center baseline
    ctx.strokeStyle = "rgba(56, 189, 248, 0.18)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, height / 2);
    ctx.lineTo(width, height / 2);
    ctx.stroke();

    if (peaks.length === 0) return;

    const barGap = 2;
    const barWidth = Math.max(2, (width - barGap * peaks.length) / peaks.length);
    peaks.forEach((p, idx) => {
      const clamped = Math.max(0.06, Math.min(1, p));
      const barH = clamped * (height - 14);
      const x = idx * (barWidth + barGap);
      const y = (height - barH) / 2;
      ctx.fillStyle = clamped > 0.72 ? "#34D399" : "#22D3EE";
      ctx.fillRect(x, y, barWidth, barH);
    });
  }, []);

  useEffect(() => {
    if (!isRecording) {
      drawStaticWaveform(waveformPeaks);
    }
  }, [isRecording, waveformPeaks, drawStaticWaveform]);

  async function extractWaveformPeaks(blob: Blob): Promise<number[]> {
    try {
      const arrayBuf = await blob.arrayBuffer();
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      const ctx = new AudioCtx();
      try {
        const audioBuf = await ctx.decodeAudioData(arrayBuf.slice(0));
        const channel = audioBuf.getChannelData(0);
        const bars = 64;
        const blockSize = Math.max(1, Math.floor(channel.length / bars));
        const peaks: number[] = [];
        for (let i = 0; i < bars; i++) {
          let maxVal = 0;
          const start = i * blockSize;
          const end = Math.min(channel.length, start + blockSize);
          for (let j = start; j < end; j++) {
            const abs = Math.abs(channel[j]);
            if (abs > maxVal) maxVal = abs;
          }
          peaks.push(maxVal);
        }
        return peaks;
      } finally {
        await ctx.close();
      }
    } catch {
      return [];
    }
  }

  function applyDraftSample(blob: Blob, filename: string) {
    if (draftPreviewUrl) URL.revokeObjectURL(draftPreviewUrl);
    const nextUrl = URL.createObjectURL(blob);
    setDraftBlob(blob);
    setDraftFileName(filename);
    setDraftPreviewUrl(nextUrl);
    void extractWaveformPeaks(blob).then(setWaveformPeaks);
  }

  async function startRecording() {
    setMicError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setMicError(
        uiLang === "km"
          ? "កម្មវិធីរុករកមិនគាំទ្រការថតសំឡេងមីក្រូហ្វូនទេ។ សូមប្រើប៊ូតុងផ្ទុកឯកសារសំឡេងជំនួសវិញ។"
          : "Microphone recording is unavailable in this browser. Upload a WAV/MP3 sample instead."
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      mediaStreamRef.current = stream;

      // Setup live canvas waveform analyser
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      const audioCtx = new AudioCtx();
      audioCtxRef.current = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      analyserRef.current = analyser;

      const preferredTypes = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/ogg;codecs=opus",
        "audio/mp4",
      ];
      const mimeType =
        preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || "";
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        const finalType = recorder.mimeType || "audio/webm";
        const ext = finalType.includes("ogg")
          ? "ogg"
          : finalType.includes("mp4")
            ? "m4a"
            : "webm";
        const recorded = new Blob(chunksRef.current, { type: finalType });
        if (recorded.size > 0) {
          applyDraftSample(recorded, `mic_sample_${Date.now()}.${ext}`);
        }
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        if (audioCtxRef.current && audioCtxRef.current.state !== "closed") {
          void audioCtxRef.current.close();
          audioCtxRef.current = null;
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start(120);
      setIsRecording(true);
      setRecordingMs(0);

      const startedAt = Date.now();
      timerRef.current = window.setInterval(() => {
        const elapsed = Date.now() - startedAt;
        setRecordingMs(elapsed);
        if (elapsed >= 30000) {
          stopRecording();
        }
      }, 100);

      // Render live frequency bars at 60fps
      const freqData = new Uint8Array(analyser.frequencyBinCount);
      const renderLiveFrame = () => {
        const canvas = canvasRef.current;
        if (canvas && analyserRef.current) {
          const ctx = canvas.getContext("2d");
          if (ctx) {
            analyserRef.current.getByteFrequencyData(freqData);
            const width = canvas.width;
            const height = canvas.height;
            ctx.clearRect(0, 0, width, height);

            const bars = 48;
            const step = Math.max(1, Math.floor(freqData.length / bars));
            const gap = 3;
            const barW = Math.max(2, (width - gap * bars) / bars);
            for (let i = 0; i < bars; i++) {
              const v = freqData[i * step] / 255;
              const barH = Math.max(4, v * (height - 10));
              const x = i * (barW + gap);
              const y = (height - barH) / 2;
              ctx.fillStyle = v > 0.7 ? "#F43F5E" : "#34D399";
              ctx.fillRect(x, y, barW, barH);
            }
          }
        }
        rafIdRef.current = requestAnimationFrame(renderLiveFrame);
      };
      rafIdRef.current = requestAnimationFrame(renderLiveFrame);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Microphone access was denied or unavailable.";
      setMicError(msg);
      setIsRecording(false);
    }
  }

  function stopRecording() {
    if (rafIdRef.current) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state !== "inactive"
    ) {
      mediaRecorderRef.current.stop();
    }
    setIsRecording(false);
  }

  function handleFileSamplePicked(file: File | undefined) {
    if (!file) return;
    setMicError(null);
    applyDraftSample(file, file.name);
    if (!modelName.trim()) {
      setModelName(file.name.replace(/\.[^.]+$/, "").slice(0, 48));
    }
  }

  function clearDraftSample() {
    if (draftPreviewUrl) URL.revokeObjectURL(draftPreviewUrl);
    setDraftBlob(null);
    setDraftFileName("");
    setDraftPreviewUrl(null);
    setWaveformPeaks([]);
    setRecordingMs(0);
  }

  async function handleCreateVoiceModel() {
    if (!draftBlob) {
      onNotifyError(
        uiLang === "km"
          ? "សូមថតសំឡេង ឬផ្ទុកឯកសារសំឡេងគំរូជាមុនសិន។"
          : "Record a microphone sample or upload an audio file first."
      );
      return;
    }
    if (!modelName.trim()) {
      onNotifyError(
        uiLang === "km"
          ? "សូមបញ្ចូលឈ្មោះម៉ូដែលសំឡេង។"
          : "Enter a name for this voice model."
      );
      return;
    }
    if (!consentConfirmed) {
      onNotifyError(
        uiLang === "km"
          ? "សូមបញ្ជាក់ការអនុញ្ញាតពីម្ចាស់សំឡេងមុននឹងបង្កើតម៉ូដែល។"
          : "Please confirm you have speaker authorization before creating a voice model."
      );
      return;
    }

    setCreatingModel(true);
    try {
      const formData = new FormData();
      formData.append(
        "sample",
        draftBlob,
        draftFileName || `sample_${Date.now()}.webm`
      );
      formData.append("name", modelName.trim());
      formData.append("language", modelLanguage);
      formData.append("gender", modelGender);
      formData.append("baseVoice", modelBaseVoice);
      formData.append("similarity", String(initialSimilarity));
      formData.append("stability", "0.72");
      formData.append("pitchShiftSemitones", "0");
      formData.append("styleExaggeration", "0.35");
      formData.append("consentConfirmed", "true");

      const { res, data } = await fetchJsonWithRetry<{
        model?: ClonedVoiceModel;
        error?: string;
      }>("/api/voice-clones", {
        method: "POST",
        body: formData,
      });
      if (!res.ok || !data.model) {
        throw new Error(data.error || "Failed to create voice model.");
      }

      const nextList = [data.model, ...models];
      onModelsChanged(nextList);
      setSelectedId(data.model.id);
      setModelName("");
      setConsentConfirmed(false);
      clearDraftSample();
      onNotifySuccess(
        uiLang === "km"
          ? `បានបង្កើតម៉ូដែលសំឡេង "${data.model.name}" រួចរាល់!`
          : `Voice model "${data.model.name}" created and analyzed.`
      );
    } catch (err) {
      onNotifyError(
        err instanceof Error ? err.message : "Failed to create voice model."
      );
    } finally {
      setCreatingModel(false);
    }
  }

  async function handleSaveModelSettings() {
    if (!selectedModel) return;
    setSavingSettings(true);
    try {
      const { res, data } = await fetchJsonWithRetry<{
        model?: ClonedVoiceModel;
        error?: string;
      }>(`/api/voice-clones/${encodeURIComponent(selectedModel.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          similarity: editSimilarity,
          stability: editStability,
          pitchShiftSemitones: editPitch,
          styleExaggeration: editStyleExaggeration,
          baseVoice: editBaseVoice,
        }),
      });
      if (!res.ok || !data.model) {
        throw new Error(data.error || "Failed to update similarity settings.");
      }
      onModelsChanged(
        models.map((m) => (m.id === data.model!.id ? data.model! : m))
      );
      onNotifySuccess(
        uiLang === "km"
          ? "បានរក្សាទុកការកំណត់ភាពដូចសំឡេងរួចរាល់"
          : "Similarity and vocal tuning saved."
      );
    } catch (err) {
      onNotifyError(
        err instanceof Error ? err.message : "Failed to save settings."
      );
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleDeleteModel(id: string) {
    setDeletingId(id);
    try {
      const { res, data } = await fetchJsonWithRetry<{
        ok?: boolean;
        error?: string;
      }>(`/api/voice-clones/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete voice model.");
      }
      const remaining = models.filter((m) => m.id !== id);
      onModelsChanged(remaining);
      if (selectedId === id) {
        setSelectedId(remaining[0]?.id || null);
      }
      onNotifySuccess(
        uiLang === "km" ? "បានលុបម៉ូដែលសំឡេងរួចរាល់" : "Voice model deleted."
      );
    } catch (err) {
      onNotifyError(
        err instanceof Error ? err.message : "Failed to delete voice model."
      );
    } finally {
      setDeletingId(null);
    }
  }

  async function handlePreviewVoiceModel() {
    if (!selectedModel || !previewText.trim()) return;
    setPreviewing(true);
    try {
      const { res, data } = await fetchJsonWithRetry<{
        audioBase64?: string;
        durationSec?: number;
        error?: string;
      }>(`/api/voice-clones/${encodeURIComponent(selectedModel.id)}/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: previewText.trim(),
          ttsProvider,
          similarity: editSimilarity,
          stability: editStability,
          pitchShiftSemitones: editPitch,
          styleExaggeration: editStyleExaggeration,
          baseVoice: editBaseVoice,
          speed: previewSpeed,
        }),
      });
      if (!res.ok || !data.audioBase64) {
        throw new Error(data.error || "Voice preview synthesis failed.");
      }
      setPreviewAudioB64(data.audioBase64);
      setPreviewDurationSec(data.durationSec ?? null);
      onNotifySuccess(
        uiLang === "km"
          ? `បានបង្កើតសំឡេងសាកល្បងសម្រាប់ "${selectedModel.name}"`
          : `Preview synthesized for "${selectedModel.name}".`
      );
    } catch (err) {
      onNotifyError(
        err instanceof Error ? err.message : "Failed to preview voice model."
      );
    } finally {
      setPreviewing(false);
    }
  }

  async function handleAssignToActiveProject() {
    if (!selectedModel || !activeProject || !onAssignClonedVoiceToSpeaker) {
      return;
    }
    setAssigningSpeaker(true);
    try {
      await onAssignClonedVoiceToSpeaker(
        targetSpeaker,
        `clone:${selectedModel.id}`
      );
      onNotifySuccess(
        uiLang === "km"
          ? `បានភ្ជាប់សំឡេង "${selectedModel.name}" ទៅ ${targetSpeaker} ក្នុងគម្រោង "${activeProject.title}"`
          : `Assigned "${selectedModel.name}" to ${targetSpeaker} in "${activeProject.title}".`
      );
    } catch (err) {
      onNotifyError(
        err instanceof Error ? err.message : "Failed to assign voice."
      );
    } finally {
      setAssigningSpeaker(false);
    }
  }

  const hasUnsavedTuning = Boolean(
    selectedModel &&
      (Math.abs(editSimilarity - selectedModel.similarity) > 0.005 ||
        Math.abs(editStability - selectedModel.stability) > 0.005 ||
        Math.abs(editPitch - selectedModel.pitchShiftSemitones) > 0.05 ||
        Math.abs(editStyleExaggeration - selectedModel.styleExaggeration) >
          0.005 ||
        editBaseVoice !== selectedModel.baseVoice)
  );

  const projectSpeakers = activeProject
    ? Array.from(
        new Set([
          ...activeProject.segments.map((s) => s.speaker),
          ...Object.keys(activeProject.speakerVoices || {}),
          "Speaker 1",
        ])
      )
    : [];

  const combinedBaseVoices = Array.from(
    new Map(
      [...VOICE_CATALOG, ...FREE_VOICE_CATALOG].map((v) => [v.id, v])
    ).values()
  );

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      {/* LEFT COLUMN: Sample Recorder & Voice Model Builder */}
      <section className="lg:col-span-5 rounded-2xl border border-[#1E3252] bg-[#0D182C] p-5 space-y-5">
        <div>
          <h2 className="text-sm font-bold text-white">
            {uiLang === "km"
              ? "ថតសំឡេងគំរូ និងបង្កើតម៉ូដែលសំឡេង"
              : "Record Audio Sample & Create Voice Model"}
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            {uiLang === "km"
              ? "ថតសំឡេងច្បាស់ ៥–១៥ វិនាទី ឬផ្ទុកឯកសារសំឡេង WAV/MP3 ដើម្បីវិភាគ និងបង្កើតម៉ូដែលសំឡេងផ្ទាល់ខ្លួន។"
              : "Capture 5–15 seconds of clear speech or upload a WAV/MP3 reference clip to analyze vocal timbre."}
          </p>
        </div>

        {/* Live Waveform Visualizer & Recorder Controls */}
        <div className="space-y-3 border-t border-[#1E3252] pt-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-200">
              {uiLang === "km" ? "សញ្ញាសំឡេង (Waveform)" : "Reference Capture"}
            </span>
            <span className="font-mono text-xs tabular-nums text-cyan-300">
              {isRecording
                ? `${uiLang === "km" ? "កំពុងថត" : "REC"} · ${formatTimer(
                    recordingMs
                  )}`
                : draftFileName
                  ? draftFileName
                  : "00:00.0"}
            </span>
          </div>

          <div className="relative overflow-hidden rounded-xl border border-[#243B61] bg-[#070E1B] p-2.5">
            <canvas
              ref={canvasRef}
              width={460}
              height={76}
              className="h-[76px] w-full block"
            />
            {!isRecording && waveformPeaks.length === 0 && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 text-xs text-slate-500">
                <AudioWaveform className="h-4 w-4 text-slate-600" />
                <span>
                  {uiLang === "km"
                    ? "ចុចថតសំឡេង ឬផ្ទុកឯកសារសំឡេងគំរូ"
                    : "Press Record or upload a clean vocal sample"}
                </span>
              </div>
            )}
          </div>

          {/* Reading prompt helper */}
          <p className="text-[11px] leading-relaxed text-slate-400">
            <span className="font-semibold text-slate-300">
              {uiLang === "km" ? "អត្ថបទណែនាំសម្រាប់អាន៖ " : "Sample prompt: "}
            </span>
            {SAMPLE_PROMPTS[uiLang]}
          </p>

          {micError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-200"
            >
              {micError}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {!isRecording ? (
              <button
                type="button"
                onClick={() => void startRecording()}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-rose-500 px-4 py-2 text-xs font-bold text-white transition-colors hover:bg-rose-400 whitespace-nowrap"
              >
                <Mic className="h-3.5 w-3.5" />
                <span>
                  {draftBlob
                    ? uiLang === "km"
                      ? "ថតម្តងទៀត"
                      : "Re-record"
                    : uiLang === "km"
                      ? "ចាប់ផ្តើមថតសំឡេង"
                      : "Start Recording"}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={stopRecording}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-amber-400 px-4 py-2 text-xs font-bold text-slate-950 transition-colors hover:bg-amber-300 whitespace-nowrap"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>
                  {uiLang === "km" ? "បញ្ឈប់ការថត" : "Stop Recording"}
                </span>
              </button>
            )}

            <input
              ref={fileUploadRef}
              type="file"
              accept="audio/*,.wav,.mp3,.m4a,.webm,.ogg"
              onChange={(e) => {
                handleFileSamplePicked(e.target.files?.[0]);
                e.target.value = "";
              }}
              className="hidden"
            />
            <button
              type="button"
              disabled={isRecording}
              onClick={() => fileUploadRef.current?.click()}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-[#243B61] bg-[#15243D] px-3.5 py-2 text-xs font-semibold text-cyan-200 hover:border-cyan-400/50 disabled:opacity-40 whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>
                {uiLang === "km" ? "ផ្ទុកឯកសារសំឡេង" : "Upload Audio"}
              </span>
            </button>

            {draftBlob && !isRecording && (
              <button
                type="button"
                onClick={clearDraftSample}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[#243B61] bg-transparent px-3 py-2 text-xs font-medium text-slate-400 hover:text-rose-300 whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{uiLang === "km" ? "លុបគំរូ" : "Clear"}</span>
              </button>
            )}
          </div>

          {draftPreviewUrl && (
            <audio
              key={draftPreviewUrl}
              controls
              src={draftPreviewUrl}
              className="h-9 w-full rounded-lg"
            />
          )}
        </div>

        {/* Voice Model Metadata Form */}
        <div className="space-y-3 border-t border-[#1E3252] pt-4">
          <div>
            <label
              htmlFor="clone-model-name"
              className="mb-1 block text-xs font-medium text-slate-300"
            >
              {uiLang === "km" ? "ឈ្មោះម៉ូដែលសំឡេង" : "Voice Model Name"}
            </label>
            <input
              id="clone-model-name"
              type="text"
              maxLength={80}
              value={modelName}
              onChange={(e) => setModelName(e.target.value)}
              placeholder={
                uiLang === "km"
                  ? "ឧ. សំឡេងនិទានរឿង ពិសិដ្ឋ"
                  : "e.g. Narrator Studio Voice"
              }
              className="w-full rounded-xl border border-[#243B61] bg-[#070E1B] px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="clone-model-lang"
                className="mb-1 block text-xs font-medium text-slate-300"
              >
                {uiLang === "km" ? "ភាសា" : "Language"}
              </label>
              <select
                id="clone-model-lang"
                value={modelLanguage}
                onChange={(e) => setModelLanguage(e.target.value)}
                className="w-full rounded-xl border border-[#243B61] bg-[#15243D] px-2.5 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none"
              >
                {TARGET_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="clone-model-gender"
                className="mb-1 block text-xs font-medium text-slate-300"
              >
                {uiLang === "km" ? "ប្រភេទសំឡេង" : "Vocal Register"}
              </label>
              <select
                id="clone-model-gender"
                value={modelGender}
                onChange={(e) =>
                  setModelGender(e.target.value === "male" ? "male" : "female")
                }
                className="w-full rounded-xl border border-[#243B61] bg-[#15243D] px-2.5 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none"
              >
                <option value="female">
                  {uiLang === "km" ? "សំឡេងនារី (Female)" : "Female"}
                </option>
                <option value="male">
                  {uiLang === "km" ? "សំឡេងបុរស (Male)" : "Male"}
                </option>
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="clone-base-voice"
              className="mb-1 block text-xs font-medium text-slate-300"
            >
              {uiLang === "km"
                ? "សំឡេងមូលដ្ឋាន (Base Neural Model)"
                : "Base Synthesis Model"}
            </label>
            <select
              id="clone-base-voice"
              value={modelBaseVoice}
              onChange={(e) => setModelBaseVoice(e.target.value)}
              className="w-full rounded-xl border border-[#243B61] bg-[#15243D] px-2.5 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none"
            >
              {activeCatalog.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-xs">
              <label htmlFor="clone-init-sim" className="text-slate-300">
                {uiLang === "km"
                  ? "កម្រិតភាពដូចសំឡេងដំបូង"
                  : "Initial Similarity Target"}
              </label>
              <span className="font-mono tabular-nums text-cyan-300">
                {Math.round(initialSimilarity * 100)}%
              </span>
            </div>
            <input
              id="clone-init-sim"
              type="range"
              min={10}
              max={100}
              step={1}
              value={Math.round(initialSimilarity * 100)}
              onChange={(e) => setInitialSimilarity(Number(e.target.value) / 100)}
              className="w-full accent-cyan-400"
            />
          </div>

          <label className="flex items-start gap-2.5 pt-1 text-xs text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={consentConfirmed}
              onChange={(e) => setConsentConfirmed(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-[#243B61] bg-[#070E1B] accent-emerald-500"
            />
            <span className="leading-relaxed text-[11px] text-slate-300">
              {uiLang === "km"
                ? "ខ្ញុំបញ្ជាក់ថាខ្ញុំមានសិទ្ធិ និងការអនុញ្ញាតត្រឹមត្រូវពីម្ចាស់សំឡេងដើម្បីចម្លង និងប្រើប្រាស់សំឡេងនេះ។"
                : "I confirm I have explicit authorization and consent from the speaker to clone and use this voice."}
            </span>
          </label>

          <button
            type="button"
            disabled={
              creatingModel ||
              isRecording ||
              !draftBlob ||
              !modelName.trim() ||
              !consentConfirmed
            }
            onClick={() => void handleCreateVoiceModel()}
            className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 transition-colors hover:bg-emerald-400 disabled:opacity-45"
          >
            {creatingModel ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ShieldCheck className="h-4 w-4" />
            )}
            <span>
              {creatingModel
                ? uiLang === "km"
                  ? "កំពុងវិភាគ និងបង្កើតម៉ូដែល..."
                  : "Analyzing & Creating Model..."
                : uiLang === "km"
                  ? "បង្កើតម៉ូដែលសំឡេង"
                  : "Create Voice Model"}
            </span>
          </button>
        </div>
      </section>

      {/* RIGHT COLUMN: Voice Models Library, Similarity Tuning & Live Preview */}
      <section className="lg:col-span-7 rounded-2xl border border-[#1E3252] bg-[#0D182C] p-5 space-y-5">
        {/* Header + TTS Engine Switch */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-white">
              {uiLang === "km"
                ? "ម៉ូដែលសំឡេងដែលបានរក្សាទុក និងការសាកល្បង"
                : "Voice Models, Similarity Settings & Live Preview"}
            </h2>
            <p className="mt-0.5 text-xs text-slate-400 tabular-nums">
              {models.length}{" "}
              {uiLang === "km" ? "ម៉ូដែលសំឡេង" : "saved voice model(s)"} ·{" "}
              {ttsProvider === "free"
                ? "AI Voice (Free)"
                : "Gemini 3.8 Flash Lite TTS"}
            </p>
          </div>

          <div className="inline-flex rounded-xl border border-[#243B61] bg-[#091221] p-1 text-xs shrink-0">
            <button
              type="button"
              onClick={() => onSwitchTtsProvider("gemini")}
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
              onClick={() => onSwitchTtsProvider("free")}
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

        {/* Saved Models Selector List */}
        {loadingModels ? (
          <div className="space-y-2 py-2">
            <div className="h-14 rounded-xl bg-[#15243D]/70 animate-pulse" />
            <div className="h-14 rounded-xl bg-[#15243D]/40 animate-pulse" />
          </div>
        ) : models.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#243B61] bg-[#070E1B] px-5 py-10 text-center space-y-2">
            <AudioWaveform className="mx-auto h-7 w-7 text-slate-500" />
            <p className="text-xs font-semibold text-slate-200">
              {uiLang === "km"
                ? "មិនទាន់មានម៉ូដែលសំឡេងដែលបានចម្លងនៅឡើយទេ"
                : "No cloned voice models yet"}
            </p>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              {uiLang === "km"
                ? "ថតសំឡេង ៥–១៥ វិនាទី ឬផ្ទុកឯកសារសំឡេងនៅផ្នែកខាងឆ្វេង ដើម្បីចាប់ផ្តើមសាកល្បង និងកែសម្រួលភាពដូចសំឡេង។"
                : "Record a 5–15 second reference clip or upload an audio sample on the left to create your first custom voice model."}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#1E3252] border-y border-[#1E3252] max-h-[210px] overflow-y-auto">
            {models.map((m) => {
              const isSelected = selectedModel?.id === m.id;
              return (
                <div
                  key={m.id}
                  className={`flex items-center justify-between gap-3 px-3 py-2.5 transition-colors ${
                    isSelected ? "bg-[#15243D]" : "hover:bg-[#15243D]/45"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedId(m.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`truncate text-xs font-bold ${
                          isSelected ? "text-cyan-200" : "text-white"
                        }`}
                      >
                        {m.name}
                      </span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400 tabular-nums">
                      <span>{m.language.toUpperCase()}</span>
                      <span aria-hidden="true">·</span>
                      <span>{m.gender === "male" ? "Male" : "Female"}</span>
                      <span aria-hidden="true">·</span>
                      <span>{m.sampleDurationSec.toFixed(1)}s sample</span>
                      <span aria-hidden="true">·</span>
                      <span>{Math.round(m.similarity * 100)}% similarity</span>
                      {m.acousticProfile?.estimatedPitchHz ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{m.acousticProfile.estimatedPitchHz} Hz</span>
                        </>
                      ) : null}
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={deletingId === m.id}
                    onClick={() => void handleDeleteModel(m.id)}
                    title={uiLang === "km" ? "លុបម៉ូដែល" : "Delete model"}
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-40"
                  >
                    {deletingId === m.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Selected Voice Model Details: Similarity Tuning + Reference Sample + Preview */}
        {selectedModel && (
          <div className="space-y-5">
            {/* Reference Audio Comparison & Acoustic Readout */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-white">
                  {uiLang === "km"
                    ? `សំឡេងគំរូដើម៖ ${selectedModel.name}`
                    : `Reference Sample: ${selectedModel.name}`}
                </span>
                {selectedModel.acousticProfile && (
                  <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                    {selectedModel.acousticProfile.estimatedPitchHz} Hz ·{" "}
                    {selectedModel.acousticProfile.meanVolumeDb} dB ·{" "}
                    {selectedModel.acousticProfile.toneDescription}
                  </span>
                )}
              </div>
              <audio
                key={`${selectedModel.id}-${selectedModel.updatedAt}`}
                controls
                src={`/api/voice-clones/${encodeURIComponent(
                  selectedModel.id
                )}/sample?v=${encodeURIComponent(selectedModel.updatedAt)}`}
                className="h-9 w-full rounded-lg"
              />
            </div>

            {/* Similarity & Vocal Tuning Sliders */}
            <div className="space-y-3.5 border-t border-[#1E3252] pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-white">
                  {uiLang === "km"
                    ? "ការកំណត់ភាពដូចសំឡេង និងសំនៀង"
                    : "Similarity & Voice Tuning"}
                </h3>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEditSimilarity(0.85);
                      setEditStability(0.72);
                      setEditPitch(0);
                      setEditStyleExaggeration(0.35);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#243B61] bg-[#15243D] px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:text-white whitespace-nowrap"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>{uiLang === "km" ? "កំណត់ដើម" : "Reset"}</span>
                  </button>
                  <button
                    type="button"
                    disabled={savingSettings || !hasUnsavedTuning}
                    onClick={() => void handleSaveModelSettings()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500/20 border border-cyan-400/50 px-3 py-1.5 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 whitespace-nowrap"
                  >
                    {savingSettings ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : hasUnsavedTuning ? (
                      <Save className="h-3 w-3" />
                    ) : (
                      <Check className="h-3 w-3" />
                    )}
                    <span>
                      {hasUnsavedTuning
                        ? uiLang === "km"
                          ? "រក្សាទុកការកំណត់"
                          : "Save Settings"
                        : uiLang === "km"
                          ? "បានរក្សាទុក"
                          : "Saved"}
                    </span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {/* Similarity Boost */}
                <div>
                  <div className="mb-1 flex items-center justify-between text-xs">
                    <label
                      htmlFor="slider-similarity"
                      className="text-slate-300 font-medium"
                    >
                      {uiLang === "km"
                        ? "ភាពដូចសំឡេង (Similarity)"
                        : "Voice Similarity"}
                    </label>
                    <span className="font-mono tabular-nums text-cyan-300">
                      {Math.round(editSimilarity * 100)}%
                    </span>
                  </div>
                  <input
                    id="slider-similarity"
                    type="range"
                    min={10}
                    max={100}
                    step={1}
                    value={Math.round(editSimilarity * 100)}
                    onChange={(e) =>
                      setEditSimilarity(Number(e.target.value) / 100)
                    }
                    className="w-full accent-cyan-400"
                  />
                  <div className="mt-0.5 flex justify-between text-[10px] text-slate-500">
                    <span>Subtle blend</span>
                    <span>High vocal match</span>
                  </div>
                </div>

                {/* Stability */}
                <div>
                  <div className="mb-1 flex items-center justify-between text-xs">
                    <label
                      htmlFor="slider-stability"
                      className="text-slate-300 font-medium"
                    >
                      {uiLang === "km"
                        ? "លំនឹងសំឡេង (Stability)"
                        : "Stability"}
                    </label>
                    <span className="font-mono tabular-nums text-cyan-300">
                      {Math.round(editStability * 100)}%
                    </span>
                  </div>
                  <input
                    id="slider-stability"
                    type="range"
                    min={10}
                    max={100}
                    step={1}
                    value={Math.round(editStability * 100)}
                    onChange={(e) =>
                      setEditStability(Number(e.target.value) / 100)
                    }
                    className="w-full accent-cyan-400"
                  />
                  <div className="mt-0.5 flex justify-between text-[10px] text-slate-500">
                    <span>More expressive</span>
                    <span>Steady studio tone</span>
                  </div>
                </div>

                {/* Pitch Shift */}
                <div>
                  <div className="mb-1 flex items-center justify-between text-xs">
                    <label
                      htmlFor="slider-pitch"
                      className="text-slate-300 font-medium"
                    >
                      {uiLang === "km"
                        ? "កម្ពស់សំឡេង (Pitch Shift)"
                        : "Pitch Shift"}
                    </label>
                    <span className="font-mono tabular-nums text-cyan-300">
                      {editPitch > 0 ? `+${editPitch.toFixed(1)}` : editPitch.toFixed(1)}{" "}
                      st
                    </span>
                  </div>
                  <input
                    id="slider-pitch"
                    type="range"
                    min={-6}
                    max={6}
                    step={0.5}
                    value={editPitch}
                    onChange={(e) => setEditPitch(Number(e.target.value))}
                    className="w-full accent-cyan-400"
                  />
                  <div className="mt-0.5 flex justify-between text-[10px] text-slate-500">
                    <span>Deeper (-6 st)</span>
                    <span>Brighter (+6 st)</span>
                  </div>
                </div>

                {/* Style Exaggeration */}
                <div>
                  <div className="mb-1 flex items-center justify-between text-xs">
                    <label
                      htmlFor="slider-style"
                      className="text-slate-300 font-medium"
                    >
                      {uiLang === "km"
                        ? "អារម្មណ៍សំឡេង (Style)"
                        : "Style Exaggeration"}
                    </label>
                    <span className="font-mono tabular-nums text-cyan-300">
                      {Math.round(editStyleExaggeration * 100)}%
                    </span>
                  </div>
                  <input
                    id="slider-style"
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={Math.round(editStyleExaggeration * 100)}
                    onChange={(e) =>
                      setEditStyleExaggeration(Number(e.target.value) / 100)
                    }
                    className="w-full accent-cyan-400"
                  />
                  <div className="mt-0.5 flex justify-between text-[10px] text-slate-500">
                    <span>Neutral</span>
                    <span>Dramatic emphasis</span>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 pt-1">
                <div>
                  <label
                    htmlFor="edit-base-voice"
                    className="mb-1 block text-xs text-slate-400"
                  >
                    {uiLang === "km" ? "ម៉ូដែលមូលដ្ឋាន" : "Base Voice Backbone"}
                  </label>
                  <select
                    id="edit-base-voice"
                    value={editBaseVoice}
                    onChange={(e) => setEditBaseVoice(e.target.value)}
                    className="w-full rounded-xl border border-[#243B61] bg-[#15243D] px-2.5 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none"
                  >
                    {combinedBaseVoices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between text-xs text-slate-400">
                    <label htmlFor="preview-speed">
                      {uiLang === "km" ? "ល្បឿននិយាយ" : "Preview Speed"}
                    </label>
                    <span className="font-mono tabular-nums text-cyan-300">
                      {previewSpeed.toFixed(2)}x
                    </span>
                  </div>
                  <input
                    id="preview-speed"
                    type="range"
                    min={0.75}
                    max={1.45}
                    step={0.05}
                    value={previewSpeed}
                    onChange={(e) => setPreviewSpeed(Number(e.target.value))}
                    className="w-full accent-emerald-400"
                  />
                </div>
              </div>
            </div>

            {/* Live Voice Model Preview Synthesizer */}
            <div className="space-y-3 border-t border-[#1E3252] pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-white">
                  {uiLang === "km"
                    ? "សាកល្បងស្តាប់ម៉ូដែលសំឡេង"
                    : "Preview Cloned Voice Model"}
                </h3>
                <div className="flex flex-wrap items-center gap-1.5">
                  {PREVIEW_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() =>
                        setPreviewText(
                          uiLang === "km" ? preset.textKm : preset.textEn
                        )
                      }
                      className="rounded-lg border border-[#243B61] bg-[#15243D] px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:border-cyan-400/50 hover:text-white whitespace-nowrap"
                    >
                      {uiLang === "km" ? preset.labelKm : preset.labelEn}
                    </button>
                  ))}
                </div>
              </div>

              <textarea
                rows={3}
                value={previewText}
                onChange={(e) => setPreviewText(e.target.value)}
                placeholder={
                  uiLang === "km"
                    ? "វាយបញ្ចូលអត្ថបទដើម្បីសាកល្បងស្តាប់សំឡេងដែលបានចម្លង..."
                    : "Type a Khmer or English test line to preview this voice model..."
                }
                className="w-full rounded-xl border border-[#243B61] bg-[#070E1B] p-3 text-xs leading-relaxed text-white focus:border-cyan-400 focus:outline-none"
              />

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={previewing || !previewText.trim()}
                  onClick={() => void handlePreviewVoiceModel()}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 transition-colors hover:bg-emerald-400 disabled:opacity-50 whitespace-nowrap"
                >
                  {previewing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Play className="h-4 w-4" />
                  )}
                  <span>
                    {previewing
                      ? uiLang === "km"
                        ? "កំពុងសំយោគសំឡេងសាកល្បង..."
                        : "Synthesizing Preview..."
                      : uiLang === "km"
                        ? "សាកល្បងសំឡេងម៉ូដែល"
                        : "Preview Voice Model"}
                  </span>
                </button>

                {previewAudioB64 && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        void onExportAudio(
                          previewAudioB64,
                          `clone_${selectedModel.name
                            .toLowerCase()
                            .replace(/[^a-z0-9]+/g, "_")}`,
                          "wav"
                        )
                      }
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-[#243B61] bg-[#15243D] px-3.5 py-2 text-xs font-semibold text-cyan-200 hover:border-cyan-400/50 whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Export WAV</span>
                    </button>
                    <button
                      type="button"
                      disabled={exportingAudioKey === "standalone-mp3"}
                      onClick={() =>
                        void onExportAudio(
                          previewAudioB64,
                          `clone_${selectedModel.name
                            .toLowerCase()
                            .replace(/[^a-z0-9]+/g, "_")}`,
                          "mp3"
                        )
                      }
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50 whitespace-nowrap"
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

              {previewAudioB64 && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span className="inline-flex items-center gap-1.5 text-emerald-300 font-medium">
                      <Volume2 className="h-3.5 w-3.5" />
                      <span>
                        {uiLang === "km"
                          ? "លទ្ធផលសំឡេងសាកល្បង"
                          : "Synthesized Model Output"}
                      </span>
                    </span>
                    {previewDurationSec !== null && (
                      <span className="font-mono tabular-nums">
                        {previewDurationSec.toFixed(2)}s ·{" "}
                        {Math.round(editSimilarity * 100)}% similarity
                      </span>
                    )}
                  </div>
                  <audio
                    key={previewAudioB64.slice(0, 32)}
                    controls
                    src={`data:audio/wav;base64,${previewAudioB64}`}
                    className="h-10 w-full rounded-xl"
                  />
                </div>
              )}
            </div>

            {/* Assign Cloned Voice directly to Active Project Speaker */}
            {activeProject && onAssignClonedVoiceToSpeaker && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#1E3252] pt-4">
                <div className="min-w-0">
                  <span className="block text-xs font-semibold text-white">
                    {uiLang === "km"
                      ? "ប្រើម៉ូដែលនេះក្នុងគម្រោងបច្ចុប្បន្ន"
                      : "Use in Active Dubbing Project"}
                  </span>
                  <span className="block truncate text-[11px] text-slate-400">
                    {activeProject.title}
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <select
                    aria-label="Target speaker"
                    value={targetSpeaker}
                    onChange={(e) => setTargetSpeaker(e.target.value)}
                    className="rounded-xl border border-[#243B61] bg-[#15243D] px-2.5 py-2 text-xs text-white"
                  >
                    {projectSpeakers.map((spk) => (
                      <option key={spk} value={spk}>
                        {spk}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={assigningSpeaker}
                    onClick={() => void handleAssignToActiveProject()}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-cyan-400/50 bg-cyan-500/20 px-3.5 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-45 whitespace-nowrap"
                  >
                    {assigningSpeaker ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <UserCheck className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {uiLang === "km" ? "ភ្ជាប់ទៅតួអង្គ" : "Assign Speaker"}
                    </span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
