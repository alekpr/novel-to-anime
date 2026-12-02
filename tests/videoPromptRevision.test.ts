import { Types } from "mongoose";
import { beforeEach, expect, it, vi } from "vitest";
import { ManualVideoPromptInput, saveManualVideoPrompt } from "../src/services/videoPromptRevision.service.js";
import { type VideoReferenceSlot } from "../src/utils/videoClipInputs.js";
import { propImageKey } from "../src/utils/imageReferenceKeys.js";
import { updateDraftPictures } from "../web/src/features/video/manualPictureSelection.js";

const db = vi.hoisted(() => ({ scene: vi.fn(), source: vi.fn(), save: vi.fn(), generate: vi.fn(), props: vi.fn() }));
vi.mock("../src/models/Scene.js", () => ({ Scene: { findById: db.scene, updateOne: db.save } }));
vi.mock("../src/models/PropObject.js", () => ({ PropObject: { find: db.props } }));
vi.mock("../src/models/Character.js", () => ({ Character: { find: () => ({ select: () => ({ lean: async () => [] }) }) } }));
vi.mock("../src/models/Location.js", () => ({ Location: { find: () => ({ select: () => ({ lean: async () => [] }) }) } }));
vi.mock("../src/models/GenerationTask.js", () => ({ GenerationTask: { findOne: db.source } }));
vi.mock("../src/services/runningHubVideo.service.js", () => ({ runningHubVideoKey: "runninghub-video" }));
vi.mock("../src/services/projectLifecycle.service.js", () => ({
  withProjectActivity: (_: string, work: () => Promise<unknown>) => work(),
}));
vi.mock("../src/llm/client.js", () => ({
  callStructured: db.generate, LLMOutputValidationError: class extends Error {}, LLMRequestError: class extends Error {},
}));

const sceneId = new Types.ObjectId();
const projectId = new Types.ObjectId();
const original = [
  "6 seconds, vertical 9:16.",
  "<Subject 1>: <Picture 1>[The father]",
  "[Shot 1] 00:00.000–00:06.000. Camera angle: frontal. Camera setup: 65 mm medium close-up (full-frame equivalent). Camera-to-subject distance: 1.2 m. Frame his chest and face.",
  "Opening continuity: He stays beside the counter.",
  "<Subject 1> (S1) says in a low voice: <d>[Thai] อยู่ไหนลูก</d>",
].join("\n");
beforeEach(() => {
  vi.resetAllMocks();
  db.scene.mockReturnValue({ select: () => ({ lean: async () => ({
    _id: sceneId, projectId, dramaBeat: {}, shotsApproved: true,
    clips: [{ clipCode: "EP01-S01-C01", promptVersion: 1, durationSec: 6, videoPrompt: original }],
  }) }) });
  db.save.mockResolvedValue({ matchedCount: 1 });
});

it("saves the exact manual edit as a new version of only the matching clip without AI or changing refs", async () => {
  db.source.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => null }) }) });
  const videoPrompt = `${original}\nDirection: Hold the final look.\n`;
  const input = ManualVideoPromptInput.parse({ videoPrompt, promptVersion: 1 });
  expect(ManualVideoPromptInput.safeParse({ videoPrompt: "\n ", promptVersion: 1 }).success).toBe(false);
  const result = await saveManualVideoPrompt(String(sceneId), "EP01-S01-C01", input);
  expect(result).toMatchObject({ videoPrompt, promptVersion: 2, promptRevision: { kind: "manual", sourceVideoCount: 0 } });
  expect(db.save).toHaveBeenCalledWith(expect.objectContaining({
    clips: { $elemMatch: expect.objectContaining({ clipCode: "EP01-S01-C01", videoPrompt: original, promptVersion: 1 }) },
  }), { $set: {
    "clips.$.videoPrompt": videoPrompt, "clips.$.promptVersion": 2, "clips.$.promptRevision": result.promptRevision,
  } });
  expect(db.generate).not.toHaveBeenCalled();
  await expect(saveManualVideoPrompt(String(sceneId), "EP01-S01-C01", { ...input, promptVersion: 2 })).rejects.toMatchObject({ statusCode: 409 });
  db.save.mockResolvedValueOnce({ matchedCount: 0 });
  await expect(saveManualVideoPrompt(String(sceneId), "EP01-S01-C01", input)).rejects.toMatchObject({ statusCode: 409 });
});

