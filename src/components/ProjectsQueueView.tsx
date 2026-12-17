import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Clapperboard,
  CloudUpload,
  Download,
  Edit3,
  ExternalLink,
  FileText,
  FolderSearch,
  FolderUp,
  Loader2,
  LocateFixed,
  Pause,
  Play,
  RefreshCw,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import { formatBytes, formatDuration } from "../i18n/strings";
import { exportProjectFileToDrive } from "../services/googleDrive";
import { ProcessingStatus, ProjectRecord, StudioSubTab, UiLang } from "../types";
import { fetchJsonWithRetry } from "../utils/safeFetchJson";
import { GoogleSignInButton } from "./GoogleSignInButton";

interface ProjectsQueueViewProps {
  uiLang: UiLang;
  projects: ProjectRecord[];
  activeProjectId: string | null;
  queueRunning: boolean;
  queuePaused: boolean;
  uploading: boolean;
  onUploadFiles: (files: FileList | File[]) => Promise<void>;
  onStartQueue: () => void;
  onPauseQueue: () => void;
  onResumeQueue: () => void;
  onCancelProject: (projectId: string) => void;
  onRetryFailed: () => void;
  onRetryProject: (projectId: string) => void;
  onReorder: (projectId: string, direction: "up" | "down") => void;
  onRemoveProject: (projectId: string) => void;
  onRemoveAll: () => void;
  onRenameProject: (projectId: string, newTitle: string) => Promise<void>;
  onOpenInStudio: (projectId: string, subTab: StudioSubTab) => void;
  onOpenDriveModal?: () => void;
  driveAccessToken?: string | null;
  onRequestGoogleSignIn?: () => Promise<void>;
  onDriveExported?: (project: ProjectRecord, driveFileId: string) => void;
}

