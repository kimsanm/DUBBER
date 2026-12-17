import { User } from "firebase/auth";
import {
  ArrowRight,
  BookOpen,
  Captions,
  Clapperboard,
  FolderPlus,
  HardDrive,
  Languages,
  Mic,
  Play,
} from "lucide-react";
import { formatBytes, formatDuration, UI_COPY } from "../i18n/strings";
import { NavTab, ProjectRecord, ProviderStatus, StudioSubTab, UiLang } from "../types";
import {
  ImportUrlOptions,
  UploadFilesOptions,
  VideoImportPanel,
} from "./VideoImportPanel";

interface HomeDashboardProps {
  uiLang: UiLang;
  projects: ProjectRecord[];
  providerStatus: ProviderStatus | null;
  uploading: boolean;
  defaultTargetLanguage: string;
  googleUser?: User | null;
  onTriggerImport: () => void;
  onUploadFiles: (
    files: FileList | File[],
    options?: UploadFilesOptions
  ) => Promise<ProjectRecord[]>;
  onImportUrl: (options: ImportUrlOptions) => Promise<ProjectRecord | null>;
  onOpenDriveModal?: () => void;
  onOpenStudio: (subTab: StudioSubTab) => void;
  onNavigate: (tab: NavTab) => void;
  onSelectProject: (projectId: string, goToStudio?: StudioSubTab) => void;
}

