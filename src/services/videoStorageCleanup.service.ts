import { lstat, readdir, rm, statfs } from "node:fs/promises";
import path from "node:path";
import { config } from "../config/index.js";
import { GenerationTask } from "../models/GenerationTask.js";
import { projectRunningHubDir } from "../utils/projectStorage.js";

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const GENERATED_PREFIX = "/generated-videos/";

type VideoOutput = {
  url?: string;
  sourceUrl?: string;
  type?: string;
  packageExportedAt?: Date | null;
  workspaceSavedAt?: Date | null;
  localDeletedAt?: Date | null;
};

type VideoCandidate = {
  status: string;
  isLatest: boolean;
  createdAt: Date;
  finishedAt?: Date | null;
  packageExportedAt?: Date | null;
  workspaceSavedAt?: Date | null;
};

export type VideoDeletionReason =
  | "failed-expired"
  | "superseded-expired"
  | "exported-workspace-expired"
  | "exported-no-workspace-expired"
  | "disk-warning-superseded"
  | "disk-critical-exported-workspace";

export type VideoCleanupResult = {
  deletedFiles: number;
  deletedTaskDirectories: number;
  deletedBytes: number;
  reasons: Partial<Record<VideoDeletionReason | "orphan-expired", number>>;
};

function ageReached(value: Date | null | undefined, maxAge: number, now: number) {
  return !!value && value.getTime() <= now - maxAge;
}

export function videoDeletionReason(candidate: VideoCandidate, now: number, diskPercent = 0): VideoDeletionReason | undefined {
  const terminalAt = candidate.finishedAt ?? candidate.createdAt;
  if (candidate.status === "failed" || candidate.status === "cancelled") {
    return ageReached(terminalAt, config.storageCleanup.failedVideoMs, now) ? "failed-expired" : undefined;
  }
  if (candidate.status !== "succeeded") return undefined;
  if (!candidate.isLatest) {
    if (diskPercent >= config.storageCleanup.diskWarningPercent) return "disk-warning-superseded";
    return ageReached(terminalAt, config.storageCleanup.oldVideoTakeMs, now) ? "superseded-expired" : undefined;
  }
  if (candidate.packageExportedAt && candidate.workspaceSavedAt) {
    if (diskPercent >= config.storageCleanup.diskCriticalPercent) return "disk-critical-exported-workspace";
    const safeAt = new Date(Math.max(candidate.packageExportedAt.getTime(), candidate.workspaceSavedAt.getTime()));
    return ageReached(safeAt, config.storageCleanup.exportedVideoMs, now) ? "exported-workspace-expired" : undefined;
  }
  if (candidate.packageExportedAt && !candidate.workspaceSavedAt &&
      ageReached(candidate.packageExportedAt, config.storageCleanup.exportedWithoutWorkspaceMs, now)) {
    return "exported-no-workspace-expired";
  }
  return undefined;
}

function localOutputPath(projectId: string, taskId: string, url?: string) {
  const prefix = `${GENERATED_PREFIX}${projectId}/videos/runninghub/${taskId}/`;
  if (!url?.startsWith(prefix)) return undefined;
  const relative = url.slice(GENERATED_PREFIX.length);
  const root = path.resolve(config.dataDir, "projects", projectId, "videos", "runninghub", taskId);
  const resolved = path.resolve(config.dataDir, "projects", relative);
  return resolved.startsWith(root + path.sep) ? resolved : undefined;
}

function increment(result: VideoCleanupResult, reason: keyof VideoCleanupResult["reasons"]) {
  result.reasons[reason] = (result.reasons[reason] ?? 0) + 1;
}

export async function storageDiskPercent() {
  try {
    const stats = await statfs(config.dataDir);
    if (!stats.blocks) return 0;
    return ((stats.blocks - stats.bavail) / stats.blocks) * 100;
  } catch {
    return 0;
  }
}

export async function projectVideoStorageStatus(projectId: string) {
  const diskPercent = await storageDiskPercent();
  const tasks = await GenerationTask.find({ projectId, workflowKey: "runninghub-video" })
    .select("target params status outputs createdAt finishedAt localFilesDeletedAt").sort({ createdAt: 1 }).lean() as any[];
  const latestSucceeded = new Map<string, string>();
  for (const task of tasks) {
    if (task.status === "succeeded") {
      latestSucceeded.set(`${String(task.target?.id ?? "")}:${String(task.params?.clipCode ?? "")}`, String(task._id));
    }
  }
  let localFiles = 0;
  let localBytes = 0;
  let protectedLatest = 0;
  let deletedOutputs = 0;
  const scheduled: number[] = [];
  const now = Date.now();
  for (const task of tasks) {
    const taskId = String(task._id);
    const key = `${String(task.target?.id ?? "")}:${String(task.params?.clipCode ?? "")}`;
    const isLatest = latestSucceeded.get(key) === taskId;
    for (const output of (task.outputs ?? []) as VideoOutput[]) {
      if (output.type !== "video") continue;
      if (output.localDeletedAt) { deletedOutputs += 1; continue; }
      const file = localOutputPath(projectId, taskId, output.url);
      const info = file ? await lstat(file).catch(() => undefined) : undefined;
      if (info?.isFile()) { localFiles += 1; localBytes += info.size; }
      const terminalAt = task.finishedAt ?? task.createdAt;
      if (!isLatest) {
        scheduled.push(diskPercent >= config.storageCleanup.diskWarningPercent ? now : terminalAt.getTime() + config.storageCleanup.oldVideoTakeMs);
      } else if (output.packageExportedAt && output.workspaceSavedAt) {
        scheduled.push(diskPercent >= config.storageCleanup.diskCriticalPercent ? now :
          Math.max(output.packageExportedAt.getTime(), output.workspaceSavedAt.getTime()) + config.storageCleanup.exportedVideoMs);
      } else if (output.packageExportedAt) {
        scheduled.push(output.packageExportedAt.getTime() + config.storageCleanup.exportedWithoutWorkspaceMs);
      } else {
        protectedLatest += 1;
      }
    }
  }
  return {
    diskPercent,
    level: diskPercent >= config.storageCleanup.diskCriticalPercent ? "critical" :
      diskPercent >= config.storageCleanup.diskWarningPercent ? "warning" : "normal",
    localFiles, localBytes, protectedLatest, deletedOutputs,
    nextCleanupAt: scheduled.length ? new Date(Math.min(...scheduled)).toISOString() : null,
    policy: {
      oldTakeDays: config.storageCleanup.oldVideoTakeMs / 86_400_000,
      exportedDays: config.storageCleanup.exportedVideoMs / 86_400_000,
      exportedWithoutWorkspaceDays: config.storageCleanup.exportedWithoutWorkspaceMs / 86_400_000,
      failedDays: config.storageCleanup.failedVideoMs / 86_400_000,
      warningPercent: config.storageCleanup.diskWarningPercent,
      criticalPercent: config.storageCleanup.diskCriticalPercent,
    },
  };
}

