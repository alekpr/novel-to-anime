import Fastify from "fastify";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import type { z } from "zod";
import { LLMOutputValidationError } from "../src/llm/client.js";
import { shotRoutes } from "../src/routes/shots.js";

const mocks = vi.hoisted(() => ({
  findShot: vi.fn(), findScene: vi.fn(), findShots: vi.fn(), findEpisode: vi.fn(),
  findCharacters: vi.fn(), handoffs: vi.fn(), generate: vi.fn(), updateShot: vi.fn(), updateScene: vi.fn(),
}));
vi.mock("../src/models/Shot.js", () => ({
  Shot: { findById: mocks.findShot, find: mocks.findShots, findByIdAndUpdate: mocks.updateShot, findOneAndUpdate: mocks.updateShot },
}));
vi.mock("../src/models/Scene.js", () => ({ Scene: { findById: mocks.findScene, findByIdAndUpdate: mocks.updateScene } }));
vi.mock("../src/models/Episode.js", () => ({ Episode: { findById: mocks.findEpisode } }));
vi.mock("../src/models/Character.js", () => ({ Character: { find: mocks.findCharacters } }));
vi.mock("../src/services/sceneCameraHandoff.js", () => ({ readSceneHandoffs: mocks.handoffs, continuesFromNeighbor: () => true }));
vi.mock("../src/llm/client.js", () => ({
  callStructured: mocks.generate,
  LLMOutputValidationError: class extends Error {
    constructor(message: string, readonly issues: readonly z.ZodIssue[]) { super(message); }
  },
}));
vi.mock("../src/queues/jobRunner.js", () => ({ queues: { llm: { add: (task: () => Promise<unknown>) => task() } } }));

const app = Fastify();
app.register(shotRoutes);
afterAll(() => app.close());

const shot = {
  _id: "shot", sceneId: "clip", order: 1, durationSec: 4, updatedAt: new Date("2026-11-26T00:00:00.000Z"),
  characterIds: ["win"], action: "วินประคองพ่อ", camera: "กล้องระดับสายตา", cameraAngle: "frontal",
  cameraSetup: { focalLengthMm: 75, framing: "close-up", subjectDistanceM: 1 },
  portraitFraming: { layout: "single", focusCharacterNames: ["วิน"], placement: "วินกลางเฟรม" },
  direction: { blocking: "อยู่ข้างพ่อ", endBlocking: "มือวินอยู่บนไหล่พ่อ" },
  dialogue: [{ speakerId: "win", lineTh: "พ่อ ผมอยู่นี่" }],
};
const details = {
  action: "วินประคองพ่อขณะพูด", camera: "กล้องตรงระดับสายตา", emotion: "กังวลแต่พยายามนิ่ง",
  cameraAngle: shot.cameraAngle, portraitFraming: shot.portraitFraming, cameraSetup: { focalLengthMm: 75, framing: "close-up", depthOfField: "หน้าวินชัด ฉากหลังนุ่ม" },
  direction: { ...shot.direction, performance: "พูดเบาลง", cut: "ตัดเมื่อจบวลี", backgroundActivity: "" },
};
const input = { feedback: "เห็นหน้าวินชัดขึ้น", updatedAt: shot.updatedAt.toISOString(), draft: { emotion: "ให้อารมณ์สงบขึ้น" } };
const request = (payload: unknown) => app.inject({ method: "POST", url: "/shots/shot/suggest-details", payload: payload as typeof input });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.findShot.mockReturnValue({ lean: async () => shot });
  mocks.findScene.mockReturnValue({ lean: async () => ({
    _id: "clip", episodeId: "episode", order: 1, dramaBeat: { entry: "อยู่ข้างพ่อ" },
    sourceRange: { fromParagraph: 2, toParagraph: 2 }, estDurationSec: 8,
  }) });
  mocks.findEpisode.mockReturnValue({ select: () => ({ lean: async () => ({
    paragraphs: [{ idx: 1, text: "คนละคลิป" }, { idx: 2, text: "วินเข้ามาประคองพ่อ" }],
  }) }) });
  mocks.findShots.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [{ order: 2, action: "ฟ้ามองวิน" }] }) }) });
  mocks.findCharacters.mockReturnValue({ select: () => ({ lean: async () => [{ _id: "win", name: "วิน" }] }) });
  mocks.handoffs.mockResolvedValue({ previous: { sceneCode: "EP01-S01", angle: "side-profile", endBlocking: "มือวินอยู่บนไหล่พ่อ" } });
});

