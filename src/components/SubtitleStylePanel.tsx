import React, { useMemo } from "react";
import { RotateCcw, Type } from "lucide-react";
import type { RenderOptions, SubtitleStyle, UiLang } from "../types";

export const SUBTITLE_FONT_OPTIONS: Array<{
  value: string;
  label: string;
  cssFamily: string;
  note: string;
}> = [
  {
    value: "Noto Sans Khmer",
    label: "Noto Sans Khmer",
    cssFamily: '"Noto Sans Khmer", "Plus Jakarta Sans", sans-serif',
    note: "Khmer & Latin Sans",
  },
  {
    value: "Noto Serif Khmer",
    label: "Noto Serif Khmer",
    cssFamily: '"Noto Serif Khmer", Georgia, serif',
    note: "Editorial Khmer Serif",
  },
  {
    value: "Noto Sans",
    label: "Noto Sans",
    cssFamily: '"Noto Sans", "Plus Jakarta Sans", sans-serif',
    note: "Clean International Sans",
  },
  {
    value: "Noto Serif",
    label: "Noto Serif",
    cssFamily: '"Noto Serif", Georgia, serif',
    note: "Classic Cinema Serif",
  },
  {
    value: "DejaVu Sans",
    label: "DejaVu Sans",
    cssFamily: '"DejaVu Sans", sans-serif',
    note: "Broad Unicode Coverage",
  },
  {
    value: "Liberation Sans",
    label: "Liberation Sans",
    cssFamily: '"Liberation Sans", Arial, sans-serif',
    note: "Broadcast Sans",
  },
  {
    value: "Liberation Serif",
    label: "Liberation Serif",
    cssFamily: '"Liberation Serif", "Times New Roman", serif',
    note: "Broadcast Serif",
  },
  {
    value: "JetBrains Mono",
    label: "JetBrains Mono",
    cssFamily: '"JetBrains Mono", monospace',
    note: "Documentary Monospace",
  },
];

interface StylePreset {
  id: string;
  label: string;
  style: Partial<SubtitleStyle>;
}

const STYLE_PRESETS: StylePreset[] = [
  {
    id: "broadcast",
    label: "Broadcast Box",
    style: {
      fontName: "Noto Sans Khmer",
      fontSize: 24,
      fontColor: "#FFFFFF",
      outlineColor: "#000000",
      outlineSize: 1,
      shadowSize: 0,
      backgroundColor: "#000000",
      backgroundOpacity: 0.72,
      bold: false,
      position: "bottom",
      alignment: "center",
    },
  },
  {
    id: "cinema",
    label: "Cinema Outline",
    style: {
      fontName: "Noto Serif Khmer",
      fontSize: 26,
      fontColor: "#FEF3C7",
      outlineColor: "#0F172A",
      outlineSize: 2,
      shadowSize: 1,
      backgroundColor: "#000000",
      backgroundOpacity: 0,
      bold: false,
      position: "bottom",
      alignment: "center",
    },
  },
  {
    id: "social",
    label: "Social Bold",
    style: {
      fontName: "Noto Sans Khmer",
      fontSize: 32,
      fontColor: "#FACC15",
      outlineColor: "#09090B",
      outlineSize: 3,
      shadowSize: 1,
      backgroundColor: "#09090B",
      backgroundOpacity: 0.45,
      bold: true,
      position: "bottom",
      alignment: "center",
    },
  },
  {
    id: "minimal",
    label: "Minimal Glass",
    style: {
      fontName: "Noto Sans",
      fontSize: 22,
      fontColor: "#F8FAFC",
      outlineColor: "#0F172A",
      outlineSize: 1,
      shadowSize: 0,
      backgroundColor: "#0F172A",
      backgroundOpacity: 0.55,
      bold: false,
      position: "bottom",
      alignment: "center",
    },
  },
];

