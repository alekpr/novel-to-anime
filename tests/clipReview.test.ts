import Fastify from "fastify";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { promptRoutes } from "../src/routes/prompts.js";

const update = vi.hoisted(() => vi.fn());
vi.mock("../src/models/Scene.js", () => ({ Scene: { updateOne: update } }));

const app = Fastify();
app.register(promptRoutes);
afterAll(() => app.close());
beforeEach(() => update.mockReset());

const sceneId = "111111111111111111111111";
const clipCode = "EP03-S01-C01";
const review = (passed: boolean, promptVersion: number) => app.inject({
  method: "PATCH", url: `/scenes/${sceneId}/clips/${clipCode}/review`, payload: { passed, promptVersion },
});
const filter = (promptVersion: unknown) => ({
  _id: sceneId, clips: { $elemMatch: { clipCode, stale: { $ne: true }, videoPrompt: /\S/, promptVersion } },
});

it("marks and unmarks only the specified clip at its current prompt version", async () => {
  update.mockResolvedValue({ matchedCount: 1 });
  expect((await review(true, 8)).json()).toEqual({ passed: true });
  expect(update).toHaveBeenLastCalledWith(filter(8), { $set: { "clips.$.reviewedPromptVersion": 8 } });
  expect((await review(false, 8)).json()).toEqual({ passed: false });
  expect(update).toHaveBeenLastCalledWith(filter(8), { $unset: { "clips.$.reviewedPromptVersion": "" } });
});

it("supports older unversioned prompts and rejects updates when the version no longer matches", async () => {
  update.mockResolvedValueOnce({ matchedCount: 1 }).mockResolvedValueOnce({ matchedCount: 0 });
  expect((await review(true, 1)).statusCode).toBe(200);
  expect(update).toHaveBeenLastCalledWith(filter({ $in: [1, null] }), { $set: { "clips.$.reviewedPromptVersion": 1 } });
  expect((await review(true, 8)).statusCode).toBe(409);
  expect((await review(true, 0)).statusCode).toBe(400);
  expect(update).toHaveBeenCalledTimes(2);
});
