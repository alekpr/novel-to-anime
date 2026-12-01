import Fastify from "fastify";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { sceneRoutes } from "../src/routes/scenes.js";
import { outfitImageKeys } from "../src/utils/imageReferenceKeys.js";

const db = vi.hoisted(() => ({ sceneList: vi.fn(), create: vi.fn(), offsets: vi.fn(), deleteScene: vi.fn(), activeJob: vi.fn(),
  scene: vi.fn(), saveScene: vi.fn(), characters: vi.fn(), activeVideo: vi.fn(), deleteShots: vi.fn() }));
vi.mock("../src/models/Scene.js", () => ({ Scene: { find: db.sceneList, create: db.create, deleteOne: db.deleteScene, findById: db.scene,
  updateOne: db.saveScene } }));
vi.mock("../src/models/Episode.js", () => ({ Episode: {
  findById: (id: string) => ({ select: () => ({ lean: async () => ({ _id: id, projectId: "project" }) }) }),
} }));
vi.mock("../src/models/Job.js", () => ({ Job: { exists: db.activeJob } }));
vi.mock("../src/models/GenerationTask.js", () => ({ GenerationTask: { exists: db.activeVideo } }));
vi.mock("../src/models/Shot.js", () => ({ Shot: { deleteMany: db.deleteShots } }));
vi.mock("../src/models/Character.js", () => ({ Character: {
  find: () => ({ select: () => ({ lean: db.characters }) }),
} }));
vi.mock("../src/services/projectLifecycle.service.js", () => ({
  ProjectActivityError: class extends Error {},
  withProjectActivity: (_id: string, work: () => unknown) => work(),
}));
vi.mock("../src/services/shot.service.js", () => ({
  ShotGenerationError: class extends Error {
    constructor(readonly statusCode: number, message: string) { super(message); }
  },
  withDramaShotWork: (_id: string, work: () => unknown) => work(),
  refreshFollowingDramaClipOffsets: db.offsets,
}));

const ids = ["6b0af2a5fbef2cea7af8f055", "6b0af2a5fbef2cea7af8f056", "6b0af2a5fbef2cea7af8f057"];
const episodeId = "6b0af2a5fbef2cea7af8f058";
const scenes = ids.map((_id, index) => ({ _id, order: index + 1, sceneCode: `EP01-S0${index + 1}`, dramaBeat: {} }));
const app = Fastify();
app.register(sceneRoutes);
beforeEach(() => vi.clearAllMocks());
afterAll(() => app.close());

function insert(position: { afterSceneId?: string; beforeSceneId?: string }) {
  return app.inject({ method: "POST", url: `/episodes/${episodeId}/scenes/insert`, payload: {
    ...position, title: "ทางเดิน", summary: "ประตูค่อย ๆ ปิด", durationSec: 6, characterIds: [], dialogue: [],
  } });
}

it("creates only the selected inserted scene and refreshes later timeline offsets", async () => {
  db.characters.mockResolvedValueOnce([]);
  db.sceneList.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => scenes }) }) });
  db.create.mockResolvedValue({ _id: "inserted" });
  expect((await insert({ afterSceneId: ids[0], beforeSceneId: ids[2] })).statusCode).toBe(409);
  expect(db.create).not.toHaveBeenCalled();
  const response = await insert({ afterSceneId: ids[0], beforeSceneId: ids[1] });
  expect(response.statusCode).toBe(201);
  expect(response.json()).toEqual({ id: "inserted", sceneCode: "EP01-S01-I01" });
  expect(db.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    episodeId, order: 1.5, sceneCode: "EP01-S01-I01", estDurationSec: 6,
    dramaBeat: expect.objectContaining({ manualInsert: true, clipDurationsSec: [6], dialoguePurpose: "" }),
  }));
  expect(db.offsets).toHaveBeenCalledExactlyOnceWith(episodeId, 1.5);
  expect(db.deleteScene).not.toHaveBeenCalled();
});

it.each([
  { direction: "before", field: "beforeSceneId", orderChange: -1 },
  { direction: "after", field: "afterSceneId", orderChange: 1 },
] as const)("inserts $direction the only scene and refuses a repeated insertion at a stale edge", async ({ field, orderChange }) => {
  const first = { ...scenes[0] };
  const inserted = { ...scenes[1], order: first.order + orderChange, sceneCode: "EP01-S01-I01" };
  const ordered = orderChange < 0 ? [inserted, first] : [first, inserted];
  db.characters.mockResolvedValueOnce([]);
  db.sceneList.mockReturnValueOnce({ sort: () => ({ select: () => ({ lean: async () => [first] }) }) })
    .mockReturnValueOnce({ sort: () => ({ select: () => ({ lean: async () => ordered }) }) });
  db.create.mockResolvedValueOnce(inserted);

  const response = await insert({ [field]: first._id });
  expect(response.statusCode).toBe(201);
  expect(response.json()).toEqual({ id: inserted._id, sceneCode: inserted.sceneCode });
  expect(db.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    order: inserted.order, sceneCode: inserted.sceneCode, dramaBeat: expect.objectContaining({ manualInsert: true }),
  }));
  expect(db.offsets).toHaveBeenCalledExactlyOnceWith(episodeId, inserted.order);
  expect((await insert({ [field]: first._id })).statusCode).toBe(409);
  expect(db.create).toHaveBeenCalledTimes(1);
  expect(db.deleteScene).not.toHaveBeenCalled();
});

