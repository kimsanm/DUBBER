import { EngineSettings, RenderingProfile, UiLang } from "../types";

export const RENDERING_PROFILES: Array<{
  id: RenderingProfile;
  label: string;
  badge: string;
  summary: string;
  preset: Partial<EngineSettings>;
}> = [
  {
    id: "balanced_cpu",
    label: "Balanced (CPU)",
    badge: "x264 · Standard",
    summary:
      "Balanced Gemini accuracy and reliable CPU libx264 rendering speed.",
    preset: {
      renderingProfile: "balanced_cpu",
      translatorProvider: "gemini-hq",
      geminiModel: "gemini-4-hydrogen",
      qualityMode: "standard",
      whisperMode: "accurate",
      separateMode: "cpu",
      gpuHardwareAcceleration: false,
    },
  },
  {
    id: "speed_gpu",
    label: "Speed (GPU)",
    badge: "NVENC / Fast",
    summary:
      "Fast AI models, fast Whisper pass, and GPU-accelerated video encoding.",
    preset: {
      renderingProfile: "speed_gpu",
      translatorProvider: "gemini-fast",
      geminiModel: "gemini-3.5-flash-lite",
      qualityMode: "lite",
      whisperMode: "fast",
      separateMode: "gpu",
      gpuHardwareAcceleration: true,
    },
  },
  {
    id: "high_quality_cpu",
    label: "High Quality (CPU)",
    badge: "CRF 18 · High",
    summary:
      "Maximum AI fidelity, accurate diarization, and high-bitrate CPU encoding.",
    preset: {
      renderingProfile: "high_quality_cpu",
      translatorProvider: "gemini-hq",
      geminiModel: "gemini-4-hydrogen",
      qualityMode: "high",
      whisperMode: "accurate",
      separateMode: "cpu",
      gpuHardwareAcceleration: false,
    },
  },
];

export const DEFAULT_ENGINE_SETTINGS: EngineSettings = {
  renderingProfile: "balanced_cpu",
  translatorProvider: "gemini-hq",
  autoSwitchModel: true,
  geminiModel: "gemini-4-hydrogen",
  qualityMode: "standard",
  whisperMode: "accurate",
  whisperDiagnostics: "basic",
  translationMode: "natural",
  targetLanguage: "km",
  ttsProvider: "free",
  ttsVoiceGender: "auto",
  speakerDiarization: true,
  speakingSpeed: 1.0,
  timingSync: "auto",
  fixRushedLines: true,
  recapFlowMode: "recap_only",
  audioOffsetMs: 0,
  stemSeparator: "all",
  mergeSegments: false,
  separateMode: "cpu",
  gpuHardwareAcceleration: false,
  autoFirestoreSyncOnRender: true,
};

export const FREE_VOICE_CATALOG = [
  {
    id: "km-KH-SreymomNeural",
    name: "Sreymom Neural · នារីខ្មែរ (Free)",
    gender: "female",
    provider: "AI Voice (Free · Neural TTS)",
    noteKm: "សំឡេងនារីខ្មែរធម្មជាតិ ឥតគិតថ្លៃ ១០០% (មិនបាច់ប្រើ API Key)",
    noteEn: "Free Khmer Female Neural voice (no API key needed)",
  },
  {
    id: "km-KH-PisethNeural",
    name: "Piseth Neural · បុរសខ្មែរ (Free)",
    gender: "male",
    provider: "AI Voice (Free · Neural TTS)",
    noteKm: "សំឡេងបុរសខ្មែរច្បាស់ល្អ ឥតគិតថ្លៃ ១០០% (មិនបាច់ប្រើ API Key)",
    noteEn: "Free Khmer Male Neural voice (no API key needed)",
  },
  {
    id: "en-US-JennyNeural",
    name: "Jenny Neural · English Female (Free)",
    gender: "female",
    provider: "AI Voice (Free · Neural TTS)",
    noteKm: "សំឡេងនារីភាសាអង់គ្លេសឥតគិតថ្លៃ",
    noteEn: "Free natural US English female voice",
  },
  {
    id: "en-US-GuyNeural",
    name: "Guy Neural · English Male (Free)",
    gender: "male",
    provider: "AI Voice (Free · Neural TTS)",
    noteKm: "សំឡេងបុរសភាសាអង់គ្លេសឥតគិតថ្លៃ",
    noteEn: "Free natural US English male voice",
  },
  {
    id: "gtts-free",
    name: "Multi-Language Standard TTS (Free)",
    gender: "female",
    provider: "AI Voice (Free · Fallback)",
    noteKm: "សំឡេងឥតគិតថ្លៃគាំទ្រខ្មែរ អង់គ្លេស ថៃ វៀតណាម ចិន ជប៉ុន កូរ៉េ",
    noteEn: "Free multi-language TTS engine (no API key needed)",
  },
];