it("returns editable suggestions drawn from the current draft, script, timing and handoff without saving", async () => {
  const result = { details, note: "จัดกล้องระดับสายตาและให้พูดระหว่างประคองพ่อ" };
  mocks.generate.mockImplementation(async ({ schema }) => ({ data: schema.parse(result) }));
  const response = await request(input);
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual(result);
  const context = JSON.parse(mocks.generate.mock.calls[0][0].user);
  expect(context).toMatchObject({
    feedback: input.feedback,
    story: { script: "วินเข้ามาประคองพ่อ", durationSec: 8 },
    shot: { durationSec: 4, dialogue: [{ speaker: "วิน", text: "พ่อ ผมอยู่นี่" }], draft: input.draft },
    nextShot: { order: 2, action: "ฟ้ามองวิน" },
    previousCut: { angle: "side-profile", endBlocking: "มือวินอยู่บนไหล่พ่อ" },
  });
  expect(context.shot.draft.cameraSetup).toEqual({ focalLengthMm: 75, framing: "close-up" });
  expect(mocks.updateShot).not.toHaveBeenCalled();
  expect(mocks.updateScene).not.toHaveBeenCalled();
});

it("validates boundary angles, portrait speaker coverage, and rejects fields outside the editor", async () => {
  mocks.generate.mockImplementation(async ({ schema }) => {
    const validate = (changes: object) => schema.safeParse({ details: { ...details, ...changes }, note: "รายละเอียดใหม่" });
    expect(validate({ cameraAngle: "three-quarter" }).error?.message).toContain("distinct physical");
    expect(validate({ cameraSetup: { ...details.cameraSetup, framing: "medium shot" } }).success).toBe(true);
    expect(validate({ cameraSetup: { ...details.cameraSetup, framing: "medium-wide shot" } }).error?.message).toContain("face prominent");
    expect(validate({ cameraSetup: { ...details.cameraSetup, depthOfField: undefined } }).error?.message).toContain("what stays sharp");
    expect(validate({ portraitFraming: { ...details.portraitFraming, focusCharacterNames: ["คนอื่น"] } }).error?.message).toContain("visible cast");
    expect(validate({ durationSec: 15 }).success).toBe(false);
    return { data: validate({}).data };
  });
  expect((await request(input)).statusCode).toBe(200);
  expect(mocks.generate).toHaveBeenCalledOnce();
});

it("rejects empty feedback and stale shot versions before contacting the model", async () => {
  expect((await request({ ...input, feedback: "   " })).statusCode).toBe(400);
  expect((await request({ ...input, updatedAt: "2025-01-01T00:00:00.000Z" })).statusCode).toBe(409);
  expect(mocks.generate).not.toHaveBeenCalled();
});

it("changes only the supplied fields when a shot edit removes the door-opening action", async () => {
  const readyShot = { ...shot, direction: { ...shot.direction, cut: "ตัดเมื่อผ่านธรณี" },
    cameraSetup: { ...shot.cameraSetup, depthOfField: "หน้าวินชัด" },
    action: "วินเปิดประตูแล้วเดินเข้าไป", dialogue: [],
  };
  mocks.findShot.mockReturnValue({ lean: async () => readyShot });
  mocks.generate.mockImplementation(async ({ schema, system }) => {
    expect(system).toContain('{"details":{"action"');
    return { data: schema.parse({
      details: { action: "วินเดินผ่านประตูที่เปิดอยู่แล้ว", direction: { blocking: "เดินต่อจากช็อตก่อนผ่านช่องประตู" } },
      note: "ตัดท่าเปิดประตู",
    }) };
  });
  const response = await request({ ...input, feedback: "ประตูเปิดอยู่แล้ว เดินเข้าไปได้เลย" });
  expect(response.statusCode).toBe(200);
  expect(response.json().details).toMatchObject({
    action: "วินเดินผ่านประตูที่เปิดอยู่แล้ว",
    emotion: input.draft.emotion,
    cameraAngle: shot.cameraAngle,
    cameraSetup: { focalLengthMm: 75, depthOfField: "หน้าวินชัด" },
    portraitFraming: shot.portraitFraming,
    direction: { blocking: "เดินต่อจากช็อตก่อนผ่านช่องประตู", endBlocking: shot.direction.endBlocking, cut: readyShot.direction.cut },
  });
  expect(mocks.updateShot).not.toHaveBeenCalled();
});

it("reports malformed model output separately from a shot continuity violation", async () => {
  mocks.generate.mockRejectedValueOnce(new LLMOutputValidationError("invalid", [{ code: "custom", path: ["details"], message: "format" }]));
  const malformed = await request(input);
  expect(malformed.statusCode).toBe(422);
  expect(malformed.json().error).toContain("รูปแบบ");

  mocks.generate.mockRejectedValueOnce(new LLMOutputValidationError("invalid", [{ code: "custom", path: ["details", "cameraAngle"], message: "boundary" }]));
  const invalidAngle = await request(input);
  expect(invalidAngle.statusCode).toBe(422);
  expect(invalidAngle.json().error).toContain("มุมกล้องที่รอยต่อคลิป");
});
