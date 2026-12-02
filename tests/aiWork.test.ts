import Fastify from "fastify";
import PQueue from "p-queue";
import { afterEach, expect, it, vi } from "vitest";
import { aiSignal, AiCancelledError, checkAiCancellation, enqueueAiWork, runAiWork } from "../src/llm/aiWork.js";
import { registerAiCancellation } from "../src/routes/aiWork.js";
import { changeAiTab, trackAiWork } from "../web/src/lib/aiWork";

afterEach(() => vi.unstubAllGlobals());

it("signals the active server request and prevents its late result from saving", async () => {
  const app = Fastify();
  registerAiCancellation(app);
  const save = vi.fn();
  let started!: () => void;
  const start = new Promise<void>(resolve => { started = resolve; });
  app.register(async routes => {
    routes.post("/generate", async () => {
      const signal = aiSignal()!;
      await new Promise<void>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        started();
      });
      save();
    });
  });
  const id = "12345678-1234-1234-1234-123456789abc";
  try {
    const request = app.inject({ method: "POST", url: "/generate", headers: { "x-ai-operation-id": id } }).then(result => result);
    await start;
    const stop = await app.inject({ method: "POST", url: `/ai-operations/${id}/cancel` });
    expect(stop.json()).toEqual({ cancelled: true });
    expect((await request).statusCode).toBe(409);
    expect(save).not.toHaveBeenCalled();
    const repeated = await app.inject({ method: "POST", url: `/ai-operations/${id}/cancel` });
    expect(repeated.json()).toEqual({ cancelled: false });
  } finally {
    await app.close();
  }
});

it("skips AI work cancelled while waiting in a reused queue", async () => {
  const queue = new PQueue({ concurrency: 1, autoStart: false });
  const controller = new AbortController();
  const generate = vi.fn(async () => checkAiCancellation());
  const queued = runAiWork(controller.signal, () => enqueueAiWork(queue, generate));
  const rejected = expect(queued).rejects.toBeInstanceOf(AiCancelledError);
  controller.abort(new AiCancelledError());
  queue.start();
  await rejected;
  expect(generate).not.toHaveBeenCalled();
});

it("stays on the current tab on decline and switches only after confirmed cancellation", async () => {
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal("window", { confirm, alert: vi.fn() });
  let resolveCancel!: () => void;
  const cancel = vi.fn(() => new Promise<void>(resolve => { resolveCancel = resolve; }));
  const navigate = vi.fn();
  const done = trackAiWork({ label: "Shots", cancel });
  try {
    changeAiTab(navigate);
    expect(cancel).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    changeAiTab(navigate);
    expect(cancel).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
    resolveCancel();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
  } finally {
    done();
  }
});

it("keeps clip planning and image preparation running when switching between those steps", () => {
  const confirm = vi.fn().mockReturnValue(false);
  vi.stubGlobal("window", { confirm, alert: vi.fn() });
  const cancelClips = vi.fn();
  const cancelImages = vi.fn();
  const showImages = vi.fn();
  const showClips = vi.fn();
  const showShots = vi.fn();
  const doneClips = trackAiWork({ label: "Clips", scope: "scenes", cancel: cancelClips });
  const doneImages = trackAiWork({ label: "ภาพ Prompt", scope: "images", cancel: cancelImages });
  try {
    changeAiTab(showImages, ["images", "scenes"]);
    changeAiTab(showClips, ["images", "scenes"]);
    expect(showImages).toHaveBeenCalledOnce();
    expect(showClips).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
    expect(cancelClips).not.toHaveBeenCalled();
    expect(cancelImages).not.toHaveBeenCalled();

    changeAiTab(showShots);
    expect(confirm).toHaveBeenCalledOnce();
    expect(showShots).not.toHaveBeenCalled();
  } finally {
    doneClips();
    doneImages();
  }
});