export function HomeDashboard({
  uiLang,
  projects,
  providerStatus,
  uploading,
  defaultTargetLanguage,
  googleUser = null,
  onTriggerImport,
  onUploadFiles,
  onImportUrl,
  onOpenDriveModal,
  onOpenStudio,
  onNavigate,
  onSelectProject,
}: HomeDashboardProps) {
  const copy = UI_COPY[uiLang];
  const activeJobs = projects.filter(
    (p) =>
      p.status !== "Completed" &&
      p.status !== "Failed" &&
      p.status !== "Cancelled" &&
      p.status !== "Waiting"
  );
  const waitingJobs = projects.filter((p) => p.status === "Waiting");
  const recent = projects.slice(0, 4);

  const quickTools: Array<{
    id: StudioSubTab;
    title: string;
    desc: string;
    icon: typeof Languages;
  }> = [
    {
      id: "translate",
      title: copy.videoTranslation,
      desc:
        uiLang === "km"
          ? "ដកសំឡេង បកប្រែ និងបញ្ចូលសំឡេងខ្មែរ"
          : "Extract audio, transcribe, translate & dub MP4",
      icon: Languages,
    },
    {
      id: "recap",
      title: copy.storyRecap,
      desc:
        uiLang === "km"
          ? "វិភាគសាច់រឿង និងសម្រាយរឿងភាគ/ភាពយន្ត"
          : "Chronological story recap & narrator script",
      icon: BookOpen,
    },
    {
      id: "voice",
      title: copy.voiceGenerator,
      desc:
        uiLang === "km"
          ? "សំឡេងបុរស-នារីខ្មែរ និងការកំណត់តួអង្គ"
          : "Khmer Male/Female voices & speaker mapping",
      icon: Mic,
    },
    {
      id: "subtitles",
      title: copy.subtitleGenerator,
      desc:
        uiLang === "km"
          ? "កែសម្រួលម៉ោង និងនាំចេញ SRT / VTT / ASS"
          : "Edit subtitle timeline & export SRT/VTT/ASS",
      icon: Captions,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Interactive Video Import Module */}
      <VideoImportPanel
        uiLang={uiLang}
        uploading={uploading}
        defaultTargetLanguage={defaultTargetLanguage}
        googleUser={googleUser}
        onUploadFiles={onUploadFiles}
        onImportUrl={onImportUrl}
        onOpenDriveModal={onOpenDriveModal}
      />

      {/* 4 Core Studio Launchers */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {quickTools.map((tool) => {
          const Icon = tool.icon;
          return (
            <button
              key={tool.id}
              type="button"
              onClick={() => onOpenStudio(tool.id)}
              className="group flex min-h-[116px] flex-col justify-between rounded-2xl border border-[#1E3252] bg-[#0D182C] p-5 text-left transition-colors hover:border-cyan-400/50 hover:bg-[#13223D]"
            >
              <div className="flex items-center justify-between">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#15243D] text-cyan-400 group-hover:bg-cyan-400/15">
                  <Icon className="h-5 w-5" />
                </span>
                <ArrowRight className="h-4 w-4 text-slate-500 transition-transform group-hover:translate-x-0.5 group-hover:text-cyan-300" />
              </div>
              <div className="mt-4">
                <h2 className="text-sm font-bold text-white">{tool.title}</h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">
                  {tool.desc}
                </p>
              </div>
            </button>
          );
        })}
      </section>

      {/* Queue Overview + Storage Info */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Queue Status Card */}
        <div className="lg:col-span-7 rounded-2xl border border-[#1E3252] bg-[#0D182C] p-5">
          <div className="flex items-center justify-between border-b border-[#1E3252] pb-3.5">
            <h2 className="text-sm font-bold text-white">
              {copy.processingQueue}
            </h2>
            <button
              type="button"
              onClick={() => onNavigate("projects")}
              className="text-xs font-semibold text-cyan-400 hover:text-cyan-300"
            >
              {uiLang === "km" ? "គ្រប់គ្រងជួរដំណើរការ" : "Manage Queue"}
            </button>
          </div>

          <div className="mt-4 grid grid-cols-3 gap-3">
            <div className="rounded-xl bg-[#15243D] p-3.5">
              <p className="text-xs text-slate-400">
                {uiLang === "km" ? "កំពុងដំណើរការ" : "Active"}
              </p>
              <p className="mt-1 font-mono-num text-xl font-bold text-cyan-300">
                {activeJobs.length}
              </p>
            </div>
            <div className="rounded-xl bg-[#15243D] p-3.5">
              <p className="text-xs text-slate-400">
                {uiLang === "km" ? "រង់ចាំ" : "Waiting"}
              </p>
              <p className="mt-1 font-mono-num text-xl font-bold text-slate-100">
                {waitingJobs.length}
              </p>
            </div>
            <div className="rounded-xl bg-[#15243D] p-3.5">
              <p className="text-xs text-slate-400">
                {uiLang === "km" ? "បានបញ្ចប់" : "Completed"}
              </p>
              <p className="mt-1 font-mono-num text-xl font-bold text-emerald-400">
                {projects.filter((p) => p.status === "Completed").length}
              </p>
            </div>
          </div>

          {activeJobs[0] && (
            <div className="mt-4 rounded-xl border border-cyan-500/30 bg-[#15243D] p-3.5">
              <div className="flex items-center justify-between text-xs">
                <span className="truncate font-semibold text-white">
                  {activeJobs[0].title}
                </span>
                <span className="font-mono-num text-cyan-300">
                  {activeJobs[0].status} · {activeJobs[0].progress}%
                </span>
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-[#070E1B]">
                <div
                  className="h-full bg-cyan-400 transition-all"
                  style={{ width: `${activeJobs[0].progress}%` }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Storage & Engine Status Card */}
        <div className="lg:col-span-5 rounded-2xl border border-[#1E3252] bg-[#0D182C] p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between border-b border-[#1E3252] pb-3.5">
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <HardDrive className="h-4 w-4 text-cyan-400" />
              <span>{copy.storageInfo}</span>
            </h2>
            <button
              type="button"
              onClick={() => onNavigate("settings")}
              className="text-xs font-semibold text-cyan-400 hover:text-cyan-300"
            >
              {uiLang === "km" ? "ពិនិត្យម៉ាស៊ីន" : "Engine"}
            </button>
          </div>

          <div className="mt-4 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">
                {uiLang === "km" ? "គម្រោងសរុប" : "Total Projects"}
              </span>
              <span className="font-mono-num font-semibold text-white">
                {providerStatus?.storage.projectCount ?? projects.length}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">
                {uiLang === "km" ? "ទំហំប្រើប្រាស់" : "Used Space"}
              </span>
              <span className="font-mono-num font-semibold text-cyan-300">
                {formatBytes(providerStatus?.storage.totalBytes || 0)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">FFmpeg / FFprobe</span>
              <span
                className={`font-semibold ${
                  providerStatus?.ffmpeg ? "text-emerald-400" : "text-amber-400"
                }`}
              >
                {providerStatus?.ffmpeg ? "Ready" : "Checking..."}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Gemini AI Key</span>
              <span
                className={`font-semibold ${
                  providerStatus?.geminiConfigured
                    ? "text-emerald-400"
                    : "text-amber-400"
                }`}
              >
                {providerStatus?.geminiConfigured
                  ? uiLang === "km"
                    ? "បានតភ្ជាប់"
                    : "Configured"
                  : uiLang === "km"
                    ? "មិនទាន់មាន Key"
                    : "Missing Key"}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Recent Projects */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-white">{copy.recentProjects}</h2>
          <button
            type="button"
            onClick={() => onNavigate("projects")}
            className="text-xs font-semibold text-cyan-400 hover:text-cyan-300"
          >
            {uiLang === "km" ? "មើលទាំងអស់" : "View All"}
          </button>
        </div>

        {recent.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#243B61] bg-[#0D182C] p-10 text-center">
            <p className="text-sm font-semibold text-slate-200">
              {uiLang === "km"
                ? "មិនទាន់មានគម្រោងវីដេអូនៅឡើយទេ"
                : "No video projects yet"}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {uiLang === "km"
                ? "នាំចូលវីដេអូ MP4 ឬ MOV ដំបូងរបស់អ្នកដើម្បីចាប់ផ្តើមបកប្រែ និងសម្រាយរឿង។"
                : "Import your first MP4, MOV, or WebM video to start translating or recapping."}
            </p>
            <button
              type="button"
              onClick={onTriggerImport}
              className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
            >
              <FolderPlus className="h-4 w-4" />
              <span>{copy.startNew}</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {recent.map((proj) => (
              <div
                key={proj.id}
                className="flex items-center gap-4 rounded-2xl border border-[#1E3252] bg-[#0D182C] p-4 transition-colors hover:border-cyan-400/40"
              >
                <div className="relative h-20 w-28 shrink-0 overflow-hidden rounded-xl bg-[#15243D] border border-[#1E3252]">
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
                </div>

                <div className="min-w-0 flex-1 space-y-1.5">
                  <p className="truncate text-sm font-bold text-white">
                    {proj.title}
                  </p>
                  <p className="font-mono-num text-xs text-slate-400">
                    {proj.videoMeta?.resolutionLabel || "HD"} ·{" "}
                    {formatDuration(proj.videoMeta?.durationSec || 0)} ·{" "}
                    {formatBytes(proj.videoMeta?.fileSizeBytes || 0)}
                  </p>
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-xs font-medium text-cyan-300">
                      {proj.status}
                    </span>
                    <button
                      type="button"
                      onClick={() => onSelectProject(proj.id, "translate")}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[#15243D] px-3 py-1 text-xs font-semibold text-white hover:bg-cyan-500/20 hover:text-cyan-200"
                    >
                      <Play className="h-3 w-3" />
                      <span>{uiLang === "km" ? "បើក" : "Open"}</span>
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