it("requires a scene anchor when specifying an insertion position", async () => {
  expect((await insert({})).statusCode).toBe(400);
  expect(db.sceneList).not.toHaveBeenCalled();
});

it("deletes the selected scene and its shots, and shifts only later clip offsets", async () => {
  const [, sceneId] = ids;
  const scene = { ...scenes[1], episodeId };
  db.scene.mockReturnValueOnce({ lean: async () => scene }).mockReturnValueOnce({ lean: async () => null });
  const request = () => app.inject({ method: "DELETE", url: `/episodes/${episodeId}/scenes/${sceneId}` });
  expect((await request()).statusCode).toBe(204);
  expect((await request()).statusCode).toBe(204);
  expect(db.offsets).toHaveBeenCalledExactlyOnceWith(episodeId, scene.order, sceneId);
  expect(db.deleteShots).toHaveBeenCalledExactlyOnceWith({ sceneId, episodeId });
  expect(db.deleteScene).toHaveBeenCalledExactlyOnceWith({ _id: sceneId, episodeId });
});

it("refuses to delete a scene in another episode or while its video is rendering", async () => {
  const [, sceneId, otherEpisodeId] = ids;
  db.scene.mockReturnValueOnce({ lean: async () => ({ ...scenes[1], episodeId: otherEpisodeId }) })
    .mockReturnValueOnce({ lean: async () => ({ ...scenes[1], episodeId }) });
  db.activeVideo.mockResolvedValueOnce({ _id: "video" });
  const request = () => app.inject({ method: "DELETE", url: `/episodes/${episodeId}/scenes/${sceneId}` });
  expect((await request()).statusCode).toBe(404);
  expect((await request()).statusCode).toBe(409);
  expect(db.offsets).not.toHaveBeenCalled();
  expect(db.deleteShots).not.toHaveBeenCalled();
  expect(db.deleteScene).not.toHaveBeenCalled();
});

it("restores clip offsets and leaves the scene available to retry if shot removal fails", async () => {
  const [, sceneId] = ids;
  const scene = { ...scenes[1], episodeId };
  db.scene.mockReturnValueOnce({ lean: async () => scene });
  db.deleteShots.mockRejectedValueOnce(new Error("temporary data store failure"));
  const response = await app.inject({ method: "DELETE", url: `/episodes/${episodeId}/scenes/${sceneId}` });
  expect(response.statusCode).toBe(500);
  expect(db.offsets.mock.calls).toEqual([[episodeId, scene.order, sceneId], [episodeId, scene.order]]);
  expect(db.deleteScene).not.toHaveBeenCalled();
});

it("saves a single wardrobe change by outfit key, keeps other cast choices and marks old prompts stale", async () => {
  const character = { _id: ids[1], outfits: [{ name: "Travel" }, { name: "Travel" }] };
  const [firstKey, secondKey] = outfitImageKeys(character);
  const other = { characterId: ids[2], outfit: "Work" };
  const updatedAt = new Date();
  db.scene.mockReturnValue({ lean: async () => ({
    projectId: "project", episodeId, updatedAt, characterIds: [ids[1], ids[2]], dramaBeat: { wardrobe: [other] }, clips: [{}],
  }) });
  db.characters.mockResolvedValue([character]);
  db.saveScene.mockResolvedValue({ matchedCount: 1 });
  const save = (outfitKey: string) => app.inject({ method: "PATCH", url: `/scenes/${ids[0]}/wardrobe`, payload: {
    wardrobe: [{ characterId: ids[1], outfitKey }],
  } });
  expect((await save(firstKey.replace("travel", "missing"))).statusCode).toBe(409);
  expect(db.saveScene).not.toHaveBeenCalled();
  expect((await save(secondKey)).statusCode).toBe(200);
  expect(db.saveScene).toHaveBeenCalledExactlyOnceWith({ _id: ids[0], updatedAt }, { $set: {
    "dramaBeat.wardrobe": [other, { characterId: ids[1], outfit: "Travel", outfitKey: secondKey }],
    "clips.$[].stale": true,
  } });
});
