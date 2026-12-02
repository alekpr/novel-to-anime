import Fastify from "fastify";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { shotRoutes } from "../src/routes/shots.js";
import { dramaSpeechSeconds } from "../src/utils/dramaDialogue.js";
import { SceneCameraHandoffError } from "../src/services/sceneCameraHandoff.js";

const mocks = vi.hoisted(() => ({
  findScene: vi.fn(), saveApproval: vi.fn(), findShots: vi.fn(), reviewDialogue: vi.fn(),
  findShot: vi.fn(), updateShot: vi.fn(), writeShotTimings: vi.fn(), invalidateScene: vi.fn(),
  queuePrompt: vi.fn(), refreshPrompt: vi.fn(),
  prepareRevision: vi.fn(), saveRevision: vi.fn(),
  findCharacters: vi.fn(), writeDialogue: vi.fn(),
  saveTimingPlan: vi.fn(), refreshOffsets: vi.fn(),
  validateHandoff: vi.fn(), activeClipPlan: vi.fn(),
}));

vi.mock("../src/services/sceneCameraHandoff.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/services/sceneCameraHandoff.js")>(),
  validateSceneCameraHandoff: mocks.validateHandoff,
}));
vi.mock("../src/models/Scene.js", () => ({
  Scene: { findById: mocks.findScene, findOneAndUpdate: mocks.saveApproval, findByIdAndUpdate: mocks.invalidateScene, updateOne: mocks.saveTimingPlan },
}));
vi.mock("../src/models/Shot.js", () => ({
  Shot: { find: mocks.findShots, updateMany: mocks.reviewDialogue, bulkWrite: mocks.writeShotTimings, findById: mocks.findShot, findOneAndUpdate: mocks.updateShot },
}));
vi.mock("../src/services/shortDramaPrompt.service.js", () => ({
  runShortDramaPrompt: mocks.refreshPrompt,
}));
vi.mock("../src/services/shot.service.js", () => ({
  ShotGenerationError: class extends Error {
    constructor(readonly statusCode: number, message: string) { super(message); }
  },
  prepareShotRevision: mocks.prepareRevision,
  refreshFollowingDramaClipOffsets: mocks.refreshOffsets,
  withDramaShotWork: (_id: string, work: () => Promise<unknown>) => work(),
}));
vi.mock("../src/models/Episode.js", () => ({
  Episode: { findById: () => {
    const query = { select: () => query, lean: async () => ({
      number: 1, paragraphs: [{ idx: 6, text: "**นนท์:** ผมจะไปแล้ว" }, { idx: 20, text: "คนละคลิป" }],
    }) };
    return query;
  } },
}));
vi.mock("../src/models/Character.js", () => ({ Character: { find: mocks.findCharacters } }));
vi.mock("../src/models/Job.js", () => ({ Job: { exists: mocks.activeClipPlan } }));
vi.mock("../src/llm/client.js", () => ({
  callStructured: mocks.writeDialogue,
  LLMOutputValidationError: class extends Error {},
}));
vi.mock("../src/services/projectLifecycle.service.js", () => ({
  ProjectActivityError: class extends Error {},
  withProjectActivity: (_id: string, work: () => Promise<unknown>) => work(),
}));
vi.mock("../src/queues/jobRunner.js", () => ({
  queues: { prompts: { add: mocks.queuePrompt }, llm: { add: (task: () => Promise<unknown>) => task() } },
}));

const scene = {
  _id: "scene-1", episodeId: "episode-1", projectId: "project-1", estDurationSec: 4,
  updatedAt: new Date("2026-01-01T00:00:00Z"), shotsApproved: false, dramaBeat: { dialoguePurpose: "Reveal" },
};
const shots = [{
  order: 1, durationSec: 4, characterIds: ["speaker"],
  dialogue: [{ speakerId: "speaker", lineTh: "เปิดดูสิ", reviewed: false }],
}];