it("keeps the selected Stage 4 outfit and its subject picture when manually editing Stage 7", async () => {
  const locked = original.replace("[Shot 1]", "Wardrobe for <Subject 1>: Blue linen jacket\n[Shot 1]");
  const slots = [{ index: 1, name: "Father", role: "character", resourceKey: "wardrobe-ref" },
    { index: 2, name: "Extra", role: "extra", resourceKey: "extra-ref" }];
  db.scene.mockReturnValue({ select: () => ({ lean: async () => ({
    _id: sceneId, projectId, dramaBeat: {}, shotsApproved: true,
    clips: [{ clipCode: "EP01-S01-C01", promptVersion: 1, durationSec: 6, videoPrompt: locked, referenceSlots: slots }],
  }) }) });
  db.source.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => null }) }) });
  for (const videoPrompt of [locked.replace("Blue linen jacket", "White shirt"), locked.replace("<Picture 1>", "<Picture 2>")]) {
    await expect(saveManualVideoPrompt(String(sceneId), "EP01-S01-C01", { videoPrompt, promptVersion: 1 }))
      .rejects.toMatchObject({ statusCode: 422 });
  }
  expect(db.save).not.toHaveBeenCalled();
  await expect(saveManualVideoPrompt(String(sceneId), "EP01-S01-C01", {
    videoPrompt: locked.replace("Frame his chest and face.", "Shift the focus to his face."), promptVersion: 1,
  })).resolves.toMatchObject({ promptVersion: 2 });
});

it("saves manually selected images and safely renumbers prompt references without editing dialogue", async () => {
  const extraId = new Types.ObjectId();
  const extraKey = propImageKey(String(extraId));
  const slots: VideoReferenceSlot[] = [
    { index: 1, name: "Father", role: "character" },
    { index: 2, name: "Counter", role: "location" },
  ];
  const previous = original.replace("[The father]", "[The father]\n<Subject 2>: <Picture 2>[A wooden counter]")
    .replace("อยู่ไหนลูก", "อยู่ไหนลูก <Picture 9>");
  db.scene.mockReturnValue({ select: () => ({ lean: async () => ({
    _id: sceneId, projectId, dramaBeat: {}, shotsApproved: true,
    clips: [{ clipCode: "EP01-S01-C01", promptVersion: 1, durationSec: 6, videoPrompt: previous, referenceSlots: slots }],
  }) }) });
  db.props.mockReturnValue({ select: () => ({ lean: async () => [{ _id: extraId, name: "Phone" }] }) });
  db.source.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => null }) }) });
  const prompt = updateDraftPictures(previous, ["current:1", "current:2"], ["current:2", extraKey]);
  expect(prompt).toContain("<Subject 2>: <Picture 1>[A wooden counter]");
  expect(prompt).toContain("Additional image references: <Picture 2>.");
  expect(prompt).toContain("<d>[Thai] อยู่ไหนลูก <Picture 9></d>");
  expect(prompt).not.toContain("<Subject 1>: <Picture");
  const input = { videoPrompt: prompt, promptVersion: 1, referenceSelection: [{ existingIndex: 2 }, { resourceKey: extraKey }] };
  const saved = await saveManualVideoPrompt(String(sceneId), "EP01-S01-C01", input);
  expect(saved.referenceSlots).toEqual([{ ...slots[1], index: 1 }, { index: 2, name: "Phone", role: "prop", resourceKey: extraKey }]);
  expect(db.props).toHaveBeenCalledWith({ projectId, status: "approved", _id: { $in: [String(extraId)] } });
  expect(db.save.mock.calls[0][1].$set["clips.$.referenceSlots"]).toEqual(saved.referenceSlots);
  await expect(saveManualVideoPrompt(String(sceneId), "EP01-S01-C01", { ...input, videoPrompt: prompt.replace("<Picture 2>", "<Picture 3>") }))
    .rejects.toMatchObject({ statusCode: 422 });
  await expect(saveManualVideoPrompt(String(sceneId), "EP01-S01-C01", { ...input, referenceSelection: [{ resourceKey: propImageKey(String(new Types.ObjectId())) }] }))
    .rejects.toMatchObject({ statusCode: 422 });
  expect(ManualVideoPromptInput.safeParse({ ...input, referenceSelection: Array.from({ length: 10 }, (_, i) => ({ existingIndex: i + 1 })) }).success).toBe(false);
});