function hexToRgba(hex: string, opacity: number): string {
  const clean = (hex || "#000000").replace("#", "").trim();
  const valid = /^[0-9a-fA-F]{6}$/.test(clean) ? clean : "000000";
  const r = parseInt(valid.slice(0, 2), 16);
  const g = parseInt(valid.slice(2, 4), 16);
  const b = parseInt(valid.slice(4, 6), 16);
  const alpha = Math.min(1, Math.max(0, opacity));
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`;
}

function buildTextOutlineShadow(
  outlineColor: string,
  outlineSize: number,
  shadowSize: number
): string {
  const parts: string[] = [];
  if (outlineSize > 0) {
    const px = Math.min(4, Math.max(0.75, outlineSize * 0.75));
    const offsets = [
      [-px, -px],
      [0, -px],
      [px, -px],
      [-px, 0],
      [px, 0],
      [-px, px],
      [0, px],
      [px, px],
    ];
    for (const [x, y] of offsets) {
      parts.push(`${x.toFixed(1)}px ${y.toFixed(1)}px 0 ${outlineColor}`);
    }
  }
  if (shadowSize > 0) {
    parts.push(`0 ${(shadowSize + 1).toFixed(0)}px ${(shadowSize * 2 + 2).toFixed(0)}px rgba(0,0,0,0.75)`);
  }
  return parts.length > 0 ? parts.join(", ") : "none";
}

interface SubtitleStylePanelProps {
  style: SubtitleStyle;
  uiLang: UiLang;
  sampleText?: string;
  aspectRatio?: RenderOptions["aspectRatio"];
  disabled?: boolean;
  compact?: boolean;
  onChange: (next: SubtitleStyle) => void;
}

export const SubtitleStylePanel: React.FC<SubtitleStylePanelProps> = ({
  style,
  uiLang,
  sampleText,
  aspectRatio = "16:9",
  disabled = false,
  compact = false,
  onChange,
}) => {
  const normalizedStyle: Required<SubtitleStyle> = useMemo(
    () => ({
      fontName: style.fontName || "Noto Sans Khmer",
      fontSize: Math.min(56, Math.max(12, Number(style.fontSize) || 24)),
      fontColor: style.fontColor || "#FFFFFF",
      outlineColor: style.outlineColor || "#000000",
      outlineSize: Math.min(6, Math.max(0, Number(style.outlineSize ?? 2))),
      shadowSize: Math.min(4, Math.max(0, Number(style.shadowSize ?? 1))),
      backgroundColor: style.backgroundColor || "#000000",
      backgroundOpacity: Math.min(
        1,
        Math.max(0, style.backgroundOpacity ?? 0.65)
      ),
      bold: Boolean(style.bold),
      position: style.position || "bottom",
      alignment: style.alignment || "center",
    }),
    [style]
  );

  const fontMeta = useMemo(
    () =>
      SUBTITLE_FONT_OPTIONS.find((f) => f.value === normalizedStyle.fontName) ||
      SUBTITLE_FONT_OPTIONS[0],
    [normalizedStyle.fontName]
  );

  const update = (patch: Partial<SubtitleStyle>) => {
    onChange({
      ...normalizedStyle,
      ...patch,
    });
  };

  const previewLine =
    sampleText?.trim() ||
    (uiLang === "km"
      ? "សួស្តី! នេះជាឧទាហរណ៍អក្សររត់ដែលនឹងបង្ហាញលើវីដេអូ"
      : "Sample burned-in subtitle preview · សួស្តីកម្ពុជា");

  const verticalAlignClass =
    normalizedStyle.position === "top"
      ? "items-start pt-4"
      : normalizedStyle.position === "middle"
        ? "items-center"
        : "items-end pb-4";

  const horizontalAlignClass =
    normalizedStyle.alignment === "left"
      ? "justify-start text-left"
      : normalizedStyle.alignment === "right"
        ? "justify-end text-right"
        : "justify-center text-center";

  const previewFontPx = Math.max(
    12,
    Math.min(34, Math.round(normalizedStyle.fontSize * 0.72))
  );

  const boxBgCss =
    normalizedStyle.backgroundOpacity > 0.01
      ? hexToRgba(
          normalizedStyle.backgroundColor,
          normalizedStyle.backgroundOpacity
        )
      : "transparent";

  return (
    <div
      className={`rounded-xl border border-[#1E3252] bg-[#091223] p-4 space-y-4 transition-opacity ${
        disabled ? "opacity-50 pointer-events-none select-none" : ""
      }`}
    >
      {/* Header + Presets */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E3252] pb-3">
        <div className="flex items-center gap-2">
          <Type className="h-4 w-4 text-cyan-400 shrink-0" />
          <div>
            <h3 className="text-xs font-bold text-white">
              {uiLang === "km"
                ? "ការកំណត់រូបរាងអក្សររត់លើវីដេអូ (Burn-In)"
                : "Burned-In Subtitle Styling"}
            </h3>
            <p className="text-[11px] text-slate-400">
              {uiLang === "km"
                ? "ជ្រើសពុម្ពអក្សរ ទំហំ ពណ៌គែម និងប្រអប់ផ្ទៃខាងក្រោយសម្រាប់ FFmpeg"
                : "Customize font, size, outline color, and background box opacity"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {STYLE_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => update(preset.style)}
              className="rounded-lg border border-[#243B61] bg-[#13223B] px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-cyan-400/60 hover:text-white whitespace-nowrap transition-colors"
            >
              {preset.label}
            </button>
          ))}
          <button
            type="button"
            title={uiLang === "km" ? "កំណត់ឡើងវិញ" : "Reset defaults"}
            onClick={() => update(STYLE_PRESETS[0].style)}
            className="inline-flex items-center justify-center rounded-lg border border-[#243B61] bg-[#13223B] p-1.5 text-slate-300 hover:border-cyan-400/60 hover:text-white transition-colors"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Live Visual Burn-In Preview */}
      {!compact && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>
              {uiLang === "km"
                ? "មើលជាមុនលើផ្ទៃវីដេអូ"
                : "Live Burn-In Preview"}
            </span>
            <span className="font-mono-num tabular-nums text-slate-400">
              {normalizedStyle.fontName} · {normalizedStyle.fontSize}px · Box{" "}
              {Math.round(normalizedStyle.backgroundOpacity * 100)}%
            </span>
          </div>
          <div className="flex justify-center rounded-xl border border-[#1E3252] bg-[#060C18] p-3">
            <div
              className={`relative flex w-full overflow-hidden rounded-lg border border-[#243B61]/70 bg-gradient-to-br from-slate-800 via-slate-900 to-cyan-950/60 px-4 ${verticalAlignClass} ${horizontalAlignClass} ${
                aspectRatio === "9:16"
                  ? "max-w-[200px] h-[220px]"
                  : aspectRatio === "1:1"
                    ? "max-w-[240px] h-[180px]"
                    : "h-[136px]"
              }`}
            >
              {/* Subtle safe-frame guides */}
              <div className="pointer-events-none absolute inset-2 rounded border border-dashed border-white/10" />
              <span
                className="relative z-10 inline-block max-w-full rounded px-2.5 py-1 leading-snug break-words"
                style={{
                  fontFamily: fontMeta.cssFamily,
                  fontSize: `${previewFontPx}px`,
                  fontWeight: normalizedStyle.bold ? 700 : 500,
                  color: normalizedStyle.fontColor,
                  backgroundColor: boxBgCss,
                  textShadow: buildTextOutlineShadow(
                    normalizedStyle.outlineColor,
                    normalizedStyle.outlineSize,
                    normalizedStyle.shadowSize
                  ),
                }}
              >
                {previewLine}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Style Controls Grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {/* Font Family + Bold */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label
              htmlFor="sub-style-font"
              className="text-[11px] font-medium text-slate-300"
            >
              {uiLang === "km" ? "ពុម្ពអក្សរ (Font)" : "Subtitle Font"}
            </label>
            <button
              type="button"
              onClick={() => update({ bold: !normalizedStyle.bold })}
              className={`rounded-md border px-2 py-0.5 text-[10px] font-bold transition-colors ${
                normalizedStyle.bold
                  ? "border-cyan-400/60 bg-cyan-500/20 text-cyan-200"
                  : "border-[#243B61] bg-[#13223B] text-slate-400 hover:text-slate-200"
              }`}
            >
              B · Bold
            </button>
          </div>
          <select
            id="sub-style-font"
            value={normalizedStyle.fontName}
            onChange={(e) => update({ fontName: e.target.value })}
            className="w-full rounded-lg border border-[#243B61] bg-[#13223B] px-2.5 py-2 text-xs text-white focus:border-cyan-400/70 focus:outline-none"
          >
            {SUBTITLE_FONT_OPTIONS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label} — {f.note}
              </option>
            ))}
          </select>
        </div>

        {/* Font Size */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <label htmlFor="sub-style-size" className="font-medium text-slate-300">
              {uiLang === "km" ? "ទំហំអក្សរ" : "Font Size"}
            </label>
            <span className="font-mono-num tabular-nums text-cyan-300">
              {normalizedStyle.fontSize}px
            </span>
          </div>
          <div className="flex items-center gap-2.5 pt-1">
            <input
              id="sub-style-size"
              type="range"
              min={14}
              max={52}
              step={1}
              value={normalizedStyle.fontSize}
              onChange={(e) => update({ fontSize: Number(e.target.value) })}
              className="w-full accent-cyan-400"
            />
            <input
              type="number"
              min={12}
              max={56}
              value={normalizedStyle.fontSize}
              onChange={(e) =>
                update({
                  fontSize: Math.min(
                    56,
                    Math.max(12, Number(e.target.value) || 24)
                  ),
                })
              }
              className="w-16 rounded-lg border border-[#243B61] bg-[#13223B] px-2 py-1 font-mono-num tabular-nums text-xs text-white text-right"
            />
          </div>
        </div>

        {/* Text Color */}
        <div className="space-y-1.5">
          <label
            htmlFor="sub-style-text-color"
            className="block text-[11px] font-medium text-slate-300"
          >
            {uiLang === "km" ? "ពណ៌អក្សរ" : "Text Color"}
          </label>
          <div className="flex items-center gap-2 rounded-lg border border-[#243B61] bg-[#13223B] px-2 py-1">
            <input
              id="sub-style-text-color"
              type="color"
              value={normalizedStyle.fontColor}
              onChange={(e) => update({ fontColor: e.target.value })}
              className="h-7 w-9 cursor-pointer rounded border-0 bg-transparent p-0"
            />
            <span className="font-mono-num text-xs uppercase text-slate-200">
              {normalizedStyle.fontColor}
            </span>
          </div>
        </div>

        {/* Outline Color & Thickness */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <label
              htmlFor="sub-style-outline-color"
              className="font-medium text-slate-300"
            >
              {uiLang === "km" ? "ពណ៌ និងកម្រាស់គែមអក្សរ" : "Outline Color & Width"}
            </label>
            <span className="font-mono-num tabular-nums text-cyan-300">
              {normalizedStyle.outlineSize}px
            </span>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5 rounded-lg border border-[#243B61] bg-[#13223B] px-2 py-1 shrink-0">
              <input
                id="sub-style-outline-color"
                type="color"
                value={normalizedStyle.outlineColor}
                onChange={(e) => update({ outlineColor: e.target.value })}
                className="h-6 w-7 cursor-pointer rounded border-0 bg-transparent p-0"
              />
              <span className="font-mono-num text-[11px] uppercase text-slate-200">
                {normalizedStyle.outlineColor}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={6}
              step={0.5}
              value={normalizedStyle.outlineSize}
              onChange={(e) => update({ outlineSize: Number(e.target.value) })}
              className="w-full accent-cyan-400"
              aria-label="Outline thickness"
            />
          </div>
        </div>

        {/* Background Box Color & Opacity */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <label
              htmlFor="sub-style-bg-opacity"
              className="font-medium text-slate-300"
            >
              {uiLang === "km"
                ? "ប្រអប់ផ្ទៃខាងក្រោយ (Opacity)"
                : "Background Box Opacity"}
            </label>
            <span className="font-mono-num tabular-nums text-cyan-300">
              {normalizedStyle.backgroundOpacity <= 0.01
                ? "Off"
                : `${Math.round(normalizedStyle.backgroundOpacity * 100)}%`}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5 rounded-lg border border-[#243B61] bg-[#13223B] px-2 py-1 shrink-0">
              <input
                type="color"
                value={normalizedStyle.backgroundColor}
                onChange={(e) => update({ backgroundColor: e.target.value })}
                className="h-6 w-7 cursor-pointer rounded border-0 bg-transparent p-0"
                aria-label="Background box color"
              />
              <span className="font-mono-num text-[11px] uppercase text-slate-200">
                {normalizedStyle.backgroundColor}
              </span>
            </div>
            <input
              id="sub-style-bg-opacity"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={normalizedStyle.backgroundOpacity}
              onChange={(e) =>
                update({ backgroundOpacity: Number(e.target.value) })
              }
              className="w-full accent-cyan-400"
            />
          </div>
        </div>

        {/* Position & Alignment */}
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1.5">
            <label
              htmlFor="sub-style-position"
              className="block text-[11px] font-medium text-slate-300"
            >
              {uiLang === "km" ? "ទីតាំង" : "Position"}
            </label>
            <select
              id="sub-style-position"
              value={normalizedStyle.position}
              onChange={(e) =>
                update({
                  position: e.target.value as SubtitleStyle["position"],
                })
              }
              className="w-full rounded-lg border border-[#243B61] bg-[#13223B] px-2 py-2 text-xs text-white focus:border-cyan-400/70 focus:outline-none"
            >
              <option value="bottom">Bottom</option>
              <option value="middle">Middle</option>
              <option value="top">Top</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <label
              htmlFor="sub-style-align"
              className="block text-[11px] font-medium text-slate-300"
            >
              {uiLang === "km" ? "ការតម្រឹម" : "Alignment"}
            </label>
            <select
              id="sub-style-align"
              value={normalizedStyle.alignment}
              onChange={(e) =>
                update({
                  alignment: e.target.value as SubtitleStyle["alignment"],
                })
              }
              className="w-full rounded-lg border border-[#243B61] bg-[#13223B] px-2 py-2 text-xs text-white focus:border-cyan-400/70 focus:outline-none"
            >
              <option value="center">Center</option>
              <option value="left">Left</option>
              <option value="right">Right</option>
            </select>
          </div>
        </div>
      </div>
    </div>
  );
};