const app = Fastify();
app.register(shotRoutes);

function approve() {
  return app.inject({ method: "POST", url: "/scenes/scene-1/approve-shots" });
}

function setScene(clips: { videoPrompt?: string; stale?: boolean }[], shotsApproved = false) {
  const initial = { ...scene, clips, shotsApproved };
  const approved = { ...initial, shotsApproved: true };
  const query = { select: () => query, lean: async () => initial };
  mocks.findScene.mockReturnValue(query);
  mocks.saveApproval.mockReturnValue({ lean: async () => approved });
  return approved;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.findShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => shots }) }) });
  mocks.queuePrompt.mockImplementation((task: () => Promise<unknown>) => task());
  mocks.findCharacters.mockReturnValue({ lean: async () => [] });
});
afterAll(() => app.close());

it("saves a deliberate empty picture selection without changing or re-approving the shots", async () => {
  setScene([{ videoPrompt: "Existing prompt" }], true);
  mocks.saveTimingPlan.mockResolvedValue({ matchedCount: 1 });
  const response = await app.inject({ method: "PATCH", url: "/scenes/scene-1/shot-references", payload: { referenceKeys: [] } });

  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ referenceKeys: [] });
  expect(mocks.saveTimingPlan).toHaveBeenCalledExactlyOnceWith({ _id: scene._id, updatedAt: scene.updatedAt }, {
    $set: { shotReferenceKeys: [], "clips.$[].stale": true },
  });
  expect(mocks.prepareRevision).not.toHaveBeenCalled();
  expect(mocks.reviewDialogue).not.toHaveBeenCalled();
});

it("saves the whole edited timeline, enforces the clip cap and speech time, and updates the following clips", async () => {
  const initial = { ...scene, estDurationSec: 13, order: 6, clips: [{ videoPrompt: "Existing prompt" }] };
  const existing = [
    { ...shots[0], _id: "shot-1", durationSec: 8, dialogue: [] },
    { ...shots[0], _id: "shot-2", order: 2, durationSec: 5,
      dialogue: [{ lineTh: "อะไรนะคะ? ส่ง location มาให้หนูด้วยนะคะพี่" }] },
  ];
  mocks.findScene.mockReturnValue({ lean: async () => initial });
  mocks.findShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => existing }) }) });
  const save = (durations: number[], baseClipDurationSec = 13) => app.inject({
    method: "PATCH", url: "/scenes/scene-1/shot-timing", payload: {
      baseClipDurationSec, shots: existing.map((shot, i) => ({ id: shot._id, durationSec: durations[i] })),
    },
  });
  expect((await save([8, 8])).statusCode).toBe(400);
  expect((await save([10, 3])).statusCode).toBe(409);
  expect((await save([8, 7], 12)).statusCode).toBe(409);
  expect(mocks.writeShotTimings).not.toHaveBeenCalled();
  mocks.writeShotTimings.mockResolvedValue({ matchedCount: 2 });
  mocks.saveTimingPlan.mockResolvedValue({ matchedCount: 1 });
  const result = await save([9, 6]);
  expect(result.statusCode).toBe(200);
  expect(result.json()).toEqual({ durationSec: 15 });
  expect(mocks.saveTimingPlan).toHaveBeenCalledWith(expect.any(Object), { $set: {
    estDurationSec: 15, totalDurationSec: 15, shotsApproved: false, "dramaBeat.clipDurationsSec": [15], "clips.$[].stale": true,
  } });
  expect(mocks.refreshOffsets).toHaveBeenCalledWith(scene.episodeId, 6);
  expect(mocks.queuePrompt).not.toHaveBeenCalled();
});