export const VOICE_CATALOG = [
  {
    id: "Kore",
    name: "Kore (Khmer Female A)",
    gender: "female",
    provider: "Gemini 3.8 Flash Lite TTS",
    noteKm: "សំឡេងនារី ច្បាស់ ទន់ភ្លន់ សមសម្រាប់និទានរឿង",
    noteEn: "Clear, warm female narrator voice",
  },
  {
    id: "Zephyr",
    name: "Zephyr (Khmer Female B)",
    gender: "female",
    provider: "Gemini 3.8 Flash Lite TTS",
    noteKm: "សំឡេងនារី ស្រទន់ ធម្មជាតិ",
    noteEn: "Gentle natural female dialogue voice",
  },
  {
    id: "Puck",
    name: "Puck (Khmer Male A)",
    gender: "male",
    provider: "Gemini 3.8 Flash Lite TTS",
    noteKm: "សំឡេងបុរស រស់រវើក ទាក់ទាញ",
    noteEn: "Energetic, expressive male voice",
  },
  {
    id: "Charon",
    name: "Charon (Khmer Male B)",
    gender: "male",
    provider: "Gemini 3.8 Flash Lite TTS",
    noteKm: "សំឡេងបុរស ធ្ងន់ធ្ងរ បែបភាពយន្ត",
    noteEn: "Deep cinematic male narrator voice",
  },
  {
    id: "Fenrir",
    name: "Fenrir (Khmer Male C)",
    gender: "male",
    provider: "Gemini 3.8 Flash Lite TTS",
    noteKm: "សំឡេងបុរស ម៉ឺងម៉ាត់ មានអំណាច",
    noteEn: "Strong dramatic male voice",
  },
];

export const TARGET_LANGUAGES = [
  { code: "km", label: "ខ្មែរ · Khmer (Cambodia)" },
  { code: "en", label: "អង់គ្លេស · English" },
  { code: "th", label: "ថៃ · Thai" },
  { code: "vi", label: "វៀតណាម · Vietnamese" },
  { code: "zh", label: "ចិន · Chinese" },
  { code: "ja", label: "ជប៉ុន · Japanese" },
  { code: "ko", label: "កូរ៉េ · Korean" },
];

export const UI_COPY: Record<
  UiLang,
  {
    nav: Record<"home" | "projects" | "studio" | "history" | "settings", string>;
    studioTabs: Record<
      "translate" | "recap" | "voice" | "clone" | "subtitles" | "render",
      string
    >;
    welcomeTitle: string;
    welcomeSub: string;
    startNew: string;
    videoTranslation: string;
    storyRecap: string;
    voiceGenerator: string;
    subtitleGenerator: string;
    recentProjects: string;
    processingQueue: string;
    storageInfo: string;
  }
> = {
  km: {
    nav: {
      home: "ទំព័រដើម",
      projects: "គម្រោង",
      studio: "AI ស្ទូឌីយោ",
      history: "ប្រវត្តិ",
      settings: "ការកំណត់",
    },
    studioTabs: {
      translate: "បកប្រែវីដេអូ",
      recap: "សម្រាយរឿង",
      voice: "សំឡេង AI ខ្មែរ",
      clone: "ចម្លងសំឡេង AI",
      subtitles: "អក្សររត់",
      render: "នាំចេញ MP4",
    },
    welcomeTitle: "សូមស្វាគមន៍មកកាន់ PRO DUBBER",
    welcomeSub: "ស្ទូឌីយោបកប្រែវីដេអូ បញ្ចូលសំឡេងខ្មែរ និងសម្រាយរឿងដោយ AI + FFmpeg",
    startNew: "នាំចូលវីដេអូថ្មី",
    videoTranslation: "បកប្រែវីដេអូ AI",
    storyRecap: "សម្រាយរឿង AI",
    voiceGenerator: "បង្កើតសំឡេងខ្មែរ",
    subtitleGenerator: "ស្ទូឌីយោអក្សររត់",
    recentProjects: "គម្រោងថ្មីៗ",
    processingQueue: "ជួរដំណើរការវីដេអូ",
    storageInfo: "ទំហំផ្ទុក KIKSMA_OUTPUT",
  },
  en: {
    nav: {
      home: "Home",
      projects: "Projects",
      studio: "AI Studio",
      history: "History",
      settings: "Settings",
    },
    studioTabs: {
      translate: "Video Dubbing",
      recap: "Story Recap",
      voice: "Khmer Voice",
      clone: "Voice Cloning",
      subtitles: "Subtitles",
      render: "Render MP4",
    },
    welcomeTitle: "PRO DUBBER",
    welcomeSub: "Real FFmpeg + Gemini Video Translator, Khmer Dubbing & Story Recap",
    startNew: "Import Video",
    videoTranslation: "Video Translation",
    storyRecap: "Story Recap",
    voiceGenerator: "Khmer Voice Studio",
    subtitleGenerator: "Subtitle Studio",
    recentProjects: "Recent Projects",
    processingQueue: "Processing Queue",
    storageInfo: "KIKSMA_OUTPUT Storage",
  },
};

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 MB";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}
