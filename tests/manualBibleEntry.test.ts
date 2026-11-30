import Fastify from "fastify";
import { Types } from "mongoose";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { episodeRoutes } from "../src/routes/episodes.js";
import { projectRoutes } from "../src/routes/projects.js";
import { characterRoutes } from "../src/routes/characters.js";
import { characterImageKey, imageReferenceChoices } from "../src/utils/imageReferenceKeys.js";

const db = vi.hoisted(() => ({ episode: vi.fn(), character: vi.fn(), location: vi.fn(), prop: vi.fn(), createFaction: vi.fn(),
  projectExists: vi.fn(), latestAnalysis: vi.fn(), dispatch: vi.fn(), findCharacter: vi.fn(), saveCharacter: vi.fn() }));
vi.mock("../src/models/Episode.js", () => ({ Episode: { findById: db.episode } }));
vi.mock("../src/models/Character.js", () => ({ Character: {
  create: db.character, findById: db.findCharacter, findOneAndUpdate: db.saveCharacter,
} }));
vi.mock("../src/models/Location.js", () => ({ Location: { create: db.location } }));
vi.mock("../src/models/PropObject.js", () => ({ PropObject: { create: db.prop } }));
vi.mock("../src/models/Project.js", () => ({ Project: { findOneAndUpdate: db.createFaction, exists: db.projectExists } }));
vi.mock("../src/models/Job.js", () => ({ Job: { findOne: db.latestAnalysis } }));
vi.mock("../src/services/projectLifecycle.service.js", () => ({
  ProjectActivityError: class extends Error {},
  withProjectActivity: (_id: string, work: () => Promise<unknown>) => work(),
}));
vi.mock("../src/queues/dispatcher.js", () => ({ dispatchJob: db.dispatch }));

const app = Fastify();
app.register(episodeRoutes);
app.register(projectRoutes);
app.register(characterRoutes);
afterAll(() => app.close());

const episodeId = new Types.ObjectId();
const projectId = new Types.ObjectId();
const entryId = new Types.ObjectId();
const add = (payload: object) => app.inject({ method: "POST", url: `/episodes/${episodeId}/bible-entries`, payload });
beforeEach(() => {
  vi.resetAllMocks();
  db.episode.mockReturnValue({ select: () => ({ lean: async () => ({ number: 4, projectId }) }) });
  for (const create of [db.character, db.location, db.prop]) create.mockResolvedValue({ _id: entryId });
});

it("creates the four manual Bible entry types as drafts for the current episode", async () => {
  const common = { projectId, episodes: [4], status: "draft" };
  for (const payload of [
    { kind: "character", name: "ฟ้า", latinName: "Fah", description: "ใจเย็น" },
    { kind: "location", name: "ถนนหน้าบ้าน", locationType: "exterior" },
    { kind: "prop", name: "รถตู้", category: "vehicle" },
    { kind: "extra", name: "ตำแหน่งเบาะรถ", description: "ใช้อ้างอิงตำแหน่งพวงมาลัย" },
  ]) {
    const response = await add(payload);
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ id: String(entryId) });
  }
  expect(db.character).toHaveBeenCalledWith(expect.objectContaining({ ...common, aliases: ["Fah"], personality: "ใจเย็น" }));
  expect(db.location).toHaveBeenCalledWith(expect.objectContaining({ ...common, type: "exterior" }));
  expect(db.prop).toHaveBeenNthCalledWith(1, expect.objectContaining({ ...common, referenceOnly: false, category: "vehicle" }));
  expect(db.prop).toHaveBeenNthCalledWith(2, expect.objectContaining({ ...common, referenceOnly: true, description: "ใช้อ้างอิงตำแหน่งพวงมาลัย" }));
});

it("returns a field error for an empty name and a conflict for a duplicate", async () => {
  expect((await add({ kind: "extra", name: "    " })).statusCode).toBe(400);
  expect(db.prop).not.toHaveBeenCalled();
  db.prop.mockRejectedValueOnce(Object.assign(new Error("duplicate"), { code: 11000 }));
  expect((await add({ kind: "extra", name: "ภาพอ้างอิง" })).statusCode).toBe(409);
});

