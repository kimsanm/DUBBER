import { User } from "firebase/auth";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
} from "firebase/firestore";
import { EngineSettings, ProjectRecord } from "../types";
import { db, handleFirestoreError, OperationType } from "./firebase";

export interface CloudProjectRecord {
  id: string;
  ownerId: string;
  title: string;
  folderName: string;
  sourceLanguage: string;
  targetLanguage: string;
  status: ProjectRecord["status"];
  progress: number;
  driveSourceFileId?: string;
  driveExportFileId?: string;
}

export async function ensureUserProfile(user: User): Promise<void> {
  const userPath = `users/${user.uid}`;
  try {
    const ref = doc(db, "users", user.uid);
    const existingSnap = await getDoc(ref);
    const displayName = (user.displayName || "Creator").slice(0, 120);
    const photoURL = (user.photoURL || "").slice(0, 500);

    if (!existingSnap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        displayName,
        photoURL,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(
        ref,
        {
          uid: user.uid,
          displayName,
          photoURL,
          createdAt: existingSnap.data().createdAt,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }
}

export async function saveEnginePreferencesToCloud(
  uid: string,
  settings: EngineSettings
): Promise<void> {
  const prefPath = `users/${uid}/preferences/engine`;
  try {
    await setDoc(doc(db, "users", uid, "preferences", "engine"), {
      ownerId: uid,
      renderingProfile: settings.renderingProfile,
      targetLanguage: (settings.targetLanguage || "km").slice(0, 16),
      translationMode: settings.translationMode,
      qualityMode: settings.qualityMode,
      gpuHardwareAcceleration: Boolean(settings.gpuHardwareAcceleration),
      speakingSpeed: Math.min(2.0, Math.max(0.5, Number(settings.speakingSpeed) || 1.0)),
      audioOffsetMs: Math.min(2000, Math.max(-2000, Number(settings.audioOffsetMs) || 0)),
      autoFirestoreSyncOnRender: settings.autoFirestoreSyncOnRender !== false,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, prefPath);
  }
}

export async function loadEnginePreferencesFromCloud(
  uid: string
): Promise<Partial<EngineSettings> | null> {
  const prefPath = `users/${uid}/preferences/engine`;
  try {
    const snap = await getDoc(doc(db, "users", uid, "preferences", "engine"));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      renderingProfile: d.renderingProfile,
      targetLanguage: d.targetLanguage,
      translationMode: d.translationMode,
      qualityMode: d.qualityMode,
      gpuHardwareAcceleration: Boolean(d.gpuHardwareAcceleration),
      speakingSpeed: Number(d.speakingSpeed) || 1.0,
      audioOffsetMs: Number(d.audioOffsetMs) || 0,
      autoFirestoreSyncOnRender:
        typeof d.autoFirestoreSyncOnRender === "boolean"
          ? d.autoFirestoreSyncOnRender
          : true,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, prefPath);
  }
}

export async function syncProjectMetadataToCloud(
  uid: string,
  project: ProjectRecord,
  driveRefs?: { driveSourceFileId?: string; driveExportFileId?: string }
): Promise<void> {
  const safeDocId = project.id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
  const projPath = `users/${uid}/savedProjects/${safeDocId}`;
  try {
    const ref = doc(db, "users", uid, "savedProjects", safeDocId);
    const snap = await getDoc(ref);
    const existingData = snap.exists() ? snap.data() : null;

    // Terminal state lock: do not mutate documents already finalized in Firestore
    if (existingData && existingData.status === "Completed") {
      return;
    }

    const isStatusTransition = Boolean(
      existingData && existingData.status !== project.status
    );

    const sanitizedTitle = (project.title || "Untitled").slice(0, 200);
    const sanitizedFolder = (
      project.folderName.replace(/[^a-zA-Z0-9_-]/g, "_") || "Project"
    ).slice(0, 100);

    // Match Firestore rules action branches: on a status transition, keep title/folderName
    // unchanged in the same write so affectedKeys strictly matches the status-update branch.
    const basePayload: Record<string, unknown> = {
      ownerId: uid,
      title: isStatusTransition && existingData?.title ? existingData.title : sanitizedTitle,
      folderName:
        isStatusTransition && existingData?.folderName
          ? existingData.folderName
          : sanitizedFolder,
      sourceLanguage: (project.sourceLanguage || "Auto").slice(0, 40),
      targetLanguage: (project.targetLanguage || "km").slice(0, 16),
      status: project.status,
      progress: Math.min(100, Math.max(0, Math.round(project.progress || 0))),
      updatedAt: serverTimestamp(),
      createdAt: existingData ? existingData.createdAt : serverTimestamp(),
    };

    const resolvedSourceDriveId =
      driveRefs?.driveSourceFileId ||
      (typeof existingData?.driveSourceFileId === "string"
        ? existingData.driveSourceFileId
        : undefined);
    const resolvedExportDriveId =
      driveRefs?.driveExportFileId ||
      (typeof existingData?.driveExportFileId === "string"
        ? existingData.driveExportFileId
        : undefined);

    if (resolvedSourceDriveId) {
      basePayload.driveSourceFileId = resolvedSourceDriveId.slice(0, 160);
    }
    if (resolvedExportDriveId) {
      basePayload.driveExportFileId = resolvedExportDriveId.slice(0, 160);
    }

    await setDoc(ref, basePayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, projPath);
  }
}

export async function listCloudProjects(uid: string): Promise<CloudProjectRecord[]> {
  const listPath = `users/${uid}/savedProjects`;
  try {
    const q = query(
      collection(db, "users", uid, "savedProjects"),
      where("ownerId", "==", uid),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        title: String(data.title || d.id),
        folderName: String(data.folderName || d.id),
        sourceLanguage: String(data.sourceLanguage || "Auto"),
        targetLanguage: String(data.targetLanguage || "km"),
        status: (data.status as ProjectRecord["status"]) || "Waiting",
        progress: Number(data.progress || 0),
        driveSourceFileId: data.driveSourceFileId
          ? String(data.driveSourceFileId)
          : undefined,
        driveExportFileId: data.driveExportFileId
          ? String(data.driveExportFileId)
          : undefined,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, listPath);
  }
}
