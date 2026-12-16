import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  Magnet,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Scissors,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  ProjectRecord,
  ProjectWaveformResponse,
  SubtitleSegment,
  UiLang,
  WaveformTrackData,
} from "../types";
import { fetchJsonWithRetry } from "../utils/safeFetchJson";

export interface SilentInterval {
  id: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  avgDb: number;
}

interface AudioWaveformTimelineProps {
  uiLang: UiLang;
  project: ProjectRecord;
  segments: SubtitleSegment[];
  selectedSegmentId?: string | null;
  onSelectSegment?: (segment: SubtitleSegment, index: number) => void;
  onUpdateSegments?: (nextSegments: SubtitleSegment[], notice?: string) => void;
  onSplitSegmentAtTime?: (segmentIndex: number, splitTimeSec: number) => void;
  externalCurrentTimeSec?: number;
  onSeekExternalMedia?: (sec: number) => void;
  compact?: boolean;
}

type TrackViewMode = "original" | "dubbed" | "both";

function formatTimecode(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe - Math.floor(safe)) * 10);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

function detectSilentIntervals(
  track: WaveformTrackData | null,
  thresholdDb: number,
  minDurationSec: number
): SilentInterval[] {
  if (!track || track.bins === 0 || track.durationSec <= 0) return [];
  const binSec = track.durationSec / track.bins;
  const intervals: SilentInterval[] = [];

  let runStart = -1;
  let dbSum = 0;
  let dbCount = 0;

  const flushRun = (endBin: number) => {
    if (runStart < 0) return;
    const startSec = runStart * binSec;
    const endSec = Math.min(track.durationSec, endBin * binSec);
    const durationSec = endSec - startSec;
    if (durationSec >= minDurationSec) {
      intervals.push({
        id: `sil_${runStart}_${endBin}`,
        startSec: Number(startSec.toFixed(2)),
        endSec: Number(endSec.toFixed(2)),
        durationSec: Number(durationSec.toFixed(2)),
        avgDb: dbCount > 0 ? Number((dbSum / dbCount).toFixed(1)) : -80,
      });
    }
    runStart = -1;
    dbSum = 0;
    dbCount = 0;
  };

  for (let i = 0; i < track.rmsDb.length; i++) {
    const db = track.rmsDb[i];
    if (db <= thresholdDb) {
      if (runStart < 0) runStart = i;
      dbSum += db;
      dbCount += 1;
    } else {
      flushRun(i);
    }
  }
  flushRun(track.rmsDb.length);

  return intervals;
}

function chooseRulerStep(visibleDurationSec: number): number {
  if (visibleDurationSec <= 6) return 0.5;
  if (visibleDurationSec <= 15) return 1;
  if (visibleDurationSec <= 35) return 2;
  if (visibleDurationSec <= 90) return 5;
  if (visibleDurationSec <= 210) return 10;
  if (visibleDurationSec <= 480) return 30;
  return 60;
}

