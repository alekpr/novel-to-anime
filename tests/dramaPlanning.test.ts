import { beforeEach, describe, expect, it, vi } from "vitest";
import { runSceneBreakdown } from "../src/services/scene.service.js";
import { buildShotsForScene, prepareShotRevision, runShotList } from "../src/services/shot.service.js";
import { LLMOutputValidationError } from "../src/llm/client.js";
import { continuesFromNeighbor, readSceneHandoffs, validateSceneCameraHandoff } from "../src/services/sceneCameraHandoff.js";

const db = vi.hoisted(() => ({
  episode: vi.fn(), characters: vi.fn(), locations: vi.fn(), project: vi.fn(), llm: vi.fn(),
  saveScene: vi.fn(), updateScene: vi.fn(), updateFinalScene: vi.fn(), updateOffsets: vi.fn(),
  deleteScenes: vi.fn(), saveShot: vi.fn(), deleteShots: vi.fn(),
  neighborScene: vi.fn(), boundaryShot: vi.fn(), neighborEpisode: vi.fn(), batchScenes: vi.fn(), batchShots: vi.fn(), updateJob: vi.fn(),
}));
vi.mock("../src/config/index.js", () => ({ config: { llm: { provider: "openai" } } }));
vi.mock("../src/llm/client.js", () => ({
  callStructured: db.llm, GeminiRequestError: class extends Error {}, LLMOutputValidationError: class extends Error {
    constructor(message: string, readonly issues: unknown[] = [], readonly tokens?: { in: number; out: number }) { super(message); }
  },
}));
vi.mock("../src/queues/jobRunner.js", () => ({ queues: {} }));
vi.mock("../src/models/Episode.js", () => ({ Episode: { findById: db.episode, findByIdAndUpdate: vi.fn(), findOne: db.neighborEpisode } }));
vi.mock("../src/models/Character.js", () => ({ Character: { find: db.characters } }));
vi.mock("../src/models/Location.js", () => ({ Location: { find: db.locations } }));
vi.mock("../src/models/Project.js", () => ({ Project: { findById: db.project } }));
vi.mock("../src/models/Job.js", () => ({ Job: { findByIdAndUpdate: db.updateJob } }));
vi.mock("../src/models/PropObject.js", () => ({ PropObject: { find: () => ({ lean: async () => [] }) } }));
vi.mock("../src/models/Scene.js", () => ({ Scene: {
  find: () => ({ select: () => ({ lean: async () => [] }), sort: db.batchScenes }),
  findOne: db.neighborScene,
  create: db.saveScene, deleteMany: db.deleteScenes, updateOne: db.updateScene, findByIdAndUpdate: db.updateFinalScene,
  bulkWrite: db.updateOffsets,
} }));
vi.mock("../src/models/Shot.js", () => ({ Shot: {
  find: db.batchShots, findOne: db.boundaryShot, findOneAndUpdate: db.saveShot, deleteMany: db.deleteShots,
} }));

const question = "นี่มันเรื่องอะไรกัน! แขกรอกันหมดแล้ว เฟิร์นอยู่ไหน!";
const reply = "คุณอาถามคนนี้เลยครับ มันเป็นคนพาเจ้าสาวของผมหนี";
const episode = {
  _id: "episode", number: 1, targetDurationSec: 21, paragraphs: [
    { idx: 10, text: "**สถานที่:** ร้านดอกไม้ / บ้านเพื่อนเฟิร์น • กลางวัน\n**อารมณ์:** ปะทะ กดดัน" },
    { idx: 12, text: "ประตูร้านเปิดแรง" },
    { idx: 13, text: `**พ่อ:** ${question}` },
    { idx: 14, text: `**นนท์:** ${reply}` },
    { idx: 15, text: "วินวางของในมือลงและสบตาพ่อ" },
    { idx: 16, text: "**วิน:** เรื่องมันไม่ได้เป็นอย่างนั้นครับ" },
    { idx: 17, text: "**จบตอน:** ค้างใบหน้าพ่อ ตัดดำ" },
  ],
};
const characters = [
  { _id: "dad", name: "พ่อ" }, { _id: "non", name: "นนท์" }, { _id: "win", name: "วิน" },
];
const first = {
  order: 1, title: "พ่อเปิดประตู", summary: "ฉากเปิด", locationName: "ร้าน",
  characterNames: ["พ่อ", "นนท์", "วิน"], fromParagraph: 12, toParagraph: 14, estDurationSec: 10,
  entry: "ประตูเปิด", exit: "พ่อหันมองวิน", dialoguePurpose: "ข้อกล่าวหา",
  openingAngle: "side-profile", closingAngle: "frontal",
  actionOnlyBeats: [{ paragraph: 12, action: "ประตูเปิดแรง", seconds: 0.5 }],
};
const second = {
  ...first, order: 2, title: "วินตอบ", fromParagraph: 15, toParagraph: 17, estDurationSec: 11,
  continuesPrevious: true, cutFromPrevious: { kind: "reaction", paragraph: 15, cue: "วินวางของในมือลงและสบตาพ่อ" },
  actionOnlyBeats: [{ paragraph: 15, action: "วินชะงัก วางของในมือลง และสบตาพ่อ", seconds: 6.5 }],
};
const scene = {
  ...first, _id: "scene", episodeId: "episode", projectId: "project", sceneCode: "EP01-S01",
  sourceRange: { fromParagraph: first.fromParagraph, toParagraph: first.toParagraph },
  characterIds: ["dad", "non", "win"], dramaBeat: first,
};
const direction = {
  blocking: "อยู่ข้างประตู", performance: "พูดทันที", cut: "ตัดรับคำพูด", backgroundActivity: "เสียงในร้าน",
  endBlocking: "พ่อกับนนท์ยืนห่างกันหนึ่งช่วงแขนข้างประตู",
};
const spokenShot = (order: number, durationSec: number, speakerName: string, lineTh: string) => ({
  order, durationSec, camera: "กล้องนิ่ง", cameraAngle: order === 1 ? "side-profile" : "frontal",
  cameraSetup: speakerName
    ? { focalLengthMm: order === 1 ? 65 : 75, framing: order === 1 ? "medium close-up" : "close-up", depthOfField: "หน้าผู้พูดชัด ฉากหลังนุ่ม" }
    : { focalLengthMm: 35, framing: "medium-wide shot", depthOfField: "คนและทางเดินชัด" },
  shotType: "medium", breakQuality: "soft", characterNames: ["พ่อ", "นนท์"], direction,
  portraitFraming: {
    layout: speakerName ? "single" : "environment", focusCharacterNames: speakerName ? [speakerName] : [],
    placement: "อยู่เยื้องขอบหน้าเฟรมและเหลือพื้นที่ทิศที่หันมอง",
  },
  action: "พูดตามเหตุการณ์", emotion: "ตกใจเมื่อได้ยินคำตอบ", dialogue: speakerName ? [{ speakerName, lineTh, tone: "เร่งปลายคำเพื่อให้อีกฝ่ายรีบตอบ", source: "original" }] : [],
});

beforeEach(() => {
  vi.resetAllMocks();
  db.episode.mockReturnValue({ lean: async () => episode });
  db.characters.mockReturnValue({ select: () => ({ lean: async () => characters }) });
  db.locations.mockReturnValue({ lean: async () => [{ _id: "shop", name: "ร้าน" }] });
  const project = { lean: async () => ({ videoModel: { name: "minimax-h3" }, styleGuide: { aspectRatio: "9:16" } }) };
  db.project.mockReturnValue({ ...project, select: () => project });
  db.updateScene.mockResolvedValue({ matchedCount: 1 });
  db.batchScenes.mockReturnValue({ select: () => ({ lean: async () => [] }) });
  db.neighborScene.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => null }) }) });
  db.neighborEpisode.mockReturnValue({ select: () => ({ lean: async () => null }) });
});

function returnPlan(plan: unknown) {
  db.llm.mockImplementation(async ({ schema }) => ({ data: schema.parse(plan), tokens: { in: 0, out: 0 } }));
}

