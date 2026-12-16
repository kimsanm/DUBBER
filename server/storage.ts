import fs from "fs";
import os from "os";
import path from "path";
import type { ProjectRecord } from "./types.ts";

function resolveDataRoot(): string {
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
    return path.join(os.tmpdir(), "kiksma_studio");
  }
  return process.cwd();
}

const DATA_ROOT = resolveDataRoot();

export const OUTPUT_ROOT = path.resolve(DATA_ROOT, "KIKSMA_OUTPUT");
export const TEMP_UPLOADS = path.resolve(DATA_ROOT, "tmp_uploads");

export function ensureDirectories() {
  if (!fs.existsSync(OUTPUT_ROOT)) {
    fs.mkdirSync(OUTPUT_ROOT, { recursive: true });
  }
  if (!fs.existsSync(TEMP_UPLOADS)) {
    fs.mkdirSync(TEMP_UPLOADS, { recursive: true });
  }
}

export function sanitizeFolderName(rawTitle: string): string {
  const cleaned = rawTitle
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "")
    .replace(/\s+/g, "_")
    .slice(0, 64);
  return cleaned || `Project_${Date.now()}`;
}

export function getProjectDir(folderName: string): string {
  const safe = path.basename(folderName);
  return path.join(OUTPUT_ROOT, safe);
}

export function appendProjectLog(folderName: string, line: string) {
  try {
    const dir = getProjectDir(folderName);
    if (!fs.existsSync(dir)) return;
    const logPath = path.join(dir, "Processing_Log.txt");
    const stamp = new Date().toISOString();
    fs.appendFileSync(logPath, `[${stamp}] ${line}\n`, "utf-8");
  } catch {
    // Non-fatal log write failure
  }
}

export function readProjectLog(folderName: string): string {
  const logPath = path.join(getProjectDir(folderName), "Processing_Log.txt");
  if (!fs.existsSync(logPath)) return "";
  return fs.readFileSync(logPath, "utf-8");
}

export function saveProjectSettings(project: ProjectRecord) {
  ensureDirectories();
  const dir = getProjectDir(project.folderName);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const settingsPath = path.join(dir, "Project_Settings.json");
  project.updatedAt = new Date().toISOString();
  fs.writeFileSync(settingsPath, JSON.stringify(project, null, 2), "utf-8");
}

export function listProjects(): ProjectRecord[] {
  ensureDirectories();
  const entries = fs.readdirSync(OUTPUT_ROOT, { withFileTypes: true });
  const projects: ProjectRecord[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const settingsPath = path.join(
      OUTPUT_ROOT,
      entry.name,
      "Project_Settings.json"
    );
    if (fs.existsSync(settingsPath)) {
      try {
        const raw = fs.readFileSync(settingsPath, "utf-8");
        projects.push(JSON.parse(raw) as ProjectRecord);
      } catch {
        // Skip corrupted settings file
      }
    }
  }
  return projects.sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );
}

export function findProjectById(projectId: string): ProjectRecord | null {
  const all = listProjects();
  return all.find((p) => p.id === projectId) || null;
}

export function renameProjectFolder(
  projectId: string,
  newTitle: string
): ProjectRecord {
  const existing = findProjectById(projectId);
  if (!existing) {
    throw new Error("Project not found.");
  }
  const newFolder = sanitizeFolderName(newTitle);
  const oldDir = getProjectDir(existing.folderName);
  let targetFolder = newFolder;
  if (
    targetFolder !== existing.folderName &&
    fs.existsSync(getProjectDir(targetFolder))
  ) {
    targetFolder = `${newFolder}_${Date.now().toString().slice(-4)}`;
  }
  const newDir = getProjectDir(targetFolder);
  if (oldDir !== newDir && fs.existsSync(oldDir)) {
    fs.renameSync(oldDir, newDir);
  }
  existing.title = newTitle.trim() || existing.title;
  existing.folderName = targetFolder;
  saveProjectSettings(existing);
  appendProjectLog(targetFolder, `Renamed project to "${existing.title}"`);
  return existing;
}

export function deleteProjectFolder(projectId: string): boolean {
  const existing = findProjectById(projectId);
  if (!existing) return false;
  const dir = getProjectDir(existing.folderName);
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return true;
}

export function getStorageSummary(): {
  projectCount: number;
  totalBytes: number;
  outputRoot: string;
} {
  ensureDirectories();
  let totalBytes = 0;
  function walk(dir: string) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        walk(full);
      } else {
        totalBytes += fs.statSync(full).size;
      }
    }
  }
  walk(OUTPUT_ROOT);
  return {
    projectCount: listProjects().length,
    totalBytes,
    outputRoot: OUTPUT_ROOT,
  };
}
