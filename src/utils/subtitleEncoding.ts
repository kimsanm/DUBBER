import type { SubtitleSegment } from "../types.ts";

export type SubtitleExportFormat = "srt" | "vtt" | "txt" | "ass";
export type SubtitleTrackMode = "translated" | "original" | "bilingual";
export type SubtitleEncoding =
  | "utf-8"
  | "utf-8-bom"
  | "utf-16le"
  | "utf-16be"
  | "windows-1252"
  | "iso-8859-1";
export type SubtitleLineEnding = "lf" | "crlf";

export interface SubtitleExportOptions {
  format: SubtitleExportFormat;
  track: SubtitleTrackMode;
  encoding: SubtitleEncoding;
  lineEnding: SubtitleLineEnding;
  includeTimestamps: boolean;
  includeSpeakers: boolean;
}

export interface EncodingOptionMeta {
  value: SubtitleEncoding;
  label: string;
  hint: string;
  supportsUnicode: boolean;
}

export const SUBTITLE_ENCODING_OPTIONS: EncodingOptionMeta[] = [
  {
    value: "utf-8",
    label: "UTF-8",
    hint: "Standard web & media players",
    supportsUnicode: true,
  },
  {
    value: "utf-8-bom",
    label: "UTF-8 with BOM",
    hint: "Recommended for Windows & Khmer Unicode",
    supportsUnicode: true,
  },
  {
    value: "utf-16le",
    label: "UTF-16 LE (BOM)",
    hint: "Windows Premiere / broadcast tools",
    supportsUnicode: true,
  },
  {
    value: "utf-16be",
    label: "UTF-16 BE (BOM)",
    hint: "macOS & studio caption hardware",
    supportsUnicode: true,
  },
  {
    value: "windows-1252",
    label: "Windows-1252 (ANSI)",
    hint: "Legacy Western Latin players only",
    supportsUnicode: false,
  },
  {
    value: "iso-8859-1",
    label: "ISO-8859-1 (Latin-1)",
    hint: "Legacy European subtitle devices",
    supportsUnicode: false,
  },
];

export function hasNonLatinCharacters(
  segments: SubtitleSegment[],
  track: SubtitleTrackMode
): boolean {
  for (const seg of segments) {
    const sample =
      track === "original"
        ? seg.originalText
        : track === "bilingual"
          ? `${seg.originalText} ${seg.translatedText}`
          : seg.translatedText || seg.originalText;
    for (const ch of sample) {
      const cp = ch.codePointAt(0) ?? 0;
      if (cp > 0xff) {
        return true;
      }
    }
  }
  return false;
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function triggerBinaryDownload(
  bytes: Uint8Array,
  filename: string,
  mimeType: string
): void {
  const bufferCopy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(bufferCopy).set(bytes);
  const blob = new Blob([bufferCopy], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
