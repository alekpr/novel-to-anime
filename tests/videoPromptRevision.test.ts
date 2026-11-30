import { Types } from "mongoose";
import { beforeEach, expect, it, vi } from "vitest";
import { ManualVideoPromptInput, reviseVideoPrompt, saveManualVideoPrompt, VideoPromptRevisionInput } from "../src/services/videoPromptRevision.service.js";
import { videoPromptShots } from "../src/utils/videoPromptLanguage.js";
import { MAX_REFERENCE_IMAGES, PromptImageLimitError, validPictureSlots, type VideoReferenceSlot } from "../src/utils/videoClipInputs.js";
import { propImageKey } from "../src/utils/imageReferenceKeys.js";
import { applyShotReferences } from "../src/services/shotRevisionReferences.js";
import { updateDraftPictures } from "../web/src/features/video/manualPictureSelection.js";

const db = vi.hoisted(() => ({ scene: vi.fn(), episode: vi.fn(), source: vi.fn(), exists: vi.fn(), save: vi.fn(), generate: vi.fn(), shots: vi.fn(), props: vi.fn(),
  neighborScene: vi.fn(), neighborEpisode: vi.fn(), closingShot: vi.fn() }));
vi.mock("../src/models/Scene.js", () => ({ Scene: { findById: db.scene, updateOne: db.save, findOne: db.neighborScene } }));
vi.mock("../src/models/Episode.js", () => ({ Episode: { findById: db.episode, findOne: db.neighborEpisode } }));
vi.mock("../src/models/Shot.js", () => ({ Shot: { find: db.shots, findOne: db.closingShot } }));
vi.mock("../src/models/PropObject.js", () => ({ PropObject: { find: db.props } }));
vi.mock("../src/models/Character.js", () => ({ Character: { find: () => ({ select: () => ({ lean: async () => [] }) }) } }));
vi.mock("../src/models/Location.js", () => ({ Location: { find: () => ({ select: () => ({ lean: async () => [] }) }) } }));
vi.mock("../src/models/GenerationTask.js", () => ({ GenerationTask: { findOne: db.source, exists: db.exists } }));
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
const shotOutput = (prompt: string, number = 1, references: { key: string; use: string }[] = []) => ({ revisions: [{
  shotNumber: number, shotPrompt: videoPromptShots(prompt).find(shot => shot.number === number)?.text, references,
}] });

beforeEach(() => {
  vi.resetAllMocks();
  db.scene.mockReturnValue({ select: () => ({ lean: async () => ({
    _id: sceneId, projectId, dramaBeat: {}, shotsApproved: true,
    clips: [{ clipCode: "EP01-S01-C01", promptVersion: 1, durationSec: 6, videoPrompt: original }],
  }) }) });
  db.exists.mockResolvedValue(false);
  db.save.mockResolvedValue({ matchedCount: 1 });
  db.shots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [] }) }) });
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

it("applies an explicit framing comment before there is a video and records the actual changed lines", async () => {
  const revised = original.replace("65 mm medium close-up", "75 mm close-up")
    .replace("distance: 1.2 m", "distance: 1.1 m").replace("Frame his chest and face.", "Hold tightly on his face.");
  db.generate.mockImplementation(async ({ schema, system }) => {
    expect(system).toContain("approved lens and shot size in the heading");
    expect(schema.safeParse(shotOutput(original.replace("Frame his", "Frame  his"))).success).toBe(false);
    expect(schema.safeParse(shotOutput(original.replace("Frame his chest and face.", "Frame his\n chest and face."))).success).toBe(false);
    expect(schema.safeParse(shotOutput(revised.replace("00:06.000", "00:05.000"))).success).toBe(false);
    expect(schema.safeParse(shotOutput(revised.replace("frontal", "side-profile"))).success).toBe(false);
    expect(schema.safeParse(shotOutput(revised.replace("1.1 m", "8 m"))).success).toBe(false);
    expect(schema.safeParse(shotOutput(revised.replace("อยู่ไหนลูก", "ไปไหนลูก"))).success).toBe(false);
    expect(schema.safeParse(shotOutput(revised.replace("Hold tightly", "Use <Picture 2>. Hold tightly"))).success).toBe(false);
    return { data: schema.parse(shotOutput(revised)) };
  });
  const input = VideoPromptRevisionInput.parse({ comment: "ใช้เลนส์ 75 mm จับหน้าใกล้ขึ้น", promptVersion: 1 });
  const result = await reviseVideoPrompt(String(sceneId), "EP01-S01-C01", input);
  expect(db.source).not.toHaveBeenCalled();
  expect(result).toMatchObject({ videoPrompt: revised, promptVersion: 2, promptRevision: { sourceVideoCount: 0 } });
  expect(result.promptRevision.changedLines.map(change => change.kind)).toEqual(["added", "removed"]);
  expect(result.promptRevision.changedLines[0].text).toContain("75 mm close-up");
  expect(db.save).toHaveBeenCalledOnce();
});

