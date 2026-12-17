import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clapperboard,
  Film,
  FolderPlus,
  FolderUp,
  HardDrive,
  Link2,
  Loader2,
  Play,
  Plus,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { User } from "firebase/auth";
import { formatBytes, TARGET_LANGUAGES } from "../i18n/strings";
import { ProjectRecord, UiLang } from "../types";

type ImportSourceTab = "device" | "url" | "drive";

export interface UploadFilesOptions {
  targetLanguage?: string;
  autoStart?: boolean;
  onProgress?: (loaded: number, total: number) => void;
}

export interface ImportUrlOptions {
  url: string;
  title?: string;
  targetLanguage?: string;
  autoStart?: boolean;
}

interface VideoImportPanelProps {
  uiLang: UiLang;
  uploading: boolean;
  defaultTargetLanguage: string;
  googleUser?: User | null;
  onUploadFiles: (
    files: FileList | File[],
    options?: UploadFilesOptions
  ) => Promise<ProjectRecord[]>;
  onImportUrl: (options: ImportUrlOptions) => Promise<ProjectRecord | null>;
  onOpenDriveModal?: () => void;
}

const VIDEO_FILE_REGEX = /\.(mp4|mov|webm|mkv|avi|m4v)$/i;

function isVideoFile(file: File): boolean {
  return file.type.startsWith("video/") || VIDEO_FILE_REGEX.test(file.name);
}