describe("approving shots", () => {
  it("reports a conflicting opening angle before saving Stage 4 approval", async () => {
    setScene([{ videoPrompt: "Original", stale: true }]);
    mocks.validateHandoff.mockRejectedValueOnce(new SceneCameraHandoffError("เปลี่ยนมุมกล้องของช็อตแรกในขั้น 4"));
    const result = await approve();
    expect(result.statusCode).toBe(409);
    expect(result.json().error).toContain("ช็อตแรกในขั้น 4");
    expect(mocks.saveApproval).not.toHaveBeenCalled();
    expect(mocks.reviewDialogue).not.toHaveBeenCalled();
    expect(mocks.refreshPrompt).not.toHaveBeenCalled();
  });

  it("applies a scene proposal only to the scene that requested it and only once", async () => {
    setScene([]);
    mocks.prepareRevision.mockResolvedValue({ shots, note: "ปรับทั้งซีน", save: mocks.saveRevision });
    const preview = await app.inject({ method: "POST", url: "/scenes/scene-1/suggest-shot-details", payload: { feedback: "ปรับทั้งซีน" } });
    expect(preview.statusCode).toBe(200);
    expect(mocks.saveRevision).not.toHaveBeenCalled();
    const { revisionId } = preview.json();
    const apply = (id: string) => app.inject({ method: "POST", url: `/scenes/${id}/apply-shot-details`, payload: { revisionId } });
    expect((await apply("another-scene")).statusCode).toBe(409);
    expect((await apply("scene-1")).statusCode).toBe(200);
    expect((await apply("scene-1")).statusCode).toBe(409);
    expect(mocks.saveRevision).toHaveBeenCalledOnce();
    expect(mocks.queuePrompt).not.toHaveBeenCalled();
  });
  it("requires the exact clip time even after a generated line is removed", async () => {
    setScene([]);
    mocks.findScene.mockReturnValue({ lean: async () => ({ ...scene, clips: [], generatedDialogueRemoved: true }) });
    mocks.findShots.mockReturnValueOnce({ sort: () => ({ select: () => ({ lean: async () => [{ ...shots[0], durationSec: 3.9, dialogue: [] }] }) }) });
    expect((await approve()).statusCode).toBe(409);
    expect(mocks.saveApproval).not.toHaveBeenCalled();
    mocks.findShots.mockReturnValueOnce({ sort: () => ({ select: () => ({ lean: async () => [{ ...shots[0], dialogue: [] }] }) }) });
    expect((await approve()).statusCode).toBe(200);
  });

  it("deletes the selected generated line without deleting original dialogue or changing time", async () => {
    setScene([]);
    const original = { ...shots[0].dialogue[0], source: "original" };
    const generated = { ...original, lineTh: "เปิดเลยนะ", source: "generated" };
    const shot = { _id: "shot-1", ...shots[0], episodeId: scene.episodeId, sceneId: scene._id,
      dialogue: [original, generated], updatedAt: scene.updatedAt };
    mocks.findShot.mockReturnValue({ select: () => ({ lean: async () => shot }) });
    const deleteLine = (index: number, lineTh: string) => app.inject({ method: "DELETE", url: `/shots/shot-1/dialogue/${index}`, payload: { lineTh } });
    expect((await deleteLine(0, original.lineTh)).statusCode).toBe(409);
    expect((await deleteLine(1, "stale editor text")).statusCode).toBe(409);
    expect(mocks.updateShot).not.toHaveBeenCalled();
    mocks.updateShot.mockResolvedValue({ ...shot, dialogue: [original] });
    const removed = await deleteLine(1, generated.lineTh);
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toMatchObject({ durationSec: 4, dialogue: [original] });
    expect(mocks.updateShot).toHaveBeenCalledWith(expect.objectContaining({ "dialogue.1.source": "generated" }),
      { $set: { dialogue: [original] } }, { new: true });
    expect(mocks.invalidateScene).toHaveBeenCalledWith(scene._id, expect.objectContaining({ generatedDialogueRemoved: true, shotsApproved: false }));
  });
  it.each([
    [],
    [{ stale: true, videoPrompt: "  " }],
    [{ stale: false, videoPrompt: "Current prompt" }],
  ].map(clips => ({ clips })))("saves approval without scheduling a refresh for $clips", async ({ clips }) => {
    setScene(clips);
    const response = await approve();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ shotCount: 1, promptStatus: "unchanged" });
    expect(mocks.reviewDialogue).toHaveBeenCalledWith({ sceneId: scene._id }, { $set: { "dialogue.$[].reviewed": true } });
    expect(mocks.saveApproval).toHaveBeenCalledWith(
      { _id: scene._id, updatedAt: scene.updatedAt }, { shotsApproved: true }, { new: true },
    );
    expect(mocks.queuePrompt).not.toHaveBeenCalled();
  });

  it("refreshes the previously generated prompt after saving approval", async () => {
    const approved = setScene([{ stale: true, videoPrompt: "Old prompt" }]);
    const response = await approve();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ shotCount: 1, promptStatus: "updated" });
    expect(mocks.refreshPrompt).toHaveBeenCalledExactlyOnceWith(approved);
    expect(mocks.saveApproval.mock.invocationCallOrder[0]).toBeLessThan(mocks.queuePrompt.mock.invocationCallOrder[0]);
  });

  it("gives an edited reply more time from an action-only shot and refreshes the prompt after approval", async () => {
    const clips = [{ stale: true, videoPrompt: "Existing prompt" }];
    const initial = { ...setScene(clips), estDurationSec: 13, shotsApproved: false };
    const approved = { ...initial, shotsApproved: true };
    mocks.findScene.mockReturnValue({ lean: async () => initial });
    mocks.saveApproval.mockReturnValue({ lean: async () => approved });
    mocks.findShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [
      { ...shots[0], _id: "shot-1", durationSec: 5.7, dialogue: [] },
      { ...shots[0], _id: "shot-2", order: 2, durationSec: 4.3,
        dialogue: [{ ...shots[0].dialogue[0], lineTh: "ฟ้า พี่เธอถูกลูกน้องนนท์จับไป ฉันแจ้งตำรวจแล้ว" }] },
      { ...shots[0], _id: "shot-3", order: 3, durationSec: 3,
        dialogue: [{ ...shots[0].dialogue[0], lineTh: "อะไรนะคะ? ส่ง location มาให้หนูด้วยนะคะพี่" }] },
    ] }) }) });
    mocks.writeShotTimings.mockResolvedValue({ matchedCount: 2 });
    const response = await approve();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ shotCount: 3, promptStatus: "updated", timingAdjustments: [
      { order: 1, fromSec: 5.7, toSec: 5 }, { order: 3, fromSec: 3, toSec: 3.7 },
    ] });
    expect(mocks.writeShotTimings.mock.calls[0][0].map(({ updateOne }) => [updateOne.filter._id, updateOne.update.$set]))
      .toEqual([["shot-1", { durationSec: 5 }], ["shot-3", { durationSec: 3.7 }]]);
    expect(mocks.saveApproval).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({
      shotsApproved: true, "dramaBeat.dialogueFromShots": true, "dramaBeat.dialogueBudgetSec": 7.7,
    }), { new: true });
    expect(mocks.writeShotTimings.mock.invocationCallOrder[0]).toBeLessThan(mocks.refreshPrompt.mock.invocationCallOrder[0]);
  });

  it("saves edited shot details and defers prompt refresh until approval", async () => {
    const savedShot = { _id: "shot-1", sceneId: scene._id, ...shots[0] };
    const details = {
      action: "วินยังประคองไหล่พ่อขณะพูด",
      direction: { blocking: "วินอยู่ด้านซ้ายของพ่อ", endBlocking: "วินค้างมือไว้ที่ไหล่พ่อ", performance: "", cut: "", backgroundActivity: "" },
    };
    mocks.findShot.mockReturnValue({ select: () => ({ lean: async () => savedShot }) });
    mocks.findScene.mockReturnValue({ select: () => ({ lean: async () => scene }) });
    mocks.updateShot.mockResolvedValue({ ...savedShot, ...details });
    const response = await app.inject({ method: "PATCH", url: "/shots/shot-1", payload: details,
      headers: { "if-match": JSON.stringify(scene.updatedAt.toISOString()) } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ ...details, durationSec: 4, dialogue: savedShot.dialogue });
    expect(mocks.updateShot).toHaveBeenCalledWith({ _id: savedShot._id, updatedAt: scene.updatedAt },
      details, { new: true, runValidators: true });
    expect(mocks.invalidateScene).toHaveBeenCalledWith(scene._id, { shotsApproved: false, "clips.$[].stale": true });
    expect(mocks.queuePrompt).not.toHaveBeenCalled();
  });

  it("preserves the current shot and prompt when an older editor tries to save", async () => {
    mocks.findShot.mockReturnValue({ select: () => ({ lean: async () => ({ sceneId: scene._id }) }) });
    mocks.findScene.mockReturnValue({ select: () => ({ lean: async () => scene }) });
    mocks.updateShot.mockResolvedValue(null);
    const response = await app.inject({ method: "PATCH", url: "/shots/shot-1", payload: { action: "Older edit" },
      headers: { "if-match": JSON.stringify(scene.updatedAt.toISOString()) } });
    expect(response.statusCode).toBe(412);
    expect(mocks.invalidateScene).not.toHaveBeenCalled();
  });

  it("allows a retry when the shots are already approved and an existing prompt is stale", async () => {
    const approved = setScene([{ stale: true, videoPrompt: "Old prompt" }], true);
    const response = await approve();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ shotCount: 1, promptStatus: "updated" });
    expect(mocks.saveApproval).not.toHaveBeenCalled();
    expect(mocks.refreshPrompt).toHaveBeenCalledExactlyOnceWith(approved);
  });
});

