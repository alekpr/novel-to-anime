import Fastify from "fastify";
import { afterAll, expect, it, vi } from "vitest";
import { promptRoutes } from "../src/routes/prompts.js";
import { SceneCameraHandoffError } from "../src/services/sceneCameraHandoff.js";

const mocks = vi.hoisted(() => ({ scenes: vi.fn(), scene: vi.fn(), generate: vi.fn() }));
vi.mock("../src/models/Scene.js", () => ({ Scene: { find: mocks.scenes, findById: mocks.scene } }));
vi.mock("../src/models/Episode.js", () => ({ Episode: { findById: () => ({ lean: async () => ({}) }) } }));
vi.mock("../src/services/prompt.service.js", () => ({ runPromptGeneration: mocks.generate }));

const app = Fastify();
app.register(promptRoutes);
afterAll(() => app.close());

it("generates only missing clip prompts and leaves stale or manually edited prompts alone", async () => {
  const scene = { dramaBeat: {}, estDurationSec: 10, shotsApproved: true, generatedDialogueRemoved: true };
  mocks.scenes.mockReturnValue({ select: () => ({ sort: () => ({ lean: async () => [
    { ...scene, _id: "edited", sceneCode: "EP01-S01", clips: [{ videoPrompt: "Edited by hand", stale: true }] },
    { ...scene, _id: "missing", sceneCode: "EP01-S02", clips: [{ videoPrompt: "  " }] },
    { ...scene, _id: "unapproved", sceneCode: "EP01-S03", clips: [], shotsApproved: false },
  ] }) }) });
  mocks.generate.mockResolvedValue({ clips: [{ durationSec: 10, prompt: "New" }], validationErrors: [] });

  const response = await app.inject({ method: "POST", url: "/episodes/example/generate-all-prompts", payload: { missingOnly: true } });
  expect(response.statusCode).toBe(200);
  expect(mocks.generate).toHaveBeenCalledExactlyOnceWith("missing", { missingOnly: true });
  expect(response.json()).toEqual({ total: 2, results: [
    { sceneCode: "EP01-S02", clipCount: 1, errors: [] },
    { sceneCode: "EP01-S03", clipCount: 0, errors: ["อนุมัติช็อตของคลิปนี้ในขั้น Shots ก่อนสร้างพรอมป์"] },
  ] });
});

it("returns a Stage 6 conflict with the camera handoff message for a single clip", async () => {
  const scene = { dramaBeat: {}, estDurationSec: 7, shotsApproved: true, generatedDialogueRemoved: true };
  mocks.scene.mockReturnValueOnce({ lean: async () => scene });
  mocks.scenes.mockReturnValueOnce({ select: () => ({ lean: async () => [scene] }) });
  const message = "มุมเปิดของ EP05-S03 ใกล้กับมุมปิดของ EP05-S02";
  mocks.generate.mockRejectedValueOnce(new SceneCameraHandoffError(message));

  const response = await app.inject({ method: "POST", url: "/scenes/example/generate-prompt" });
  expect(response.statusCode).toBe(409);
  expect(response.json()).toEqual({ error: message });
});

it("allows Stage 6 to generate an individually approved inserted clip with no planned dialogue", async () => {
  mocks.scene.mockReturnValueOnce({ lean: async () => ({
    dramaBeat: { manualInsert: true, dialoguePurpose: "" }, estDurationSec: 6, shotsApproved: true,
  }) });
  mocks.generate.mockResolvedValueOnce({ clips: [{ durationSec: 6, prompt: "A door closes." }], validationErrors: [] });
  const response = await app.inject({ method: "POST", url: "/scenes/inserted/generate-prompt" });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ clipCount: 1, totalDurationSec: 6, validationErrors: [] });
  expect(mocks.generate).toHaveBeenLastCalledWith("inserted");
});
