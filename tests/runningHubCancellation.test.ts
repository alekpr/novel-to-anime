import { createHash } from "node:crypto";
import { Types } from "mongoose";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cancelRunningHubVideo } from "../src/services/runningHubVideo.service.js";

const tasks = vi.hoisted(() => ({ findOne: vi.fn(), findOneAndUpdate: vi.fn(), findById: vi.fn() }));
vi.mock("../src/models/GenerationTask.js", () => ({ GenerationTask: tasks }));
vi.mock("../src/models/RunningHubSettings.js", () => ({ RunningHubSettings: {
  findById: () => ({ select: () => ({ lean: async () => ({ apiKey: "fixture-key" }) }) }),
} }));
vi.mock("../src/services/projectLifecycle.service.js", () => ({
  withProjectActivity: (_: string, work: () => Promise<unknown>) => work(),
}));

const id = new Types.ObjectId().toString();
const pending = { _id: id, projectId: "project", runninghubTaskId: "remote-task", status: "running", outputs: [],
  params: { credential: createHash("sha256").update("fixture-key").digest("hex") } };

beforeEach(() => { vi.resetAllMocks(); tasks.findOne.mockResolvedValue(pending); });
afterEach(() => vi.unstubAllGlobals());

it("cancels the expected remote task, then clears the local active key", async () => {
  const fetch = vi.fn(async () => Response.json({ code: 0, data: null }));
  vi.stubGlobal("fetch", fetch);
  tasks.findOneAndUpdate.mockResolvedValue({ ...pending, status: "cancelled" });
  expect(await cancelRunningHubVideo(id)).toMatchObject({ id, status: "cancelled" });
  expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pathname: "/task/openapi/cancel" }),
    expect.objectContaining({ method: "POST", body: JSON.stringify({ taskId: "remote-task", apiKey: "fixture-key" }) }));
  expect(tasks.findOneAndUpdate).toHaveBeenCalledWith({ _id: id, status: { $in: ["queued", "running"] } },
    expect.objectContaining({ $set: expect.objectContaining({ status: "cancelled" }), $unset: { activeKey: "" } }), { new: true });
});

it("keeps a completed video if the provider finishes before cancellation", async () => {
  const fetch = vi.fn(async () => Response.json({ code: 0, data: null }));
  vi.stubGlobal("fetch", fetch);
  tasks.findOneAndUpdate.mockResolvedValue(null);
  tasks.findById.mockResolvedValue({ ...pending, status: "succeeded", outputs: [{ type: "video", url: "/saved" }] });
  expect(await cancelRunningHubVideo(id)).toMatchObject({ status: "succeeded", videos: ["/saved"] });
});
