import type PQueue from "p-queue";
import { beforeEach, expect, it, vi } from "vitest";
import { aiSignal } from "../src/llm/aiWork.js";
import { cancelJob, dispatchJob } from "../src/queues/dispatcher.js";
import { queues } from "../src/queues/jobRunner.js";

const mocks = vi.hoisted(() => ({
  create: vi.fn(), updateOne: vi.fn(), findByIdAndUpdate: vi.fn(), generate: vi.fn(), release: vi.fn(),
}));
vi.mock("../src/models/Job.js", () => ({ Job: mocks }));
vi.mock("../src/services/bible.service.js", () => ({ runBibleExtraction: vi.fn() }));
vi.mock("../src/services/scene.service.js", () => ({ runSceneBreakdown: vi.fn() }));
vi.mock("../src/services/shot.service.js", () => ({ runShotList: mocks.generate }));
vi.mock("../src/services/qa.service.js", () => ({ runQA: vi.fn() }));
vi.mock("../src/services/projectLifecycle.service.js", () => ({ holdProjectActivity: async () => mocks.release }));
vi.mock("../src/queues/jobRunner.js", async () => {
  const { default: Queue } = await import("p-queue");
  return { queues: { shots: new Queue({ concurrency: 1 }) } };
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.create.mockResolvedValue({ _id: "job" });
});

it("cancels an admitted Shots job, reports it as cancelled, and releases the project", async () => {
  mocks.generate.mockImplementation(async () => {
    const signal = aiSignal()!;
    await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  const id = await dispatchJob("project", "episode", "S3");
  expect(await cancelJob(id)).toBe(true);
  expect(mocks.findByIdAndUpdate).toHaveBeenCalledWith(id, expect.objectContaining({ status: "cancelled", error: null }));
  expect(mocks.release).toHaveBeenCalledOnce();
  expect(await cancelJob(id)).toBe(false);
});

it("marks a waiting job cancelled before it is admitted and skips calling the model", async () => {
  const queue: PQueue = queues.shots;
  queue.pause();
  try {
    const id = await dispatchJob("project", "episode", "S3");
    expect(await cancelJob(id)).toBe(true);
    expect(mocks.updateOne).toHaveBeenCalledWith({ _id: id, status: "queued" }, expect.objectContaining({ status: "cancelled" }));
    expect(mocks.generate).not.toHaveBeenCalled();
  } finally {
    queue.start();
    await queue.onIdle();
  }
  expect(mocks.generate).not.toHaveBeenCalled();
});
