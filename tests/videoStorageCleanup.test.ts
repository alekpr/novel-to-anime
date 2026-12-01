import { describe, expect, it } from "vitest";
import { config } from "../src/config/index.js";
import { videoDeletionReason } from "../src/services/videoStorageCleanup.service.js";

const now = Date.UTC(2026, 11, 1);
const daysAgo = (days: number) => new Date(now - days * 24 * 60 * 60 * 1000);

describe("video output retention policy", () => {
  it("keeps the latest output until it has been exported", () => {
    expect(videoDeletionReason({
      status: "succeeded", isLatest: true, createdAt: daysAgo(60), finishedAt: daysAgo(60),
    }, now, 99)).toBeUndefined();
  });

  it("removes superseded takes after seven days or immediately at disk warning", () => {
    expect(videoDeletionReason({
      status: "succeeded", isLatest: false, createdAt: daysAgo(8), finishedAt: daysAgo(8),
    }, now)).toBe("superseded-expired");
    expect(videoDeletionReason({
      status: "succeeded", isLatest: false, createdAt: daysAgo(1), finishedAt: daysAgo(1),
    }, now, config.storageCleanup.diskWarningPercent)).toBe("disk-warning-superseded");
  });

  it("keeps workspace-backed exports for seven days and unbacked exports for fourteen", () => {
    expect(videoDeletionReason({
      status: "succeeded", isLatest: true, createdAt: daysAgo(30), finishedAt: daysAgo(30),
      packageExportedAt: daysAgo(8), workspaceSavedAt: daysAgo(7),
    }, now)).toBe("exported-workspace-expired");
    expect(videoDeletionReason({
      status: "succeeded", isLatest: true, createdAt: daysAgo(30), finishedAt: daysAgo(30),
      packageExportedAt: daysAgo(15),
    }, now)).toBe("exported-no-workspace-expired");
  });

  it("only performs critical cleanup on a latest take that has both backups", () => {
    expect(videoDeletionReason({
      status: "succeeded", isLatest: true, createdAt: daysAgo(2), finishedAt: daysAgo(2),
      packageExportedAt: daysAgo(1), workspaceSavedAt: daysAgo(1),
    }, now, config.storageCleanup.diskCriticalPercent)).toBe("disk-critical-exported-workspace");
    expect(videoDeletionReason({
      status: "succeeded", isLatest: true, createdAt: daysAgo(2), finishedAt: daysAgo(2),
      packageExportedAt: daysAgo(1),
    }, now, 99)).toBeUndefined();
  });

  it("removes failed jobs after three days", () => {
    expect(videoDeletionReason({
      status: "failed", isLatest: false, createdAt: daysAgo(4), finishedAt: daysAgo(4),
    }, now)).toBe("failed-expired");
  });
});