export function AudioWaveformTimeline({
  uiLang,
  project,
  segments,
  selectedSegmentId = null,
  onSelectSegment,
  onUpdateSegments,
  onSplitSegmentAtTime,
  externalCurrentTimeSec,
  onSeekExternalMedia,
  compact = false,
}: AudioWaveformTimelineProps) {
  const [waveform, setWaveform] = useState<ProjectWaveformResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const [trackMode, setTrackMode] = useState<TrackViewMode>("original");
  const [silenceThresholdDb, setSilenceThresholdDb] = useState(-36);
  const [minSilenceSec, setMinSilenceSec] = useState(0.45);
  const [zoom, setZoom] = useState(1);
  const [scrollStartSec, setScrollStartSec] = useState(0);

  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [selectedSilenceId, setSelectedSilenceId] = useState<string | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    timeSec: number;
    db: number | null;
    isSilent: boolean;
    x: number;
  } | null>(null);
  const [preSnapSegments, setPreSnapSegments] = useState<SubtitleSegment[] | null>(
    null
  );

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const isScrubbingRef = useRef(false);
  const [canvasWidth, setCanvasWidth] = useState(800);

  // Reload waveform when project or generated audio files change
  const waveformSignature = `${project.id}|${project.files.extractedAudio || ""}|${
    project.files.originalVideo || ""
  }|${project.files.khmerVoice || ""}|${project.updatedAt}|${reloadTick}`;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);
    setPreSnapSegments(null);

    fetchJsonWithRetry<ProjectWaveformResponse>(
      `/api/projects/${encodeURIComponent(project.id)}/waveform?track=both&bins=900`
    )
      .then(({ res, data }) => {
        if (cancelled) return;
        if (!res.ok) {
          throw new Error(
            (data as unknown as { error?: string })?.error ||
              "Failed to analyze audio waveform."
          );
        }
        setWaveform(data);
        setSelectedSilenceId(null);
        setZoom(1);
        setScrollStartSec(0);
        // Auto-select available track if preferred track is absent
        setTrackMode((prev) => {
          if (prev === "both" && data.original && data.dubbed) return "both";
          if (prev === "dubbed" && data.dubbed) return "dubbed";
          if (prev === "original" && data.original) return "original";
          if (data.original && data.dubbed) return "both";
          if (data.original) return "original";
          if (data.dubbed) return "dubbed";
          return "original";
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorMsg(
          err instanceof Error ? err.message : "Could not load waveform."
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [waveformSignature, project.id]);

  // Sync external video time into timeline playhead when not internally playing
  useEffect(() => {
    if (
      typeof externalCurrentTimeSec === "number" &&
      Number.isFinite(externalCurrentTimeSec) &&
      !isPlaying &&
      !isScrubbingRef.current
    ) {
      setCurrentTimeSec(externalCurrentTimeSec);
    }
  }, [externalCurrentTimeSec, isPlaying]);

  // Track responsive canvas width
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        if (w > 120) setCanvasWidth(w);
      }
    });
    ro.observe(el);
    setCanvasWidth(Math.max(300, Math.floor(el.clientWidth)));
    return () => ro.disconnect();
  }, []);

  const totalDurationSec = useMemo(() => {
    const segMax = segments.reduce((m, s) => Math.max(m, s.endSec || 0), 0);
    return Math.max(
      0.5,
      waveform?.durationSec || 0,
      project.videoMeta?.durationSec || 0,
      segMax
    );
  }, [waveform, project.videoMeta?.durationSec, segments]);

  const primaryAnalysisTrack: WaveformTrackData | null = useMemo(() => {
    if (!waveform) return null;
    if (trackMode === "dubbed") return waveform.dubbed || waveform.original;
    return waveform.original || waveform.dubbed;
  }, [waveform, trackMode]);

  const playableAudioUrl = useMemo(() => {
    if (!waveform) return null;
    if (trackMode === "dubbed" && waveform.dubbed) return waveform.dubbed.audioUrl;
    if (waveform.original) return waveform.original.audioUrl;
    if (waveform.dubbed) return waveform.dubbed.audioUrl;
    return null;
  }, [waveform, trackMode]);

  const silentIntervals = useMemo(
    () =>
      detectSilentIntervals(
        primaryAnalysisTrack,
        silenceThresholdDb,
        minSilenceSec
      ),
    [primaryAnalysisTrack, silenceThresholdDb, minSilenceSec]
  );

  const totalSilentSec = useMemo(
    () => silentIntervals.reduce((acc, s) => acc + s.durationSec, 0),
    [silentIntervals]
  );

  const visibleDurationSec = totalDurationSec / zoom;
  const maxScrollSec = Math.max(0, totalDurationSec - visibleDurationSec);
  const clampedScrollStart = Math.min(Math.max(0, scrollStartSec), maxScrollSec);
  const visibleEndSec = Math.min(
    totalDurationSec,
    clampedScrollStart + visibleDurationSec
  );

  const selectedSilence = useMemo(
    () => silentIntervals.find((s) => s.id === selectedSilenceId) || null,
    [silentIntervals, selectedSilenceId]
  );

  // Check if selected silence falls inside an existing subtitle segment (candidate for clean split)
  const splitCandidate = useMemo(() => {
    if (!selectedSilence) return null;
    const mid = Number(
      ((selectedSilence.startSec + selectedSilence.endSec) / 2).toFixed(2)
    );
    const segIdx = segments.findIndex(
      (s) => s.startSec + 0.25 < mid && s.endSec - 0.25 > mid
    );
    if (segIdx < 0) return null;
    return { index: segIdx, segment: segments[segIdx], splitTimeSec: mid };
  }, [selectedSilence, segments]);

  const ensureTimeVisible = useCallback(
    (sec: number) => {
      if (zoom <= 1.01) return;
      if (sec < clampedScrollStart || sec > visibleEndSec) {
        const target = Math.max(
          0,
          Math.min(maxScrollSec, sec - visibleDurationSec * 0.25)
        );
        setScrollStartSec(target);
      }
    },
    [zoom, clampedScrollStart, visibleEndSec, maxScrollSec, visibleDurationSec]
  );

  const seekToTime = useCallback(
    (sec: number, syncExternal = true) => {
      const clamped = Math.max(0, Math.min(totalDurationSec, sec));
      setCurrentTimeSec(clamped);
      if (audioRef.current && playableAudioUrl) {
        try {
          audioRef.current.currentTime = clamped;
        } catch {
          // Audio element may still be loading metadata
        }
      }
      if (syncExternal && onSeekExternalMedia) {
        onSeekExternalMedia(clamped);
      }
      ensureTimeVisible(clamped);
    },
    [totalDurationSec, playableAudioUrl, onSeekExternalMedia, ensureTimeVisible]
  );

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !playableAudioUrl) return;
    if (audio.paused) {
      if (Math.abs(audio.currentTime - currentTimeSec) > 0.25) {
        try {
          audio.currentTime = currentTimeSec;
        } catch {
          // Ignore seek before metadata
        }
      }
      void audio
        .play()
        .then(() => setIsPlaying(true))
        .catch(() => setIsPlaying(false));
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  }, [playableAudioUrl, currentTimeSec]);

  // Smooth RAF playhead update while internal audio is playing
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    const tick = () => {
      const audio = audioRef.current;
      if (audio) {
        const t = audio.currentTime;
        setCurrentTimeSec(t);
        if (zoom > 1.01 && t > clampedScrollStart + visibleDurationSec * 0.9) {
          setScrollStartSec(
            Math.min(maxScrollSec, Math.max(0, t - visibleDurationSec * 0.15))
          );
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, zoom, clampedScrollStart, visibleDurationSec, maxScrollSec]);

  // Pause audio if playable URL changes
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.pause();
    }
    setIsPlaying(false);
  }, [playableAudioUrl]);

  const handleZoomChange = useCallback(
    (nextZoom: number, anchorSec?: number) => {
      const clampedZoom = Math.min(12, Math.max(1, Number(nextZoom.toFixed(2))));
      const anchor = anchorSec ?? currentTimeSec;
      const newVisibleDur = totalDurationSec / clampedZoom;
      const ratio =
        visibleDurationSec > 0
          ? (anchor - clampedScrollStart) / visibleDurationSec
          : 0.5;
      const nextStart = Math.max(
        0,
        Math.min(
          Math.max(0, totalDurationSec - newVisibleDur),
          anchor - ratio * newVisibleDur
        )
      );
      setZoom(clampedZoom);
      setScrollStartSec(clampedZoom <= 1.01 ? 0 : nextStart);
    },
    [currentTimeSec, totalDurationSec, visibleDurationSec, clampedScrollStart]
  );

  const jumpToSilence = useCallback(
    (direction: "prev" | "next") => {
      if (silentIntervals.length === 0) return;
      if (direction === "next") {
        const next =
          silentIntervals.find((s) => s.startSec > currentTimeSec + 0.08) ||
          silentIntervals[0];
        setSelectedSilenceId(next.id);
        seekToTime(next.startSec);
      } else {
        const prevs = silentIntervals.filter(
          (s) => s.startSec < currentTimeSec - 0.12
        );
        const prev =
          prevs.length > 0
            ? prevs[prevs.length - 1]
            : silentIntervals[silentIntervals.length - 1];
        setSelectedSilenceId(prev.id);
        seekToTime(prev.startSec);
      }
    },
    [silentIntervals, currentTimeSec, seekToTime]
  );

  // Snap subtitle segment start/end boundaries gently to nearby detected silence edges
  const handleSnapSegmentsToSilence = useCallback(() => {
    if (!onUpdateSegments || segments.length === 0 || silentIntervals.length === 0) {
      return;
    }
    const SNAP_TOLERANCE_SEC = 0.45;
    let adjustedCount = 0;

    const nextSegments = segments.map((seg, idx) => {
      let nextStart = seg.startSec;
      let nextEnd = seg.endSec;
      const prevEnd = idx > 0 ? segments[idx - 1].endSec : 0;
      const nextSegStart =
        idx < segments.length - 1 ? segments[idx + 1].startSec : totalDurationSec;

      // Snap startSec toward end of a silence gap (where speech begins)
      let bestStartDelta = SNAP_TOLERANCE_SEC;
      for (const sil of silentIntervals) {
        const candidate = sil.endSec;
        const delta = Math.abs(candidate - seg.startSec);
        if (
          delta < bestStartDelta &&
          candidate >= prevEnd &&
          candidate < nextEnd - 0.35
        ) {
          bestStartDelta = delta;
          nextStart = Number(candidate.toFixed(2));
        }
      }

      // Snap endSec toward start of a silence gap (where speech ends cleanly)
      let bestEndDelta = SNAP_TOLERANCE_SEC;
      for (const sil of silentIntervals) {
        const candidate = sil.startSec;
        const delta = Math.abs(candidate - seg.endSec);
        if (
          delta < bestEndDelta &&
          candidate > nextStart + 0.35 &&
          candidate <= nextSegStart
        ) {
          bestEndDelta = delta;
          nextEnd = Number(candidate.toFixed(2));
        }
      }

      if (
        Math.abs(nextStart - seg.startSec) >= 0.03 ||
        Math.abs(nextEnd - seg.endSec) >= 0.03
      ) {
        adjustedCount += 1;
        return { ...seg, startSec: nextStart, endSec: nextEnd };
      }
      return seg;
    });

    if (adjustedCount === 0) {
      onUpdateSegments(
        segments,
        uiLang === "km"
          ? "ចន្លោះពេលអក្សររត់ទាំងអស់ត្រូវបានតម្រឹមជិតចន្លោះស្ងាត់រួចហើយ។"
          : "All subtitle segments are already aligned with nearby silence boundaries."
      );
      return;
    }

    setPreSnapSegments(segments);
    onUpdateSegments(
      nextSegments,
      uiLang === "km"
        ? `បានតម្រឹមចន្លោះពេលអក្សររត់ ${adjustedCount} ផ្នែក ឱ្យស៊ីគ្នានឹងចន្លោះស្ងាត់!`
        : `Snapped ${adjustedCount} subtitle segment(s) cleanly to detected silence edges.`
    );
  }, [onUpdateSegments, segments, silentIntervals, totalDurationSec, uiLang]);

  const handleUndoSnap = useCallback(() => {
    if (!preSnapSegments || !onUpdateSegments) return;
    onUpdateSegments(
      preSnapSegments,
      uiLang === "km"
        ? "បានត្រឡប់ចន្លោះពេលអក្សររត់ដូចដើមវិញ។"
        : "Reverted subtitle timings to pre-snap state."
    );
    setPreSnapSegments(null);
  }, [preSnapSegments, onUpdateSegments, uiLang]);

  // Canvas dimensions
  const isDualView =
    trackMode === "both" && Boolean(waveform?.original && waveform?.dubbed);
  const rulerHeight = 24;
  const segmentLaneHeight = segments.length > 0 ? 30 : 0;
  const waveHeight = isDualView ? (compact ? 116 : 148) : compact ? 92 : 118;
  const totalCanvasHeight = rulerHeight + waveHeight + segmentLaneHeight;

  // Render interactive high-DPI waveform canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvasWidth;
    const height = totalCanvasHeight;

    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const timeToX = (sec: number) =>
      ((sec - clampedScrollStart) / Math.max(0.001, visibleDurationSec)) * width;

    // 1. Deep studio background
    ctx.fillStyle = "#070E1B";
    ctx.fillRect(0, 0, width, height);

    // 2. Top Time Ruler
    ctx.fillStyle = "#0A1324";
    ctx.fillRect(0, 0, width, rulerHeight);
    ctx.strokeStyle = "#1E3252";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, rulerHeight - 0.5);
    ctx.lineTo(width, rulerHeight - 0.5);
    ctx.stroke();

    const stepSec = chooseRulerStep(visibleDurationSec);
    const firstTick = Math.ceil(clampedScrollStart / stepSec) * stepSec;
    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
    ctx.textBaseline = "top";
    for (let t = firstTick; t <= visibleEndSec + 0.001; t += stepSec) {
      const x = Math.round(timeToX(t)) + 0.5;
      if (x < 0 || x > width) continue;
      // Vertical subtle gridline through waveform area
      ctx.strokeStyle = "rgba(30, 50, 82, 0.45)";
      ctx.beginPath();
      ctx.moveTo(x, rulerHeight);
      ctx.lineTo(x, rulerHeight + waveHeight);
      ctx.stroke();

      // Ruler tick
      ctx.strokeStyle = "#3B5780";
      ctx.beginPath();
      ctx.moveTo(x, rulerHeight - 6);
      ctx.lineTo(x, rulerHeight);
      ctx.stroke();

      // Timestamp text
      ctx.fillStyle = "#8FA6C7";
      const label = formatTimecode(t);
      const textX = Math.min(width - 42, Math.max(4, x + 3));
      ctx.fillText(label, textX, 5);
    }

    // 3. Silent Interval Bands (pinpointed pauses)
    for (const sil of silentIntervals) {
      if (sil.endSec < clampedScrollStart || sil.startSec > visibleEndSec) continue;
      const x1 = Math.max(0, timeToX(sil.startSec));
      const x2 = Math.min(width, timeToX(sil.endSec));
      const bandW = Math.max(2, x2 - x1);
      const isSelected = sil.id === selectedSilenceId;

      ctx.fillStyle = isSelected
        ? "rgba(245, 158, 11, 0.28)"
        : "rgba(245, 158, 11, 0.13)";
      ctx.fillRect(x1, rulerHeight, bandW, waveHeight);

      // Top & bottom amber cap markers for crisp silence pinpointing
      ctx.fillStyle = isSelected ? "#FBBF24" : "rgba(245, 158, 11, 0.72)";
      ctx.fillRect(x1, rulerHeight, bandW, isSelected ? 3 : 2);
      ctx.fillRect(x1, rulerHeight + waveHeight - 2, bandW, 2);

      // Silence edge guide lines
      ctx.strokeStyle = isSelected
        ? "rgba(251, 191, 36, 0.85)"
        : "rgba(245, 158, 11, 0.32)";
      ctx.beginPath();
      ctx.moveTo(x1 + 0.5, rulerHeight);
      ctx.lineTo(x1 + 0.5, rulerHeight + waveHeight);
      ctx.moveTo(x2 - 0.5, rulerHeight);
      ctx.lineTo(x2 - 0.5, rulerHeight + waveHeight);
      ctx.stroke();

      // Show silence duration label inside wide bands
      if (bandW >= 34) {
        ctx.fillStyle = isSelected ? "#FDE68A" : "#F59E0B";
        ctx.font = '600 9px "JetBrains Mono", ui-monospace, monospace';
        ctx.fillText(`${sil.durationSec.toFixed(1)}s`, x1 + 4, rulerHeight + 6);
      }
    }

    // Helper to render one mirrored waveform lane
    const drawWaveformLane = (
      track: WaveformTrackData,
      topY: number,
      laneH: number,
      peakColor: string,
      coreColor: string,
      label: string
    ) => {
      const midY = topY + laneH / 2;
      const maxAmp = laneH * 0.42;

      // Center baseline
      ctx.strokeStyle = "rgba(51, 78, 115, 0.45)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(midY) + 0.5);
      ctx.lineTo(width, Math.round(midY) + 0.5);
      ctx.stroke();

      // Silence threshold amplitude reference line (dBFS -> linear)
      const threshLinear = Math.pow(10, silenceThresholdDb / 20);
      const threshOffset = Math.max(2, Math.min(maxAmp * 0.9, threshLinear * maxAmp));
      ctx.save();
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = "rgba(245, 158, 11, 0.35)";
      ctx.beginPath();
      ctx.moveTo(0, midY - threshOffset);
      ctx.lineTo(width, midY - threshOffset);
      ctx.moveTo(0, midY + threshOffset);
      ctx.lineTo(width, midY + threshOffset);
      ctx.stroke();
      ctx.restore();

      // Draw bars at 2px pitch for studio sharpness
      const barPitch = 2.5;
      const barWidth = 1.6;
      const numBars = Math.floor(width / barPitch);
      const trackDur = Math.max(0.01, track.durationSec);

      for (let i = 0; i < numBars; i++) {
        const px = i * barPitch;
        const tStart =
          clampedScrollStart + (px / width) * visibleDurationSec;
        const tEnd =
          clampedScrollStart + ((px + barPitch) / width) * visibleDurationSec;
        if (tStart > trackDur) break;

        const bStart = Math.max(
          0,
          Math.min(track.bins - 1, Math.floor((tStart / trackDur) * track.bins))
        );
        const bEnd = Math.max(
          bStart,
          Math.min(track.bins - 1, Math.ceil((tEnd / trackDur) * track.bins))
        );

        let peak = 0;
        let maxDb = -80;
        for (let b = bStart; b <= bEnd; b++) {
          if (track.peaks[b] > peak) peak = track.peaks[b];
          if (track.rmsDb[b] > maxDb) maxDb = track.rmsDb[b];
        }

        const isBinSilent = maxDb <= silenceThresholdDb;
        const hPeak = Math.max(1.5, peak * maxAmp);
        const rmsLin = maxDb > -79 ? Math.pow(10, maxDb / 20) : 0;
        const hCore = Math.max(1, rmsLin * maxAmp);

        // Outer peak bar
        ctx.fillStyle = isBinSilent ? "rgba(148, 163, 184, 0.32)" : peakColor;
        ctx.fillRect(px, midY - hPeak, barWidth, hPeak * 2);

        // Inner brighter RMS core for voiced speech
        if (!isBinSilent) {
          ctx.fillStyle = coreColor;
          ctx.fillRect(px, midY - hCore, barWidth, hCore * 2);
        }
      }

      // Unboxed corner lane label
      ctx.fillStyle = "rgba(10, 19, 36, 0.72)";
      ctx.fillRect(6, topY + 4, ctx.measureText(label).width + 10, 15);
      ctx.fillStyle = "#CBD5E1";
      ctx.font = '600 9.5px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillText(label, 11, topY + 6);
    };

    if (isDualView && waveform?.original && waveform?.dubbed) {
      const halfH = Math.floor(waveHeight / 2);
      drawWaveformLane(
        waveform.original,
        rulerHeight,
        halfH,
        "rgba(34, 211, 238, 0.55)",
        "#22D3EE",
        uiLang === "km" ? "សំឡេងដើម" : "Original Audio"
      );
      // Divider between lanes
      ctx.strokeStyle = "#1E3252";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, rulerHeight + halfH + 0.5);
      ctx.lineTo(width, rulerHeight + halfH + 0.5);
      ctx.stroke();

      drawWaveformLane(
        waveform.dubbed,
        rulerHeight + halfH,
        waveHeight - halfH,
        "rgba(52, 211, 153, 0.55)",
        "#34D399",
        uiLang === "km" ? "សំឡេងបញ្ចូល AI" : "AI Dubbed Voice"
      );
    } else if (primaryAnalysisTrack) {
      const isDub = primaryAnalysisTrack.track === "dubbed";
      drawWaveformLane(
        primaryAnalysisTrack,
        rulerHeight,
        waveHeight,
        isDub ? "rgba(52, 211, 153, 0.55)" : "rgba(34, 211, 238, 0.55)",
        isDub ? "#34D399" : "#22D3EE",
        isDub
          ? uiLang === "km"
            ? "សំឡេងបញ្ចូល AI"
            : "AI Dubbed Voice"
          : uiLang === "km"
            ? "សំឡេងដើម"
            : "Original Audio"
      );
    }

    // 4. Subtitle Segment Lane
    if (segmentLaneHeight > 0) {
      const laneTop = rulerHeight + waveHeight;
      ctx.fillStyle = "#0A1426";
      ctx.fillRect(0, laneTop, width, segmentLaneHeight);
      ctx.strokeStyle = "#1E3252";
      ctx.beginPath();
      ctx.moveTo(0, laneTop + 0.5);
      ctx.lineTo(width, laneTop + 0.5);
      ctx.stroke();

      segments.forEach((seg, idx) => {
        if (seg.endSec < clampedScrollStart || seg.startSec > visibleEndSec) {
          return;
        }
        const x1 = Math.max(0, timeToX(seg.startSec));
        const x2 = Math.min(width, timeToX(seg.endSec));
        const segW = Math.max(3, x2 - x1);
        const isActive =
          seg.id === selectedSegmentId ||
          (currentTimeSec >= seg.startSec && currentTimeSec <= seg.endSec);

        ctx.fillStyle = isActive
          ? "rgba(34, 211, 238, 0.28)"
          : "rgba(30, 50, 82, 0.85)";
        ctx.fillRect(x1 + 1, laneTop + 4, Math.max(2, segW - 2), segmentLaneHeight - 8);

        ctx.strokeStyle = isActive ? "#22D3EE" : "#334E73";
        ctx.lineWidth = 1;
        ctx.strokeRect(
          x1 + 1.5,
          laneTop + 4.5,
          Math.max(1, segW - 3),
          segmentLaneHeight - 9
        );

        if (segW >= 26) {
          ctx.fillStyle = isActive ? "#ECFEFF" : "#CBD5E1";
          ctx.font = '600 9.5px "JetBrains Mono", ui-monospace, monospace';
          const text = segW >= 78 ? `#${idx + 1} ${seg.speaker}` : `#${idx + 1}`;
          ctx.save();
          ctx.beginPath();
          ctx.rect(x1 + 3, laneTop + 4, segW - 6, segmentLaneHeight - 8);
          ctx.clip();
          ctx.fillText(text, x1 + 5, laneTop + 9);
          ctx.restore();
        }
      });
    }

    // 5. Hover Crosshair
    if (hoverInfo && hoverInfo.x >= 0 && hoverInfo.x <= width) {
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = "rgba(226, 232, 240, 0.45)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(hoverInfo.x) + 0.5, rulerHeight);
      ctx.lineTo(Math.round(hoverInfo.x) + 0.5, height);
      ctx.stroke();
      ctx.restore();
    }

    // 6. Active Playhead
    const playX = timeToX(currentTimeSec);
    if (playX >= -2 && playX <= width + 2) {
      ctx.strokeStyle = "#F8FAFC";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(playX, 0);
      ctx.lineTo(playX, height);
      ctx.stroke();

      // Playhead ruler cap
      ctx.fillStyle = "#22D3EE";
      ctx.beginPath();
      ctx.moveTo(playX - 5, 0);
      ctx.lineTo(playX + 5, 0);
      ctx.lineTo(playX, 8);
      ctx.closePath();
      ctx.fill();
    }
  }, [
    canvasWidth,
    totalCanvasHeight,
    rulerHeight,
    waveHeight,
    segmentLaneHeight,
    clampedScrollStart,
    visibleDurationSec,
    visibleEndSec,
    silentIntervals,
    selectedSilenceId,
    silenceThresholdDb,
    isDualView,
    waveform,
    primaryAnalysisTrack,
    segments,
    selectedSegmentId,
    currentTimeSec,
    hoverInfo,
    uiLang,
  ]);

  const pointerEventToTime = (clientX: number): { x: number; timeSec: number } => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, timeSec: 0 };
    const rect = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const timeSec =
      clampedScrollStart + (x / Math.max(1, rect.width)) * visibleDurationSec;
    return { x, timeSec: Math.max(0, Math.min(totalDurationSec, timeSec)) };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const { timeSec } = pointerEventToTime(e.clientX);

    // Check if user clicked inside Subtitle Segment Lane
    if (segmentLaneHeight > 0 && y >= rulerHeight + waveHeight) {
      const idx = segments.findIndex(
        (s) => timeSec >= s.startSec && timeSec <= s.endSec
      );
      if (idx >= 0) {
        const seg = segments[idx];
        onSelectSegment?.(seg, idx);
        seekToTime(seg.startSec);
        return;
      }
    }

    // Check if user clicked inside a Silent Interval band
    const clickedSilence = silentIntervals.find(
      (s) => timeSec >= s.startSec && timeSec <= s.endSec
    );
    setSelectedSilenceId(clickedSilence ? clickedSilence.id : null);

    isScrubbingRef.current = true;
    canvas.setPointerCapture(e.pointerId);
    seekToTime(timeSec);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, timeSec } = pointerEventToTime(e.clientX);
    let db: number | null = null;
    if (primaryAnalysisTrack && primaryAnalysisTrack.durationSec > 0) {
      const bin = Math.max(
        0,
        Math.min(
          primaryAnalysisTrack.bins - 1,
          Math.floor(
            (timeSec / primaryAnalysisTrack.durationSec) *
              primaryAnalysisTrack.bins
          )
        )
      );
      db = primaryAnalysisTrack.rmsDb[bin] ?? null;
    }
    const isSilent = db !== null && db <= silenceThresholdDb;
    setHoverInfo({ timeSec, db, isSilent, x });

    if (isScrubbingRef.current) {
      seekToTime(timeSec);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isScrubbingRef.current) {
      isScrubbingRef.current = false;
      try {
        canvasRef.current?.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if not captured
      }
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const { timeSec } = pointerEventToTime(e.clientX);
      const factor = e.deltaY < 0 ? 1.25 : 0.8;
      handleZoomChange(zoom * factor, timeSec);
    } else if (zoom > 1.01 && Math.abs(e.deltaX) + Math.abs(e.deltaY) > 0) {
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      const panSec = (delta / Math.max(1, canvasWidth)) * visibleDurationSec * 0.6;
      setScrollStartSec((prev) =>
        Math.max(0, Math.min(maxScrollSec, prev + panSec))
      );
    }
  };

  const hasAnyTrack = Boolean(waveform?.original || waveform?.dubbed);

  return (
    <section
      aria-label={
        uiLang === "km"
          ? "រលកសំឡេង និងចន្លោះស្ងាត់"
          : "Interactive Audio Waveform & Silence Inspector"
      }
      className="rounded-2xl border border-[#1E3252] bg-[#0D182C] p-4 space-y-3"
    >
      {/* Hidden synchronized audio element for direct track auditioning */}
      {playableAudioUrl && (
        <audio
          ref={audioRef}
          src={playableAudioUrl}
          muted={isMuted}
          preload="metadata"
          onEnded={() => setIsPlaying(false)}
          onPause={() => setIsPlaying(false)}
          className="hidden"
        />
      )}

      {/* Header Row: Title + Unboxed Quantitative Readouts + Track Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1E3252] pb-3">
        <div className="min-w-0">
          <h3 className="text-xs font-bold text-white sm:text-sm">
            {uiLang === "km"
              ? "រលកសំឡេង និងការរកចន្លោះស្ងាត់ (Audio Waveform Timeline)"
              : "Audio Waveform & Silence Timeline"}
          </h3>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono-num text-[11px] text-slate-400">
            <span className="text-cyan-300 font-semibold">
              {formatTimecode(currentTimeSec)} / {formatTimecode(totalDurationSec)}
            </span>
            <span aria-hidden="true">·</span>
            <span className="text-amber-300">
              {silentIntervals.length}{" "}
              {uiLang === "km" ? "ចន្លោះស្ងាត់" : "silent intervals"} (
              {totalSilentSec.toFixed(1)}s)
            </span>
            {primaryAnalysisTrack && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  Avg {primaryAnalysisTrack.meanDb.toFixed(1)} dB / Peak{" "}
                  {primaryAnalysisTrack.peakDb.toFixed(1)} dB
                </span>
              </>
            )}
            {hoverInfo && hoverInfo.db !== null && (
              <>
                <span aria-hidden="true">·</span>
                <span
                  className={
                    hoverInfo.isSilent ? "text-amber-300" : "text-slate-200"
                  }
                >
                  {formatTimecode(hoverInfo.timeSec)} ({hoverInfo.db.toFixed(1)}{" "}
                  dB ·{" "}
                  {hoverInfo.isSilent
                    ? uiLang === "km"
                      ? "ស្ងាត់"
                      : "Silence"
                    : uiLang === "km"
                      ? "មានសំឡេង"
                      : "Voice"}
                  )
                </span>
              </>
            )}
          </div>
        </div>

        {/* Segmented Track Mode Control */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            role="group"
            aria-label="Audio track display mode"
            className="inline-flex items-center rounded-lg border border-[#243B61] bg-[#070E1B] p-0.5 text-[11px]"
          >
            <button
              type="button"
              disabled={!waveform?.original}
              onClick={() => setTrackMode("original")}
              className={`rounded-md px-2.5 py-1 font-semibold whitespace-nowrap transition-colors disabled:opacity-40 ${
                trackMode === "original"
                  ? "bg-cyan-500/20 text-cyan-200"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {uiLang === "km" ? "សំឡេងដើម" : "Original"}
            </button>
            <button
              type="button"
              disabled={!waveform?.dubbed}
              onClick={() => setTrackMode("dubbed")}
              className={`rounded-md px-2.5 py-1 font-semibold whitespace-nowrap transition-colors disabled:opacity-40 ${
                trackMode === "dubbed"
                  ? "bg-emerald-500/20 text-emerald-200"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {uiLang === "km" ? "សំឡេង AI" : "Dubbed"}
            </button>
            <button
              type="button"
              disabled={!waveform?.original || !waveform?.dubbed}
              onClick={() => setTrackMode("both")}
              className={`rounded-md px-2.5 py-1 font-semibold whitespace-nowrap transition-colors disabled:opacity-40 ${
                trackMode === "both"
                  ? "bg-[#15243D] text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {uiLang === "km" ? "ប្រៀបធៀប" : "Dual"}
            </button>
          </div>

          <button
            type="button"
            onClick={() => setReloadTick((n) => n + 1)}
            title={uiLang === "km" ? "វិភាគរលកសំឡេងម្តងទៀត" : "Re-analyze waveform"}
            aria-label="Re-analyze waveform"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#243B61] bg-[#15243D] text-slate-300 hover:border-cyan-400/50 hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Transport, Silence Threshold, Zoom, and Snap Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Playback + Silence Jump */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={!playableAudioUrl}
            onClick={togglePlay}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-cyan-500/20 border border-cyan-400/40 px-3 py-1 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/30 disabled:opacity-40 whitespace-nowrap"
          >
            {isPlaying ? (
              <Pause className="h-3.5 w-3.5" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            <span>
              {isPlaying
                ? uiLang === "km"
                  ? "ផ្អាក"
                  : "Pause"
                : uiLang === "km"
                  ? "ចាក់ស្តាប់"
                  : "Play"}
            </span>
          </button>

          <button
            type="button"
            disabled={!playableAudioUrl}
            onClick={() => setIsMuted((m) => !m)}
            aria-label={isMuted ? "Unmute waveform audio" : "Mute waveform audio"}
            className="inline-flex h-[34px] w-[34px] items-center justify-center rounded-lg border border-[#243B61] bg-[#15243D] text-slate-300 hover:border-cyan-400/50 hover:text-white disabled:opacity-40"
          >
            {isMuted ? (
              <VolumeX className="h-3.5 w-3.5 text-rose-300" />
            ) : (
              <Volume2 className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            disabled={silentIntervals.length === 0}
            onClick={() => jumpToSilence("prev")}
            title={uiLang === "km" ? "ទៅចន្លោះស្ងាត់មុន" : "Previous silence interval"}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#243B61] bg-[#15243D] px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:border-amber-400/50 disabled:opacity-40 whitespace-nowrap"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            <span>{uiLang === "km" ? "ស្ងាត់មុន" : "Prev Gap"}</span>
          </button>

          <button
            type="button"
            disabled={silentIntervals.length === 0}
            onClick={() => jumpToSilence("next")}
            title={uiLang === "km" ? "ទៅចន្លោះស្ងាត់បន្ទាប់" : "Next silence interval"}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#243B61] bg-[#15243D] px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:border-amber-400/50 disabled:opacity-40 whitespace-nowrap"
          >
            <span>{uiLang === "km" ? "ស្ងាត់បន្ទាប់" : "Next Gap"}</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Silence Sensitivity Sliders */}
        <div className="flex flex-wrap items-center gap-4 text-[11px]">
          <label className="flex items-center gap-2 text-slate-300">
            <span className="whitespace-nowrap">
              {uiLang === "km" ? "កម្រិតស្ងាត់" : "Threshold"}
            </span>
            <input
              type="range"
              min={-55}
              max={-18}
              step={1}
              value={silenceThresholdDb}
              onChange={(e) => setSilenceThresholdDb(Number(e.target.value))}
              className="w-20 accent-amber-400"
            />
            <span className="w-11 text-right font-mono-num text-amber-300">
              {silenceThresholdDb} dB
            </span>
          </label>

          <label className="flex items-center gap-2 text-slate-300">
            <span className="whitespace-nowrap">
              {uiLang === "km" ? "រយៈពេលអប្បបរមា" : "Min Gap"}
            </span>
            <input
              type="range"
              min={0.2}
              max={2.0}
              step={0.05}
              value={minSilenceSec}
              onChange={(e) => setMinSilenceSec(Number(e.target.value))}
              className="w-20 accent-amber-400"
            />
            <span className="w-10 text-right font-mono-num text-amber-300">
              {minSilenceSec.toFixed(2)}s
            </span>
          </label>
        </div>

        {/* Zoom + Snap to Silence */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={zoom <= 1.01}
            onClick={() => handleZoomChange(zoom / 1.5)}
            aria-label="Zoom out timeline"
            className="inline-flex h-[34px] w-[34px] items-center justify-center rounded-lg border border-[#243B61] bg-[#15243D] text-slate-300 hover:border-cyan-400/50 hover:text-white disabled:opacity-40"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="w-10 text-center font-mono-num text-[11px] font-semibold text-slate-300">
            {zoom.toFixed(1)}x
          </span>
          <button
            type="button"
            disabled={zoom >= 12}
            onClick={() => handleZoomChange(zoom * 1.5)}
            aria-label="Zoom in timeline"
            className="inline-flex h-[34px] w-[34px] items-center justify-center rounded-lg border border-[#243B61] bg-[#15243D] text-slate-300 hover:border-cyan-400/50 hover:text-white disabled:opacity-40"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>

          {onUpdateSegments && segments.length > 0 && (
            <button
              type="button"
              disabled={silentIntervals.length === 0}
              onClick={handleSnapSegmentsToSilence}
              title={
                uiLang === "km"
                  ? "តម្រឹមចំណុចចាប់ផ្តើម និងបញ្ចប់នៃអក្សររត់ឱ្យត្រូវនឹងចន្លោះស្ងាត់"
                  : "Snap subtitle segment edges within ±0.45s to detected silent intervals"
              }
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40 whitespace-nowrap"
            >
              <Magnet className="h-3.5 w-3.5" />
              <span>
                {uiLang === "km" ? "តម្រឹមតាមចន្លោះស្ងាត់" : "Snap to Silence"}
              </span>
            </button>
          )}

          {preSnapSegments && onUpdateSegments && (
            <button
              type="button"
              onClick={handleUndoSnap}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#243B61] bg-[#15243D] px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:border-cyan-400/50 whitespace-nowrap"
            >
              <RotateCcw className="h-3 w-3" />
              <span>{uiLang === "km" ? "ត្រឡប់ដើម" : "Undo"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Interactive Waveform Canvas Well */}
      <div
        ref={containerRef}
        className="relative overflow-hidden rounded-xl border border-[#1E3252] bg-[#070E1B]"
      >
        {loading && !hasAnyTrack ? (
          <div
            style={{ height: totalCanvasHeight }}
            className="flex items-center justify-center gap-2 text-xs text-slate-400"
          >
            <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
            <span>
              {uiLang === "km"
                ? "កំពុងវិភាគរលកសំឡេង និងចន្លោះស្ងាត់..."
                : "Analyzing audio waveform and silent intervals..."}
            </span>
          </div>
        ) : errorMsg ? (
          <div
            style={{ height: Math.max(108, totalCanvasHeight) }}
            className="flex flex-col items-center justify-center gap-2 px-4 text-center text-xs text-rose-200"
          >
            <p>{errorMsg}</p>
            <button
              type="button"
              onClick={() => setReloadTick((n) => n + 1)}
              className="rounded-lg border border-rose-400/40 bg-rose-500/15 px-3 py-1.5 text-[11px] font-semibold text-rose-100 hover:bg-rose-500/25"
            >
              {uiLang === "km" ? "សាកល្បងម្តងទៀត" : "Retry Analysis"}
            </button>
          </div>
        ) : !hasAnyTrack ? (
          <div
            style={{ height: 112 }}
            className="flex flex-col items-center justify-center gap-1 px-4 text-center text-xs text-slate-400"
          >
            <p>
              {uiLang === "km"
                ? "មិនមានឯកសារសំឡេងសម្រាប់បង្ហាញរលកសំឡេងទេ។ សូមនាំចូលវីដេអូដែលមានសំឡេង ឬបង្កើតសំឡេង AI ជាមុនសិន។"
                : "No audio stream detected for this project yet. Import a video with audio or synthesize an AI voice track."}
            </p>
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={() => {
              setHoverInfo(null);
              isScrubbingRef.current = false;
            }}
            onWheel={handleWheel}
            style={{ width: "100%", height: totalCanvasHeight }}
            className="block cursor-crosshair touch-none select-none"
          />
        )}
      </div>

      {/* Zoomed Horizontal Pan Slider */}
      {zoom > 1.01 && hasAnyTrack && (
        <div className="flex items-center gap-3 text-[11px] text-slate-400">
          <span className="font-mono-num shrink-0">
            {formatTimecode(clampedScrollStart)}
          </span>
          <input
            type="range"
            min={0}
            max={Math.max(0.01, maxScrollSec)}
            step={0.05}
            value={clampedScrollStart}
            onChange={(e) => setScrollStartSec(Number(e.target.value))}
            aria-label="Pan waveform timeline"
            className="w-full accent-cyan-400"
          />
          <span className="font-mono-num shrink-0">
            {formatTimecode(visibleEndSec)}
          </span>
        </div>
      )}

      {/* Pinpointed Silent Intervals Strip + Contextual Split Action */}
      {hasAnyTrack && (
        <div className="space-y-2 border-t border-[#1E3252] pt-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="font-semibold text-slate-300">
              {uiLang === "km"
                ? "ចន្លោះស្ងាត់ដែលរកឃើញ (ចុចដើម្បីលោតទៅកាន់ទីតាំង)"
                : "Detected Silent Intervals (click to inspect & jump)"}
            </span>

            {splitCandidate && onSplitSegmentAtTime && (
              <button
                type="button"
                onClick={() => {
                  onSplitSegmentAtTime(
                    splitCandidate.index,
                    splitCandidate.splitTimeSec
                  );
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25 whitespace-nowrap"
              >
                <Scissors className="h-3 w-3" />
                <span>
                  {uiLang === "km"
                    ? `បំបែកផ្នែក #${splitCandidate.index + 1} ត្រង់ ${formatTimecode(
                        splitCandidate.splitTimeSec
                      )}`
                    : `Split Segment #${splitCandidate.index + 1} at ${formatTimecode(
                        splitCandidate.splitTimeSec
                      )}`}
                </span>
              </button>
            )}
          </div>

          {silentIntervals.length === 0 ? (
            <p className="text-[11px] text-slate-400">
              {uiLang === "km"
                ? "មិនមានចន្លោះស្ងាត់នៅកម្រិត dB បច្ចុប្បន្នទេ។ សាកល្បងបង្កើន «កម្រិតស្ងាត់» ឬបន្ថយ «រយៈពេលអប្បបរមា»។"
                : "No silent intervals detected at current threshold. Raise Threshold dB or lower Min Gap to capture shorter pauses."}
            </p>
          ) : (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {silentIntervals.slice(0, 40).map((sil, i) => {
                const active = sil.id === selectedSilenceId;
                return (
                  <button
                    key={sil.id}
                    type="button"
                    onClick={() => {
                      setSelectedSilenceId(sil.id);
                      seekToTime(sil.startSec);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono-num text-[11px] whitespace-nowrap shrink-0 transition-colors ${
                      active
                        ? "border-amber-400 bg-amber-500/20 text-amber-100"
                        : "border-[#243B61] bg-[#15243D] text-slate-300 hover:border-amber-400/50 hover:text-amber-100"
                    }`}
                  >
                    <span className="text-amber-300 font-semibold">
                      #{i + 1}
                    </span>
                    <span>
                      {formatTimecode(sil.startSec)}–{formatTimecode(sil.endSec)}
                    </span>
                    <span className="text-slate-400">
                      ({sil.durationSec.toFixed(2)}s)
                    </span>
                  </button>
                );
              })}
              {silentIntervals.length > 40 && (
                <span className="px-2 font-mono-num text-[11px] text-slate-400 whitespace-nowrap">
                  +{silentIntervals.length - 40} more
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
