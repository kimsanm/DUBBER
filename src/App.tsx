/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { User } from "firebase/auth";
import { AiStudioView } from "./components/AiStudioView";
import { DriveBrowserModal } from "./components/DriveBrowserModal";
import { HistoryView } from "./components/HistoryView";
import { HomeDashboard } from "./components/HomeDashboard";
import { NavShell } from "./components/NavShell";
import { NotificationToasts } from "./components/NotificationToasts";
import { ProjectsQueueView } from "./components/ProjectsQueueView";
import { SettingsView } from "./components/SettingsView";
import type {
  ImportUrlOptions,
  UploadFilesOptions,
} from "./components/VideoImportPanel";
import { DEFAULT_ENGINE_SETTINGS } from "./i18n/strings";
import { googleSignIn, initAuth, logout } from "./services/firebase";
import {
  CloudProjectRecord,
  ensureUserProfile,
  listCloudProjects,
  loadEnginePreferencesFromCloud,
  saveEnginePreferencesToCloud,
  syncProjectMetadataToCloud,
} from "./services/firestoreSync";
import { fetchJsonWithRetry } from "./utils/safeFetchJson";
import {
  EngineSettings,
  JobToast,
  NavTab,
  NotificationPreferences,
  ProcessingStatus,
  ProjectRecord,
  ProviderStatus,
  StudioSubTab,
  UiLang,
} from "./types";
import {
  BrowserNotificationPermission,
  getBrowserNotificationPermission,
  playNotificationChime,
  requestBrowserNotificationPermission,
  restoreDocumentTitle,
  sendBrowserJobNotification,
  setBackgroundTabAlertTitle,
} from "./utils/notifications";

const SETTINGS_KEY = "kiksma_engine_settings_v1";
const UI_LANG_KEY = "kiksma_ui_lang_v1";
const NOTIF_PREFS_KEY = "kiksma_notification_prefs_v1";