describe("short-drama planning", () => {
  it("uses the confirmed replacement script instead of old shots and source dialogue", async () => {
    const revised = { ...scene, scriptNeedsShots: true, scriptOverride: { action: 'พ่อวางอาวุธ', actionSeconds: 1,
      dialogue: [{ speakerName: 'พ่อ', lineTh: 'ฉันจะรับผิดชอบเอง' }] }, dramaBeat: { ...scene.dramaBeat, dialogueFromShots: true } };
    db.llm.mockImplementation(async ({ user }) => {
      expect(user).toContain('พ่อวางอาวุธ');
      expect(user).toContain('ฉันจะรับผิดชอบเอง');
      expect(user).not.toContain(question);
      expect(user).not.toContain(reply);
      throw new Error('stop after verifying request');
    });
    await expect(buildShotsForScene(revised, episode, characters)).rejects.toThrow();
    expect(db.llm).toHaveBeenCalled();
    expect(db.saveShot).not.toHaveBeenCalled();
  });
  it("requires four user-numbered shots and keeps the quoted line with the named group in shot three", async () => {
    const lineTh = "วางอาวุธลง เดี๋ยวนี้!";
    const oldLine = "วางอาวุธลง!";
    const existing = { ...scene, characterIds: ["police"] };
    const cast = [...characters, { _id: "police", name: "ตำรวจ" }];
    db.batchShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [{
      ...spokenShot(1, 10, "ตำรวจ", oldLine), dialogue: [{ speakerId: "police", lineTh: oldLine, source: "original" }],
    }] }) }) });
    const feedback = [
      "Shot1 ให้นนท์ยืนมือสั่น",
      "Shot2 extreme close up ไปที่มือ",
      `Shot3 ให้กลุ่มตำรวจวิ่งเข้ามาจากทางขวาพร้อมกับพูดว่า "${lineTh}"`,
      "Shot4 มุมจากด้านหลังตำรวจ เห็นนนท์อยู่ไกลๆ",
    ].join("\\");
    const shots = [1, 2, 3, 4].map(order => {
      const actor = order === 3 ? "ตำรวจ" : "";
      const shot = spokenShot(order, order === 3 ? 3 : 2, actor, lineTh);
      return { ...shot, characterNames: actor ? [actor] : ["นนท์"], narrativePurpose: "เผยปฏิกิริยาของตัวละคร",
        cameraMovement: "กล้องนิ่งรับปฏิกิริยา", dialogue: shot.dialogue.map(line => ({ ...line, source: "generated" })) };
    });
    db.llm.mockImplementation(async ({ schema, user }) => {
      expect(user).toContain("Return exactly 4 requested numbered shots");
      expect(user).toContain(JSON.stringify({ order: 3, lineTh, speaker: "ตำรวจ" }));
      expect(schema.safeParse({ shots: shots.slice(0, 3) }).error?.message).toContain("exactly 4 requested numbered shots");
      const moved = shots.map(shot => shot.order === 3 ? { ...shot, dialogue: [] } :
        shot.order === 4 ? { ...shots[2], order: 4 } : shot);
      expect(schema.safeParse({ shots: moved }).error?.message).toContain("exact user-supplied spoken line in shot 3");
      return { data: schema.parse({ shots }), tokens: { in: 0, out: 0 } };
    });
    const proposal = await prepareShotRevision(existing, episode, cast, feedback);
    expect(proposal.shots).toHaveLength(4);
    expect(proposal.shots[2].dialogue[0]).toMatchObject({ speakerName: "ตำรวจ", lineTh });
    await proposal.save();
    expect(db.updateFinalScene.mock.calls[0][1]).toMatchObject({ characterIds: ["police", "non"], shotCount: 4 });
  });

  it("shortens a visual-only revision, keeps dialogue verbatim and rejects invented lines", async () => {
    const lineTh = "คุณอยู่ตรงนี้!";
    const shot = { ...spokenShot(1, 6, "พ่อ", lineTh), cameraMovement: "กล้องดันเข้ารับสายตา",
      narrativePurpose: "อ่านความกังวลจากสายตาพ่อ" };
    db.batchShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [
      { ...shot, durationSec: 10, dialogue: [{ speakerId: "dad", lineTh, source: "original" }] },
    ] }) }) });
    const feedback = `พ่อ: หันไปมองประตู\nให้ตัดหลังพ่อพูดว่า “${lineTh}”`;
    db.llm.mockImplementation(async ({ schema, user }) => {
      expect(user).toContain("Previous duration: 10s (context)");
      const extra = { ...shot.dialogue[0], lineTh: "ผมจะไปเอง", source: "generated" };
      expect(schema.safeParse({ shots: [{ ...shot, dialogue: [...shot.dialogue, extra] }] }).success).toBe(false);
      expect(schema.safeParse({ shots: [{ ...shot, dialogue: [{ ...shot.dialogue[0], lineTh: "คุณอยู่ตรงนี้" }] }] }).success).toBe(false);
      return { data: schema.parse({ shots: [shot] }), tokens: { in: 0, out: 0 } };
    });
    const proposal = await prepareShotRevision(scene, episode, characters, feedback);
    expect(proposal.shots[0].dialogue[0]).toMatchObject({ lineTh, source: "original" });
    await proposal.save();
    expect(db.updateFinalScene.mock.calls[0][1]).toMatchObject({ estDurationSec: 6, "dramaBeat.clipDurationsSec": [6] });
  });

  it("uses only the multiple replacement lines entered in the same feedback field", async () => {
    const newLines = ["ออกทางข้างหลัง!", "ผมจะรอตรงนี้"];
    const current = spokenShot(1, 10, "พ่อ", question);
    db.batchShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [
      { ...current, dialogue: [{ speakerId: "dad", lineTh: question, source: "original" }] },
    ] }) }) });
    const feedback = `ให้กล้องเลื่อนตามที่ประตู\nบทพูดใหม่:\nพ่อ: ${newLines[0]}\nนนท์: ${newLines[1]}`;
    const plan = newLines.map((lineTh, i) => {
      const shot = spokenShot(i + 1, 6, i === 0 ? "พ่อ" : "นนท์", lineTh);
      return { ...shot, narrativePurpose: "เผยการตัดสินใจ", cameraMovement: "กล้องนิ่งรับปฏิกิริยา",
        dialogue: [{ ...shot.dialogue[0], source: "generated" }] };
    });
    db.llm.mockImplementation(async ({ schema, user }) => {
      expect(user).toContain(newLines[0]);
      expect(user).not.toContain(question);
      const wrong = { ...plan[0], dialogue: [{ ...plan[0].dialogue[0], lineTh: question }] };
      expect(schema.safeParse({ shots: [wrong, plan[1]] }).error?.message).toContain("exactly the supplied replacement dialogue");
      return { data: schema.parse({ shots: plan }), tokens: { in: 0, out: 0 } };
    });
    const proposal = await prepareShotRevision(scene, episode, characters, feedback);
    expect(proposal.shots.map(shot => shot.dialogue[0].lineTh)).toEqual(newLines);
    await proposal.save();
    expect(db.updateFinalScene.mock.calls[0][1]).toMatchObject({ estDurationSec: 12, "dramaBeat.dialogueFromShots": true });
  });

  it("accepts a free-form speech edit grounded in feedback and still requires unrelated saved lines", async () => {
    const first = spokenShot(1, 4.6, "พ่อ", question);
    const second = spokenShot(2, 5.4, "นนท์", reply);
    db.batchShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [
      { ...first, dialogue: [{ speakerId: "dad", lineTh: question, source: "original" }] },
      { ...second, dialogue: [{ speakerId: "non", lineTh: reply, source: "original" }] },
    ] }) }) });
    const feedback = "ให้นนท์ตอบว่าเขาจะรออยู่ตรงนี้ แล้วแพนกลับไปหาพ่อ";
    const dialogueChange = { kind: "edit", speakers: ["นนท์"], evidence: "ให้นนท์ตอบว่าเขาจะรออยู่ตรงนี้" };
    const altered = { ...second, dialogue: [{ ...second.dialogue[0], lineTh: "ผมจะรออยู่ตรงนี้", source: "generated" }] };
    const plan = [first, altered].map(shot => ({ ...shot, narrativePurpose: "เผยการตอบสนอง", cameraMovement: "กล้องนิ่งรับปฏิกิริยา" }));
    db.llm.mockImplementation(async ({ schema }) => {
      expect(schema.safeParse({ shots: plan }).success).toBe(false);
      expect(schema.safeParse({ dialogueChange, shots: [{ ...plan[0], dialogue: [] }, plan[1]] }).success).toBe(false);
      return { data: schema.parse({ dialogueChange, shots: plan }), tokens: { in: 0, out: 0 } };
    });
    const proposal = await prepareShotRevision(scene, episode, characters, feedback);
    expect(proposal.shots.map(shot => shot.dialogue[0].lineTh)).toEqual([question, "ผมจะรออยู่ตรงนี้"]);
  });

  it("previews the specified numbered shots at an extended duration, then saves the timing on apply", async () => {
    const feedback = "Shot 1 รับประตูเดิม\nShot 2 รับคำตอบ ไม่มีบทพูดเพิ่ม\nShot 3 ค้างที่มือ";
    const first = spokenShot(1, 4.6, "พ่อ", question);
    const second = spokenShot(2, 5.4, "นนท์", reply);
    const third = spokenShot(3, 2, "", "");
    const plan = [first, second, third].map(shot => ({ ...shot,
      cameraMovement: "กล้องนิ่งรับปฏิกิริยา", narrativePurpose: "ให้เห็นการตัดสินใจผ่านท่าทาง",
    }));
    db.batchShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [
      { ...first, dialogue: [{ speakerId: "dad", lineTh: question, source: "original" }] },
      { ...second, dialogue: [{ speakerId: "non", lineTh: reply, source: "original" }] },
    ] }) }) });
    db.llm.mockImplementation(async ({ schema, user }) => {
      expect(user).toContain("Fit the complete replacement to exactly 12s.");
      expect(user).toContain("Keep all recorded lines");
      expect(schema.safeParse({ shots: plan.slice(0, 2) }).error?.message).toContain("3 requested numbered shots");
      return { data: schema.parse({ shots: plan }), tokens: { in: 0, out: 0 } };
    });
    const proposal = await prepareShotRevision(scene, episode, characters, feedback, undefined, undefined, 12);
    expect(proposal.shots.map(shot => shot.durationSec)).toEqual([4.6, 5.4, 2]);
    expect(db.updateFinalScene).not.toHaveBeenCalled();
    await proposal.save();
    expect(db.updateFinalScene.mock.calls[0][1]).toMatchObject({ estDurationSec: 12, "dramaBeat.clipDurationsSec": [12] });
  });

  it("generates an inserted scene from its own script and saves shots under the stable insert code", async () => {
    const lineTh = "เราไปกันเถอะ";
    const inserted = {
      ...scene, _id: "inserted", order: 1.5, sceneCode: "EP01-S01-I01", estDurationSec: 6, sourceRange: undefined,
      summary: "พ่อชวนออกจากร้าน", dramaBeat: {
        manualInsert: true, timingOnly: true, dialoguePurpose: "ชวนออกจากร้าน",
        addedDialogue: [{ paragraph: 0, position: "after", speakerName: "พ่อ", lineTh }],
      },
    };
    const shot = spokenShot(1, 6, "พ่อ", lineTh);
    db.llm.mockImplementation(async ({ schema, user }) => {
      expect(user).toContain(lineTh);
      expect(user).toContain(inserted.summary);
      expect(user).not.toContain(question);
      expect(user).not.toContain(reply);
      return { data: schema.parse({ shots: [{
        ...shot, cameraMovement: "กล้องนิ่งรับหน้าพ่อ", narrativePurpose: "พ่อชวนอีกฝ่ายออกจากร้าน",
        dialogue: [{ ...shot.dialogue[0], source: "generated" }],
      }] }), tokens: { in: 0, out: 0 } };
    });
    await buildShotsForScene(inserted, episode, characters);
    expect(db.saveShot).toHaveBeenCalledExactlyOnceWith(
      { episodeId: "episode", shotCode: "EP01-S01-I01-SH01" },
      expect.objectContaining({ $set: expect.objectContaining({ sceneId: "inserted" }) }),
      expect.anything(),
    );
  });

  it("repairs only the camera fields of the failing shot and validates the complete sequence again", async () => {
    const firstShot = spokenShot(1, 4.6, "พ่อ", question);
    const secondShot = spokenShot(2, 5.4, "นนท์", reply);
    const draft = { shots: [firstShot, { ...secondShot,
      cameraSetup: { ...secondShot.cameraSetup, framing: "medium-wide shot" } }] };
    db.llm.mockImplementation(async opts => {
      expect(opts.user.split(question)).toHaveLength(2);
      expect(opts.user.split(reply)).toHaveLength(2);
      expect(opts.user).toContain("ประตูร้านเปิดแรง");
      const issues = opts.schema.safeParse(draft).error?.issues;
      expect(issues).toHaveLength(1);
      const repair = opts.repair(draft, issues);
      const context = JSON.parse(repair.user);
      expect(context.targets).toHaveLength(1);
      expect(context.targets[0]).toMatchObject({ index: 1, previousEnd: { blocking: direction.endBlocking } });
      expect(repair.user).not.toContain(question);
      expect(() => repair.merge({ patches: [{ index: 0, changes: { camera: "ผิดช็อต" } }] })).toThrow();
      expect(() => repair.merge({ patches: [{ index: 1, changes: { durationSec: 15 } }] })).toThrow();
      expect(() => repair.merge({ patches: [{ index: 1, changes: { "direction.blocking": "ย้ายตำแหน่ง" } }] })).toThrow();
      expect(opts.repair(draft, [{ code: "custom", path: ["shots"], message: "missing dialogue" }])).toBeUndefined();
      const merged = repair.merge({ patches: [{ index: 1, changes: { "cameraSetup.framing": secondShot.cameraSetup.framing } }] });
      expect(merged).toEqual({ shots: [firstShot, secondShot] });
      return { data: opts.schema.parse(merged), tokens: { in: 400, out: 100 } };
    });

    const result = await buildShotsForScene(scene, episode, characters);
    expect(result.tokensIn).toBe(400);
    expect(db.saveShot.mock.calls.map(call => call[1].$set.durationSec)).toEqual([4.6, 5.4]);
    expect(db.saveShot.mock.calls.map(call => call[1].$set.dialogue[0].lineTh)).toEqual([question, reply]);
    expect(db.saveShot.mock.calls.map(call => call[1].$set.direction.endBlocking)).toEqual([direction.endBlocking, direction.endBlocking]);
  });
  it("repairs a lone opening camera conflict locally while preserving the other shot and its directions", async () => {
    db.neighborScene.mockImplementation(({ order }) => ({ sort: () => ({ select: () => ({
      lean: async () => "$lt" in order ? { _id: "previous", sceneCode: "EP10-S01" }
        : { _id: "next", sceneCode: "EP10-S03" },
    }) }) }));
    db.boundaryShot.mockImplementation(({ sceneId }) => ({ sort: () => ({ select: () => ({
      lean: async () => ({ cameraAngle: sceneId === "previous" ? "three-quarter" : "high-angle" }),
    }) }) }));
    const opening = { ...spokenShot(1, 4.6, "พ่อ", question), camera: "จากด้านข้างฝั่งประตู ระดับสายตา" };
    const closing = spokenShot(2, 5.4, "นนท์", reply);
    const draft = { shots: [opening, closing] };
    db.llm.mockImplementation(async ({ schema, user }) => {
      expect(user).toContain("Allowed opening cameraAngle after EP10-S01: rear, high-angle, low-angle, overhead.");
      expect(user).toContain("For a single-shot clip, its cameraAngle must satisfy both cuts: rear, low-angle.");
      const result = schema.parse(draft);
      expect(result.shots[0]).toMatchObject({
        cameraAngle: "high-angle", cameraSetup: { ...opening.cameraSetup, height: "high-angle" },
        camera: expect.stringContaining("จากด้านข้างฝั่งประตู"), durationSec: 4.6,
        dialogue: opening.dialogue, direction: opening.direction,
      });
      expect(result.shots[1]).toMatchObject(closing);
      const missingDialogue = { shots: [{ ...opening, dialogue: [] }, closing] };
      expect(schema.safeParse(missingDialogue).error?.issues).toContainEqual(expect.objectContaining({
        path: ["shots", 0, "cameraAngle"], params: {
          cameraHandoff: "มุมเปิดใกล้กับมุมปิดของ EP10-S01 (เฉียงสามส่วนสี่)",
        },
      }));
      return { data: result, tokens: { in: 400, out: 100 } };
    });
    await buildShotsForScene({ ...scene, sceneCode: "EP10-S02", order: 2 }, episode, characters);
    expect(db.llm).toHaveBeenCalledTimes(1);
  });
  it("repairs an inconsistent camera and missing depth of field on a visual reference revision", async () => {
    const first = {
      ...spokenShot(1, 4.6, "พ่อ", question),
      camera: "มุมด้านข้างระดับสายตา", narrativePurpose: "เห็นพ่อเริ่มถาม",
      cameraMovement: "กล้องนิ่ง", cameraMovementType: "static",
    };
    const second = { ...spokenShot(2, 5.4, "นนท์", reply), narrativePurpose: "รับคำตอบนนท์", cameraMovement: "กล้องนิ่ง" };
    db.batchShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [
      { ...first, dialogue: [{ speakerId: "dad", lineTh: question }] },
      { ...second, dialogue: [{ speakerId: "non", lineTh: reply }] },
    ] }) }) });
    const feedback = "เพิ่มภาพห้องโดยสารรถตู้และตำแหน่งที่นั่งสองคน";
    const references = { labels: ["รถตู้พี่อ้อยด้านใน", "ตำแหน่งการขับรถ 2 คน"], jpeg: "/9j/dGVzdA==" };
    db.llm.mockImplementation(async ({ schema, repair, image }) => {
      expect(image.data).toBe(references.jpeg);
      const candidate = { shots: [{
        ...first, camera: "มุมหน้าตรง", cameraSetup: { ...first.cameraSetup, focalLengthMm: undefined,
          depthOfField: undefined, height: "eye-level", tilt: "level" },
      }, second] };
      const parse = schema.safeParse(candidate);
      expect(parse.success).toBe(false);
      const patch = repair(candidate, parse.error?.issues);
      expect(patch.keepImage).toBe(true);
      expect(JSON.parse(patch.user)).toMatchObject({ feedback, referenceTilesInOrder: references.labels, targets: [{
        index: 0, allowedFields: ["cameraSetup.focalLengthMm", "cameraSetup.depthOfField"],
        savedCamera: { camera: first.camera, cameraSetup: first.cameraSetup },
      }] });
      expect(() => patch.merge({ patches: [{ index: 0, changes: { cameraSetup: first.cameraSetup } }] })).toThrow();
      const withSetup = patch.merge({ patches: [{ index: 0, changes: {
        "cameraSetup.focalLengthMm": first.cameraSetup.focalLengthMm, "cameraSetup.depthOfField": first.cameraSetup.depthOfField,
      } }] });
      const angleIssues = schema.safeParse(withSetup).error?.issues;
      const anglePatch = repair(withSetup, angleIssues);
      expect(JSON.parse(anglePatch.user).targets[0].allowedFields).toEqual(["camera", "cameraAngle"]);
      const fixed = anglePatch.merge({ patches: [{ index: 0, changes: { camera: first.camera } }] });
      expect(fixed.shots[1]).toBe(second);
      expect(fixed.shots[0].cameraSetup).toEqual({ ...first.cameraSetup, height: "eye-level", tilt: "level" });
      return { data: schema.parse(fixed), tokens: { in: 100, out: 25 } };
    });
    const proposal = await prepareShotRevision(scene, episode, characters, feedback, references, [
      '["prop","van-cabin"]', '["prop","seats"]',
    ]);
    expect(proposal.shots[0]).toMatchObject({ cameraMovementType: "static", camera: first.camera, durationSec: 4.6 });
    expect(proposal.shots.flatMap(shot => shot.dialogue.map(line => line.lineTh))).toEqual([question, reply]);
    expect(db.saveShot).not.toHaveBeenCalled();
  });
  it("replaces Win's saved dialogue with the quoted feedback and saves the replacement only when applied", async () => {
    const oldLine = "อยู่ใกล้ผมไว้ เราต้องออกมาด้วยกันทุกคน";
    const newLine = "ใจเย็นๆ นะคุณ มันอันตราย อยู่ใกล้ๆ ผมไว้ ผมจะไปช่วยพี่คุณออกมาให้ได้";
    const feedback = `ไม่ต้องมีเฟิร์น ให้วินวิ่งมาขวางหน้าฟ้าแล้วห้ามไว้ และพูดว่า "${newLine}"\nแบ่ง shot ใหม่ให้เหมาะกับบท`;
    const example = { ...scene, sceneCode: "EP05-S09", estDurationSec: 8 };
    const shot = { ...spokenShot(1, 8, "วิน", newLine), characterNames: ["วิน"], narrativePurpose: "วินห้ามก่อนวิ่งเข้าไป",
      cameraMovement: "กล้องนิ่งรับหน้าวิน", dialogue: [{ speakerName: "วิน", lineTh: newLine, source: "generated", tone: "กดเสียงเตือนและพูดต่อทันที" }] };
    db.batchShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [{
      ...shot, dialogue: [{ speakerId: "win", lineTh: oldLine, source: "original" }],
    }] }) }) });
    db.llm.mockImplementation(async ({ schema, user }) => {
      expect(user).toContain(newLine);
      expect(user).toContain("Only the required list is locked");
      expect(schema.safeParse({ shots: [{ ...shot, dialogue: [{ ...shot.dialogue[0], lineTh: oldLine }] }] }).error?.message)
        .toContain("exact requested replacement");
      return { data: schema.parse({ shots: [shot], sceneSummary: "ปรับบทเตือนของวิน" }), tokens: { in: 0, out: 0 } };
    });
    const proposed = await prepareShotRevision(example, episode, characters, feedback);
    expect(proposed.shots[0].dialogue).toMatchObject([{ lineTh: newLine, speakerName: "วิน" }]);
    expect(proposed.shots[0].durationSec).toBe(8);
    expect(db.saveShot).not.toHaveBeenCalled();
    await proposed.save();
    expect(db.saveShot.mock.calls[0][1].$set.dialogue).toMatchObject([{ speakerId: "win", lineTh: newLine, reviewed: false }]);
    expect(db.updateFinalScene.mock.calls[0][1]).toMatchObject({ "dramaBeat.dialogueFromShots": true });
  });

  it("previews a different shot count and requested extra dialogue, then saves both only when applied", async () => {
    const editedQuestion = "นี่เรื่องอะไรกัน เฟิร์นอยู่ไหน!";
    const addedLine = "ตอบมา!";
    const firstShot = spokenShot(1, 4.6, "พ่อ", editedQuestion);
    const secondShot = spokenShot(2, 5.4, "นนท์", reply);
    const extra = { ...firstShot.dialogue[0], lineTh: addedLine, source: "generated" };
    db.batchShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [
      { ...firstShot, dialogue: [{ speakerId: "dad", lineTh: editedQuestion, source: "original" }] },
      { ...secondShot, dialogue: [{ speakerId: "non", lineTh: reply, source: "original" }] },
    ] }) }) });
    const replacement = {
      ...firstShot, durationSec: 10, dialogue: [...firstShot.dialogue, extra, ...secondShot.dialogue],
      narrativePurpose: "เปลี่ยนจากคำถามเป็นข้อกล่าวหาในจังหวะเดียว", cameraMovement: "ค้างข้ามไหล่พ่อแล้วรับสายตานนท์",
      sfx: "เสียงฝีเท้าหยุดข้างประตู",
      direction: { ...firstShot.direction, carryIn: "พ่อยังเดินเข้ามาจากด้านประตูโดยไม่หยุด",
        performance: "พ่อกดเสียงถาม นนท์ชะงักเมื่อได้ยินชื่อเฟิร์นแล้วตอบทันที", backgroundActivity: "เสียงคนในร้านเบา ๆ" },
      portraitFraming: { ...firstShot.portraitFraming, layout: "depth-two-shot", focusCharacterNames: ["พ่อ", "นนท์"] },
    };
    returnPlan({ shots: [replacement], sceneSummary: "รวมจังหวะถามและตอบในช็อตเดียว" });
    const references = { labels: ["ร้านดอกไม้"], jpeg: "/9j/dGVzdA==" };
    const referenceKeys = ['["location","shop"]'];
    const proposal = await prepareShotRevision(scene, episode, characters, `รวมช็อตแล้วเพิ่มให้พ่อพูด “${addedLine}” ก่อนนนท์ตอบ`, references, referenceKeys);
    expect(proposal.shots.map(shot => shot.durationSec)).toEqual([10]);
    const sheet = { narrativePurpose: replacement.narrativePurpose, cameraMovement: replacement.cameraMovement,
      sfx: replacement.sfx, direction: { carryIn: replacement.direction.carryIn, performance: replacement.direction.performance, backgroundActivity: replacement.direction.backgroundActivity } };
    expect(proposal.shots[0]).toMatchObject(sheet);
    const { schema } = db.llm.mock.calls[0][0];
    expect(proposal.shots[0].dialogue.map(({ lineTh, source }) => [lineTh, source]))
      .toEqual([[editedQuestion, "original"], [addedLine, "generated"], [reply, "original"]]);
    expect(schema.safeParse({ shots: [{ ...replacement, dialogue: [firstShot.dialogue[0], { ...extra, source: "original" }, secondShot.dialogue[0]] }] }).error?.message)
      .toContain("Put user-requested dialogue in its own entry");
    expect(schema.safeParse({ shots: [{ ...replacement, dialogue: [extra, secondShot.dialogue[0]] }] }).error?.message)
      .toContain("Keep every required line");
    const tooLong = { ...extra, lineTh: Array(30).fill("ตอบมาเดี๋ยวนี้").join(" ") };
    expect(schema.safeParse({ shots: [{ ...replacement, dialogue: [firstShot.dialogue[0], tooLong, secondShot.dialogue[0]] }] }).success).toBe(false);
    expect(schema.safeParse({ shots: [{ ...replacement, cameraMovement: undefined }] }).error?.issues)
      .toContainEqual(expect.objectContaining({ path: ["shots", 0, "cameraMovement"] }));
    expect(schema.safeParse({ shots: [{ ...replacement, direction: { ...replacement.direction, performance: "" } }] }).error?.issues)
      .toContainEqual(expect.objectContaining({ path: ["shots", 0, "direction", "performance"] }));
    expect(db.llm.mock.calls[0][0]).toMatchObject({ image: { mimeType: "image/jpeg", data: references.jpeg } });
    expect(db.llm.mock.calls[0][0].user).toContain(editedQuestion);
    expect(db.llm.mock.calls[0][0].user).toContain("ร้านดอกไม้");
    expect(db.saveShot).not.toHaveBeenCalled();
    expect(db.updateScene).not.toHaveBeenCalled();

    await proposal.save();
    expect(db.saveShot).toHaveBeenCalledTimes(1);
    expect(db.saveShot.mock.calls[0][1].$set).toMatchObject(sheet);
    expect(db.saveShot.mock.calls[0][1].$set.dialogue[1]).toMatchObject({ lineTh: addedLine, source: "generated", reviewed: false });
    expect(db.deleteShots).toHaveBeenCalledWith({ sceneId: scene._id, order: { $nin: [1] } });
    expect(db.updateFinalScene).toHaveBeenCalledWith(scene._id, expect.objectContaining({
      shotCount: 1, totalDurationSec: 10, shotReferenceKeys: referenceKeys, "dramaBeat.dialogueFromShots": true,
    }));
  });
  it("uses the previous episode's approved final shot for a continuous opening and leaves time jumps independent", async () => {
    const position = { projectId: "project", number: 3 };
    const nextClip = { episodeId: "episode-3", order: 1, sceneCode: "EP03-S01", locationId: "shop",
      timeOfDay: "กลางวัน", characterIds: ["dad"], dramaBeat: { continuesPrevious: false } };
    const priorScene = { _id: "last-of-2", sceneCode: "EP02-S06", locationId: "shop", timeOfDay: "กลางวัน",
      characterIds: ["dad", "non"], shotsApproved: true, dramaBeat: { exit: "พ่อยืนข้างโต๊ะ", closingAngle: "frontal" } };
    db.neighborEpisode.mockImplementation(({ number }) => ({ select: () => ({ lean: async () => number === 2 ? { _id: "episode-2" } : null }) }));
    db.neighborScene.mockImplementation(({ episodeId }) => ({ sort: () => ({ select: () => ({ lean: async () => episodeId === "episode-2" ? priorScene : null }) }) }));
    db.boundaryShot.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => ({
      cameraAngle: "side-profile", direction: { endBlocking: "พ่อกำขอบเคาน์เตอร์ นนท์ยืนขวา" },
    }) }) }) });
    db.episode.mockReturnValue({ lean: async () => position });

    const { previous } = await readSceneHandoffs(nextClip, position);
    expect(previous).toMatchObject({ crossEpisode: true, sceneCode: "EP02-S06", endBlocking: "พ่อกำขอบเคาน์เตอร์ นนท์ยืนขวา", angle: "side-profile" });
    expect(db.neighborEpisode).toHaveBeenCalledWith({ projectId: "project", number: 2 });
    await expect(validateSceneCameraHandoff(nextClip, [{ cameraAngle: "three-quarter" }])).rejects.toThrow("EP02-S06");
    await expect(validateSceneCameraHandoff({ ...nextClip, dramaBeat: { continuesPreviousEpisode: false } },
      [{ cameraAngle: "three-quarter" }])).resolves.toBeUndefined();
    expect((await readSceneHandoffs({ ...nextClip, dramaBeat: { entry: "เวลาผ่านไปสองชั่วโมง" } }, position)).previous).toBeUndefined();
    priorScene.shotsApproved = false;
    expect((await readSceneHandoffs(nextClip, position)).previous).toMatchObject({ endBlocking: "พ่อยืนข้างโต๊ะ", angle: undefined });
  });
  it("keeps saved clips, reports specific validation failures and continues generating the other clips", async () => {
    const firstSaved = { ...scene, _id: "saved", shotCount: 1, totalDurationSec: 10 };
    const failing = { ...scene, _id: "failing", order: 2, sceneCode: "EP01-S02" };
    const last = { ...scene, _id: "last", order: 3, sceneCode: "EP01-S03" };
    const all = [firstSaved, failing, last];
    db.batchScenes.mockReturnValue({ lean: async () => all });
    db.characters.mockReturnValue({ lean: async () => characters });
    const savedShots = [{ sceneId: "saved", order: 1, durationSec: 10, dialogue: [{ lineTh: question }, { lineTh: reply }] }];
    db.batchShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => savedShots }) }) });
    const output = { shots: [spokenShot(1, 4.6, "พ่อ", question), spokenShot(2, 5.4, "นนท์", reply)] };
    db.llm.mockImplementation(async ({ user, schema }) => {
      if (user.includes("## Scene: EP01-S02")) throw new LLMOutputValidationError("failed", [{
        code: "custom", path: ["shots", 0, "cameraSetup", "depthOfField"], message: "Required",
      }], { in: 12, out: 5 });
      return { data: schema.parse(output), tokens: { in: 3, out: 2 } };
    });

    await expect(runShotList("project", "episode", "job-1")).rejects.toThrow(/ช็อตพร้อม 2\/3 คลิป[\s\S]*EP01-S02 · ช็อต 1 ขาดคำกำกับระยะชัด/);
    expect(db.llm).toHaveBeenCalledTimes(2);
    expect(db.saveShot.mock.calls.map(call => call[1].$set.sceneId)).toEqual(["last", "last"]);
    expect(db.updateJob).toHaveBeenLastCalledWith("job-1", expect.objectContaining({ "tokens.in": 15, "tokens.out": 7 }));

    Object.assign(last, { shotCount: 2, totalDurationSec: 10 });
    savedShots.push({ sceneId: "last", order: 1, durationSec: 4.6, dialogue: [{ lineTh: question }] },
      { sceneId: "last", order: 2, durationSec: 5.4, dialogue: [{ lineTh: reply }] });
    returnPlan(output);
    db.saveShot.mockClear();
    await runShotList("project", "episode", "job-2");
    expect(db.llm).toHaveBeenCalledTimes(3);
    expect(db.saveShot.mock.calls.map(call => call[1].$set.sceneId)).toEqual(["failing", "failing"]);
    expect(db.updateJob).toHaveBeenLastCalledWith("job-2", expect.objectContaining({ status: "succeeded", progress: 1 }));
  });

  it("recovers plain-script dialogue from a previously generated silent clip without reopening deliberate edits", async () => {
    const script = { ...episode, paragraphs: episode.paragraphs.map(paragraph =>
      paragraph.idx === 13 ? { ...paragraph, text: `พ่อ: “${question}”` }
        : paragraph.idx === 14 ? { ...paragraph, text: `นนท์: “${reply}”` } : paragraph) };
    const beat = { ...scene.dramaBeat, timingOnly: true, dialogueBudgetSec: 0 };
    const missed = { ...scene, _id: "missed", dramaBeat: beat, shotCount: 1, totalDurationSec: 10 };
    const edited = { ...missed, _id: "edited", order: 2, sceneCode: "EP01-S02", dramaBeat: { ...beat, dialogueFromShots: true } };
    db.episode.mockReturnValue({ lean: async () => script });
    db.batchScenes.mockReturnValue({ lean: async () => [missed, edited] });
    db.characters.mockReturnValue({ lean: async () => characters });
    db.batchShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [missed, edited].map(clip => ({
      sceneId: clip._id, order: 1, durationSec: 10, dialogue: [],
    })) }) }) });
    const shots = [spokenShot(1, 4.6, "พ่อ", question), spokenShot(2, 5.4, "นนท์", reply)].map(shot => ({
      ...shot, narrativePurpose: "เผยความกดดัน", cameraMovement: "กล้องนิ่งจับสีหน้า",
    }));
    db.llm.mockImplementation(async ({ user, schema }) => {
      expect(user).toContain(`[13, original] พ่อ: ${question}`);
      expect(user).toContain(`[14, original] นนท์: ${reply}`);
      return { data: schema.parse({ shots }), tokens: { in: 3, out: 2 } };
    });

    await runShotList("project", "episode", "job");
    expect(db.llm).toHaveBeenCalledTimes(1);
    expect(db.saveShot.mock.calls.map(call => call[1].$set.sceneId)).toEqual(["missed", "missed"]);
    expect(db.updateFinalScene).toHaveBeenCalledWith("missed", expect.objectContaining({
      "dramaBeat.dialogueBudgetSec": expect.any(Number),
    }));
  });

  it("regenerates complete clips as well as missing clips while preserving existing shot dialogue", async () => {
    const saved = { ...scene, _id: "saved", shotCount: 2, totalDurationSec: 10, shotsApproved: true };
    const missing = { ...scene, _id: "missing", order: 2, sceneCode: "EP01-S02" };
    const editedQuestion = "เฟิร์นอยู่ไหน ตอบพ่อมา";
    const existing = [
      { sceneId: "saved", order: 1, durationSec: 4.6, dialogue: [{ speakerId: "dad", lineTh: editedQuestion, source: "original" }] },
      { sceneId: "saved", order: 2, durationSec: 5.4, dialogue: [{ speakerId: "non", lineTh: reply, source: "original" }] },
    ];
    db.characters.mockReturnValue({ lean: async () => characters });
    db.batchScenes.mockReturnValue({ lean: async () => [saved, missing] });
    db.batchShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => existing }) }) });
    db.llm.mockImplementation(async ({ user, schema }) => ({
      data: schema.parse({ shots: [
        spokenShot(1, 4.6, "พ่อ", user.includes("## Scene: EP01-S01") ? editedQuestion : question),
        spokenShot(2, 5.4, "นนท์", reply),
      ] }),
      tokens: { in: 3, out: 2 },
    }));
    await runShotList("project", "episode", "job", { regenerateAll: true });
    expect(db.llm).toHaveBeenCalledTimes(2);
    expect(db.saveShot.mock.calls.map(call => call[1].$set.sceneId)).toEqual(["saved", "saved", "missing", "missing"]);
    expect(db.saveShot.mock.calls[0][1].$set.dialogue[0].lineTh).toBe(editedQuestion);
    expect(db.updateScene).toHaveBeenCalledWith(expect.objectContaining({ _id: "saved" }),
      expect.objectContaining({ shotsApproved: false, "clips.$[].stale": true }));
  });

  it("uses the approved character when original dialogue uses the short role and added dialogue uses the full name", async () => {
    const lineTh = "รอฉันเอากุญแจก่อน ฉันไปส่งเอง";
    const added = "แกไปคนเดียวไม่ไหวหรอก ฉันจะขับรถให้";
    const clip = { ...scene, estDurationSec: 8, characterIds: ["friend"],
      sourceRange: { fromParagraph: 13, toParagraph: 13 }, dramaBeat: { ...scene.dramaBeat, actionOnlyBeats: [],
        addedDialogue: [{ paragraph: 13, position: "after", speakerName: "เพื่อนเฟิร์น", lineTh: added }] } };
    const script = { ...episode, paragraphs: [{ idx: 13, text: `**เพื่อน:** ${lineTh}` }] };
    const raw = spokenShot(1, 8, "เพื่อน", `${lineTh} ${added}`);
    returnPlan({ shots: [{ ...raw, characterNames: ["เพื่อนเฟิร์น"] }] });
    await buildShotsForScene(clip, script, [{ _id: "friend", name: "เพื่อนเฟิร์น" }]);
    expect(db.llm.mock.calls[0][0].user).toContain(`[13, original] เพื่อนเฟิร์น: ${lineTh}`);
    expect(db.saveShot.mock.calls[0][1].$set.dialogue).toEqual([
      expect.objectContaining({ speakerId: "friend", lineTh, source: "original" }),
      expect.objectContaining({ speakerId: "friend", lineTh: added, source: "generated" }),
    ]);
  });
  it("compares against the actual closing shot of the previous clip", async () => {
    db.neighborScene.mockImplementation(({ order }) => ({ sort: () => ({ select: () => ({
      lean: async () => "$lt" in order ? { _id: "previous", sceneCode: "EP01-S01", dramaBeat: { closingAngle: "side-profile" } } : null,
    }) }) }));
    db.boundaryShot.mockReturnValue({ sort: () => ({ select: () => ({
      lean: async () => ({ cameraAngle: "frontal" }),
    }) }) });
    const nextScene = { ...scene, order: 2, sceneCode: "EP01-S02" };
    await expect(validateSceneCameraHandoff(nextScene, [{ cameraAngle: "three-quarter" }])).rejects.toThrow("ใกล้กับมุมปิด");
    const previous = await validateSceneCameraHandoff(nextScene, [{ cameraAngle: "side-profile" }]);
    expect(previous?.angle).toBe("frontal");
    const last = { ...previous!, locationId: "shop", timeOfDay: "กลางวัน" };
    expect(continuesFromNeighbor({ locationId: "shop", timeOfDay: "กลางวัน" }, last)).toBe(true);
    expect(continuesFromNeighbor({ locationId: "office", timeOfDay: "กลางวัน" }, last)).toBe(false);
    expect(continuesFromNeighbor({ locationId: "shop", timeOfDay: "เย็น" }, last)).toBe(false);
    expect(continuesFromNeighbor({ locationId: "shop", dramaBeat: { entry: "ตัดข้ามเวลาไปวันถัดไป" } }, last)).toBe(false);
  });

  it("accepts an unspecified time of day from the clip planner without inventing one", async () => {
    returnPlan({ scenes: [{ ...first, timeOfDay: null }, { ...second, timeOfDay: "  กลางคืน  " }] });
    await runSceneBreakdown("project", "episode", "job");
    expect(db.llm.mock.calls[0][0].user).toContain("Return an empty string when the time of day is unspecified.");
    expect(db.saveScene).toHaveBeenNthCalledWith(1, expect.objectContaining({ timeOfDay: "" }));
    expect(db.saveScene).toHaveBeenNthCalledWith(2, expect.objectContaining({ timeOfDay: "กลางคืน" }));
  });

  it("rejects an avoidable scene break before Non's reply, then saves both turns in the same scene", async () => {
    returnPlan({ scenes: [{ ...first, toParagraph: 13 }, {
      ...second, fromParagraph: 14, cutFromPrevious: { kind: "reaction", paragraph: 14, cue: "นนท์กล่าวหาวิน" },
    }] });
    await expect(runSceneBreakdown("project", "episode", "job")).rejects.toThrow("immediate continuation in paragraph 14 fits");
    expect(db.deleteScenes).not.toHaveBeenCalled();

    returnPlan({ scenes: [first, second] });
    await runSceneBreakdown("project", "episode", "job");
    expect(db.llm.mock.calls.at(-1)?.[0].user).toContain("[10] **สถานที่:**");
    expect(db.llm.mock.calls.at(-1)?.[0].user).not.toMatch(/\[10\] [^\n]*~/);
    expect(db.saveScene).toHaveBeenNthCalledWith(1, expect.objectContaining({
      sourceRange: { fromParagraph: 12, toParagraph: 14 },
      dramaBeat: expect.objectContaining({ dialogueBudgetSec: 8.8 }),
    }));
  });

  it("rejects a plan that leaves Non's line out of every scene", async () => {
    returnPlan({ scenes: [{ ...first, toParagraph: 13 }, second] });
    await expect(runSceneBreakdown("project", "episode", "job")).rejects.toThrow("scripted dialogue in paragraphs 14");
    expect(db.deleteScenes).not.toHaveBeenCalled();
  });

  it("allows a scene break at the next turn when the reply cannot fit the preceding scene", async () => {
    db.episode.mockReturnValue({ lean: async () => ({ ...episode, targetDurationSec: 27 }) });
    returnPlan({ scenes: [
      { ...first, toParagraph: 13, actionOnlyBeats: [{ paragraph: 12, action: "พ่อเปิดประตูและฝ่ากลุ่มแขก", seconds: 9 }] },
      { ...second, fromParagraph: 14, cutFromPrevious: { kind: "reaction", paragraph: 14, cue: "นนท์รับคำถามทันที" } },
    ] });
    await runSceneBreakdown("project", "episode", "job");
    expect(db.saveScene).toHaveBeenCalledTimes(2);
  });

  it("allocates whole seconds from actual speech and non-overlapping action instead of the suggested durations", async () => {
    returnPlan({ scenes: [{ ...first, estDurationSec: 15 }, { ...second, estDurationSec: 15 }] });
    await runSceneBreakdown("project", "episode", "job");
    const saved = db.saveScene.mock.calls.map(([result]) => result);
    expect(saved.map(scene => scene.estDurationSec)).toEqual([11, 10]);
    expect(saved[1].dramaBeat).toEqual({
      timingOnly: true, dialogueBudgetSec: expect.any(Number), clipDurationsSec: [10],
    });
  });

  it("rejects omitted source action and a target shorter than the content", async () => {
    returnPlan({ scenes: [first, { ...second, toParagraph: 16 }] });
    await expect(runSceneBreakdown("project", "episode", "job")).rejects.toThrow("source action in paragraphs 17");
    db.episode.mockReturnValue({ lean: async () => ({ ...episode, targetDurationSec: 4 }) });
    returnPlan({ scenes: [first, second] });
    await expect(runSceneBreakdown("project", "episode", "job")).rejects.toThrow("these beats need at least");
    expect(db.deleteScenes).not.toHaveBeenCalled();
  });

  it("keeps a scripted closing action when the natural runtime meets the episode tolerance", async () => {
    db.episode.mockReturnValue({ lean: async () => ({ ...episode, targetDurationSec: 21 }) });
    returnPlan({ scenes: [first, { ...second, toParagraph: 17, actionOnlyBeats: [
      { paragraph: 17, action: "ค้างใบหน้าพ่อ", seconds: 1.5 },
    ] }] });
    await runSceneBreakdown("project", "episode", "job");
    const saved = db.saveScene.mock.calls.map(([result]) => result);
    expect(saved.map(scene => scene.estDurationSec)).toEqual([11, 5]);
    expect(saved[1].sourceRange.toParagraph).toBe(17);
    expect(saved[1].dramaBeat).not.toHaveProperty("actionOnlyBeats");
  });

  it("keeps a short script within its natural timing and ignores camera, mood and invented material", async () => {
    const short = { ...second, actionOnlyBeats: [{ paragraph: 15, action: "วินวางของลง", seconds: 1.5 }] };
    returnPlan({ scenes: [first, { ...short, mood: "angry",
      addedDialogue: [{ paragraph: 16, position: "after", speakerName: "วิน", lineTh: "ผมอยู่ตรงนั้น" }],
    }] });
    await runSceneBreakdown("project", "episode", "job");
    const saved = db.saveScene.mock.calls.map(([value]) => value);
    expect(saved.reduce((total, item) => total + item.estDurationSec, 0)).toBeLessThan(episode.targetDurationSec);
    expect(saved[1]).not.toHaveProperty("mood");
    expect(saved[1].dramaBeat).not.toHaveProperty("addedDialogue");
    expect(saved[1].dramaBeat).not.toHaveProperty("openingAngle");
    expect(saved[1].dramaBeat).not.toHaveProperty("cutFromPrevious");
    expect(db.llm).toHaveBeenCalledOnce();
  });

  it("designs and saves mood and camera in Stage 4 from timing-only input", async () => {
    const clip = { ...scene, dramaBeat: { timingOnly: true, dialogueBudgetSec: 8.8, clipDurationsSec: [10], openingAngle: "overhead" } };
    const sceneMood = "ความฉุนเฉียวเปลี่ยนเป็นระแวงเมื่อได้ยินข้อกล่าวหา";
    const cameraMovement = "แฮนด์เฮลด์ถอยรับหน้า";
    const narrativePurpose = "ให้เห็นความกดดันก่อนจะได้คำตอบ";
    const shot = { ...spokenShot(1, 4.6, "พ่อ", question), cameraAngle: "three-quarter",
      camera: "มุมสูงเล็กน้อยจากด้านหน้าเฉียงสามส่วนสี่", cameraMovement, narrativePurpose, sfx: "เสียงฝีเท้า" };
    const plan = { sceneMood, shots: [shot,
      { ...spokenShot(2, 5.4, "นนท์", reply), cameraMovement: "กล้องนิ่ง", narrativePurpose: "เผยข้อกล่าวหา" },
    ] };
    db.llm.mockImplementation(async ({ schema, system, user }) => {
      expect(system).toContain("เทียบทั้งคลิปว่าจังหวะไหนได้ประโยชน์จากการเคลื่อนมากที่สุด");
      expect(system).toContain("โดยไม่มีโควตาจำนวนช็อตเคลื่อน");
      expect(user).toContain("Match it to cameraMovement in Thai");
      const contradictory = { ...plan, shots: [{ ...shot, cameraMovementType: "static" }, plan.shots[1]] };
      expect(schema.safeParse(contradictory).error?.issues).toContainEqual(expect.objectContaining({
        path: ["shots", 0, "cameraMovementType"],
      }));
      return { data: schema.parse(plan), tokens: { in: 0, out: 0 } };
    });
    await buildShotsForScene(clip, episode, characters);
    expect(db.saveShot.mock.calls[0][1].$set).toMatchObject({
      cameraAngle: "three-quarter", cameraMovement, cameraMovementType: "handheld", narrativePurpose, sfx: "เสียงฝีเท้า",
    });
    expect(db.saveShot.mock.calls[1][1].$set.cameraMovementType).toBe("static");
    expect(db.updateFinalScene).toHaveBeenCalledWith(clip._id, expect.objectContaining({ mood: sceneMood }));
  });

  it("times a silent source clip without requiring a mood, location, cast or camera", async () => {
    db.episode.mockReturnValue({ lean: async () => ({ ...episode, targetDurationSec: 9,
      paragraphs: [{ idx: 0, text: "### วันต่อมา" }, { idx: 1, text: "ฝนตกลงมาหนักขึ้น" }],
    }) });
    returnPlan({ scenes: [{ order: 1, title: "ฝนตก", summary: "ฝนตกหนักขึ้น", fromParagraph: 0, toParagraph: 1,
      actionOnlyBeats: [{ paragraph: 1, action: "ฝนตกลงมาหนักขึ้น", seconds: 4.3 }],
    }] });
    await runSceneBreakdown("project", "episode", "job");
    expect(db.saveScene).toHaveBeenCalledWith(expect.objectContaining({ estDurationSec: 5, characterIds: [],
      dramaBeat: { timingOnly: true, sourceTimeJump: true, dialogueBudgetSec: 0, clipDurationsSec: [5] },
    }));
  });

  it("cuts on the scripted phone interruption and gives the shorter second exchange only the time it needs", async () => {
    db.episode.mockReturnValue({ lean: async () => ({ ...episode, number: 2, targetDurationSec: 21, paragraphs: [
      { idx: 3, text: "ทุกคนฟังเฟิร์นผ่านลำโพง" },
      { idx: 4, text: "**เฟิร์น:** หนูพยายามเป็นลูกที่ดีมาตลอด เรื่องนี้หนูขอเลือกเองสักครั้งไม่ได้เหรอคะ" },
      { idx: 5, text: "**พ่อ:** เฟิร์น...พ่อไม่ได้อยากให้ลูกเสียใจ" },
      { idx: 6, text: "**เฟิร์น:** ถ้าอย่างนั้น ยกเลิกงานแต่งได้ไหมคะ" },
      { idx: 7, text: "พ่อสูดลมหายใจ มองฟ้าที่รอคำตอบ" },
      { idx: 8, text: "**พ่อ:** ได้...พ่อจะ..." },
      { idx: 9, text: "### นนท์พบที่อยู่เฟิร์น" },
      { idx: 10, text: "โทรศัพท์นนท์ดังขัด เขารับสายและเดินหลบไปใกล้ประตู" },
      { idx: 11, text: "**ลูกน้อง (ในสาย):** นายครับ เจอคุณเฟิร์นแล้ว อยู่บ้านเพื่อนครับ" },
      { idx: 12, text: "**นนท์:** เฝ้าไว้ ฉันกำลังไป" },
    ] }) });
    db.characters.mockReturnValue({ select: () => ({ lean: async () => [...characters,
      { _id: "fern", name: "เฟิร์น" }, { _id: "employee", name: "ลูกน้องของนนท์" },
    ] }) });
    const opening = { ...first, fromParagraph: 3, toParagraph: 8, characterNames: ["พ่อ", "เฟิร์น"],
      actionOnlyBeats: [{ paragraph: 7, action: "พ่อสูดลมหายใจก่อนตอบ", seconds: 0.8 }] };
    const interrupted = { ...second, fromParagraph: 9, toParagraph: 12, characterNames: ["นนท์", "ลูกน้องของนนท์"],
      cutFromPrevious: { kind: "interruption", paragraph: 10, cue: "เสียงโทรศัพท์ดังขัดพ่อทันที" },
      actionOnlyBeats: [{ paragraph: 10, action: "นนท์ยกโทรศัพท์ขึ้นรับ", seconds: 1.6 }] };
    returnPlan({ scenes: [opening, interrupted] });
    await runSceneBreakdown("project", "episode", "job");
    expect(db.saveScene.mock.calls.map(([saved]) => saved.estDurationSec)).toEqual([14, 7]);
    expect(db.saveScene.mock.calls[1][0].sourceRange).toEqual({ fromParagraph: 9, toParagraph: 12 });
  });

  it("allows either a close-up of the receiving phone or a direct cut to the caller's approved location", async () => {
    const phoneLine = "เจอเฟิร์นแล้วครับ";
    const response = "ฉันจะตามไป";
    const phoneEpisode = { ...episode, paragraphs: [
      { idx: 12, text: "นนท์รับสายที่ร้าน พ่อโทรมาจากหน้าบ้าน" },
      { idx: 13, text: `**พ่อ (ในสาย):** ${phoneLine}` },
      { idx: 14, text: `**นนท์:** ${response}` },
    ] };
    const phoneScene = { ...scene, locationId: "shop", dramaBeat: { ...scene.dramaBeat, actionOnlyBeats: [] } };
    db.locations.mockReturnValue({ select: () => ({ lean: async () => [
      { _id: "shop", name: "ร้าน" }, { _id: "house", name: "หน้าบ้าน" },
    ] }) });
    const caller = spokenShot(1, 4, "พ่อ", phoneLine);
    const answer = spokenShot(2, 6, "นนท์", response);
    const receiver = { ...caller, action: "เห็นมือถือแนบหู นนท์ฟังเงียบ ๆ", characterNames: ["นนท์"],
      cameraSetup: { ...caller.cameraSetup, framing: "insert close-up" },
      portraitFraming: { ...caller.portraitFraming, layout: "detail", focusCharacterNames: [] },
      dialogue: [{ ...caller.dialogue[0], audioSource: "phone" }],
    };
    const remote = { ...caller, characterNames: ["พ่อ"], phoneCallerLocation: "หน้าบ้าน" };
    db.llm.mockImplementation(async ({ schema }) => {
      const validate = (shot: object) => schema.safeParse({ shots: [shot, answer] });
      expect(validate(receiver).success).toBe(true);
      expect(validate({ ...receiver, cameraSetup: caller.cameraSetup }).error?.message).toContain("receiving phone");
      expect(validate({ ...remote, phoneCallerLocation: "ร้าน" }).error?.message).toContain("approved phoneCallerLocation");
      return { data: schema.parse({ shots: [remote, answer] }), tokens: { in: 0, out: 0 } };
    });
    await buildShotsForScene(phoneScene, phoneEpisode, characters);
    expect(db.saveShot.mock.calls[0][1].$set).toMatchObject({ locationId: "house", characterIds: ["dad"], dialogue: [{ lineTh: phoneLine }] });
    expect(db.saveShot.mock.calls[0][1].$set.dialogue[0]).not.toHaveProperty("audioSource");
    expect(db.saveShot.mock.calls[1][1].$set.locationId).toBe("shop");
  });

  it("rejects a silent cutaway in the exchange and saves two consecutive speaking shots", async () => {
    const interrupted = { shots: [
      spokenShot(1, 4.1, "พ่อ", question),
      spokenShot(2, 1, "", ""),
      spokenShot(3, 4.9, "นนท์", reply),
    ] };
    returnPlan(interrupted);
    await expect(buildShotsForScene(scene, episode, characters)).rejects.toThrow();
    const request = db.llm.mock.calls[0][0];
    const invalid = request.schema.safeParse(interrupted);
    expect(invalid.error?.message).toContain("silent cutaway in the exchange leading into paragraph 14");
    expect(db.saveShot).not.toHaveBeenCalled();

    const repair = request.repair(interrupted, invalid.error.issues);
    expect(repair).toBeDefined();
    expect(JSON.parse(repair.user).durationSec).toBe(10);
    returnPlan(repair.merge({ shots: [spokenShot(1, 4.6, "พ่อ", question), spokenShot(3, 5.4, "นนท์", reply)] }));
    await buildShotsForScene(scene, episode, characters);
    expect(db.saveShot).toHaveBeenCalledTimes(2);
    expect(db.saveShot.mock.calls[0][1].$set.cameraSetup).toEqual({ focalLengthMm: 65, framing: "medium close-up", depthOfField: "หน้าผู้พูดชัด ฉากหลังนุ่ม" });
    expect(db.saveShot.mock.calls[1][1].$set.cameraSetup).toEqual({ focalLengthMm: 75, framing: "close-up", depthOfField: "หน้าผู้พูดชัด ฉากหลังนุ่ม" });
    expect(db.saveShot.mock.calls[1][1].$set.dialogue).toEqual([
      expect.objectContaining({ speakerId: "non", lineTh: reply }),
    ]);
  });

  it("allows an authored action before an added line anchored after that action's paragraph", async () => {
    const lineTh = "แล้วไง";
    const planned = { ...scene, estDurationSec: 12, sourceRange: { fromParagraph: 13, toParagraph: 15 },
      dramaBeat: { timingOnly: true, adaptedTiming: true, actionOnlyBeats: [
        { paragraph: 15, action: "วินวางของในมือลงและสบตาพ่อ", seconds: 1 },
      ], addedDialogue: [{ paragraph: 15, position: "after", speakerName: "พ่อ", lineTh }] },
    };
    const last = spokenShot(4, 2, "พ่อ", lineTh);
    const draft = { shots: [spokenShot(1, 4.5, "พ่อ", question), spokenShot(2, 4.5, "นนท์", reply),
      { ...spokenShot(3, 1, "", ""), action: "วินวางของในมือลงและสบตาพ่อ" },
      { ...last, dialogue: [{ ...last.dialogue[0], source: "generated" }] },
    ].map(shot => ({ ...shot, narrativePurpose: "เผยปฏิกิริยาหลังถูกกล่าวหา", cameraMovement: "กล้องนิ่ง" })) };
    returnPlan(draft);
    await buildShotsForScene(planned, episode, characters);
    expect(db.llm.mock.calls[0][0].user).toContain("[after paragraph 15]");
    expect(db.saveShot).toHaveBeenCalledTimes(4);
    expect(db.saveShot.mock.calls[2][1].$set.dialogue).toEqual([]);
    expect(db.saveShot.mock.calls[3][1].$set.dialogue[0]).toMatchObject({ lineTh, source: "generated" });
  });

  it("carries planned additions into Shots as generated dialogue requiring review", async () => {
    const lineTh = "คุณอาช่วยฟังผมให้จบก่อนนะครับ";
    const expanded = { ...scene, estDurationSec: 14, dramaBeat: { ...scene.dramaBeat, adaptedTiming: true,
      adaptationNote: "ให้เห็นวินตัดสินใจขอพูดแทรก",
      addedDialogue: [{ paragraph: 14, position: "after", speakerName: "วิน", lineTh }],
    } };
    const third = { ...spokenShot(3, 4, "วิน", lineTh), characterNames: ["วิน"] };
    const firstTwo = [spokenShot(1, 4.6, "พ่อ", question), spokenShot(2, 5.4, "นนท์", reply)];
    returnPlan({ shots: [...firstTwo, third] });
    await expect(buildShotsForScene(expanded, episode, characters)).rejects.toThrow();
    expect(db.llm.mock.calls[0][0].schema.safeParse({ shots: [...firstTwo, third] }).error?.message).toContain('must have source \\"generated\\"');
    returnPlan({ shots: [...firstTwo, { ...third, dialogue: [{ ...third.dialogue[0], source: "generated" }] }] });
    await buildShotsForScene(expanded, episode, characters);
    expect(db.llm.mock.calls.at(-1)?.[0].user).toContain("ให้เห็นวินตัดสินใจขอพูดแทรก");
    expect(db.updateFinalScene).toHaveBeenCalledWith(expanded._id, expect.objectContaining({ totalDurationSec: 14 }));
    expect(db.saveShot.mock.calls[2][1].$set.dialogue).toEqual([
      expect.objectContaining({ speakerId: "win", source: "generated", reviewed: false, lineTh }),
    ]);
  });

  it("rejects dialogue the clip plan did not request", async () => {
    const extra = { ...spokenShot(2, 5.4, "นนท์", reply) };
    extra.dialogue.push({ ...extra.dialogue[0], lineTh: "แล้วเราค่อยคุยกันใหม่", source: "generated" });
    returnPlan({ shots: [spokenShot(1, 4.6, "พ่อ", question), extra] });
    await expect(buildShotsForScene(scene, episode, characters)).rejects.toThrow();
    expect(db.llm.mock.calls[0][0].schema.safeParse({ shots: [spokenShot(1, 4.6, "พ่อ", question), extra] }).error?.message)
      .toContain("Remove unplanned dialogue");
    expect(db.saveShot).not.toHaveBeenCalled();
    expect(db.updateFinalScene).not.toHaveBeenCalled();
  });

  it.each([{ action: 0.5, total: 10 }, { action: 3, total: 12 }, { action: 6, total: 15 }])(
    "fits the dialogue and $action seconds of planned action in $total seconds",
    async ({ action, total }) => {
      const clip = { ...scene, dramaBeat: { ...scene.dramaBeat,
        actionOnlyBeats: [{ paragraph: 12, action: "เปิดประตู", seconds: action }],
      } };
      db.batchScenes.mockReturnValue({ select: () => ({ lean: async () => [
        { ...clip, estDurationSec: total },
        { _id: "following", order: 2, estDurationSec: 7, dramaBeat: {}, clips: [{ startOffsetSec: 10 }] },
      ] }) });
      returnPlan({ shots: [spokenShot(1, 9, "พ่อ", question), spokenShot(2, 9, "นนท์", reply)] });

      const result = await buildShotsForScene(clip, episode, characters);
      const savedSeconds = db.saveShot.mock.calls.reduce((sum, call) => sum + call[1].$set.durationSec, 0);
      expect(savedSeconds).toBeCloseTo(total);
      if (total === 10) {
        expect(result.durationAdjustment).toBeUndefined();
        expect(db.updateFinalScene).toHaveBeenCalledWith(clip._id, { shotCount: 2, totalDurationSec: 10 });
        expect(db.updateOffsets).not.toHaveBeenCalled();
      } else {
        expect(result.durationAdjustment).toEqual({ fromSec: 10, toSec: total });
        expect(db.updateFinalScene).toHaveBeenCalledWith(clip._id, {
          shotCount: 2, totalDurationSec: total, estDurationSec: total, "dramaBeat.clipDurationsSec": [total],
        });
        expect(db.updateOffsets).toHaveBeenCalledWith([
          { updateOne: { filter: { _id: "following" }, update: { $set: { "clips.$[].startOffsetSec": total } }, timestamps: false } },
        ]);
      }
    },
  );

  it("reports a clip that needs more than 15 seconds before making an AI request", async () => {
    const clip = { ...scene, dramaBeat: { ...scene.dramaBeat,
      actionOnlyBeats: [{ paragraph: 12, action: "เปิดประตู", seconds: 7 }],
    } };
    await expect(buildShotsForScene(clip, episode, characters)).rejects.toThrow("เกินเพดาน 15 วินาที");
    expect(db.llm).not.toHaveBeenCalled();
    expect(db.saveShot).not.toHaveBeenCalled();
    expect(db.updateFinalScene).not.toHaveBeenCalled();
  });

  it("extends a clip when the confirmed shot layout needs more time than the original unsplit line", async () => {
    const clip = { ...scene, estDurationSec: 4, dramaBeat: { ...scene.dramaBeat,
      actionOnlyBeats: [{ paragraph: 12, action: "เปิดประตู", seconds: 1 }],
    } };
    const shortEpisode = { ...episode, paragraphs: [
      { idx: 12, text: "ประตูร้านเปิดแรง" },
      { idx: 13, text: "**พ่อ:** รอฉันเอากุญแจก่อน ฉันไปส่งเอง" },
    ] };
    returnPlan({ shots: [
      spokenShot(1, 2, "พ่อ", "รอฉันเอากุญแจก่อน"),
      spokenShot(2, 2, "พ่อ", "ฉันไปส่งเอง"),
    ] });

    const result = await buildShotsForScene(clip, shortEpisode, characters);
    expect(db.llm.mock.calls[0][0].user).toContain("Total duration: 4s");
    expect(result.durationAdjustment).toEqual({ fromSec: 4, toSec: 5 });
    expect(db.updateFinalScene).toHaveBeenCalledWith(clip._id, expect.objectContaining({
      estDurationSec: 5, totalDurationSec: 5, "dramaBeat.clipDurationsSec": [5],
    }));
  });

  it("rejects wide dialogue framing and saves a staggered two-shot for the same exchange", async () => {
    const planned = {
      ...spokenShot(1, 10, "พ่อ", question),
      dialogue: [...spokenShot(1, 4.6, "พ่อ", question).dialogue, ...spokenShot(2, 5.4, "นนท์", reply).dialogue],
      portraitFraming: {
        layout: "depth-two-shot", focusCharacterNames: ["พ่อ", "นนท์"],
        placement: "พ่อเยื้องขอบหน้าเฟรม นนท์อยู่ลึกเข้าไปในช่องประตู เห็นหน้าทั้งสองเมื่อพูด",
      },
    };
    const bad = { shots: [{ ...planned, shotType: "wide" }] };
    returnPlan(bad);
    await expect(buildShotsForScene(scene, episode, characters)).rejects.toThrow();
    expect(db.llm.mock.calls[0][0].schema.safeParse(bad).error?.message).toContain("Use a medium close-up (chest up) or a close-up");
    expect(db.saveShot).not.toHaveBeenCalled();

    const reversed = {
      shots: [{ ...planned, portraitFraming: { ...planned.portraitFraming, focusCharacterNames: ["นนท์", "ตัวละครที่อยู่นอกเฟรม", "พ่อ"] } }],
    };
    returnPlan(reversed);
    await buildShotsForScene(scene, episode, characters);
    expect(db.llm.mock.calls.at(-1)?.[0].user).toContain("Frame: 9:16");
    expect(db.saveShot.mock.calls[0][1].$set.portraitFraming).toEqual(planned.portraitFraming);
  });

  it("checks portrait shot size and requires depth of field without using legacy camera distance", async () => {
    const firstShot = spokenShot(1, 4.6, "พ่อ", question);
    const secondShot = spokenShot(2, 5.4, "นนท์", reply);
    returnPlan({ shots: [firstShot, secondShot] });
    await buildShotsForScene(scene, episode, characters);
    const { schema } = db.llm.mock.calls[0][0];
    const validate = (cameraSetup: unknown) => schema.safeParse({ shots: [{ ...firstShot, cameraSetup }, secondShot] });
    expect(schema.safeParse({ shots: [{ ...firstShot, emotion: "" }, secondShot] }).error?.issues[0].path).toEqual(["shots", 0, "emotion"]);
    expect(validate({ ...firstShot.cameraSetup, framing: "medium shot" }).success).toBe(true);
    expect(validate({ ...firstShot.cameraSetup, framing: "medium-wide shot" }).error?.issues[0].path).toEqual(["shots", 0, "cameraSetup", "framing"]);
    expect(validate({ focalLengthMm: 35, framing: "close-up" }).error?.issues[0].path).toEqual(["shots", 0, "cameraSetup", "depthOfField"]);
    expect(validate(firstShot.cameraSetup).success).toBe(true);
    expect(validate({ ...firstShot.cameraSetup, subjectDistanceM: 9 }).data?.shots[0].cameraSetup).toEqual(firstShot.cameraSetup);
  });

  it("requires a focal length and specific framing before saving a generated shot", async () => {
    returnPlan({ shots: [
      { ...spokenShot(1, 4.6, "พ่อ", question), cameraSetup: { framing: "medium" } },
      spokenShot(2, 5.4, "นนท์", reply),
    ] });
    await expect(buildShotsForScene(scene, episode, characters)).rejects.toThrow();
    expect(db.updateScene).not.toHaveBeenCalled();
    expect(db.saveShot).not.toHaveBeenCalled();
  });
});
