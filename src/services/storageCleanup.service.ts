import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "../config/index.js";
import { projectCacheDir, projectRunningHubCacheDir } from "../utils/projectStorage.js";
import { isProjectActivityActive } from "./projectLifecycle.service.js";
import { cleanupProjectVideoOutputs, storageDiskPercent, type VideoCleanupResult } from "./videoStorageCleanup.service.js";

const CLEANUP_MARKER = ".cleanup-after-export.json";
const PROJECT_ID = /^[a-f0-9]{24}$/i;
const MAX_TIMER_MS = 2_147_000_000;
const projectCleanupTimers = new Map<string, NodeJS.Timeout>();

export type StorageCleanupResult = {
  removedFiles: number;
  removedDirectories: number;
  migratedFiles: number;
  expiredProjectCaches: string[];
  diskPercent: number;
  videos: VideoCleanupResult;
};

function result(): StorageCleanupResult {
  return {
    removedFiles: 0, removedDirectories: 0, migratedFiles: 0, expiredProjectCaches: [], diskPercent: 0,
    videos: { deletedFiles: 0, deletedTaskDirectories: 0, deletedBytes: 0, reasons: {} },
  };
}

async function migrateLegacyPreviewCache(projectId: string, summary: StorageCleanupResult) {
  const runningHub = path.join(config.dataDir, "projects", projectId, "videos", "runninghub");
  const tasks = await readdir(runningHub, { withFileTypes: true }).catch(() => []);
  for (const task of tasks) {
    if (!task.isDirectory() || !PROJECT_ID.test(task.name)) continue;
    const sourceDir = path.join(runningHub, task.name);
    const files = await readdir(sourceDir, { withFileTypes: true }).catch(() => []);
    for (const file of files) {
      if (!file.isFile() || !/^footage-[1-9]\d*\.mp4$/i.test(file.name)) continue;
      const source = path.join(sourceDir, file.name);
      const destinationDir = projectRunningHubCacheDir(projectId, task.name);
      const destination = path.join(destinationDir, file.name);
      await mkdir(destinationDir, { recursive: true });
      const destinationInfo = await lstat(destination).catch(() => undefined);
      if (!destinationInfo) {
        await rename(source, destination);
        summary.migratedFiles += 1;
      } else {
        const sourceInfo = await lstat(source).catch(() => undefined);
        if (sourceInfo?.isFile() && destinationInfo.isFile() && sourceInfo.size === destinationInfo.size) {
          await rm(source, { force: true });
          summary.removedFiles += 1;
        }
      }
    }
  }
}

async function removeOldEntries(root: string, cutoffMs: number, summary: StorageCleanupResult, preserve = new Set<string>()) {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (preserve.has(entry.name)) continue;
    const target = path.join(root, entry.name);
    const info = await lstat(target).catch(() => undefined);
    if (!info) continue;
    if (info.isSymbolicLink() || info.isFile()) {
      if (info.mtimeMs <= cutoffMs) {
        await rm(target, { force: true });
        summary.removedFiles += 1;
      }
      continue;
    }
    if (!info.isDirectory()) continue;
    await removeOldEntries(target, cutoffMs, summary);
    const remaining = await readdir(target).catch(() => ["unknown"]);
    if (remaining.length === 0) {
      await rm(target, { recursive: true, force: true });
      summary.removedDirectories += 1;
    }
  }
}

async function removeOldPartials(root: string, cutoffMs: number, summary: StorageCleanupResult) {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const target = path.join(root, entry.name);
    const info = await lstat(target).catch(() => undefined);
    if (!info || info.isSymbolicLink()) continue;
    if (info.isDirectory()) {
      if (entry.name !== "cache") await removeOldPartials(target, cutoffMs, summary);
    } else if (info.isFile() && /\.partial(?:\.mp4)?$/i.test(entry.name) && info.mtimeMs <= cutoffMs) {
      await rm(target, { force: true });
      summary.removedFiles += 1;
    }
  }
}