const DEFAULT_NOTIFICATION_PREFS: NotificationPreferences = {
  browserPush: true,
  soundChime: true,
  tabTitleAlert: true,
};

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>("home");
  const [studioSubTab, setStudioSubTab] = useState<StudioSubTab>("translate");
  const [uiLang, setUiLang] = useState<UiLang>(() => {
    const saved = localStorage.getItem(UI_LANG_KEY);
    return saved === "en" ? "en" : "km";
  });

  const [settings, setSettings] = useState<EngineSettings>(() => {
    try {
      const saved = localStorage.getItem(SETTINGS_KEY);
      if (!saved) return DEFAULT_ENGINE_SETTINGS;
      const merged: EngineSettings = {
        ...DEFAULT_ENGINE_SETTINGS,
        ...JSON.parse(saved),
      };
      if (merged.geminiModel === "gemini-3.1-flash-lite") {
        merged.geminiModel = "gemini-3.5-flash-lite";
      }
      const migratedKey = "produbber_free_mode_v1";
      if (!localStorage.getItem(migratedKey)) {
        merged.ttsProvider = "free";
        localStorage.setItem(migratedKey, "1");
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
      }
      return merged;
    } catch {
      return DEFAULT_ENGINE_SETTINGS;
    }
  });

  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [providerStatus, setProviderStatus] = useState<ProviderStatus | null>(
    null
  );

  const [uploading, setUploading] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [queueRunning, setQueueRunning] = useState(false);
  const [queuePaused, setQueuePaused] = useState(false);
  const [studioJobWatch, setStudioJobWatch] = useState(false);

  const [notificationPrefs, setNotificationPrefs] =
    useState<NotificationPreferences>(() => {
      try {
        const saved = localStorage.getItem(NOTIF_PREFS_KEY);
        return saved
          ? { ...DEFAULT_NOTIFICATION_PREFS, ...JSON.parse(saved) }
          : DEFAULT_NOTIFICATION_PREFS;
      } catch {
        return DEFAULT_NOTIFICATION_PREFS;
      }
    });
  const [notificationPermission, setNotificationPermission] =
    useState<BrowserNotificationPermission>(() =>
      getBrowserNotificationPermission()
    );
  const [toasts, setToasts] = useState<JobToast[]>([]);

  // Firebase Auth + Google Workspace Drive/Picker state (tokens remain in memory only)
  const [googleUser, setGoogleUser] = useState<User | null>(null);
  const [driveAccessToken, setDriveAccessToken] = useState<string | null>(null);
  const [needsGoogleAuth, setNeedsGoogleAuth] = useState(false);
  const [driveModalOpen, setDriveModalOpen] = useState(false);
  const [cloudProjects, setCloudProjects] = useState<CloudProjectRecord[]>([]);
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const [cloudSyncFeedback, setCloudSyncFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [lastAutoSync, setLastAutoSync] = useState<{
    ok: boolean;
    projectTitle: string;
    status: "Completed" | "Failed";
    syncedAt: string;
    error?: string;
  } | null>(null);

  const queuePausedRef = useRef(false);
  const quickImportRef = useRef<HTMLInputElement | null>(null);
  const prevStatusesRef = useRef<Map<string, ProcessingStatus>>(new Map());
  const statusesInitializedRef = useRef(false);
  const notifiedKeysRef = useRef<Set<string>>(new Set());
  const autoSyncedKeysRef = useRef<Set<string>>(new Set());
  const profileReadyUidRef = useRef<string | null>(null);

  const bootstrapUserCloudSession = useCallback(async (user: User) => {
    try {
      await ensureUserProfile(user);
      profileReadyUidRef.current = user.uid;
      const [cloudPrefs, savedList] = await Promise.all([
        loadEnginePreferencesFromCloud(user.uid),
        listCloudProjects(user.uid),
      ]);
      if (cloudPrefs) {
        setSettings((prev) => {
          const next = { ...prev, ...cloudPrefs };
          if (next.geminiModel === "gemini-3.1-flash-lite") {
            next.geminiModel = "gemini-3.5-flash-lite";
          }
          if (!cloudPrefs.ttsProvider) {
            next.ttsProvider = "free";
          }
          return next;
        });
      }
      setCloudProjects(savedList);
    } catch (err) {
      console.error("Cloud session bootstrap skipped:", err);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = initAuth(
      (user, token) => {
        setGoogleUser(user);
        setDriveAccessToken(token);
        setNeedsGoogleAuth(false);
        void bootstrapUserCloudSession(user);
      },
      (user) => {
        setGoogleUser(user);
        setDriveAccessToken(null);
        setNeedsGoogleAuth(Boolean(user));
        if (user) {
          void bootstrapUserCloudSession(user);
        } else {
          profileReadyUidRef.current = null;
          setCloudProjects([]);
        }
      }
    );
    return () => unsubscribe();
  }, [bootstrapUserCloudSession]);

  const handleGoogleSignIn = useCallback(async () => {
    setGlobalError(null);
    try {
      const result = await googleSignIn();
      if (result) {
        setGoogleUser(result.user);
        setDriveAccessToken(result.accessToken);
        setNeedsGoogleAuth(false);
        await bootstrapUserCloudSession(result.user);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Google Sign-In failed.";
      if (!msg.includes("popup-closed-by-user")) {
        setGlobalError(msg);
      }
    }
  }, [bootstrapUserCloudSession]);

  const handleGoogleLogout = useCallback(async () => {
    await logout();
    profileReadyUidRef.current = null;
    setGoogleUser(null);
    setDriveAccessToken(null);
    setNeedsGoogleAuth(false);
    setCloudProjects([]);
    setCloudSyncFeedback(null);
  }, []);

  const handleSyncPreferencesToCloud = useCallback(async () => {
    if (!googleUser) return;
    setCloudSyncing(true);
    setCloudSyncFeedback(null);
    try {
      await ensureUserProfile(googleUser);
      profileReadyUidRef.current = googleUser.uid;
      await saveEnginePreferencesToCloud(googleUser.uid, settings);
      for (const proj of projects.slice(0, 20)) {
        await syncProjectMetadataToCloud(googleUser.uid, proj);
      }
      const refreshed = await listCloudProjects(googleUser.uid);
      setCloudProjects(refreshed);
      setCloudSyncFeedback({
        ok: true,
        message:
          uiLang === "km"
            ? `បានធ្វើសមកាលកម្មការកំណត់ និងគម្រោង (${refreshed.length}) ទៅ Firestore រួចរាល់!`
            : `Synced engine preferences and ${refreshed.length} project record(s) to Firestore.`,
      });
    } catch (err) {
      setCloudSyncFeedback({
        ok: false,
        message: err instanceof Error ? err.message : "Firestore cloud sync failed.",
      });
    } finally {
      setCloudSyncing(false);
    }
  }, [googleUser, projects, settings, uiLang]);

  const handleToggleAutoFirestoreSync = useCallback(
    (enabled: boolean) => {
      const nextSettings: EngineSettings = {
        ...settings,
        autoFirestoreSyncOnRender: enabled,
      };
      setSettings(nextSettings);
      if (googleUser) {
        void (async () => {
          try {
            if (profileReadyUidRef.current !== googleUser.uid) {
              await ensureUserProfile(googleUser);
              profileReadyUidRef.current = googleUser.uid;
            }
            await saveEnginePreferencesToCloud(googleUser.uid, nextSettings);
          } catch {
            // Non-fatal background preference sync error
          }
        })();
      }
    },
    [googleUser, settings]
  );

  const triggerBackgroundProjectSync = useCallback(
    (proj: ProjectRecord, finalStatus: "Completed" | "Failed") => {
      if (!googleUser || settings.autoFirestoreSyncOnRender === false) return;
      const syncKey = `${googleUser.uid}:${proj.id}:${proj.updatedAt}:${finalStatus}`;
      if (autoSyncedKeysRef.current.has(syncKey)) return;
      autoSyncedKeysRef.current.add(syncKey);

      void (async () => {
        try {
          if (profileReadyUidRef.current !== googleUser.uid) {
            await ensureUserProfile(googleUser);
            profileReadyUidRef.current = googleUser.uid;
          }
          await syncProjectMetadataToCloud(googleUser.uid, proj);
          const refreshed = await listCloudProjects(googleUser.uid);
          setCloudProjects(refreshed);
          setLastAutoSync({
            ok: true,
            projectTitle: proj.title,
            status: finalStatus,
            syncedAt: new Date().toISOString(),
          });
        } catch (err) {
          setLastAutoSync({
            ok: false,
            projectTitle: proj.title,
            status: finalStatus,
            syncedAt: new Date().toISOString(),
            error:
              err instanceof Error
                ? err.message
                : "Background Firestore sync failed.",
          });
        }
      })();
    },
    [googleUser, settings.autoFirestoreSyncOnRender]
  );

  useEffect(() => {
    localStorage.setItem(UI_LANG_KEY, uiLang);
  }, [uiLang]);

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }, [settings]);

  useEffect(() => {
    localStorage.setItem(NOTIF_PREFS_KEY, JSON.stringify(notificationPrefs));
  }, [notificationPrefs]);

  // Clear background tab title indicator when user returns to this tab
  useEffect(() => {
    const onFocusOrVisible = () => {
      if (!document.hidden) {
        restoreDocumentTitle();
      }
    };
    document.addEventListener("visibilitychange", onFocusOrVisible);
    window.addEventListener("focus", onFocusOrVisible);
    return () => {
      document.removeEventListener("visibilitychange", onFocusOrVisible);
      window.removeEventListener("focus", onFocusOrVisible);
    };
  }, []);

  const dispatchOutcomeAlert = useCallback(
    (params: {
      projectId: string;
      title: string;
      status: "Completed" | "Failed";
      message: string;
      downloadFile?: string;
      dedupeKey?: string;
    }) => {
      if (params.dedupeKey) {
        if (notifiedKeysRef.current.has(params.dedupeKey)) return;
        notifiedKeysRef.current.add(params.dedupeKey);
      }

      const toastId = `toast-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 6)}`;
      const toast: JobToast = {
        id: toastId,
        projectId: params.projectId,
        title: params.title,
        status: params.status,
        message: params.message,
        downloadFile: params.downloadFile,
        createdAt: new Date().toISOString(),
      };

      setToasts((prev) => [toast, ...prev].slice(0, 4));
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== toastId));
      }, 10000);

      if (notificationPrefs.soundChime) {
        playNotificationChime(params.status);
      }

      if (notificationPrefs.tabTitleAlert) {
        setBackgroundTabAlertTitle(params.title, params.status);
      }

      if (notificationPrefs.browserPush) {
        const headline =
          params.status === "Completed"
            ? uiLang === "km"
              ? `រួចរាល់៖ ${params.title}`
              : `Render Completed: ${params.title}`
            : uiLang === "km"
              ? `បរាជ័យ៖ ${params.title}`
              : `Render Failed: ${params.title}`;

        sendBrowserJobNotification({
          title: headline,
          body: params.message,
          tag: `kiksma-job-${params.projectId}`,
          onClick: () => {
            setActiveProjectId(params.projectId);
            setStudioSubTab("translate");
            setActiveTab("studio");
          },
        });
      }
    },
    [notificationPrefs, uiLang]
  );

  const inspectStatusTransitions = useCallback(
    (list: ProjectRecord[]) => {
      if (!statusesInitializedRef.current) {
        const initialMap = new Map<string, ProcessingStatus>();
        list.forEach((p) => initialMap.set(p.id, p.status));
        prevStatusesRef.current = initialMap;
        statusesInitializedRef.current = true;
        return;
      }

      const nextMap = new Map<string, ProcessingStatus>();
      for (const proj of list) {
        nextMap.set(proj.id, proj.status);
        const prev = prevStatusesRef.current.get(proj.id);
        const wasNonTerminal =
          prev !== undefined &&
          prev !== "Completed" &&
          prev !== "Failed" &&
          prev !== "Cancelled";

        if (
          wasNonTerminal &&
          (proj.status === "Completed" || proj.status === "Failed")
        ) {
          const downloadFile =
            proj.files.dubbedVideo || proj.files.recapVideo || undefined;
          const msg =
            proj.status === "Completed"
              ? uiLang === "km"
                ? "វីដេអូ MP4 ត្រូវបានផលិតរួចរាល់ និងរក្សាទុកក្នុង KIKSMA_OUTPUT។"
                : "Your MP4 video render finished and is ready in KIKSMA_OUTPUT."
              : proj.errorMessage ||
                (uiLang === "km"
                  ? "ដំណើរការបង្កើតវីដេអូបានជួបបញ្ហា។"
                  : "Video processing encountered an error.");

          dispatchOutcomeAlert({
            projectId: proj.id,
            title: proj.title,
            status: proj.status,
            message: msg,
            downloadFile,
            dedupeKey: `${proj.id}:${proj.updatedAt}:${proj.status}`,
          });

          triggerBackgroundProjectSync(proj, proj.status);
        }
      }
      prevStatusesRef.current = nextMap;
    },
    [dispatchOutcomeAlert, triggerBackgroundProjectSync, uiLang]
  );

  const fetchProjects = useCallback(async () => {
    try {
      const { res, data } = await fetchJsonWithRetry<{
        projects?: ProjectRecord[];
        storage?: ProviderStatus["storage"];
      }>("/api/projects");
      if (!res.ok) return;
      const list = (data.projects || []) as ProjectRecord[];
      inspectStatusTransitions(list);
      setProjects(list);
      setActiveProjectId((curr) =>
        curr && list.some((p) => p.id === curr) ? curr : list[0]?.id || null
      );
      const nextStorage = data.storage;
      if (nextStorage) {
        setProviderStatus((prev) =>
          prev ? { ...prev, storage: nextStorage } : prev
        );
      }
    } catch {
      // Ignore transient poll errors
    }
  }, [inspectStatusTransitions]);

  const fetchProviderStatus = useCallback(async () => {
    try {
      const { res, data } = await fetchJsonWithRetry<ProviderStatus>(
        "/api/providers/status"
      );
      if (!res.ok) return;
      setProviderStatus(data);
    } catch {
      // Ignore transient poll errors
    }
  }, []);

  useEffect(() => {
    fetchProjects();
    fetchProviderStatus();
  }, [fetchProjects, fetchProviderStatus]);

  // Poll active background jobs every 1.2s while any project is processing
  const hasActiveJob = projects.some(
    (p) =>
      p.status !== "Waiting" &&
      p.status !== "Completed" &&
      p.status !== "Failed" &&
      p.status !== "Cancelled"
  );

  useEffect(() => {
    if (!hasActiveJob && !queueRunning && !studioJobWatch) return;
    const timer = setInterval(() => {
      fetchProjects();
    }, 1200);
    return () => clearInterval(timer);
  }, [hasActiveJob, queueRunning, studioJobWatch, fetchProjects]);

  useEffect(() => {
    if (!studioJobWatch) return;
    const timeout = setTimeout(() => setStudioJobWatch(false), 15000);
    return () => clearTimeout(timeout);
  }, [studioJobWatch]);

  async function handleRequestNotificationPermission() {
    const perm = await requestBrowserNotificationPermission();
    setNotificationPermission(perm);
  }

  async function handleNavNotificationButtonClick() {
    if (notificationPermission === "default") {
      await handleRequestNotificationPermission();
    } else {
      setActiveTab("settings");
    }
  }

  function handleTestNotification(outcome: "Completed" | "Failed") {
    const sampleProj = projects[0];
    dispatchOutcomeAlert({
      projectId: sampleProj?.id || "test-preview",
      title: sampleProj?.title || "Demo_Video.mp4",
      status: outcome,
      message:
        outcome === "Completed"
          ? uiLang === "km"
            ? "ការសាកល្បង៖ វីដេអូត្រូវបានផលិតរួចរាល់ (ដំណើរការទោះបីនៅ Tab ផ្សេង)។"
            : "Test alert: Video render completed successfully."
          : uiLang === "km"
            ? "ការសាកល្បង៖ ការផលិតវីដេអូបានបរាជ័យ។"
            : "Test alert: Video render failed.",
      downloadFile: sampleProj?.files.dubbedVideo,
    });
  }

  function uploadFormDataWithProgress<T>(
    url: string,
    formData: FormData,
    onProgress?: (loaded: number, total: number) => void
  ): Promise<{ ok: boolean; status: number; data: T }> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", url);
      xhr.upload.onprogress = (ev) => {
        if (onProgress) {
          onProgress(ev.loaded, ev.lengthComputable ? ev.total : ev.loaded);
        }
      };
      xhr.onload = () => {
        const text = xhr.responseText || "";
        try {
          const parsed = text ? (JSON.parse(text) as T) : ({} as T);
          resolve({
            ok: xhr.status >= 200 && xhr.status < 300,
            status: xhr.status,
            data: parsed,
          });
        } catch {
          reject(
            new Error(
              `Server returned non-JSON response (HTTP ${xhr.status}). Please retry.`
            )
          );
        }
      };
      xhr.onerror = () => {
        reject(new Error("Network error while uploading video."));
      };
      xhr.send(formData);
    });
  }

  async function handleUploadFiles(
    files: FileList | File[],
    options?: UploadFilesOptions
  ): Promise<ProjectRecord[]> {
    const fileArray = Array.from(files).filter(
      (f) =>
        f.type.startsWith("video/") ||
        /\.(mp4|mov|webm|mkv|avi|m4v)$/i.test(f.name)
    );
    if (fileArray.length === 0) {
      const msg = "Please select valid video files (MP4, MOV, WebM, MKV, AVI).";
      setGlobalError(msg);
      throw new Error(msg);
    }

    setUploading(true);
    setGlobalError(null);
    try {
      const formData = new FormData();
      fileArray.forEach((f) => formData.append("videos", f));
      formData.append(
        "targetLanguage",
        options?.targetLanguage || settings.targetLanguage || "km"
      );

      let uploaded: ProjectRecord[] = [];
      if (options?.onProgress) {
        const { ok, data } = await uploadFormDataWithProgress<{
          projects?: ProjectRecord[];
          error?: string;
        }>("/api/videos/upload", formData, options.onProgress);
        if (!ok) {
          throw new Error(data.error || "Video upload failed.");
        }
        uploaded = (data.projects || []) as ProjectRecord[];
      } else {
        const { res, data } = await fetchJsonWithRetry<{
          projects?: ProjectRecord[];
          error?: string;
        }>("/api/videos/upload", {
          method: "POST",
          body: formData,
        });
        if (!res.ok) {
          throw new Error(data.error || "Video upload failed.");
        }
        uploaded = (data.projects || []) as ProjectRecord[];
      }

      await fetchProjects();
      await fetchProviderStatus();
      if (uploaded[0]) {
        setActiveProjectId(uploaded[0].id);
      }
      setActiveTab("projects");
      if (options?.autoStart && uploaded.length > 0) {
        void runQueueLoop(uploaded);
      }
      return uploaded;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to upload video.";
      setGlobalError(msg);
      throw new Error(msg);
    } finally {
      setUploading(false);
    }
  }

  async function handleImportVideoUrl(
    options: ImportUrlOptions
  ): Promise<ProjectRecord | null> {
    setUploading(true);
    setGlobalError(null);
    try {
      const { res, data } = await fetchJsonWithRetry<{
        project?: ProjectRecord;
        error?: string;
      }>("/api/videos/import-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: options.url,
          title: options.title,
          targetLanguage:
            options.targetLanguage || settings.targetLanguage || "km",
        }),
      });
      if (!res.ok || !data.project) {
        throw new Error(data.error || "Failed to import video from URL.");
      }

      const imported = data.project;
      await fetchProjects();
      await fetchProviderStatus();
      setActiveProjectId(imported.id);
      setActiveTab("projects");
      if (options.autoStart) {
        void runQueueLoop([imported]);
      }
      return imported;
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Failed to import video from URL.";
      setGlobalError(msg);
      throw new Error(msg);
    } finally {
      setUploading(false);
    }
  }

  async function runQueueLoop(
    initialProjects: ProjectRecord[],
    resume = false
  ) {
    setQueueRunning(true);
    setQueuePaused(false);
    queuePausedRef.current = false;

    const waitingIds = initialProjects
      .filter((p) => p.status === "Waiting")
      .map((p) => p.id);

    for (const id of waitingIds) {
      if (queuePausedRef.current) break;
      try {
        await fetchJsonWithRetry(`/api/projects/${id}/process`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ settings, resume }),
        });
      } catch {
        // Project error state persisted server-side
      }
      await fetchProjects();
      await fetchProviderStatus();
    }

    setQueueRunning(false);
  }

  function handleStartQueue() {
    runQueueLoop(projects);
  }

  function handlePauseQueue() {
    queuePausedRef.current = true;
    setQueuePaused(true);
  }

  function handleResumeQueue() {
    queuePausedRef.current = false;
    setQueuePaused(false);
    runQueueLoop(projects);
  }

  async function handleCancelProject(projectId: string) {
    await fetchJsonWithRetry(`/api/projects/${projectId}/cancel`, {
      method: "POST",
    });
    await fetchProjects();
  }

  function handleRetryFailed() {
    const reset = projects.map((p) =>
      p.status === "Failed" || p.status === "Cancelled"
        ? { ...p, status: "Waiting" as const, progress: 0, errorMessage: undefined }
        : p
    );
    setProjects(reset);
    runQueueLoop(reset, true);
  }

  async function handleRetryProject(projectId: string) {
    setProjects((prev) =>
      prev.map((p) =>
        p.id === projectId
          ? {
              ...p,
              status: "Waiting" as const,
              progress: 0,
              errorMessage: undefined,
            }
          : p
      )
    );
    setStudioJobWatch(true);
    try {
      await fetchJsonWithRetry(`/api/projects/${projectId}/process`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings, resume: true }),
      });
    } catch {
      // Status persisted server-side
    } finally {
      setStudioJobWatch(false);
      await fetchProjects();
      await fetchProviderStatus();
    }
  }

  function handleReorder(projectId: string, direction: "up" | "down") {
    const idx = projects.findIndex((p) => p.id === projectId);
    if (idx < 0) return;
    const swapIdx = direction === "up" ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= projects.length) return;
    const next = [...projects];
    const tmp = next[idx];
    next[idx] = next[swapIdx];
    next[swapIdx] = tmp;
    setProjects(next);
  }

  async function handleRemoveProject(projectId: string) {
    await fetch(`/api/projects/${projectId}`, { method: "DELETE" });
    await fetchProjects();
    await fetchProviderStatus();
  }

  async function handleRemoveAll() {
    for (const p of projects) {
      await fetch(`/api/projects/${p.id}`, { method: "DELETE" });
    }
    await fetchProjects();
    await fetchProviderStatus();
  }

  async function handleRenameProject(projectId: string, newTitle: string) {
    const res = await fetch(`/api/projects/${projectId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: newTitle }),
    });
    if (res.ok) {
      await fetchProjects();
    }
  }

  const activeProject =
    projects.find((p) => p.id === activeProjectId) || projects[0] || null;

  const activeQueueCount = projects.filter(
    (p) => p.status !== "Completed" && p.status !== "Cancelled"
  ).length;

  return (
    <div className="min-h-screen bg-[#070E1B] text-slate-100">
      <input
        ref={quickImportRef}
        type="file"
        multiple
        accept="video/*,.mp4,.mov,.webm,.mkv,.avi,.m4v"
        onChange={(e) => {
          if (e.target.files?.length) {
            void handleUploadFiles(e.target.files).catch(() => {
              // Error already surfaced in globalError banner
            });
          }
          e.target.value = "";
        }}
        className="sr-only"
      />

      <NavShell
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        uiLang={uiLang}
        onToggleUiLang={() => setUiLang((l) => (l === "km" ? "en" : "km"))}
        onTriggerImport={() => quickImportRef.current?.click()}
        activeQueueCount={activeQueueCount}
        notificationPermission={notificationPermission}
        onNotificationButtonClick={handleNavNotificationButtonClick}
        googleUser={googleUser}
        needsGoogleAuth={needsGoogleAuth}
        onGoogleSignIn={() => void handleGoogleSignIn()}
        onGoogleLogout={() => void handleGoogleLogout()}
        onOpenDriveModal={() => setDriveModalOpen(true)}
      />

      {/* Main Content Area offset for Desktop Rail + Mobile Bottom Nav */}
      <main className="md:pl-[220px] pb-24 md:pb-10">
        <div className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6">
          {globalError && (
            <div
              role="alert"
              className="mb-4 flex items-center justify-between rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-xs font-medium text-rose-200"
            >
              <span>{globalError}</span>
              <button
                type="button"
                onClick={() => setGlobalError(null)}
                className="font-bold text-rose-300 hover:text-white"
              >
                ✕
              </button>
            </div>
          )}

          {activeTab === "home" && (
            <HomeDashboard
              uiLang={uiLang}
              projects={projects}
              providerStatus={providerStatus}
              uploading={uploading}
              defaultTargetLanguage={settings.targetLanguage || "km"}
              googleUser={googleUser}
              onTriggerImport={() => quickImportRef.current?.click()}
              onUploadFiles={handleUploadFiles}
              onImportUrl={handleImportVideoUrl}
              onOpenDriveModal={() => setDriveModalOpen(true)}
              onOpenStudio={(sub) => {
                setStudioSubTab(sub);
                setActiveTab("studio");
              }}
              onNavigate={setActiveTab}
              onSelectProject={(id, sub) => {
                setActiveProjectId(id);
                if (sub) setStudioSubTab(sub);
                setActiveTab("studio");
              }}
            />
          )}

          {activeTab === "projects" && (
            <ProjectsQueueView
              uiLang={uiLang}
              projects={projects}
              activeProjectId={activeProjectId}
              queueRunning={queueRunning}
              queuePaused={queuePaused}
              uploading={uploading}
              onUploadFiles={async (files) => {
                await handleUploadFiles(files).catch(() => {
                  // Error already surfaced in globalError banner
                });
              }}
              onStartQueue={handleStartQueue}
              onPauseQueue={handlePauseQueue}
              onResumeQueue={handleResumeQueue}
              onCancelProject={handleCancelProject}
              onRetryFailed={handleRetryFailed}
              onRetryProject={handleRetryProject}
              onReorder={handleReorder}
              onRemoveProject={handleRemoveProject}
              onRemoveAll={handleRemoveAll}
              onRenameProject={handleRenameProject}
              onOpenInStudio={(id, sub) => {
                setActiveProjectId(id);
                setStudioSubTab(sub);
                setActiveTab("studio");
              }}
              onOpenDriveModal={() => setDriveModalOpen(true)}
              driveAccessToken={driveAccessToken}
              onRequestGoogleSignIn={handleGoogleSignIn}
              onDriveExported={(proj, driveFileId) => {
                if (googleUser && profileReadyUidRef.current === googleUser.uid) {
                  void syncProjectMetadataToCloud(googleUser.uid, proj, {
                    driveExportFileId: driveFileId,
                  }).then(() =>
                    listCloudProjects(googleUser.uid).then(setCloudProjects)
                  );
                }
              }}
            />
          )}

          {activeTab === "studio" && (
            <AiStudioView
              uiLang={uiLang}
              subTab={studioSubTab}
              onSelectSubTab={setStudioSubTab}
              projects={projects}
              activeProject={activeProject}
              onSelectProject={setActiveProjectId}
              onUpdateProject={(updated) => {
                setProjects((prev) => {
                  const next = prev.map((p) =>
                    p.id === updated.id ? updated : p
                  );
                  inspectStatusTransitions(next);
                  return next;
                });
              }}
              settings={settings}
              onChangeSettings={setSettings}
              onGoToProjects={() => setActiveTab("projects")}
              onJobStarted={() => setStudioJobWatch(true)}
              driveAccessToken={driveAccessToken}
              onRequestGoogleSignIn={handleGoogleSignIn}
              onDriveExported={(proj, driveFileId) => {
                if (googleUser && profileReadyUidRef.current === googleUser.uid) {
                  void syncProjectMetadataToCloud(googleUser.uid, proj, {
                    driveExportFileId: driveFileId,
                  }).then(() =>
                    listCloudProjects(googleUser.uid).then(setCloudProjects)
                  );
                }
              }}
            />
          )}

          {activeTab === "history" && (
            <HistoryView
              uiLang={uiLang}
              projects={projects}
              onOpenProject={(id, sub) => {
                setActiveProjectId(id);
                setStudioSubTab(sub);
                setActiveTab("studio");
              }}
            />
          )}

          {activeTab === "settings" && (
            <SettingsView
              uiLang={uiLang}
              settings={settings}
              onChangeSettings={setSettings}
              providerStatus={providerStatus}
              onRefreshProviderStatus={fetchProviderStatus}
              notificationPrefs={notificationPrefs}
              onChangeNotificationPrefs={setNotificationPrefs}
              notificationPermission={notificationPermission}
              onRequestNotificationPermission={
                handleRequestNotificationPermission
              }
              onTestNotification={handleTestNotification}
              projects={projects}
              activeProjectId={activeProjectId}
              onRefreshProjects={fetchProjects}
              onJobStarted={() => setStudioJobWatch(true)}
              onOpenStudioTab={(sub, projId) => {
                if (projId) setActiveProjectId(projId);
                setStudioSubTab(sub);
                setActiveTab("studio");
              }}
              googleUser={googleUser}
              needsGoogleAuth={needsGoogleAuth}
              driveAccessToken={driveAccessToken}
              onGoogleSignIn={handleGoogleSignIn}
              onGoogleLogout={handleGoogleLogout}
              onOpenDriveModal={() => setDriveModalOpen(true)}
              onSyncPreferencesToCloud={handleSyncPreferencesToCloud}
              onToggleAutoFirestoreSync={handleToggleAutoFirestoreSync}
              cloudSyncing={cloudSyncing}
              cloudSyncFeedback={cloudSyncFeedback}
              cloudProjectsCount={cloudProjects.length}
              lastAutoSync={lastAutoSync}
            />
          )}
        </div>
      </main>

      <DriveBrowserModal
        open={driveModalOpen}
        onClose={() => setDriveModalOpen(false)}
        uiLang={uiLang}
        user={googleUser}
        accessToken={driveAccessToken}
        targetLanguage={settings.targetLanguage || "km"}
        onSignIn={handleGoogleSignIn}
        onImportedProject={async (project, driveFileId) => {
          await fetchProjects();
          await fetchProviderStatus();
          setActiveProjectId(project.id);
          setActiveTab("projects");
          if (googleUser) {
            try {
              await ensureUserProfile(googleUser);
              profileReadyUidRef.current = googleUser.uid;
              await syncProjectMetadataToCloud(googleUser.uid, project, {
                driveSourceFileId: driveFileId,
              });
              const updatedList = await listCloudProjects(googleUser.uid);
              setCloudProjects(updatedList);
            } catch {
              // Non-fatal cloud sync error
            }
          }
        }}
      />

      <NotificationToasts
        uiLang={uiLang}
        toasts={toasts}
        onDismiss={(id) =>
          setToasts((prev) => prev.filter((t) => t.id !== id))
        }
        onOpenProject={(projectId) => {
          if (projects.some((p) => p.id === projectId)) {
            setActiveProjectId(projectId);
            setStudioSubTab("translate");
            setActiveTab("studio");
          } else {
            setActiveTab("projects");
          }
        }}
      />
    </div>
  );
}
