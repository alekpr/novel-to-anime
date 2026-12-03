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

it("generates missing prompts and refreshes changed refs while preserving manual drafts and unrelated stale prompts", async () => {
  const scene = { dramaBeat: {}, estDurationSec: 10, shotsApproved: true, generatedDialogueRemoved: true };
  const select = vi.fn().mockReturnValue({ sort: () => ({ lean: async () => [
    { ...scene, _id: "edited", sceneCode: "EP01-S01", shotReferenceKeys: ["saved-ref", "new-ref"],
      clips: [{ videoPrompt: "Edited by hand", stale: true, referenceSlots: [{ resourceKey: "saved-ref" }], promptRevision: { kind: "manual" } }] },
    { ...scene, _id: "missing", sceneCode: "EP01-S02", clips: [{ videoPrompt: "  " }] },
    { ...scene, _id: "unapproved", sceneCode: "EP01-S03", clips: [], shotsApproved: false },
    { ...scene, _id: "stale", sceneCode: "EP01-S04", shotReferenceKeys: ["same-ref"],
      clips: [{ videoPrompt: "Existing", stale: true, referenceSlots: [{ resourceKey: "same-ref" }] }] },
    { ...scene, _id: "changed-refs", sceneCode: "EP01-S05", shotReferenceKeys: ["saved-ref", "new-ref"],
      clips: [{ videoPrompt: "Existing", stale: true, referenceSlots: [{ resourceKey: "saved-ref" }] }] },
  ] }) });
  mocks.scenes.mockReturnValue({ select });
  mocks.generate.mockResolvedValue({ clips: [{ durationSec: 10, prompt: "New" }], validationErrors: [] });

  const response = await app.inject({ method: "POST", url: "/episodes/example/generate-all-prompts", payload: { missingOnly: true } });
  expect(response.statusCode).toBe(200);
  expect(select).toHaveBeenCalledWith(expect.stringContaining("shotReferenceKeys clips.videoPrompt clips.stale clips.referenceSlots.resourceKey"));
  expect(mocks.generate.mock.calls).toEqual([["missing", { missingOnly: true }], ["changed-refs", { missingOnly: true }]]);
  expect(response.json()).toEqual({ total: 3, results: [
    { sceneCode: "EP01-S02", clipCount: 1, errors: [] },
    { sceneCode: "EP01-S03", clipCount: 0, errors: ["อนุมัติช็อตของคลิปนี้ในขั้น Shots ก่อนสร้างพรอมป์"] },
    { sceneCode: "EP01-S05", clipCount: 1, errors: [] },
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