it("adds an outfit to an approved character and preserves the reference key for the original wardrobe", async () => {
  const current = { _id: entryId, projectId, name: "ฟ้า", status: "approved", updatedAt: new Date(),
    appearanceBlock: "Brown hair", referenceWardrobe: "Ivory dress", outfits: [] as { name: string }[] };
  db.findCharacter.mockReturnValue({ select: () => ({ lean: async () => current }) });
  db.saveCharacter.mockImplementation(async (_, update) => ({ ...current, outfits: update.$push.outfits.$each }));
  const addOutfit = (name: string) => app.inject({ method: "POST", url: `/characters/${entryId}/outfits`, payload: {
    name, description: "เสื้อแจ็กเก็ตผ้าลินิน", outfitPrompt: "Blue linen jacket",
  } });
  const added = await addOutfit(" ชุดเดินทาง ");
  expect(added.statusCode).toBe(201);
  const saved = added.json();
  expect(saved.status).toBe("approved");
  expect(saved.outfits).toMatchObject([
    { name: "ชุดเดิม", description: "Ivory dress", usesBaseReference: true },
    { name: "ชุดเดินทาง", outfitSheetPrompt: expect.stringContaining("Blue linen jacket") },
  ]);
  const [base, newOutfit] = imageReferenceChoices([saved], [], []);
  expect(base).toMatchObject({ name: "ฟ้า", resourceKey: characterImageKey(String(entryId)) });
  expect(newOutfit).toMatchObject({ name: "ฟ้า · ชุดเดินทาง" });
  expect(newOutfit.resourceKey).not.toBe(base.resourceKey);
  current.outfits.push({ name: "ชุดเดินทาง" });
  expect((await addOutfit("ชุดเดินทาง")).statusCode).toBe(409);
  expect(db.saveCharacter).toHaveBeenCalledOnce();
});

it("saves a manually entered faction and shared costume at the project level", async () => {
  db.createFaction.mockReturnValueOnce({ select: () => ({ lean: async () => ({ factions: [{ name: "ทีมกู้ภัย" }] }) }) });
  const payload = { name: " ทีมกู้ภัย ", description: "รับคนเจ็บ", costumeDescription: "ชุดสะท้อนแสง", costumePrompt: "Orange reflective uniform" };
  const response = await app.inject({ method: "POST", url: `/projects/${projectId}/factions`, payload });
  expect(response.statusCode).toBe(200);
  expect(db.createFaction).toHaveBeenCalledWith(
    { _id: String(projectId), deletionPending: { $ne: true }, "factions.name": { $ne: "ทีมกู้ภัย" } },
    { $push: { factions: { ...payload, name: "ทีมกู้ภัย", manualEntry: true } } },
    { new: true },
  );
});

it("links a group image to an existing faction in the episode's project", async () => {
  const payload = { kind: "extra", name: "ทีมกู้ภัย", factionName: "ทีมกู้ภัย" };
  db.projectExists.mockResolvedValueOnce(null);
  expect((await add(payload)).statusCode).toBe(404);
  expect(db.prop).not.toHaveBeenCalled();

  db.projectExists.mockResolvedValueOnce({ _id: projectId });
  expect((await add(payload)).statusCode).toBe(201);
  expect(db.projectExists).toHaveBeenCalledWith({ _id: projectId, "factions.name": "ทีมกู้ภัย" });
  expect(db.prop).toHaveBeenCalledWith(expect.objectContaining({
    name: "กลุ่ม/ชุด · ทีมกู้ภัย", factionName: "ทีมกู้ภัย", referenceOnly: true, status: "draft",
  }));
});

it("starts a first Bible analysis directly and asks for confirmation on a repeat, even after failure", async () => {
  db.episode.mockReturnValue({ lean: async () => ({ _id: episodeId, projectId, status: "ingested" }) });
  const latest = (status?: string) => ({ sort: () => ({ select: () => ({ lean: async () => status ? { status } : null }) }) });
  db.latestAnalysis.mockReturnValueOnce(latest()).mockReturnValueOnce(latest("failed"))
    .mockReturnValueOnce(latest("failed")).mockReturnValueOnce(latest("running"));
  db.dispatch.mockResolvedValue("job");
  const run = (confirmBibleRerun = false) => app.inject({
    method: "POST", url: `/episodes/${episodeId}/run/S1`, payload: { confirmBibleRerun },
  });
  expect((await run()).statusCode).toBe(202);
  const repeat = await run();
  expect(repeat.statusCode).toBe(409);
  expect(repeat.json().code).toBe("BIBLE_RERUN_CONFIRMATION");
  expect(db.dispatch).toHaveBeenCalledTimes(1);
  expect((await run(true)).statusCode).toBe(202);
  expect((await run(true)).statusCode).toBe(409);
  expect(db.dispatch).toHaveBeenCalledTimes(2);
  expect(db.latestAnalysis).toHaveBeenCalledWith({ episodeId: String(episodeId), projectId, stage: "S1" });
});