async function cleanupAfter(markerPath: string): Promise<number | undefined> {
  try {
    const data = JSON.parse(await readFile(markerPath, "utf8")) as { cleanupAfter?: string };
    const value = Date.parse(data.cleanupAfter ?? "");
    return Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function scheduleProjectCleanup(projectId: string, cleanupAfterMs: number) {
  const existing = projectCleanupTimers.get(projectId);
  if (existing) clearTimeout(existing);
  const schedule = () => {
    const remaining = cleanupAfterMs - Date.now();
    if (remaining <= 0) {
      projectCleanupTimers.delete(projectId);
      void runStorageCleanup().catch(error => console.error("Project cache cleanup failed", error));
      return;
    }
    const timer = setTimeout(schedule, Math.min(remaining, MAX_TIMER_MS));
    timer.unref();
    projectCleanupTimers.set(projectId, timer);
  };
  schedule();
}

export async function markProjectCacheForCleanup(projectId: string, now = Date.now()) {
  if (!PROJECT_ID.test(projectId)) throw new Error("Invalid project id");
  const cacheDir = projectCacheDir(projectId);
  await mkdir(cacheDir, { recursive: true });
  const cleanupAfterMs = now + config.storageCleanup.projectAfterExportMs;
  const marker = path.join(cacheDir, CLEANUP_MARKER);
  const partial = marker + ".partial";
  await writeFile(partial, JSON.stringify({
    exportedAt: new Date(now).toISOString(),
    cleanupAfter: new Date(cleanupAfterMs).toISOString(),
  }, null, 2));
  await rename(partial, marker);
  scheduleProjectCleanup(projectId, cleanupAfterMs);
  return new Date(cleanupAfterMs);
}

export async function projectRunningHubPreviewCache(projectId: string, taskId: string, index: number) {
  if (!PROJECT_ID.test(projectId) || !PROJECT_ID.test(taskId) || !Number.isSafeInteger(index) || index < 1) {
    throw new Error("Invalid project cache path");
  }
  const dir = projectRunningHubCacheDir(projectId, taskId);
  await mkdir(dir, { recursive: true });
  return path.join(dir, `footage-${index}.mp4`);
}

export async function runStorageCleanup(now = Date.now(), options: { cleanupVideos?: boolean } = {}): Promise<StorageCleanupResult> {
  const summary = result();
  summary.diskPercent = await storageDiskPercent();
  const generalCutoff = now - config.storageCleanup.generalMaxAgeMs;
  const globalCache = path.join(config.dataDir, "cache");
  const projectsRoot = path.join(config.dataDir, "projects");
  await mkdir(globalCache, { recursive: true });
  await removeOldEntries(globalCache, generalCutoff, summary);

  const projects = await readdir(projectsRoot, { withFileTypes: true }).catch(() => []);
  for (const project of projects) {
    if (!project.isDirectory() || !PROJECT_ID.test(project.name)) continue;
    if (isProjectActivityActive(project.name)) continue;
    await migrateLegacyPreviewCache(project.name, summary);
    const cacheDir = projectCacheDir(project.name);
    const marker = path.join(cacheDir, CLEANUP_MARKER);
    const due = await cleanupAfter(marker);
    if (due !== undefined && due <= now) {
      const timer = projectCleanupTimers.get(project.name);
      if (timer) clearTimeout(timer);
      projectCleanupTimers.delete(project.name);
      await rm(cacheDir, { recursive: true, force: true });
      await mkdir(cacheDir, { recursive: true });
      summary.removedDirectories += 1;
      summary.expiredProjectCaches.push(project.name);
    } else {
      await removeOldEntries(cacheDir, generalCutoff, summary, new Set([CLEANUP_MARKER]));
    }
    await removeOldPartials(path.join(projectsRoot, project.name), generalCutoff, summary);
    if (options.cleanupVideos !== false) {
      const videos = await cleanupProjectVideoOutputs(project.name, now, summary.diskPercent);
      summary.videos.deletedFiles += videos.deletedFiles;
      summary.videos.deletedTaskDirectories += videos.deletedTaskDirectories;
      summary.videos.deletedBytes += videos.deletedBytes;
      for (const [reason, count] of Object.entries(videos.reasons)) {
        const key = reason as keyof typeof summary.videos.reasons;
        summary.videos.reasons[key] = (summary.videos.reasons[key] ?? 0) + (count ?? 0);
      }
    }
  }
  return summary;
}

export function startStorageCleanupScheduler() {
  const timer = setInterval(() => {
    void runStorageCleanup().catch(error => console.error("Storage cleanup failed", error));
  }, config.storageCleanup.intervalMs);
  timer.unref();
  return timer;
}