it.each([true, false])("passes the prior episode's approved physical state to Step 7 only when continuity is %s", async (continuesPreviousEpisode) => {
  const [episodeId, previousId, locationId, actorId] = Array.from({ length: 4 }, () => new Types.ObjectId());
  const scene = { _id: sceneId, projectId, episodeId, locationId, order: 1, timeOfDay: "กลางวัน", characterIds: [actorId],
    shotsApproved: true, dramaBeat: { continuesPreviousEpisode },
    clips: [{ clipCode: "EP07-S01-C01", promptVersion: 1, videoPrompt: original }] };
  const prior = { _id: new Types.ObjectId(), sceneCode: "EP06-S04", shotsApproved: true, locationId, timeOfDay: "กลางวัน", characterIds: [actorId] };
  db.scene.mockReturnValue({ select: () => ({ lean: async () => scene }) });
  db.episode.mockReturnValue({ select: () => ({ lean: async () => ({ number: 7 }) }) });
  db.neighborEpisode.mockReturnValue({ select: () => ({ lean: async () => ({ _id: previousId }) }) });
  db.neighborScene.mockImplementation(({ episodeId: id }) => ({ sort: () => ({ select: () => ({ lean: async () => id === previousId ? prior : null }) }) }));
  db.closingShot.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => ({ cameraAngle: "side-profile",
    direction: { endBlocking: "เขายืนข้างเคาน์เตอร์ จับแก้วด้วยมือขวา" } }) }) }) });
  db.generate.mockImplementation(async ({ schema, user }) => {
    const input = JSON.parse(user);
    expect(input.openingHandoff).toEqual(continuesPreviousEpisode ? { clip: "EP06-S04", fromPreviousEpisode: true,
      physicalState: "เขายืนข้างเคาน์เตอร์ จับแก้วด้วยมือขวา", closingAngle: "side-profile" } : undefined);
    return { data: schema.parse(shotOutput(original.replace("in a low voice", "in a soft, tense voice"))) };
  });
  await reviseVideoPrompt(String(sceneId), "EP07-S01-C01", { comment: "ให้พูดเบาลง", promptVersion: 1 });
  expect(db.neighborEpisode).toHaveBeenCalledWith({ projectId, number: 6 });
});

it("retains the source video and camera when the comment is about delivery alone", async () => {
  const id = new Types.ObjectId();
  db.source.mockReturnValue({ select: () => ({ lean: async () => ({
    _id: id, params: { promptVersion: 1 }, outputs: [{ type: "video", url: "/saved.mp4" }],
  }) }) });
  db.generate.mockImplementation(async ({ schema }) => {
    expect(schema.safeParse(shotOutput(original.replace("65 mm", "75 mm"))).success).toBe(false);
    return { data: schema.parse(shotOutput(`${original}\nVocal direction: Let his voice tremble on “ลูก”.`)) };
  });
  const result = await reviseVideoPrompt(String(sceneId), "EP01-S01-C01", {
    comment: "ให้พ่อพูดเสียงสั่นขึ้น", sourceJobId: String(id), promptVersion: 1,
  });
  expect(result.promptRevision).toMatchObject({ sourceJobId: String(id), sourceVideoCount: 1, sourcePromptVersion: 1 });
  expect(result.videoPrompt).toContain("Vocal direction: Let his voice tremble on “ลูก”.");
});

