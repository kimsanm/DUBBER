export type NavTab = "home" | "projects" | "studio" | "history" | "settings";

export type StudioSubTab =
  | "translate"
  | "recap"
  | "voice"
  | "clone"
  | "subtitles"
  | "render";

export type UiLang = "km" | "en";

export type ProcessingStatus =
  | "Waiting"
  | "Extracting Audio"
  | "Transcribing"
  | "Translating"
  | "Generating Voice"
  | "Synchronizing"
  | "Rendering"
  | "Completed"
  | "Failed"
  | "Cancelled";

export interface SubtitleSegment {
  id: string;
  startSec: number;
  endSec: number;
  speaker: string;
  originalText: string;
  translatedText: string;
  uncertainSpeaker?: boolean;
}

export type RenderingProfile = "balanced_cpu" | "speed_gpu" | "high_quality_cpu";

export interface EngineSettings {
  renderingProfile: RenderingProfile;
  translatorProvider: "gemini-hq" | "gemini-fast" | "custom";
  autoSwitchModel: boolean;
  geminiModel: string;
  qualityMode: "lite" | "standard" | "high";
  whisperMode: "fast" | "accurate" | "rescue";
  whisperDiagnostics: "off" | "basic" | "detailed";
  translationMode: "direct" | "natural" | "condense" | "context" | "recap";
  targetLanguage: string;
  ttsProvider?: "gemini" | "free";
  ttsVoiceGender: "male" | "female" | "auto" | "custom";
  speakerDiarization: boolean;
  speakingSpeed: number;
  timingSync: "auto" | "match_subtitle" | "manual";
  fixRushedLines: boolean;
  recapFlowMode: "recap_only" | "full_dialogue" | "mixed";
  audioOffsetMs: number;
  stemSeparator: "all" | "vocals" | "music" | "drums" | "bass";
  mergeSegments: boolean;
  separateMode: "cpu" | "gpu" | "cloud";
  gpuHardwareAcceleration: boolean;
  autoFirestoreSyncOnRender?: boolean;
}

export interface SubtitleStyle {
  fontName: string;
  fontSize: number;
  fontColor: string;
  outlineColor?: string;
  outlineSize: number;
  shadowSize: number;
  backgroundColor?: string;
  backgroundOpacity?: number;
  bold?: boolean;
  position: "bottom" | "middle" | "top";
  alignment: "center" | "left" | "right";
}

export interface RenderOptions {
  resolution: "original" | "480p" | "720p" | "1080p";
  aspectRatio: "original" | "16:9" | "9:16" | "1:1";
  audioMode: "replace" | "mix" | "keep_original";
  voiceVolume: number;
  musicVolume: number;
  burnSubtitles: boolean;
  codec: "h264" | "h265";
}

export interface StoryRecapData {
  title: string;
  genre: string;
  style: string;
  length: string;
  characters: Array<{ name: string; role: string; description: string }>;
  paragraphs: Array<{ id: string; heading: string; text: string }>;
  moralOrTakeaway: string;
  fullScript: string;
}

export interface ProjectRecord {
  id: string;
  folderName: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  sourceLanguage: string;
  targetLanguage: string;
  status: ProcessingStatus;
  progress: number;
  errorMessage?: string;
  videoMeta?: {
    originalFilename: string;
    fileSizeBytes: number;
    durationSec: number;
    width: number;
    height: number;
    resolutionLabel: string;
    hasAudio: boolean;
  };
  files: {
    originalVideo?: string;
    thumbnail?: string;
    extractedAudio?: string;
    khmerVoice?: string;
    khmerVoiceMp3?: string;
    subtitlesSrt?: string;
    dubbedVideo?: string;
    recapVideo?: string;
    recapScript?: string;
  };
  speakerVoices: Record<string, string>;
  segments: SubtitleSegment[];
  recap?: StoryRecapData;
  subtitleStyle: SubtitleStyle;
  renderOptions: RenderOptions;
}

export type KeyRotationMode = "round_robin" | "failover";

export interface ApiKeySlotPublic {
  slot: number;
  configured: boolean;
  maskedKey: string;
  label: string;
  enabled: boolean;
  status: "empty" | "ready" | "active" | "cooldown" | "invalid";
  cooldownUntil?: number;
  successCount: number;
  failureCount: number;
  lastUsedAt?: string;
  lastError?: string;
}

export interface KeyPoolState {
  rotationMode: KeyRotationMode;
  activeSlot: number | null;
  envFallbackConfigured: boolean;
  configuredCount: number;
  healthyCount: number;
  slots: ApiKeySlotPublic[];
}

export interface ProviderStatus {
  geminiConfigured: boolean;
  geminiKeysCount?: number;
  healthyKeysCount?: number;
  ffmpeg: boolean;
  ffprobe: boolean;
  storage: {
    projectCount: number;
    totalBytes: number;
    outputRoot: string;
  };
  ttsProviders: Array<{
    id: string;
    name: string;
    khmerSupported: boolean;
    voices: string[];
    status: string;
  }>;
}

export interface NotificationPreferences {
  browserPush: boolean;
  soundChime: boolean;
  tabTitleAlert: boolean;
}

export interface JobToast {
  id: string;
  projectId: string;
  title: string;
  status: "Completed" | "Failed";
  message: string;
  downloadFile?: string;
  createdAt: string;
}

export interface VoiceAcousticProfile {
  estimatedPitchHz: number;
  meanVolumeDb: number;
  toneDescription: string;
}

export interface ClonedVoiceModel {
  id: string;
  name: string;
  language: string;
  gender: "female" | "male";
  baseVoice: string;
  sampleFilename: string;
  sampleDurationSec: number;
  similarity: number;
  stability: number;
  pitchShiftSemitones: number;
  styleExaggeration: number;
  consentConfirmed: boolean;
  consentTimestamp: string;
  acousticProfile?: VoiceAcousticProfile;
  createdAt: string;
  updatedAt: string;
}

export interface WaveformTrackData {
  track: "original" | "dubbed";
  filename: string;
  audioUrl: string;
  durationSec: number;
  sampleRate: number;
  bins: number;
  peaks: number[];
  rmsDb: number[];
  meanDb: number;
  peakDb: number;
}

export interface ProjectWaveformResponse {
  projectId: string;
  durationSec: number;
  original: WaveformTrackData | null;
  dubbed: WaveformTrackData | null;
}