export function ProjectsQueueView({
  uiLang,
  projects,
  activeProjectId,
  queueRunning,
  queuePaused,
  uploading,
  onUploadFiles,
  onStartQueue,
  onPauseQueue,
  onResumeQueue,
  onCancelProject,
  onRetryFailed,
  onRetryProject,
  onReorder,
  onRemoveProject,
  onRemoveAll,
  onRenameProject,
  onOpenInStudio,
  onOpenDriveModal,
  driveAccessToken = null,
  onRequestGoogleSignIn,
  onDriveExported,
}: ProjectsQueueViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [logModal, setLogModal] = useState<{ title: string; text: string } | null>(
    null
  );
  const [driveExportConfirm, setDriveExportConfirm] = useState<{
    project: ProjectRecord;
    filename: string;
  } | null>(null);
  const [driveUploading, setDriveUploading] = useState(false);
  const [statusFilter, setStatusFilter] = useState<
    "all" | "processing" | "completed" | "failed"
  >("all");
  const [driveFeedback, setDriveFeedback] = useState<{
    ok: boolean;
    message: string;
    webViewLink?: string;
  } | null>(null);
  const [autoFollow, setAutoFollow] = useState(true);
  const [focusHighlightId, setFocusHighlightId] = useState<string | null>(null);

  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const lastAutoScrolledIdRef = useRef<string | null>(null);
  const pendingScrollIdRef = useRef<string | null>(null);

  const failedCount = projects.filter((p) => p.status === "Failed").length;
  const waitingCount = projects.filter((p) => p.status === "Waiting").length;

  function isProcessingStatus(status: ProcessingStatus) {
    return (
      status !== "Waiting" &&
      status !== "Completed" &&
      status !== "Failed" &&
      status !== "Cancelled"
    );
  }

  function matchesStatusFilter(
    status: ProcessingStatus,
    filter: "all" | "processing" | "completed" | "failed"
  ) {
    if (filter === "all") return true;
    if (filter === "completed") return status === "Completed";
    if (filter === "failed") return status === "Failed" || status === "Cancelled";
    return status !== "Completed" && status !== "Failed" && status !== "Cancelled";
  }

  const filterCounts = useMemo(
    () => ({
      all: projects.length,
      processing: projects.filter((p) =>
        matchesStatusFilter(p.status, "processing")
      ).length,
      completed: projects.filter((p) =>
        matchesStatusFilter(p.status, "completed")
      ).length,
      failed: projects.filter((p) => matchesStatusFilter(p.status, "failed"))
        .length,
    }),
    [projects]
  );

  const filteredProjects = useMemo(
    () => projects.filter((p) => matchesStatusFilter(p.status, statusFilter)),
    [projects, statusFilter]
  );

  const activeProcessingProject = useMemo(
    () => projects.find((p) => isProcessingStatus(p.status)) || null,
    [projects]
  );

  const isActiveVisibleInFilter = useMemo(
    () =>
      Boolean(
        activeProcessingProject &&
          filteredProjects.some((p) => p.id === activeProcessingProject.id)
      ),
    [activeProcessingProject, filteredProjects]
  );

  const scrollToProjectCard = useCallback((projectId: string) => {
    const el = cardRefs.current[projectId];
    if (!el) return;
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({
      behavior: prefersReducedMotion ? "auto" : "smooth",
      block: "center",
      inline: "nearest",
    });
    setFocusHighlightId(projectId);
  }, []);

  // Clear brief arrival ring highlight cleanly after transition settles
  useEffect(() => {
    if (!focusHighlightId) return;
    const timer = window.setTimeout(() => {
      setFocusHighlightId((current) =>
        current === focusHighlightId ? null : current
      );
    }, 1600);
    return () => window.clearTimeout(timer);
  }, [focusHighlightId]);

  // Smoothly auto-scroll whenever the active processing item changes while Auto-Follow is on
  useEffect(() => {
    const activeId = activeProcessingProject?.id ?? null;
    if (!activeId) {
      lastAutoScrolledIdRef.current = null;
      return;
    }
    if (!autoFollow || !isActiveVisibleInFilter) return;
    if (lastAutoScrolledIdRef.current === activeId) return;

    lastAutoScrolledIdRef.current = activeId;
    const rafId = window.requestAnimationFrame(() => {
      scrollToProjectCard(activeId);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [
    activeProcessingProject?.id,
    autoFollow,
    isActiveVisibleInFilter,
    scrollToProjectCard,
  ]);

  // Fulfill deferred scroll when switching filter tabs via "Jump to Active"
  useEffect(() => {
    const targetId = pendingScrollIdRef.current;
    if (!targetId) return;
    if (!filteredProjects.some((p) => p.id === targetId)) return;
    pendingScrollIdRef.current = null;
    const rafId = window.requestAnimationFrame(() => {
      scrollToProjectCard(targetId);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [filteredProjects, scrollToProjectCard]);

  function handleJumpToActive() {
    if (!activeProcessingProject) return;
    lastAutoScrolledIdRef.current = activeProcessingProject.id;
    if (!isActiveVisibleInFilter) {
      pendingScrollIdRef.current = activeProcessingProject.id;
      setStatusFilter("all");
      return;
    }
    scrollToProjectCard(activeProcessingProject.id);
  }

  function handleToggleAutoFollow() {
    setAutoFollow((prev) => {
      const next = !prev;
      if (next && activeProcessingProject) {
        lastAutoScrolledIdRef.current = activeProcessingProject.id;
        if (!isActiveVisibleInFilter) {
          pendingScrollIdRef.current = activeProcessingProject.id;
          setStatusFilter("all");
        } else {
          window.requestAnimationFrame(() => {
            scrollToProjectCard(activeProcessingProject.id);
          });
        }
      }
      return next;
    });
  }

  async function handleViewLog(proj: ProjectRecord) {
    try {
      const { data } = await fetchJsonWithRetry<{ log?: string; error?: string }>(
        `/api/projects/${proj.id}/log`
      );
      setLogModal({
        title: `${proj.title} · Processing_Log.txt`,
        text: data.log || data.error || "No log entries recorded yet.",
      });
    } catch (err) {
      setLogModal({
        title: `${proj.title} · Processing_Log.txt`,
        text: err instanceof Error ? err.message : "Failed to load log.",
      });
    }
  }

  async function handleConfirmDriveExport() {
    if (!driveExportConfirm || !driveAccessToken) return;
    setDriveUploading(true);
    setDriveFeedback(null);
    try {
      const uploaded = await exportProjectFileToDrive(
        driveAccessToken,
        driveExportConfirm.project.id,
        driveExportConfirm.filename
      );
      onDriveExported?.(driveExportConfirm.project, uploaded.id);
      setDriveFeedback({
        ok: true,
        message:
          uiLang === "km"
            ? `បានបញ្ជូន "${uploaded.name}" ទៅ Google Drive រួចរាល់។`
            : `Uploaded "${uploaded.name}" to Google Drive.`,
        webViewLink: uploaded.webViewLink,
      });
      setDriveExportConfirm(null);
    } catch (err) {
      setDriveFeedback({
        ok: false,
        message:
          err instanceof Error ? err.message : "Failed to upload to Google Drive.",
      });
      setDriveExportConfirm(null);
    } finally {
      setDriveUploading(false);
    }
  }

  function statusColor(status: ProjectRecord["status"]) {
    if (status === "Completed") return "text-emerald-400";
    if (status === "Failed") return "text-rose-400";
    if (status === "Cancelled") return "text-amber-400";
    if (status === "Waiting") return "text-slate-300";
    return "text-cyan-300";
  }

  function estimateRemaining(proj: ProjectRecord): string {
    if (proj.progress <= 0 || proj.progress >= 100) return "";
    const dur = proj.videoMeta?.durationSec || 30;
    const estTotalSec = Math.max(15, dur * 1.4);
    const remSec = Math.max(2, Math.round((estTotalSec * (100 - proj.progress)) / 100));
    return `~${remSec}s`;
  }

  return (
    <div className="space-y-5">
      {/* Header & Queue Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#1E3252] bg-[#0D182C] p-5">
        <div>
          <h1 className="text-lg font-bold text-white sm:text-xl">
            {uiLang === "km"
              ? "គ្រប់គ្រងគម្រោង និងជួរដំណើរការវីដេអូ"
              : "Video Queue & Output Manager"}
          </h1>
          <p className="mt-0.5 text-xs text-slate-400">
            {uiLang === "km"
              ? "នាំចូលវីដេអូមួយ ឬច្រើន រៀបចំលំដាប់ និងដំណើរការបកប្រែដោយស្វ័យប្រវត្តិ។"
              : "Import single/multiple videos, reorder queue, run batch dubbing, and manage KIKSMA_OUTPUT."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!queueRunning ? (
            <button
              type="button"
              onClick={onStartQueue}
              disabled={waitingCount === 0}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5" />
              <span>
                {uiLang === "km"
                  ? `ចាប់ផ្តើមដំណើរការ (${waitingCount})`
                  : `Start Queue (${waitingCount})`}
              </span>
            </button>
          ) : queuePaused ? (
            <button
              type="button"
              onClick={onResumeQueue}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{uiLang === "km" ? "បន្តដំណើរការ" : "Resume"}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onPauseQueue}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-500/15 px-4 py-2 text-xs font-bold text-amber-300 hover:bg-amber-500/25 whitespace-nowrap"
            >
              <Pause className="h-3.5 w-3.5" />
              <span>{uiLang === "km" ? "ផ្អាកជួរ" : "Pause"}</span>
            </button>
          )}

          {failedCount > 0 && (
            <button
              type="button"
              onClick={onRetryFailed}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-cyan-500/40 bg-[#15243D] px-3.5 py-2 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/15 whitespace-nowrap"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>
                {uiLang === "km"
                  ? `ព្យាយាមម្តងទៀត (${failedCount})`
                  : `Retry Failed (${failedCount})`}
              </span>
            </button>
          )}

          {projects.length > 0 && (
            <button
              type="button"
              onClick={onRemoveAll}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{uiLang === "km" ? "លុបទាំងអស់" : "Remove All"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Drag & Drop / Multi-Video Import Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (e.dataTransfer.files?.length) {
            onUploadFiles(e.dataTransfer.files);
          }
        }}
        className={`rounded-2xl border-2 border-dashed p-6 text-center transition-colors ${
          dragOver
            ? "border-cyan-400 bg-cyan-500/10"
            : "border-[#243B61] bg-[#0D182C]"
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="video/*"
          onChange={(e) => {
            if (e.target.files?.length) onUploadFiles(e.target.files);
            e.target.value = "";
          }}
          className="hidden"
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          webkitdirectory=""
          accept="video/*"
          onChange={(e) => {
            if (e.target.files?.length) onUploadFiles(e.target.files);
            e.target.value = "";
          }}
          className="hidden"
        />

        <div className="flex flex-col items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#15243D] text-cyan-400">
            <Upload className="h-5 w-5" />
          </div>
          <div>
            <p className="text-sm font-semibold text-white">
              {uploading
                ? uiLang === "km"
                  ? "កំពុងផ្ទុកឡើង និងវិភាគវីដេអូតាម FFprobe..."
                  : "Uploading & inspecting video via FFprobe..."
                : uiLang === "km"
                  ? "ទម្លាក់វីដេអូនៅទីនេះ ឬជ្រើសរើសឯកសារ (MP4, MOV, WebM, MKV)"
                  : "Drag & drop videos here or select single/multiple videos"}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {uiLang === "km"
                ? "បង្កើតថតគម្រោងស្វ័យប្រវត្តិនៅក្នុង KIKSMA_OUTPUT/<Title>/"
                : "Automatically creates safe folders in KIKSMA_OUTPUT/<Title>/"}
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2.5 pt-1">
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-[#15243D] border border-[#243B61] px-4 py-2 text-xs font-semibold text-cyan-200 hover:border-cyan-400/50 hover:text-white disabled:opacity-50"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>
                {uiLang === "km"
                  ? "នាំចូលវីដេអូ (មួយ ឬច្រើន)"
                  : "Import Single / Multiple"}
              </span>
            </button>
            <button
              type="button"
              disabled={uploading}
              onClick={() => folderInputRef.current?.click()}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-[#15243D] border border-[#243B61] px-4 py-2 text-xs font-semibold text-slate-200 hover:border-cyan-400/50 disabled:opacity-50"
            >
              <FolderUp className="h-3.5 w-3.5" />
              <span>{uiLang === "km" ? "នាំចូលថតវីដេអូ" : "Import Folder"}</span>
            </button>
            {onOpenDriveModal && (
              <button
                type="button"
                disabled={uploading}
                onClick={onOpenDriveModal}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-cyan-400/40 bg-cyan-500/15 px-4 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
              >
                <FolderSearch className="h-3.5 w-3.5" />
                <span>
                  {uiLang === "km"
                    ? "Google Picker / Drive"
                    : "Google Picker / Drive Import"}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>

      {driveFeedback && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-xs font-medium ${
            driveFeedback.ok
              ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
              : "border-rose-500/40 bg-rose-500/15 text-rose-200"
          }`}
        >
          <span>{driveFeedback.message}</span>
          {driveFeedback.webViewLink && (
            <a
              href={driveFeedback.webViewLink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/40 bg-[#0D182C] px-2.5 py-1 text-[11px] font-bold text-emerald-200 hover:text-white"
            >
              <ExternalLink className="h-3 w-3" />
              <span>Open in Drive</span>
            </a>
          )}
        </div>
      )}

      {/* Status Filtering Tabs & Auto-Follow Active Controls */}
      {projects.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#1E3252] bg-[#0D182C] p-2.5">
          <div
            role="tablist"
            aria-label={
              uiLang === "km"
                ? "ត្រងតាមស្ថានភាពគម្រោង"
                : "Filter projects by status"
            }
            className="flex flex-wrap items-center gap-2"
          >
            {(
              [
                {
                  id: "all" as const,
                  label: uiLang === "km" ? "ទាំងអស់" : "All",
                  count: filterCounts.all,
                  activeClass: "border-cyan-400/50 bg-[#15243D] text-cyan-200",
                },
                {
                  id: "processing" as const,
                  label: uiLang === "km" ? "កំពុងដំណើរការ" : "Processing",
                  count: filterCounts.processing,
                  activeClass: "border-cyan-400/50 bg-cyan-500/15 text-cyan-200",
                },
                {
                  id: "completed" as const,
                  label: uiLang === "km" ? "បានបញ្ចប់" : "Completed",
                  count: filterCounts.completed,
                  activeClass:
                    "border-emerald-400/50 bg-emerald-500/15 text-emerald-200",
                },
                {
                  id: "failed" as const,
                  label: uiLang === "km" ? "បរាជ័យ" : "Failed",
                  count: filterCounts.failed,
                  activeClass: "border-rose-400/50 bg-rose-500/15 text-rose-200",
                },
              ]
            ).map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStatusFilter(tab.id)}
                  className={`inline-flex min-h-[36px] items-center gap-2 rounded-xl border px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                    active
                      ? tab.activeClass
                      : "border-transparent text-slate-300 hover:bg-[#15243D]/70 hover:text-white"
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="font-mono-num tabular-nums text-[11px] opacity-85">
                    ({tab.count})
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeProcessingProject && (
              <button
                type="button"
                onClick={handleJumpToActive}
                className="inline-flex min-h-[36px] max-w-[260px] items-center gap-2 rounded-xl border border-cyan-400/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-200 transition-colors hover:bg-cyan-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/70"
              >
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-cyan-300" />
                <span className="truncate">{activeProcessingProject.title}</span>
                <span className="font-mono-num tabular-nums text-[11px] text-cyan-300 shrink-0">
                  {activeProcessingProject.progress}%
                </span>
              </button>
            )}

            <button
              type="button"
              aria-pressed={autoFollow}
              onClick={handleToggleAutoFollow}
              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/70 ${
                autoFollow
                  ? "border-cyan-400/50 bg-[#15243D] text-cyan-200"
                  : "border-[#243B61] bg-transparent text-slate-400 hover:text-slate-200"
              }`}
            >
              <LocateFixed className="h-3.5 w-3.5 shrink-0" />
              <span>
                {uiLang === "km"
                  ? autoFollow
                    ? "តាមដានស្វ័យប្រវត្តិ"
                    : "តាមដាន៖ បិទ"
                  : autoFollow
                    ? "Auto-Follow"
                    : "Auto-Follow Off"}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Video Queue Cards */}
      <div className="space-y-3.5">
        {projects.length > 0 && filteredProjects.length === 0 ? (
          <div className="rounded-2xl border border-[#1E3252] bg-[#0D182C] p-10 text-center space-y-3">
            <p className="text-xs text-slate-400">
              {uiLang === "km"
                ? "មិនមានគម្រោងនៅក្នុងស្ថានភាពនេះទេ។"
                : "No projects match this status filter."}
            </p>
            <button
              type="button"
              onClick={() => setStatusFilter("all")}
              className="inline-flex min-h-[36px] items-center rounded-xl border border-[#243B61] bg-[#15243D] px-4 py-1.5 text-xs font-semibold text-cyan-200 hover:border-cyan-400/50"
            >
              {uiLang === "km" ? "បង្ហាញគម្រោងទាំងអស់" : "Show All Projects"}
            </button>
          </div>
        ) : (
          filteredProjects.map((proj) => {
          const fullIndex = projects.findIndex((p) => p.id === proj.id);
          const isSelected = proj.id === activeProjectId;
          const isActiveProcessing = isProcessingStatus(proj.status);
          const isFocusHighlighted = focusHighlightId === proj.id;

          return (
            <div
              key={proj.id}
              ref={(el) => {
                cardRefs.current[proj.id] = el;
              }}
              data-active-processing={isActiveProcessing ? "true" : undefined}
              className={`rounded-2xl border p-4 sm:p-5 scroll-mt-24 transition-all duration-300 ${
                isActiveProcessing
                  ? isFocusHighlighted
                    ? "border-cyan-300 bg-[#122442] ring-2 ring-cyan-400/60 shadow-lg shadow-cyan-950/50"
                    : "border-cyan-400/75 bg-[#10203B] ring-1 ring-cyan-400/35 shadow-md shadow-cyan-950/40"
                  : isSelected
                    ? "border-cyan-400/60 bg-[#0D182C]"
                    : "border-[#1E3252] bg-[#0D182C]"
              }`}
            >
              <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                {/* Thumbnail + Metadata */}
                <div className="flex items-start gap-4 min-w-0 flex-1">
                  <div
                    className={`relative h-20 w-32 shrink-0 overflow-hidden rounded-xl border bg-[#15243D] transition-colors ${
                      isActiveProcessing
                        ? "border-cyan-400/70"
                        : "border-[#1E3252]"
                    }`}
                  >
                    {proj.files.thumbnail ? (
                      <img
                        src={`/api/projects/${proj.id}/files/${proj.files.thumbnail}`}
                        alt={proj.title}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-slate-500">
                        <Clapperboard className="h-6 w-6" />
                      </div>
                    )}
                    {isActiveProcessing && (
                      <div className="absolute inset-0 flex items-center justify-center bg-[#071122]/45">
                        <Loader2 className="h-6 w-6 animate-spin text-cyan-300" />
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 flex-1 space-y-1.5">
                    {editingId === proj.id ? (
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          await onRenameProject(proj.id, renameValue);
                          setEditingId(null);
                        }}
                        className="flex items-center gap-2"
                      >
                        <input
                          type="text"
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          className="w-full max-w-xs rounded-lg border border-cyan-400 bg-[#15243D] px-2.5 py-1 text-sm text-white focus:outline-none"
                          autoFocus
                        />
                        <button
                          type="submit"
                          className="rounded-lg bg-emerald-500 px-3 py-1 text-xs font-bold text-slate-950"
                        >
                          Save
                        </button>
                      </form>
                    ) : (
                      <div className="flex items-center gap-2">
                        <h3 className="truncate text-sm font-bold text-white sm:text-base">
                          {proj.title}
                        </h3>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(proj.id);
                            setRenameValue(proj.title);
                          }}
                          aria-label="Rename project"
                          className="rounded p-1 text-slate-400 hover:bg-[#15243D] hover:text-cyan-300"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 font-mono-num text-xs text-slate-400">
                      <span>{proj.videoMeta?.resolutionLabel || "HD"}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {formatDuration(proj.videoMeta?.durationSec || 0)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {formatBytes(proj.videoMeta?.fileSizeBytes || 0)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {proj.sourceLanguage} → {proj.targetLanguage.toUpperCase()}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 text-xs">
                      {isActiveProcessing && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300 shrink-0" />
                      )}
                      <span className={`font-semibold ${statusColor(proj.status)}`}>
                        {proj.status}
                      </span>
                      <span aria-hidden="true" className="text-slate-600">
                        ·
                      </span>
                      <span className="font-mono-num tabular-nums text-slate-200">
                        {proj.progress}%
                      </span>
                      {isActiveProcessing && estimateRemaining(proj) && (
                        <>
                          <span aria-hidden="true" className="text-slate-600">
                            ·
                          </span>
                          <span className="font-mono-num tabular-nums text-slate-400">
                            {estimateRemaining(proj)}
                          </span>
                        </>
                      )}
                      {isActiveProcessing && (
                        <>
                          <span aria-hidden="true" className="text-slate-600">
                            ·
                          </span>
                          <span className="font-semibold text-cyan-300">
                            {uiLang === "km"
                              ? "កំពុងដំណើរការក្នុងជួរ"
                              : "Active in Queue"}
                          </span>
                        </>
                      )}
                      {proj.errorMessage && (
                        <span className="text-rose-400">{proj.errorMessage}</span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Queue & Studio Action Controls */}
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={fullIndex <= 0}
                    onClick={() => onReorder(proj.id, "up")}
                    aria-label="Move up"
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#1E3252] bg-[#15243D] text-slate-300 hover:border-cyan-400/50 disabled:opacity-35"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={fullIndex < 0 || fullIndex === projects.length - 1}
                    onClick={() => onReorder(proj.id, "down")}
                    aria-label="Move down"
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#1E3252] bg-[#15243D] text-slate-300 hover:border-cyan-400/50 disabled:opacity-35"
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </button>

                  {isActiveProcessing && (
                    <button
                      type="button"
                      onClick={() => onCancelProject(proj.id)}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/25"
                    >
                      <Square className="h-3 w-3" />
                      <span>{uiLang === "km" ? "បោះបង់" : "Cancel"}</span>
                    </button>
                  )}

                  {(proj.status === "Failed" || proj.status === "Cancelled") && (
                    <button
                      type="button"
                      onClick={() => onRetryProject(proj.id)}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>{uiLang === "km" ? "សាកល្បងម្តងទៀត" : "Retry"}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => onOpenInStudio(proj.id, "translate")}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-cyan-500/15 border border-cyan-400/40 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
                  >
                    <span>{uiLang === "km" ? "បើកក្នុងស្ទូឌីយោ" : "Open Studio"}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleViewLog(proj)}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#1E3252] bg-[#15243D] px-2.5 py-1.5 text-xs text-slate-300 hover:text-white"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    <span>Log</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onRemoveProject(proj.id)}
                    aria-label="Delete project"
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Progress Bar */}
              <div
                className={`mt-3.5 overflow-hidden rounded-full bg-[#15243D] transition-all ${
                  isActiveProcessing ? "h-2" : "h-1.5"
                }`}
              >
                <div
                  className={`h-full transition-[width] duration-300 ease-out ${
                    proj.status === "Completed"
                      ? "bg-emerald-400"
                      : proj.status === "Failed"
                        ? "bg-rose-500"
                        : isActiveProcessing
                          ? "bg-gradient-to-r from-cyan-500 via-cyan-300 to-cyan-400"
                          : "bg-cyan-400"
                  }`}
                  style={{ width: `${proj.progress}%` }}
                />
              </div>

              {/* Available Export Files in KIKSMA_OUTPUT */}
              {(proj.files.dubbedVideo ||
                proj.files.recapVideo ||
                proj.files.subtitlesSrt ||
                proj.files.khmerVoice ||
                proj.files.recapScript) && (
                <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-[#1E3252] pt-3 text-xs">
                  <span className="text-slate-400">
                    KIKSMA_OUTPUT/{proj.folderName}/:
                  </span>
                  {proj.files.dubbedVideo && (
                    <a
                      href={`/api/projects/${proj.id}/files/${proj.files.dubbedVideo}?download=1`}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 border border-emerald-400/30 px-2.5 py-1 font-semibold text-emerald-300 hover:bg-emerald-500/25"
                    >
                      <Download className="h-3 w-3" />
                      <span>{proj.files.dubbedVideo}</span>
                    </a>
                  )}
                  {proj.files.recapVideo && (
                    <a
                      href={`/api/projects/${proj.id}/files/${proj.files.recapVideo}?download=1`}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 border border-emerald-400/30 px-2.5 py-1 font-semibold text-emerald-300 hover:bg-emerald-500/25"
                    >
                      <Download className="h-3 w-3" />
                      <span>{proj.files.recapVideo}</span>
                    </a>
                  )}
                  {proj.files.subtitlesSrt && (
                    <a
                      href={`/api/projects/${proj.id}/files/${proj.files.subtitlesSrt}?download=1`}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#15243D] border border-[#243B61] px-2.5 py-1 text-cyan-200 hover:border-cyan-400/40"
                    >
                      <Download className="h-3 w-3" />
                      <span>{proj.files.subtitlesSrt}</span>
                    </a>
                  )}
                  {proj.files.khmerVoice && (
                    <>
                      <a
                        href={`/api/projects/${encodeURIComponent(
                          proj.id
                        )}/voice-track/export?format=wav`}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#15243D] border border-[#243B61] px-2.5 py-1 text-cyan-200 hover:border-cyan-400/40 whitespace-nowrap"
                      >
                        <Download className="h-3 w-3" />
                        <span>Voice WAV</span>
                      </a>
                      <a
                        href={`/api/projects/${encodeURIComponent(
                          proj.id
                        )}/voice-track/export?format=mp3`}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 border border-emerald-400/30 px-2.5 py-1 font-semibold text-emerald-200 hover:bg-emerald-500/25 whitespace-nowrap"
                      >
                        <Download className="h-3 w-3" />
                        <span>Voice MP3</span>
                      </a>
                    </>
                  )}
                  {proj.files.recapScript && (
                    <a
                      href={`/api/projects/${proj.id}/files/${proj.files.recapScript}?download=1`}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#15243D] border border-[#243B61] px-2.5 py-1 text-cyan-200 hover:border-cyan-400/40"
                    >
                      <Download className="h-3 w-3" />
                      <span>{proj.files.recapScript}</span>
                    </a>
                  )}
                  {(proj.files.dubbedVideo ||
                    proj.files.recapVideo ||
                    proj.files.subtitlesSrt ||
                    proj.files.khmerVoice ||
                    proj.files.recapScript) && (
                    <button
                      type="button"
                      onClick={() => {
                        const targetFile =
                          proj.files.dubbedVideo ||
                          proj.files.recapVideo ||
                          proj.files.khmerVoiceMp3 ||
                          proj.files.khmerVoice ||
                          proj.files.subtitlesSrt ||
                          proj.files.recapScript;
                        if (targetFile) {
                          setDriveExportConfirm({ project: proj, filename: targetFile });
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-2.5 py-1 font-semibold text-cyan-200 hover:bg-cyan-500/25"
                    >
                      <CloudUpload className="h-3 w-3" />
                      <span>
                        {uiLang === "km" ? "រក្សាទុកក្នុង Drive" : "Save to Drive"}
                      </span>
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })
        )}
      </div>

      {/* Explicit Confirmation Modal for Saving Project Deliverable to Google Drive */}
      {driveExportConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-[#1E3252] bg-[#0D182C] p-5 space-y-4">
            <div className="flex items-center gap-2.5 border-b border-[#1E3252] pb-3">
              <CloudUpload className="h-5 w-5 text-cyan-400" />
              <h3 className="text-sm font-bold text-white">
                {uiLang === "km"
                  ? "បញ្ជាក់ការរក្សាទុកទៅ Google Drive"
                  : "Confirm Upload to Google Drive"}
              </h3>
            </div>
            <p className="text-xs leading-relaxed text-slate-300">
              {uiLang === "km"
                ? `តើអ្នកចង់ផ្ទុកឯកសារ "${driveExportConfirm.filename}" ទៅកាន់ Google Drive របស់អ្នកដែរឬទេ?`
                : `Upload "${driveExportConfirm.filename}" from project "${driveExportConfirm.project.title}" to your Google Drive?`}
            </p>
            {!driveAccessToken ? (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-2.5">
                <p className="text-[11px] text-amber-200">
                  {uiLang === "km"
                    ? "សូមចូលគណនី Google ដើម្បីអនុញ្ញាតការផ្ទុកឡើងទៅ Google Drive។"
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
                onClick={() => setDriveExportConfirm(null)}
                className="rounded-xl border border-[#243B61] bg-[#15243D] px-4 py-2 text-xs font-semibold text-slate-200 hover:text-white"
              >
                Cancel
              </button>
              {driveAccessToken && (
                <button
                  type="button"
                  disabled={driveUploading}
                  onClick={() => void handleConfirmDriveExport()}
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

      {/* Processing_Log.txt Modal */}
      {logModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-2xl rounded-2xl border border-[#1E3252] bg-[#0D182C] p-5">
            <div className="flex items-center justify-between border-b border-[#1E3252] pb-3">
              <h3 className="text-sm font-bold text-white">{logModal.title}</h3>
              <button
                type="button"
                onClick={() => setLogModal(null)}
                className="rounded-lg bg-[#15243D] px-3 py-1 text-xs font-semibold text-slate-200 hover:text-white"
              >
                Close
              </button>
            </div>
            <pre className="mt-3 max-h-[60vh] overflow-auto rounded-xl bg-[#070E1B] p-4 font-mono-num text-xs leading-relaxed text-cyan-200 whitespace-pre-wrap">
              {logModal.text}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
