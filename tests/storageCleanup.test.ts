import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { config } from "../src/config/index.js";
import { markProjectCacheForCleanup, runStorageCleanup } from "../src/services/storageCleanup.service.js";

const projectId = "0123456789abcdef01234567";
let originalDataDir: string;
let dataDir: string;

async function exists(file: string) {
  return !!(await stat(file).catch(() => undefined));
}

describe("storage cleanup", () => {
  beforeEach(async () => {
    originalDataDir = config.dataDir;
    dataDir = await mkdtemp(path.join(tmpdir(), "novel-storage-cleanup-"));
    config.dataDir = dataDir;
    await mkdir(path.join(dataDir, "projects", projectId), { recursive: true });
  });

  afterEach(async () => {
    config.dataDir = originalDataDir;
    await rm(dataDir, { recursive: true, force: true });
  });

  it("removes old cache and partials without deleting persistent project media", async () => {
    const now = Date.now();
    const old = new Date(now - config.storageCleanup.generalMaxAgeMs - 60_000);
    const cacheFile = path.join(dataDir, "projects", projectId, "cache", "preview.mp4");
    const persistent = path.join(dataDir, "projects", projectId, "videos", "runninghub", "source.mp4");
    const partial = persistent + ".partial";
    await mkdir(path.dirname(cacheFile), { recursive: true });
    await mkdir(path.dirname(persistent), { recursive: true });
    await writeFile(cacheFile, "cache");
    await writeFile(persistent, "source");
    await writeFile(partial, "partial");
    await Promise.all([utimes(cacheFile, old, old), utimes(persistent, old, old), utimes(partial, old, old)]);

    await runStorageCleanup(now, { cleanupVideos: false });

    expect(await exists(cacheFile)).toBe(false);
    expect(await exists(partial)).toBe(false);
    expect(await readFile(persistent, "utf8")).toBe("source");
  });

  it("moves legacy normalized previews out of persistent RunningHub output", async () => {
    const taskId = "abcdef0123456789abcdef01";
    const legacy = path.join(dataDir, "projects", projectId, "videos", "runninghub", taskId, "footage-1.mp4");
    const cached = path.join(dataDir, "projects", projectId, "cache", "runninghub", taskId, "footage-1.mp4");
    await mkdir(path.dirname(legacy), { recursive: true });
    await writeFile(legacy, "normalized-preview");

    const summary = await runStorageCleanup(Date.now(), { cleanupVideos: false });

    expect(await exists(legacy)).toBe(false);
    expect(await readFile(cached, "utf8")).toBe("normalized-preview");
    expect(summary.migratedFiles).toBe(1);
  });

  it("expires all project cache three days after a successful package export", async () => {
    const now = Date.now();
    const cacheFile = path.join(dataDir, "projects", projectId, "cache", "runninghub", "preview.mp4");
    await mkdir(path.dirname(cacheFile), { recursive: true });
    await writeFile(cacheFile, "cache");
    const cleanupAfter = await markProjectCacheForCleanup(projectId, now);

    await runStorageCleanup(cleanupAfter.getTime() - 1, { cleanupVideos: false });
    expect(await exists(cacheFile)).toBe(true);

    const summary = await runStorageCleanup(cleanupAfter.getTime(), { cleanupVideos: false });
    expect(await exists(cacheFile)).toBe(false);
    expect(summary.expiredProjectCaches).toEqual([projectId]);
    expect(await exists(path.join(dataDir, "projects", projectId, "cache"))).toBe(true);
  });
});