export function VideoImportPanel({
  uiLang,
  uploading,
  defaultTargetLanguage,
  googleUser = null,
  onUploadFiles,
  onImportUrl,
  onOpenDriveModal,
}: VideoImportPanelProps) {
  const fileInputId = useId();
  const folderInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const [sourceTab, setSourceTab] = useState<ImportSourceTab>("device");
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [targetLanguage, setTargetLanguage] = useState(
    defaultTargetLanguage || "km"
  );
  const [autoStart, setAutoStart] = useState(false);

  const [uploadProgress, setUploadProgress] = useState<{
    loaded: number;
    total: number;
    percent: number;
  } | null>(null);

  const [videoUrl, setVideoUrl] = useState("");
  const [customTitle, setCustomTitle] = useState("");
  const [importingUrl, setImportingUrl] = useState(false);

  const [localError, setLocalError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    setTargetLanguage(defaultTargetLanguage || "km");
  }, [defaultTargetLanguage]);

  const primaryPreviewFile =
    selectedFiles.length === 1 ? selectedFiles[0] : null;
  const previewUrl = useMemo(() => {
    if (!primaryPreviewFile) return null;
    return URL.createObjectURL(primaryPreviewFile);
  }, [primaryPreviewFile]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const totalSelectedBytes = useMemo(
    () => selectedFiles.reduce((sum, f) => sum + f.size, 0),
    [selectedFiles]
  );

  const isBusy = uploading || importingUrl;

  function addFilesToStaging(incoming: FileList | File[]) {
    setLocalError(null);
    setSuccessMsg(null);
    const arr = Array.from(incoming);
    const valid = arr.filter(isVideoFile);
    const rejectedCount = arr.length - valid.length;

    if (valid.length === 0) {
      setLocalError(
        uiLang === "km"
          ? "សូមជ្រើសរើសឯកសារវីដេអូត្រឹមត្រូវ (MP4, MOV, WebM, MKV, AVI)។"
          : "Please choose valid video files (MP4, MOV, WebM, MKV, AVI)."
      );
      return;
    }

    setSelectedFiles((prev) => {
      const merged = [...prev];
      for (const file of valid) {
        const duplicate = merged.some(
          (f) =>
            f.name === file.name &&
            f.size === file.size &&
            f.lastModified === file.lastModified
        );
        if (!duplicate && merged.length < 10) {
          merged.push(file);
        }
      }
      return merged;
    });

    if (rejectedCount > 0) {
      setLocalError(
        uiLang === "km"
          ? `បានរំលងឯកសារមិនមែនវីដេអូចំនួន ${rejectedCount}។`
          : `Skipped ${rejectedCount} non-video file(s).`
      );
    }
  }

  function removeStagedFile(index: number) {
    setSelectedFiles((prev) => prev.filter((_, i) => i !== index));
    setLocalError(null);
  }

  async function handleStartDeviceImport() {
    if (selectedFiles.length === 0 || isBusy) return;
    setLocalError(null);
    setSuccessMsg(null);
    setUploadProgress({ loaded: 0, total: totalSelectedBytes, percent: 0 });

    try {
      const created = await onUploadFiles(selectedFiles, {
        targetLanguage,
        autoStart,
        onProgress: (loaded, total) => {
          const safeTotal = total > 0 ? total : totalSelectedBytes || 1;
          const percent = Math.min(100, Math.round((loaded / safeTotal) * 100));
          setUploadProgress({ loaded, total: safeTotal, percent });
        },
      });
      if (created.length > 0) {
        setSelectedFiles([]);
        setSuccessMsg(
          uiLang === "km"
            ? `បាននាំចូលវីដេអូចំនួន ${created.length} រួចរាល់!`
            : `Imported ${created.length} video project(s) successfully.`
        );
      }
    } catch (err) {
      setLocalError(
        err instanceof Error
          ? err.message
          : uiLang === "km"
            ? "ការនាំចូលវីដេអូបានបរាជ័យ។"
            : "Failed to import video."
      );
    } finally {
      setUploadProgress(null);
    }
  }

  async function handleSubmitUrlImport(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = videoUrl.trim();
    if (!trimmed || isBusy) return;
    setLocalError(null);
    setSuccessMsg(null);
    setImportingUrl(true);

    try {
      const created = await onImportUrl({
        url: trimmed,
        title: customTitle.trim() || undefined,
        targetLanguage,
        autoStart,
      });
      if (created) {
        setVideoUrl("");
        setCustomTitle("");
        setSuccessMsg(
          uiLang === "km"
            ? `បាននាំចូល "${created.title}" ពី URL រួចរាល់!`
            : `Imported "${created.title}" from URL.`
        );
      }
    } catch (err) {
      setLocalError(
        err instanceof Error
          ? err.message
          : uiLang === "km"
            ? "មិនអាចនាំចូលវីដេអូពីតំណភ្ជាប់នេះបានទេ។"
            : "Failed to import video from URL."
      );
    } finally {
      setImportingUrl(false);
    }
  }

  return (
    <section
      id="home-import-video-panel"
      className="rounded-2xl border border-[#1E3252] bg-[#0D182C] p-5 sm:p-6 space-y-5"
    >
      {/* Hidden accessible file & folder inputs */}
      <input
        id={fileInputId}
        ref={fileInputRef}
        type="file"
        multiple
        accept="video/*,.mp4,.mov,.webm,.mkv,.avi,.m4v"
        onChange={(e) => {
          if (e.target.files?.length) {
            addFilesToStaging(e.target.files);
          }
          e.target.value = "";
        }}
        className="sr-only"
      />
      <input
        id={folderInputId}
        ref={folderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        accept="video/*,.mp4,.mov,.webm,.mkv,.avi,.m4v"
        onChange={(e) => {
          if (e.target.files?.length) {
            addFilesToStaging(e.target.files);
          }
          e.target.value = "";
        }}
        className="sr-only"
      />

      {/* Panel Header + Source Switcher */}
      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-cyan-400">
            <Clapperboard className="h-4 w-4" />
            <span>PRO DUBBER</span>
          </div>
          <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
            {uiLang === "km" ? "នាំចូលវីដេអូ" : "Import Video"}
          </h1>
          <p className="max-w-2xl text-xs sm:text-sm text-slate-300">
            {uiLang === "km"
              ? "ជ្រើសរើសវីដេអូពីឧបករណ៍ តំណភ្ជាប់ URL ឬ Google Drive ដើម្បីចាប់ផ្តើមបកប្រែ បញ្ចូលសំឡេងខ្មែរ និងសម្រាយរឿង។"
              : "Import video files from your device, paste a direct video URL, or pick from Google Drive to start dubbing and recapping."}
          </p>
        </div>

        {/* Source Mode Tabs */}
        <div
          role="tablist"
          aria-label={uiLang === "km" ? "ប្រភពនាំចូលវីដេអូ" : "Video import source"}
          className="grid grid-cols-3 gap-1.5 rounded-xl border border-[#1E3252] bg-[#070E1B] p-1 shrink-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={sourceTab === "device"}
            onClick={() => {
              setSourceTab("device");
              setLocalError(null);
            }}
            className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              sourceTab === "device"
                ? "bg-emerald-500 text-slate-950"
                : "text-slate-300 hover:bg-[#15243D] hover:text-white"
            }`}
          >
            <Upload className="h-3.5 w-3.5" />
            <span>{uiLang === "km" ? "ឯកសារ" : "Device"}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={sourceTab === "url"}
            onClick={() => {
              setSourceTab("url");
              setLocalError(null);
            }}
            className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              sourceTab === "url"
                ? "bg-emerald-500 text-slate-950"
                : "text-slate-300 hover:bg-[#15243D] hover:text-white"
            }`}
          >
            <Link2 className="h-3.5 w-3.5" />
            <span>{uiLang === "km" ? "តំណ URL" : "Video URL"}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={sourceTab === "drive"}
            onClick={() => {
              setSourceTab("drive");
              setLocalError(null);
            }}
            className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              sourceTab === "drive"
                ? "bg-cyan-500 text-slate-950"
                : "text-slate-300 hover:bg-[#15243D] hover:text-white"
            }`}
          >
            <HardDrive className="h-3.5 w-3.5" />
            <span>Drive</span>
          </button>
        </div>
      </div>

      {/* Inline Feedback Banners */}
      {localError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-200"
        >
          <span className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{localError}</span>
          </span>
          <button
            type="button"
            onClick={() => setLocalError(null)}
            aria-label="Dismiss error"
            className="text-rose-300 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {successMsg && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2.5 text-xs text-emerald-200">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>{successMsg}</span>
          </span>
          <button
            type="button"
            onClick={() => setSuccessMsg(null)}
            aria-label="Dismiss notice"
            className="text-emerald-300 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* MODE 1: DEVICE FILE UPLOAD */}
      {sourceTab === "device" && (
        <div className="space-y-4">
          {selectedFiles.length === 0 ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                if (!isBusy) setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                if (!isBusy && e.dataTransfer.files?.length) {
                  addFilesToStaging(e.dataTransfer.files);
                }
              }}
              className={`rounded-2xl border-2 border-dashed p-5 sm:p-6 transition-colors ${
                dragOver
                  ? "border-emerald-400 bg-emerald-500/10"
                  : "border-[#243B61] bg-[#0A1324] hover:border-cyan-400/50"
              }`}
            >
              <div className="flex flex-col items-center gap-4 text-center sm:flex-row sm:text-left sm:justify-between">
                <label
                  htmlFor={fileInputId}
                  className="flex flex-1 cursor-pointer flex-col items-center gap-3 sm:flex-row"
                >
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-emerald-400/30 bg-emerald-500/15 text-emerald-400">
                    <Upload className="h-6 w-6" />
                  </span>
                  <div className="space-y-1">
                    <p className="text-sm font-bold text-white">
                      {uiLang === "km"
                        ? "ចុចដើម្បីជ្រើសរើសវីដេអូ ឬទម្លាក់ឯកសារនៅទីនេះ"
                        : "Tap to select videos or drag & drop files here"}
                    </p>
                    <p className="text-xs text-slate-400">
                      {uiLang === "km"
                        ? "គាំទ្រ MP4, MOV, WebM, MKV, AVI · អតិបរមា 500 MB / វីដេអូ (រហូតដល់ 10 វីដេអូ)"
                        : "Supports MP4, MOV, WebM, MKV, AVI · Up to 500 MB per file (max 10 videos)"}
                    </p>
                  </div>
                </label>

                <div className="flex flex-wrap items-center justify-center gap-2.5 shrink-0">
                  <label
                    htmlFor={fileInputId}
                    className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-bold text-slate-950 transition-colors hover:bg-emerald-400 whitespace-nowrap"
                  >
                    <FolderPlus className="h-4 w-4" />
                    <span>
                      {uiLang === "km" ? "ជ្រើសរើសវីដេអូ" : "Browse Videos"}
                    </span>
                  </label>

                  <label
                    htmlFor={folderInputId}
                    className="hidden sm:inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border border-[#243B61] bg-[#15243D] px-4 py-2.5 text-xs font-semibold text-slate-200 transition-colors hover:border-cyan-400/50 hover:text-white whitespace-nowrap"
                  >
                    <FolderUp className="h-4 w-4 text-cyan-400" />
                    <span>{uiLang === "km" ? "ជ្រើសថត" : "Folder"}</span>
                  </label>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-[#243B61] bg-[#0A1324] p-4 space-y-4">
              {/* Staged File Preview & List */}
              <div className="flex flex-col gap-4 sm:flex-row">
                {previewUrl && (
                  <div className="w-full sm:w-44 shrink-0 overflow-hidden rounded-xl border border-[#1E3252] bg-black">
                    <video
                      src={previewUrl}
                      muted
                      playsInline
                      preload="metadata"
                      controls
                      className="h-32 sm:h-28 w-full object-contain"
                    />
                  </div>
                )}

                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-bold text-white">
                      {uiLang === "km"
                        ? `វីដេអូដែលបានជ្រើស (${selectedFiles.length})`
                        : `Selected Videos (${selectedFiles.length})`}
                      <span className="ml-2 font-mono-num font-normal text-slate-400">
                        {formatBytes(totalSelectedBytes)}
                      </span>
                    </p>
                    <div className="flex items-center gap-2">
                      <label
                        htmlFor={fileInputId}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#243B61] bg-[#15243D] px-2.5 py-1 text-[11px] font-semibold text-cyan-300 hover:border-cyan-400/50"
                      >
                        <Plus className="h-3 w-3" />
                        <span>{uiLang === "km" ? "បន្ថែម" : "Add more"}</span>
                      </label>
                      {!isBusy && (
                        <button
                          type="button"
                          onClick={() => setSelectedFiles([])}
                          className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-semibold text-rose-300 hover:bg-rose-500/20"
                        >
                          {uiLang === "km" ? "សម្អាត" : "Clear"}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="max-h-36 space-y-1.5 overflow-y-auto pr-1">
                    {selectedFiles.map((file, idx) => (
                      <div
                        key={`${file.name}-${file.size}-${file.lastModified}`}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[#1E3252] bg-[#15243D]/80 px-3 py-2"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <Film className="h-4 w-4 shrink-0 text-cyan-400" />
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold text-white">
                              {file.name}
                            </p>
                            <p className="font-mono-num text-[11px] text-slate-400">
                              {formatBytes(file.size)}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => removeStagedFile(idx)}
                          aria-label={`Remove ${file.name}`}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-[#0D182C] hover:text-rose-300 disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Upload Progress Bar */}
              {uploadProgress && (
                <div className="space-y-1.5 rounded-xl border border-cyan-500/30 bg-[#15243D] p-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-2 font-semibold text-cyan-200">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
                      <span>
                        {uploadProgress.percent >= 100
                          ? uiLang === "km"
                            ? "កំពុងវិភាគវីដេអូ និងបង្កើតរូបភាពគំរូតាម FFprobe..."
                            : "Inspecting video & generating thumbnail via FFprobe..."
                          : uiLang === "km"
                            ? "កំពុងផ្ទុកវីដេអូឡើង..."
                            : "Uploading video..."}
                      </span>
                    </span>
                    <span className="font-mono-num font-bold text-cyan-300">
                      {uploadProgress.percent}%
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-[#070E1B]">
                    <div
                      className="h-full bg-emerald-400 transition-all duration-150"
                      style={{ width: `${uploadProgress.percent}%` }}
                    />
                  </div>
                  <p className="font-mono-num text-[11px] text-slate-400">
                    {formatBytes(uploadProgress.loaded)} /{" "}
                    {formatBytes(uploadProgress.total)}
                  </p>
                </div>
              )}

              {/* Import Settings & Submit Row */}
              <div className="flex flex-col gap-3 border-t border-[#1E3252] pt-3.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-2 text-xs text-slate-300">
                    <span className="text-slate-400 whitespace-nowrap">
                      {uiLang === "km" ? "ភាសាគោលដៅ៖" : "Target:"}
                    </span>
                    <select
                      value={targetLanguage}
                      disabled={isBusy}
                      onChange={(e) => setTargetLanguage(e.target.value)}
                      className="rounded-lg border border-[#243B61] bg-[#15243D] px-2.5 py-1.5 text-xs font-semibold text-white focus:border-cyan-400 focus:outline-none"
                    >
                      {TARGET_LANGUAGES.map((lang) => (
                        <option key={lang.code} value={lang.code}>
                          {lang.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300 select-none">
                    <input
                      type="checkbox"
                      checked={autoStart}
                      disabled={isBusy}
                      onChange={(e) => setAutoStart(e.target.checked)}
                      className="h-4 w-4 rounded border-[#243B61] bg-[#15243D] accent-emerald-500"
                    />
                    <span>
                      {uiLang === "km"
                        ? "ចាប់ផ្តើមបកប្រែភ្លាមៗ"
                        : "Auto-start dubbing"}
                    </span>
                  </label>
                </div>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleStartDeviceImport()}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-bold text-slate-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                >
                  {isBusy ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Play className="h-4 w-4" />
                  )}
                  <span>
                    {isBusy
                      ? uiLang === "km"
                        ? "កំពុងនាំចូល..."
                        : "Importing..."
                      : uiLang === "km"
                        ? `នាំចូលវីដេអូ (${selectedFiles.length})`
                        : `Import Video (${selectedFiles.length})`}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* MODE 2: DIRECT VIDEO URL IMPORT */}
      {sourceTab === "url" && (
        <form
          onSubmit={(e) => void handleSubmitUrlImport(e)}
          className="rounded-2xl border border-[#243B61] bg-[#0A1324] p-4 sm:p-5 space-y-4"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <div className="sm:col-span-8 space-y-1.5">
              <label className="block text-xs font-semibold text-slate-300">
                {uiLang === "km"
                  ? "តំណភ្ជាប់ឯកសារវីដេអូផ្ទាល់ (MP4, MOV, WebM, MKV)"
                  : "Direct Video File URL (MP4, MOV, WebM, MKV)"}
              </label>
              <div className="relative">
                <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="url"
                  required
                  value={videoUrl}
                  disabled={isBusy}
                  onChange={(e) => setVideoUrl(e.target.value)}
                  placeholder="https://example.com/sample-video.mp4"
                  className="w-full min-h-[42px] rounded-xl border border-[#243B61] bg-[#15243D] py-2 pl-9 pr-3 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
                />
              </div>
            </div>

            <div className="sm:col-span-4 space-y-1.5">
              <label className="block text-xs font-semibold text-slate-300">
                {uiLang === "km"
                  ? "ឈ្មោះគម្រោង (ស្រេចចិត្ត)"
                  : "Project Title (Optional)"}
              </label>
              <input
                type="text"
                value={customTitle}
                disabled={isBusy}
                onChange={(e) => setCustomTitle(e.target.value)}
                placeholder={
                  uiLang === "km" ? "ឧ. ភាគទី ១..." : "e.g. Episode 01"
                }
                className="w-full min-h-[42px] rounded-xl border border-[#243B61] bg-[#15243D] px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-col gap-3 border-t border-[#1E3252] pt-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-xs text-slate-300">
                <span className="text-slate-400 whitespace-nowrap">
                  {uiLang === "km" ? "ភាសាគោលដៅ៖" : "Target:"}
                </span>
                <select
                  value={targetLanguage}
                  disabled={isBusy}
                  onChange={(e) => setTargetLanguage(e.target.value)}
                  className="rounded-lg border border-[#243B61] bg-[#15243D] px-2.5 py-1.5 text-xs font-semibold text-white focus:border-cyan-400 focus:outline-none"
                >
                  {TARGET_LANGUAGES.map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300 select-none">
                <input
                  type="checkbox"
                  checked={autoStart}
                  disabled={isBusy}
                  onChange={(e) => setAutoStart(e.target.checked)}
                  className="h-4 w-4 rounded border-[#243B61] bg-[#15243D] accent-emerald-500"
                />
                <span>
                  {uiLang === "km"
                    ? "ចាប់ផ្តើមបកប្រែភ្លាមៗ"
                    : "Auto-start dubbing"}
                </span>
              </label>
            </div>

            <button
              type="submit"
              disabled={isBusy || !videoUrl.trim()}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-bold text-slate-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
            >
              {importingUrl ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FolderPlus className="h-4 w-4" />
              )}
              <span>
                {importingUrl
                  ? uiLang === "km"
                    ? "កំពុងទាញយក និងវិភាគ..."
                    : "Downloading & inspecting..."
                  : uiLang === "km"
                    ? "នាំចូលពី URL"
                    : "Import from URL"}
              </span>
            </button>
          </div>
        </form>
      )}

      {/* MODE 3: GOOGLE DRIVE / PICKER */}
      {sourceTab === "drive" && (
        <div className="rounded-2xl border border-[#243B61] bg-[#0A1324] p-5 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-cyan-400/30 bg-cyan-500/15 text-cyan-400">
              <HardDrive className="h-5 w-5" />
            </span>
            <div className="space-y-1">
              <p className="text-sm font-bold text-white">
                {uiLang === "km"
                  ? "នាំចូលវីដេអូពី Google Drive & Picker"
                  : "Import Video from Google Drive & Picker"}
              </p>
              <p className="text-xs text-slate-400">
                {googleUser?.email
                  ? uiLang === "km"
                    ? `បានភ្ជាប់ជាមួយ ${googleUser.displayName || googleUser.email}`
                    : `Connected as ${googleUser.displayName || googleUser.email}`
                  : uiLang === "km"
                    ? "បើកផ្ទាំង Google Drive ដើម្បីជ្រើសរើសវីដេអូផ្ទាល់ពីគណនី Google របស់អ្នក។"
                    : "Open the Google Drive browser or Google Picker to import videos directly from your Drive."}
              </p>
            </div>
          </div>

          {onOpenDriveModal && (
            <button
              type="button"
              onClick={onOpenDriveModal}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-cyan-400/40 bg-cyan-500/20 px-5 py-2.5 text-sm font-bold text-cyan-200 transition-colors hover:bg-cyan-500/30 hover:text-white whitespace-nowrap shrink-0"
            >
              <HardDrive className="h-4 w-4 text-cyan-300" />
              <span>
                {uiLang === "km"
                  ? "បើក Google Drive / Picker"
                  : "Open Google Drive / Picker"}
              </span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}