describe("writing dialogue from the Bible", () => {
  const target = {
    _id: "shot-1", episodeId: scene.episodeId, sceneId: scene._id, shotCode: "EP03-S01-SH01",
    order: 1, durationSec: 2, action: "วินประคองพ่อ", dialogue: [], characterIds: ["win"],
    direction: { blocking: "วินคุกเข่าข้างพ่อ" }, updatedAt: scene.updatedAt,
  };
  const line = { speakerName: "วิน", lineTh: "พ่อครับ", tone: "กดเสียงให้เบาลงเพื่อให้พ่อฟังโดยไม่ตกใจ" };
  const acting = { emotion: "วินกลัวว่าพ่อไม่ได้ยินแต่พยายามเก็บอาการ",
    performance: "วินมองตาพ่อก่อนเรียก ฟังคำตอบโดยที่มือยังประคองไหล่" };
  const request = () => app.inject({ method: "POST", url: "/shots/shot-1/generate-dialogue" });

  beforeEach(() => {
    const current = { ...scene, sourceRange: { fromParagraph: 6, toParagraph: 8 },
      dramaBeat: { dialoguePurpose: "", dialogueBudgetSec: 0, actionOnlyBeats: [{ seconds: 1 }] } };
    const sceneQuery = { select: () => sceneQuery, lean: async () => current };
    const shotQuery = { select: () => shotQuery, lean: async () => target };
    mocks.findScene.mockReturnValue(sceneQuery);
    mocks.findShot.mockReturnValue(shotQuery);
    mocks.findShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [
      target, { _id: "shot-2", order: 2, durationSec: 2, dialogue: [
        { speakerId: "father", lineTh: "วินมานี่", source: "original" },
      ] },
    ] }) }) });
    mocks.findCharacters.mockReturnValue({ lean: async () => [
      { _id: "win", name: "วิน", personality: "เกรงใจพ่อ",
        relationships: [{ characterId: "father", type: "ลูกชาย" }], voice: { speechHabits: ["ใช้คำว่าครับ"] } },
      { _id: "father", name: "พ่อ" },
    ] });
    mocks.updateShot.mockResolvedValue({ ...target, dialogue: [line], updatedAt: new Date("2026-01-01T00:00:01Z") });
    mocks.saveApproval.mockResolvedValue(current);
  });

  it("uses the Bible and saved clip context and replaces an earlier silent plan", async () => {
    mocks.writeDialogue.mockImplementation(async ({ user, schema }) => {
      const input = JSON.parse(user);
      expect(input.bible).toEqual([expect.objectContaining({
        name: "วิน", personality: "เกรงใจพ่อ", voice: { speechHabits: ["ใช้คำว่าครับ"] },
        relationships: [{ character: "พ่อ", type: "ลูกชาย" }],
      })]);
      expect(input.screenplay).toEqual(["**นนท์:** ผมจะไปแล้ว"]);
      expect(input.clipTimeline[1].dialogue).toEqual([{ speaker: "พ่อ", lineTh: "วินมานี่" }]);
      const response = { dialoguePurpose: "วินเรียกพ่อเพื่อเช็กว่าพ่อได้ยิน", acting, dialogue: [line] };
      expect(schema.safeParse({ ...response, dialogue: [{ ...line, speakerName: "พ่อ" }] }).success).toBe(false);
      expect(schema.safeParse({ ...response, dialogue: [{ ...line, lineTh: "วินมานี่!" }] }).success).toBe(false);
      expect(schema.safeParse({ ...response, dialogue: [{ ...line, tone: "เป็นธรรมชาติ" }] }).success).toBe(false);
      expect(schema.safeParse({ ...response, dialogue: [{ ...line, lineTh: "ผมขอให้พ่อตั้งใจฟังผมให้จบก่อนแล้วเราค่อยคุยกันอีกทีตอนกลับบ้าน" }] }).success).toBe(false);
      return { data: schema.parse(response) };
    });
    expect((await request()).statusCode).toBe(200);
    expect(mocks.findCharacters).toHaveBeenCalledWith({ projectId: scene.projectId, status: "approved" }, expect.any(String));
    expect(mocks.updateShot).toHaveBeenCalledWith(
      { _id: target._id, updatedAt: target.updatedAt, "dialogue.0": { $exists: false } },
      { $set: { emotion: acting.emotion, "direction.performance": acting.performance }, $push: { dialogue: { $each: [
        { speakerId: "win", lineTh: line.lineTh, tone: line.tone, source: "generated", reviewed: false },
      ] } } }, { new: true },
    );
    expect(mocks.saveApproval).toHaveBeenCalledWith({ _id: scene._id, updatedAt: scene.updatedAt },
      expect.objectContaining({ $set: expect.objectContaining({
        "dramaBeat.dialogueFromShots": true,
        "dramaBeat.dialoguePurpose": "วินเรียกพ่อเพื่อเช็กว่าพ่อได้ยิน",
        "dramaBeat.dialogueBudgetSec": expect.any(Number),
        "dramaBeat.addedDialogue": [expect.objectContaining({ paragraph: 6, speakerName: "วิน", lineTh: line.lineTh })],
        shotsApproved: false,
        "clips.$[].stale": true,
      }) }));
    expect(mocks.saveApproval.mock.calls[0][1].$set["dramaBeat.dialogueBudgetSec"]).toBeGreaterThan(0);
    expect(mocks.queuePrompt).not.toHaveBeenCalled();
  });

  it("reverts the new line if the earlier plan changes before it can be saved", async () => {
    mocks.writeDialogue.mockResolvedValue({ data: { dialoguePurpose: "วินเรียกพ่อ", dialogue: [line], actionOverlap: [], acting } });
    mocks.saveApproval.mockResolvedValue(null);
    expect((await request()).statusCode).toBe(409);
    expect(mocks.updateShot).toHaveBeenLastCalledWith(
      { _id: target._id, updatedAt: new Date("2026-01-01T00:00:01Z") },
      { $set: { dialogue: [], direction: target.direction }, $unset: { emotion: "" } },
    );
  });

  it("fits new speech against compatible action in an 8.2-second shot with only 0.8 seconds unreserved", async () => {
    const actionOnlyBeats = [
      { paragraph: 22, seconds: 4, action: "รถตู้เข้าสู่ถนนหลัก" },
      { paragraph: 22, seconds: 4.2, action: "วินเห็นรถนนท์แล้วผ่อนคันเร่ง" },
      { paragraph: 22, seconds: 3, action: "ฟ้าเงยจากโทรศัพท์" },
    ];
    const clip = { ...scene, estDurationSec: 12, dramaBeat: { actionOnlyBeats, dialoguePurpose: "", dialogueBudgetSec: 0 } };
    const firstShot = { ...target, durationSec: 8.2, action: "วินเห็นรถนนท์อยู่ที่ไฟแดงและผ่อนคันเร่ง" };
    const secondShot = { ...target, _id: "shot-2", order: 2, durationSec: 3.8, action: "ฟ้าเงยจากโทรศัพท์" };
    const sceneQuery = { select: () => sceneQuery, lean: async () => clip };
    const shotQuery = { select: () => shotQuery, lean: async () => firstShot };
    const shotsQuery = (shots: (typeof target)[]) => ({ sort: () => ({ select: () => ({ lean: async () => shots }) }) });
    mocks.findScene.mockReturnValue(sceneQuery);
    mocks.findShot.mockReturnValue(shotQuery);
    mocks.findShots.mockReturnValue(shotsQuery([firstShot, secondShot]));
    const newLine = { ...line, lineTh: "ฟ้า นั่นรถนนท์อยู่ตรงไฟแดง" };
    const overlap = Math.ceil((dramaSpeechSeconds([newLine]) - 0.8) * 10) / 10;
    const response = { dialoguePurpose: "วินบอกฟ้าว่าเห็นรถนนท์", acting: {
      emotion: "วินจำรถนนท์ได้และรีบบอกฟ้าโดยไม่เสียสมาธิขับรถ",
      performance: "สายตาวินจับที่รถนนท์แล้วกดเสียงบอกฟ้าขณะผ่อนคันเร่ง",
    }, dialogue: [newLine] };
    const actionOverlap = [{ beatNumber: 2, seconds: overlap }];
    mocks.writeDialogue.mockImplementation(async ({ user, schema }) => {
      expect(JSON.parse(user).timing).toMatchObject({
        shotDurationSec: 8.2, maxSpeechSec: 8.2, availableWithoutOverlapSec: 0.8,
      });
      expect(schema.safeParse(response).success).toBe(false);
      expect(schema.safeParse({ ...response, actionOverlap: [{ beatNumber: 9, seconds: overlap }] }).success).toBe(false);
      expect(schema.safeParse({ ...response, actionOverlap: [{ beatNumber: 2, seconds: 5 }] }).success).toBe(false);
      return { data: schema.parse({ ...response, actionOverlap }) };
    });
    expect((await request()).statusCode).toBe(200);
    expect(mocks.saveApproval.mock.calls[0][1].$set["dramaBeat.actionOnlyBeats"]).toEqual([
      actionOnlyBeats[0], { ...actionOnlyBeats[1], overlapWithDialogueSec: overlap }, actionOnlyBeats[2],
    ]);
    const updatedClip = { ...clip, dramaBeat: { ...clip.dramaBeat,
      actionOnlyBeats: mocks.saveApproval.mock.calls[0][1].$set["dramaBeat.actionOnlyBeats"] },
    };
    mocks.findScene.mockReturnValue({ lean: async () => updatedClip });
    mocks.findShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [
      { ...firstShot, dialogue: [{ lineTh: newLine.lineTh, speakerId: "win" }] }, secondShot,
    ] }) }) });
    mocks.saveApproval.mockReturnValue({ lean: async () => ({ ...updatedClip, clips: [], shotsApproved: true }) });
    expect((await approve()).statusCode).toBe(200);
  });

  it("updates the acting and delivery of an existing shot without rewriting the script or breakdown", async () => {
    const savedLine = { lineTh: line.lineTh, speakerId: "win", source: "original", reviewed: true, tone: "ปกติ" };
    const previousShot = { ...target, order: 1, direction: { endBlocking: "มือวินยังประคองไหล่พ่อ" }, dialogue: [] };
    const existing = { ...target, order: 2, dialogue: [savedLine] };
    const shotQuery = { select: () => shotQuery, lean: async () => existing };
    mocks.findShot.mockReturnValue(shotQuery);
    mocks.findShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [previousShot, existing] }) }) });
    const actionDuringSpeech = "วินประคองไหล่พ่อโดยไม่ย้ายมือ";
    mocks.writeDialogue.mockImplementation(async ({ user, schema }) => {
      const input = JSON.parse(user);
      expect(input.previousPerformance.endBlocking).toBe("มือวินยังประคองไหล่พ่อ");
      expect(input.savedLines).toEqual([{ lineTh: savedLine.lineTh, speakerName: "วิน", tone: "ปกติ" }]);
      expect(schema.safeParse({ acting, dialogue: [{ ...line, lineTh: "พ่อได้ยินไหม" }] }).success).toBe(false);
      return { data: schema.parse({ acting, dialogue: [{ ...line, actionDuringSpeech }] }) };
    });
    const directed = await app.inject({ method: "POST", url: "/shots/shot-1/generate-dialogue", payload: { performanceOnly: true } });
    expect(directed.statusCode).toBe(200);
    expect(mocks.updateShot).toHaveBeenCalledWith(
      { _id: target._id, updatedAt: target.updatedAt },
      { $set: { emotion: acting.emotion, "direction.performance": acting.performance,
        dialogue: [{ ...savedLine, tone: line.tone, actionDuringSpeech }] } },
      { new: true },
    );
    expect(mocks.saveApproval).not.toHaveBeenCalled();
    expect(mocks.invalidateScene).toHaveBeenCalledWith(scene._id, { shotsApproved: false, "clips.$[].stale": true });
  });

  it("removes a deleted addition from the prior plan and keeps the saved shots authoritative", async () => {
    const action = { paragraph: 6, action: "วินประคองพ่อ", seconds: 2 };
    const current = { ...scene, dramaBeat: { dialogueFromShots: true, dialoguePurpose: "วินเรียกพ่อ",
      actionOnlyBeats: [{ ...action, overlapWithDialogueSec: 0.5 }] },
    };
    const sceneQuery = { select: () => sceneQuery, lean: async () => current };
    const savedLine = { lineTh: line.lineTh, speakerId: "win", source: "generated" };
    mocks.findScene.mockReturnValue(sceneQuery);
    mocks.findShot.mockReturnValue({ select: () => ({ lean: async () => ({ ...target, dialogue: [savedLine] }) }) });
    mocks.findShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [target] }) }) });
    mocks.updateShot.mockResolvedValue(target);
    const removed = await app.inject({ method: "DELETE", url: "/shots/shot-1/dialogue/0", payload: { lineTh: line.lineTh } });
    expect(removed.statusCode).toBe(200);
    expect(mocks.invalidateScene).toHaveBeenCalledWith(scene._id, expect.objectContaining({
      "dramaBeat.dialogueFromShots": true,
      "dramaBeat.dialoguePurpose": "",
      "dramaBeat.dialogueBudgetSec": 0,
      "dramaBeat.actionOnlyBeats": [action],
      "dramaBeat.addedDialogue": [],
    }));
  });
});
