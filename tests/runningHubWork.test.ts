import { afterEach, expect, it, vi } from "vitest";
import { runningHubApi, type VideoJob } from "../web/src/features/video/runningHubApi";
import { trackAiWork } from "../web/src/lib/aiWork";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const active = vi.hoisted(() => new Set<{ label: string }>());
vi.mock("../web/src/lib/api", () => ({ default: api }));
vi.mock("../web/src/lib/aiWork", () => ({
  trackAiWork: (work: { label: string }) => {
    active.add(work);
    return () => active.delete(work);
  },
}));
afterEach(() => {
  active.clear();
  vi.resetAllMocks();
});

const clip = "EP02-S04-C01";
const pending: VideoJob = { id: "job-1", taskId: "task-1", status: "running", videos: [] };
const labels = () => [...active].map(work => work.label);

it("shows the queue once during submission and background polling, while keeping an unrelated clip visible", async () => {
  const stopQueue = trackAiWork({ label: "Queue", cancel: vi.fn() });
  const releaseClip = runningHubApi.trackQueuedClip("scene-1", clip);
  let completeSend!: (response: { data: { job: VideoJob } }) => void;
  try {
    api.post.mockReturnValueOnce(new Promise(resolve => { completeSend = resolve; }));
    const sending = runningHubApi.send("scene-1", clip, new FormData());
    expect(labels()).toEqual(["Queue"]);
    completeSend({ data: { job: pending } });
    await sending;
    api.get.mockResolvedValueOnce({ data: { job: pending } });
    await runningHubApi.getJob("scene-1", clip);
    expect(labels()).toEqual(["Queue"]);

    const standalone = { ...pending, id: "job-2", taskId: "task-2" };
    api.get.mockResolvedValueOnce({ data: { job: standalone } });
    await runningHubApi.getJob("scene-2", "EP02-S05-C01");
    expect(labels()).toEqual(["Queue", "RunningHub กำลังสร้าง EP02-S05-C01"]);

    api.post.mockResolvedValueOnce({ data: { job: { ...pending, status: "cancelled" } } });
    await runningHubApi.cancelVideo(pending.id);
    releaseClip();
    expect(labels()).toEqual(["Queue", "RunningHub กำลังสร้าง EP02-S05-C01"]);
    api.get.mockResolvedValueOnce({ data: { job: { ...standalone, status: "succeeded" } } });
    await runningHubApi.getJob("scene-2", "EP02-S05-C01");
  } finally {
    releaseClip();
    stopQueue();
  }
  expect(labels()).toEqual([]);
});

it("keeps a submitted clip visible on its own if queue tracking ends while RunningHub is still rendering", async () => {
  const releaseClip = runningHubApi.trackQueuedClip("scene-1", clip);
  api.get.mockResolvedValueOnce({ data: { job: pending } });
  await runningHubApi.getJob("scene-1", clip);
  expect(labels()).toEqual([]);
  releaseClip();
  expect(labels()).toEqual([`RunningHub กำลังสร้าง ${clip}`]);
  api.get.mockResolvedValueOnce({ data: { job: { ...pending, status: "failed" } } });
  await runningHubApi.getJob("scene-1", clip);
  expect(labels()).toEqual([]);
});
