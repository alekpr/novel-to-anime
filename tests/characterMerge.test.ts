import { Types } from "mongoose";
import { beforeEach, expect, it, vi } from "vitest";
import { mergeCharactersInBible } from "../src/services/characterMerge.service.js";
import { characterImageKey, imageReferenceChoices, outfitImageKeys } from "../src/utils/imageReferenceKeys.js";

const db = vi.hoisted(() => ({
  character: vi.fn(), updateCharacter: vi.fn(), relationships: vi.fn(), scenes: vi.fn(), updateScene: vi.fn(),
  shots: vi.fn(), updateShot: vi.fn(), locations: vi.fn(), props: vi.fn(), job: vi.fn(),
}));
vi.mock("../src/models/Character.js", () => ({
  Character: { findOne: db.character, updateOne: db.updateCharacter, updateMany: db.relationships },
}));
vi.mock("../src/models/Scene.js", () => ({ Scene: { find: db.scenes, updateOne: db.updateScene } }));
vi.mock("../src/models/Shot.js", () => ({ Shot: { find: db.shots, updateOne: db.updateShot } }));
vi.mock("../src/models/Episode.js", () => ({ Episode: { distinct: async () => ["episode"] } }));
vi.mock("../src/models/Job.js", () => ({ Job: { exists: db.job } }));
vi.mock("../src/models/Location.js", () => ({ Location: { updateMany: db.locations } }));
vi.mock("../src/models/PropObject.js", () => ({ PropObject: { updateMany: db.props } }));
vi.mock("../src/services/projectLifecycle.service.js", () => ({
  withProjectActivity: (_projectId: string, work: () => Promise<unknown>) => work(),
}));

const project = new Types.ObjectId().toString();
const source = { _id: new Types.ObjectId(), name: "พี่อ้อย", status: "draft", aliases: ["Aoi"], episodes: [1] };
const target = { _id: new Types.ObjectId(), name: "อ้อย", status: "approved", episodes: [2] };
const sceneId = new Types.ObjectId();
const quote = "มาคุยกันหน่อย";
const merge = () => mergeCharactersInBible(project, String(source._id), String(target._id));

beforeEach(() => {
  vi.resetAllMocks();
  db.character.mockImplementation(({ _id }) => ({ lean: async () => _id === String(source._id) ? source : target }));
  db.updateCharacter.mockResolvedValue({ matchedCount: 1 });
  db.updateScene.mockResolvedValue({ matchedCount: 1 });
  db.updateShot.mockResolvedValue({ matchedCount: 1 });
  db.job.mockResolvedValue(null);
  db.shots.mockReturnValue({ select: () => ({ lean: async () => [{
    _id: "shot", sceneId, characterIds: [source._id], dialogue: [{ speakerId: source._id, lineTh: quote, reviewed: true }],
    portraitFraming: { focusCharacterNames: [source.name] },
  }] }) });
  db.scenes.mockReturnValue({ select: () => ({ lean: async () => [{
    _id: sceneId, characterIds: [source._id], shotReferenceKeys: [characterImageKey(String(source._id))],
    dramaBeat: { wardrobe: [{ characterId: source._id, outfit: "ชุดกลางวัน" }], addedDialogue: [{ speakerName: source.name, lineTh: quote }] },
    clips: [{ clipCode: "EP01-S01-C01" }],
  }] }) });
});

it("keeps the chosen character and relinks its episodes, shots and references", async () => {
  expect(await merge()).toEqual({
    targetId: String(target._id), imageMappings: [{ from: characterImageKey(String(source._id)), to: characterImageKey(String(target._id)) }],
  });
  expect(db.character).toHaveBeenCalledWith({ projectId: project, _id: String(source._id) });
  expect(db.updateCharacter).toHaveBeenNthCalledWith(2, expect.objectContaining({ _id: target._id }), {
    $set: expect.objectContaining({ aliases: [source.name, "Aoi"], episodes: [1, 2], status: "approved" }),
  });
  expect(db.updateScene).toHaveBeenCalledWith(expect.objectContaining({ _id: sceneId }), {
    $set: expect.objectContaining({
      characterIds: [target._id], "dramaBeat.wardrobe": [{ characterId: target._id, outfit: "ชุดกลางวัน" }],
      "dramaBeat.addedDialogue": [{ speakerName: target.name, lineTh: quote }],
      shotReferenceKeys: [characterImageKey(String(target._id))], "clips.$[].stale": true,
    }),
  });
  expect(db.updateShot).toHaveBeenCalledWith(expect.anything(), { $set: expect.objectContaining({
    characterIds: [target._id], dialogue: [{ speakerId: target._id, lineTh: quote, reviewed: true }],
    "portraitFraming.focusCharacterNames": [target.name],
  }) });
  expect(db.updateCharacter).toHaveBeenLastCalledWith(
    { _id: source._id, projectId: project, mergedInto: target._id },
    { $set: { status: "merged", needsReview: false } },
  );
});

it("blocks a different merge destination after an interrupted merge", async () => {
  db.character.mockReturnValueOnce({ lean: async () => ({ ...source, mergedInto: new Types.ObjectId() }) });
  await expect(merge()).rejects.toMatchObject({ statusCode: 409 });
  expect(db.updateCharacter).not.toHaveBeenCalled();
});

it("returns the reference mapping when the same merge is retried after completion", async () => {
  db.character.mockReturnValueOnce({ lean: async () => ({ ...source, status: "merged", mergedInto: target._id }) });
  await expect(merge()).resolves.toMatchObject({ targetId: String(target._id) });
  expect(db.updateCharacter).not.toHaveBeenCalled();
  expect(db.updateShot).not.toHaveBeenCalled();
});

it("keeps outfit notes and collapses all attachment keys to the primary character image", async () => {
  const secondary = { ...source, outfits: [{ name: "ชุดกลางวัน" }] };
  const primary = { ...target, outfits: [{ name: "ชุดหลัก" }, { name: "สูท" }] };
  db.character.mockReturnValueOnce({ lean: async () => secondary }).mockReturnValueOnce({ lean: async () => primary });
  const result = await merge();
  const wardrobe = [...primary.outfits, ...secondary.outfits];
  const keep = characterImageKey(String(target._id));
  const [old] = outfitImageKeys({ _id: String(target._id), outfits: primary.outfits });
  expect(result.imageMappings).toEqual(expect.arrayContaining([
    { from: old, to: keep },
    { from: outfitImageKeys({ _id: String(source._id), outfits: secondary.outfits })[0], to: keep },
  ]));
  expect(db.updateCharacter.mock.calls[1][1].$set).toMatchObject({ singleImageReference: true, outfits: wardrobe });
  expect(imageReferenceChoices([{ ...primary, outfits: wardrobe, singleImageReference: true }], [], []))
    .toEqual([{ role: "character", name: target.name, resourceKey: keep }]);
});