export async function cleanupProjectVideoOutputs(projectId: string, now = Date.now(), diskPercent = 0): Promise<VideoCleanupResult> {
  const result: VideoCleanupResult = { deletedFiles: 0, deletedTaskDirectories: 0, deletedBytes: 0, reasons: {} };
  const tasks = await GenerationTask.find({ projectId, workflowKey: "runninghub-video" })
    .select("target params status outputs createdAt finishedAt localFilesDeletedAt").sort({ createdAt: 1 }).lean() as any[];
  const latestSucceeded = new Map<string, string>();
  for (const task of tasks) {
    if (task.status !== "succeeded") continue;
    const key = `${String(task.target?.id ?? "")}:${String(task.params?.clipCode ?? "")}`;
    latestSucceeded.set(key, String(task._id));
  }

  for (const task of tasks) {
    const taskId = String(task._id);
    const taskDir = path.join(projectRunningHubDir(projectId), taskId);
    const key = `${String(task.target?.id ?? "")}:${String(task.params?.clipCode ?? "")}`;
    const isLatest = latestSucceeded.get(key) === taskId;
    if ((task.status === "failed" || task.status === "cancelled") && !task.localFilesDeletedAt) {
      const reason = videoDeletionReason({ status: task.status, isLatest, createdAt: task.createdAt, finishedAt: task.finishedAt }, now, diskPercent);
      if (reason) {
        const files = await readdir(taskDir, { withFileTypes: true }).catch(() => []);
        for (const file of files) {
          if (!file.isFile()) continue;
          const info = await lstat(path.join(taskDir, file.name)).catch(() => undefined);
          if (info) { result.deletedBytes += info.size; result.deletedFiles += 1; }
        }
        await rm(taskDir, { recursive: true, force: true });
        result.deletedTaskDirectories += 1;
        increment(result, reason);
        await GenerationTask.updateOne({ _id: task._id }, { $set: { localFilesDeletedAt: new Date(now) } });
      }
      continue;
    }
    if (task.status !== "succeeded") continue;
    const outputs = (task.outputs ?? []) as VideoOutput[];
    for (let index = 0; index < outputs.length; index += 1) {
      const output = outputs[index];
      if (output.type !== "video" || output.localDeletedAt) continue;
      const reason = videoDeletionReason({
        status: task.status, isLatest, createdAt: task.createdAt, finishedAt: task.finishedAt,
        packageExportedAt: output.packageExportedAt, workspaceSavedAt: output.workspaceSavedAt,
      }, now, diskPercent);
      if (!reason) continue;
      const file = localOutputPath(projectId, taskId, output.url);
      if (file) {
        const info = await lstat(file).catch(() => undefined);
        if (info?.isFile()) {
          await rm(file, { force: true });
          result.deletedBytes += info.size;
          result.deletedFiles += 1;
        }
      }
      increment(result, reason);
      await GenerationTask.updateOne({ _id: task._id }, { $set: { [`outputs.${index}.localDeletedAt`]: new Date(now) } });
    }
    const remaining = await readdir(taskDir).catch(() => []);
    if (remaining.length === 0) {
      await rm(taskDir, { recursive: true, force: true });
      result.deletedTaskDirectories += 1;
    }
  }

  const known = new Set(tasks.map(task => String(task._id)));
  const dirs = await readdir(projectRunningHubDir(projectId), { withFileTypes: true }).catch(() => []);
  for (const dir of dirs) {
    if (!dir.isDirectory() || !OBJECT_ID.test(dir.name) || known.has(dir.name)) continue;
    const target = path.join(projectRunningHubDir(projectId), dir.name);
    const info = await lstat(target).catch(() => undefined);
    if (!info || info.mtimeMs > now - config.storageCleanup.failedVideoMs) continue;
    const files = await readdir(target, { withFileTypes: true }).catch(() => []);
    for (const file of files) {
      if (!file.isFile()) continue;
      const fileInfo = await lstat(path.join(target, file.name)).catch(() => undefined);
      if (fileInfo) { result.deletedBytes += fileInfo.size; result.deletedFiles += 1; }
    }
    await rm(target, { recursive: true, force: true });
    result.deletedTaskDirectories += 1;
    increment(result, "orphan-expired");
  }
  return result;
}
