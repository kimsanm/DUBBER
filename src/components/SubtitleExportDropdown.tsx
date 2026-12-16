import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Download,
  FileCode2,
  FileText,
  Loader2,
  Subtitles,
} from "lucide-react";
import type { SubtitleSegment, UiLang } from "../types.ts";
import {
  hasNonLatinCharacters,
  SUBTITLE_ENCODING_OPTIONS,
  type SubtitleEncoding,
  type SubtitleExportFormat,
  type SubtitleExportOptions,
  type SubtitleLineEnding,
  type SubtitleTrackMode,
} from "../utils/subtitleEncoding.ts";

interface SubtitleExportDropdownProps {
  segments: SubtitleSegment[];
  uiLang: UiLang;
  disabled?: boolean;
  showAssOption?: boolean;
  onExport: (options: SubtitleExportOptions) => Promise<void>;
}

const STORAGE_KEY_ENCODING = "kiksma_sub_export_encoding";
const STORAGE_KEY_EOL = "kiksma_sub_export_eol";

function loadSavedEncoding(): SubtitleEncoding {
  try {
    const val = localStorage.getItem(STORAGE_KEY_ENCODING) as SubtitleEncoding | null;
    if (val && SUBTITLE_ENCODING_OPTIONS.some((o) => o.value === val)) {
      return val;
    }
  } catch {
    // Ignore storage read error
  }
  return "utf-8-bom";
}

function loadSavedLineEnding(): SubtitleLineEnding {
  try {
    const val = localStorage.getItem(STORAGE_KEY_EOL);
    if (val === "lf" || val === "crlf") return val;
  } catch {
    // Ignore storage read error
  }
  return "crlf";
}