it("uses the scene script and approved plan to revise relevant shots from a comment and attach updated refs", async () => {
  const episodeId = new Types.ObjectId();
  const first = new Types.ObjectId();
  const second = new Types.ObjectId();
  const box = new Types.ObjectId();
  const phone = new Types.ObjectId();
  const phoneKey = propImageKey(String(phone));
  const boxKey = propImageKey(String(box));
  const footer = "BACKGROUND ACTIVITY, SOUND AND EDITING\nKeep room tone under the dialogue.";
  const before = original.replace("6 seconds", "12 seconds") + "\n\n";
  const shot2 = "[Shot 2] 00:06.000–00:12.000. He checks the phone.";
  const shot3 = "[Shot 3] 00:12.000–00:15.000. He keeps his gaze down.";
  const prompt = `${before.replace("12 seconds", "15 seconds")}${shot2}\n\n${shot3}\n\n${footer}`;
  const revised = prompt.replace("in a low voice", "while checking the box, in a low voice")
    .replace("He checks the phone.", "He glances down and tightens his grip on the phone.");
  const referenceSlots = [{ index: 1, name: "The father", role: "character", resourceKey: "father" }];
  db.scene.mockReturnValue({ select: () => ({ lean: async () => ({
    _id: sceneId, episodeId, projectId, sourceRange: { fromParagraph: 4, toParagraph: 5 },
    summary: "Father checks the phone after calling his daughter.", shotsApproved: true,
    clips: [{ clipCode: "EP01-S01-C01", promptVersion: 1, durationSec: 15, videoPrompt: prompt, shotIds: [first, second], referenceSlots }],
  }) }) });
  db.episode.mockReturnValue({ select: () => ({ lean: async () => ({ paragraphs: [
    { idx: 3, text: "ก่อนเริ่มซีน" }, { idx: 4, text: "พ่อรื้อกล่องและมองโทรศัพท์" }, { idx: 6, text: "หลังจบซีน" },
  ] }) }) });
  db.shots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [
    { _id: first, order: 1, propIds: [box], dialogue: [{ lineTh: "อยู่ไหนลูก" }] },
    { _id: second, order: 2, propIds: [phone], action: "Checks the phone beside the counter" },
  ] }) }) });
  db.props.mockReturnValue({ select: () => ({ lean: async () => [
    { _id: box, name: "Box", visualPrompt: "Cardboard box" }, { _id: phone, name: "Phone", visualPrompt: "Black phone with chipped corner" },
  ] }) });
  db.generate.mockImplementation(async ({ schema, user }) => {
    const context = JSON.parse(user);
    expect(context).not.toHaveProperty("selectedShot");
    expect(context.script).toEqual([{ idx: 4, text: "พ่อรื้อกล่องและมองโทรศัพท์" }]);
    expect(context.sceneShotPlan[0].dialogue).toEqual([{ lineTh: "อยู่ไหนลูก" }]);
    expect(context.sceneShotPlan[1].action).toBe("Checks the phone beside the counter");
    expect(context.shots[1].approvedShotId).toBe(String(second));
    expect(context.shots[1].references).toMatchObject([{ resourceKey: phoneKey, description: "Black phone with chipped corner" }]);
    expect(schema.safeParse(shotOutput(revised, 2, [{ key: boxKey, use: "the box" }])).success).toBe(false);
    const { revisions: firstRevision } = shotOutput(revised, 1);
    const { revisions: secondRevision } = shotOutput(revised, 2, [{ key: phoneKey, use: "the chipped corner of the phone he is holding" }]);
    expect(schema.safeParse({ revisions: [...secondRevision, ...secondRevision] }).success).toBe(false);
    return { data: schema.parse({ revisions: [...secondRevision, ...firstRevision] }) };
  });
  const result = await reviseVideoPrompt(String(sceneId), "EP01-S01-C01", {
    comment: "ให้พ่อค้นกล่องระหว่างพูด แล้วบีบมือถือแน่นขึ้น", readyReferenceKeys: [phoneKey, boxKey], promptVersion: 1,
  });
  expect(result.promptRevision).toMatchObject({ shotNumbers: [1, 2], selectedReferences: [{ index: 2, name: "Phone" }] });
  expect(result.referenceSlots).toMatchObject([...referenceSlots, { index: 2, resourceKey: phoneKey, role: "prop", shotOnly: true }]);
  expect(validPictureSlots(result.videoPrompt, result.referenceSlots)).toBe(true);
  expect(result.videoPrompt).toBe(revised.replace(`\n\n${shot3}`, `\nShot reference: Use <Picture 2> for the chipped corner of the phone he is holding.\n\n${shot3}`));
});

it("replaces a previous shot reference within the picture cap and keeps other shots bound to the same files", () => {
  const slots: VideoReferenceSlot[] = Array.from({ length: MAX_REFERENCE_IMAGES }, (_, i) => ({
    role: "prop", index: i + 1, name: `Prop ${i + 1}`, resourceKey: `prop-${i + 1}`, shotOnly: i >= 7,
  }));
  const before = slots.slice(0, 7).map(slot => `<Picture ${slot.index}>`).join("\n") + "\n";
  const after = "\n[Shot 3] Keep <Picture 9> in his hand.\n";
  const edited = "[Shot 2] She takes out the key.";
  const key = { candidate: { role: "prop" as const, name: "Key", description: "Brass key", resourceKey: "key", entityId: "key" }, use: "the brass key" };
  const withRefs = (text: string, references: (typeof key)[]) => applyShotReferences(slots, before + text + after,
    [{ end: before.length + text.length, references }]);
  const result = withRefs(edited, [key]);
  expect(result.slots).toHaveLength(9);
  expect(result.slots[7].resourceKey).toBe("key");
  expect(result.slots[8].resourceKey).toBe("prop-9");
  expect(result.videoPrompt).toContain(after);
  expect(validPictureSlots(result.videoPrompt, result.slots)).toBe(true);
  expect(() => withRefs(`${edited} Keep <Picture 8>.`, [key])).toThrow(PromptImageLimitError);
  const removed = withRefs(edited, []);
  expect(removed.slots[7].resourceKey).toBe("prop-9");
  expect(removed.videoPrompt).toContain("[Shot 3] Keep <Picture 8> in his hand.");
  expect(validPictureSlots(removed.videoPrompt, removed.slots)).toBe(true);
});