export const SubtitleExportDropdown: React.FC<SubtitleExportDropdownProps> = ({
  segments,
  uiLang,
  disabled = false,
  showAssOption = false,
  onExport,
}) => {
  const [open, setOpen] = useState(false);
  const [track, setTrack] = useState<SubtitleTrackMode>("translated");
  const [encoding, setEncoding] = useState<SubtitleEncoding>(loadSavedEncoding);
  const [lineEnding, setLineEnding] = useState<SubtitleLineEnding>(loadSavedLineEnding);
  const [includeTimestamps, setIncludeTimestamps] = useState(false);
  const [includeSpeakers, setIncludeSpeakers] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<SubtitleExportFormat | null>(
    null
  );
  const [justExportedFormat, setJustExportedFormat] =
    useState<SubtitleExportFormat | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const selectedEncodingMeta = useMemo(
    () =>
      SUBTITLE_ENCODING_OPTIONS.find((opt) => opt.value === encoding) ||
      SUBTITLE_ENCODING_OPTIONS[0],
    [encoding]
  );

  const showsUnicodeWarning = useMemo(() => {
    if (selectedEncodingMeta.supportsUnicode) return false;
    return hasNonLatinCharacters(segments, track);
  }, [selectedEncodingMeta.supportsUnicode, segments, track]);

  function handleEncodingChange(next: SubtitleEncoding) {
    setEncoding(next);
    try {
      localStorage.setItem(STORAGE_KEY_ENCODING, next);
    } catch {
      // Ignore storage quota error
    }
  }

  function handleLineEndingChange(next: SubtitleLineEnding) {
    setLineEnding(next);
    try {
      localStorage.setItem(STORAGE_KEY_EOL, next);
    } catch {
      // Ignore storage quota error
    }
  }

  async function triggerExport(format: SubtitleExportFormat) {
    if (disabled || segments.length === 0 || exportingFormat) return;
    setExportingFormat(format);
    try {
      await onExport({
        format,
        track,
        encoding,
        lineEnding,
        includeTimestamps,
        includeSpeakers,
      });
      setJustExportedFormat(format);
      setTimeout(() => {
        setJustExportedFormat((curr) => (curr === format ? null : curr));
      }, 1500);
    } finally {
      setExportingFormat(null);
    }
  }

  const formatItems: Array<{
    format: SubtitleExportFormat;
    title: string;
    ext: string;
    desc: string;
    icon: typeof Subtitles;
  }> = [
    {
      format: "srt",
      title: "SubRip",
      ext: ".srt",
      desc:
        uiLang === "km"
          ? "ស្តង់ដារទូទៅសម្រាប់ Premiere, CapCut, YouTube"
          : "Universal captions with comma milliseconds",
      icon: Subtitles,
    },
    {
      format: "vtt",
      title: "WebVTT",
      ext: ".vtt",
      desc:
        uiLang === "km"
          ? "សម្រាប់គេហទំព័រ HTML5 និងកម្មវិធីចាក់វីដេអូ"
          : "HTML5 web video caption track",
      icon: FileCode2,
    },
    {
      format: "txt",
      title: uiLang === "km" ? "អត្ថបទធម្មតា" : "Plain Text",
      ext: ".txt",
      desc:
        uiLang === "km"
          ? "អត្ថបទស្គ្រីបស្អាត (ជ្រើសរើសម៉ោង និងអ្នកនិយាយបាន)"
          : "Clean script lines with optional timestamps",
      icon: FileText,
    },
  ];

  if (showAssOption) {
    formatItems.push({
      format: "ass",
      title: "SubStation Alpha",
      ext: ".ass",
      desc:
        uiLang === "km"
          ? "រក្សាទុកពុម្ពអក្សរ ពណ៌ និងទីតាំងអក្សររត់"
          : "Styled subtitles preserving font and color",
      icon: FileCode2,
    });
  }

  const isDisabled = disabled || segments.length === 0;

  return (
    <div ref={containerRef} className="relative inline-block text-left">
      <button
        type="button"
        disabled={isDisabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/70 ${
          open
            ? "border-cyan-400/70 bg-cyan-500/20 text-cyan-100"
            : "border-cyan-400/40 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25 hover:border-cyan-400/60"
        } disabled:cursor-not-allowed disabled:opacity-45`}
      >
        <Download className="h-3.5 w-3.5 shrink-0" />
        <span>{uiLang === "km" ? "នាំចេញអក្សររត់" : "Export Subtitles"}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 z-50 mt-2 w-[336px] origin-top-right rounded-xl border border-[#263E66] bg-[#0B1526] shadow-2xl shadow-black/60"
        >
          {/* Header summary */}
          <div className="flex items-center justify-between border-b border-[#1E3252] px-4 py-3">
            <div>
              <p className="text-xs font-semibold text-white">
                {uiLang === "km"
                  ? "នាំចេញឯកសារអក្សររត់"
                  : "Export Subtitle File"}
              </p>
              <p className="text-[11px] text-slate-400 font-mono-num tabular-nums">
                {segments.length}{" "}
                {uiLang === "km" ? "ជួរ" : "segments"} ·{" "}
                {selectedEncodingMeta.label} · {lineEnding.toUpperCase()}
              </p>
            </div>
          </div>

          {/* Content Track & Custom Encoding Controls */}
          <div className="space-y-3 border-b border-[#1E3252] px-4 py-3.5">
            {/* Track Selector */}
            <div>
              <label className="mb-1.5 block text-[11px] font-medium text-slate-300">
                {uiLang === "km" ? "ជ្រើសរើសអត្ថបទ" : "Subtitle Track"}
              </label>
              <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#122038] p-1">
                {(
                  [
                    {
                      id: "translated",
                      label: uiLang === "km" ? "បកប្រែ" : "Translated",
                    },
                    {
                      id: "original",
                      label: uiLang === "km" ? "ដើម" : "Original",
                    },
                    {
                      id: "bilingual",
                      label: uiLang === "km" ? "ពីរភាសា" : "Bilingual",
                    },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTrack(item.id)}
                    className={`rounded-md px-2 py-1.5 text-[11px] font-semibold whitespace-nowrap transition-colors ${
                      track === item.id
                        ? "bg-cyan-500/20 text-cyan-200 ring-1 ring-inset ring-cyan-400/40"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Character Encoding + Line Endings */}
            <div className="grid grid-cols-12 gap-2.5">
              <div className="col-span-8">
                <label
                  htmlFor="subtitle-export-encoding"
                  className="mb-1 block text-[11px] font-medium text-slate-300"
                >
                  {uiLang === "km" ? "ការបំប្លែងអក្សរ (Encoding)" : "Character Encoding"}
                </label>
                <select
                  id="subtitle-export-encoding"
                  value={encoding}
                  onChange={(e) =>
                    handleEncodingChange(e.target.value as SubtitleEncoding)
                  }
                  className="w-full rounded-lg border border-[#243B61] bg-[#13223B] px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-400/70 focus:outline-none"
                >
                  {SUBTITLE_ENCODING_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[10px] text-slate-400">
                  {selectedEncodingMeta.hint}
                </p>
              </div>

              <div className="col-span-4">
                <span className="mb-1 block text-[11px] font-medium text-slate-300">
                  {uiLang === "km" ? "ចុងបន្ទាត់" : "Line End"}
                </span>
                <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#122038] p-1">
                  {(["lf", "crlf"] as const).map((eol) => (
                    <button
                      key={eol}
                      type="button"
                      onClick={() => handleLineEndingChange(eol)}
                      className={`rounded-md py-1 font-mono-num text-[10px] font-semibold transition-colors ${
                        lineEnding === eol
                          ? "bg-cyan-500/20 text-cyan-200 ring-1 ring-inset ring-cyan-400/40"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {eol.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {showsUnicodeWarning && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-snug text-amber-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>
                  {uiLang === "km"
                    ? "អក្សរខ្មែរ ឬ Unicode មិនអាចរក្សាទុកក្នុង ANSI/Latin-1 បានទេ។ សូមជ្រើស UTF-8 with BOM ឬ UTF-16 LE។"
                    : "Non-Latin characters (e.g. Khmer) will become '?' in this encoding. Use UTF-8 with BOM or UTF-16 LE instead."}
                </span>
              </div>
            )}

            {/* Plain Text & Speaker Formatting Options */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-0.5">
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                <input
                  type="checkbox"
                  checked={includeTimestamps}
                  onChange={(e) => setIncludeTimestamps(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-[#2A436D] bg-[#13223B] accent-cyan-400"
                />
                <span>
                  {uiLang === "km"
                    ? "បន្ថែមម៉ោងក្នុង .TXT"
                    : "Timestamps in .TXT"}
                </span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                <input
                  type="checkbox"
                  checked={includeSpeakers}
                  onChange={(e) => setIncludeSpeakers(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-[#2A436D] bg-[#13223B] accent-cyan-400"
                />
                <span>
                  {uiLang === "km" ? "បន្ថែមឈ្មោះអ្នកនិយាយ" : "Speaker names"}
                </span>
              </label>
            </div>
          </div>

          {/* Export Format Actions */}
          <div className="p-2 space-y-1">
            {formatItems.map((item) => {
              const Icon = item.icon;
              const isBusy = exportingFormat === item.format;
              const isDone = justExportedFormat === item.format;
              return (
                <button
                  key={item.format}
                  type="button"
                  role="menuitem"
                  disabled={Boolean(exportingFormat)}
                  onClick={() => void triggerExport(item.format)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-[#15243D] focus-visible:bg-[#15243D] focus-visible:outline-none disabled:opacity-60"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <Icon className="mt-0.5 h-4 w-4 shrink-0 text-cyan-400" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-white">
                          {item.title}
                        </span>
                        <span className="font-mono-num text-[11px] text-cyan-300">
                          {item.ext}
                        </span>
                      </div>
                      <p className="truncate text-[11px] text-slate-400">
                        {item.desc}
                      </p>
                    </div>
                  </div>
                  <span className="shrink-0 text-slate-400">
                    {isBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300" />
                    ) : isDone ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
