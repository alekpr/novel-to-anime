import { beforeEach, expect, it, vi } from "vitest";
import type { ZodIssue, ZodTypeAny } from "zod";
import { LLMOutputValidationError, type StructuredRepair } from "../src/llm/client.js";
import { planSceneBreakdown, runSceneBreakdown } from "../src/services/scene.service.js";

const mocks = vi.hoisted(() => ({ llm: vi.fn(), episode: vi.fn(), previousEpisode: vi.fn(), previousScene: vi.fn(), save: vi.fn(), job: vi.fn() }));
vi.mock("../src/llm/client.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/llm/client.js")>(), callStructured: mocks.llm,
}));
vi.mock("../src/models/Episode.js", () => ({ Episode: {
  findById: () => ({ lean: mocks.episode }), findByIdAndUpdate: vi.fn(),
  findOne: () => ({ select: () => ({ lean: mocks.previousEpisode }) }),
} }));
vi.mock("../src/models/Project.js", () => ({ Project: {
  findById: () => ({ lean: async () => ({ videoModel: { name: "minimax-h3" } }) }),
} }));
vi.mock("../src/models/Character.js", () => ({ Character: {
  find: () => ({ select: () => ({ lean: async () => [{ _id: "cast1", name: "พิม" }] }) }),
} }));
vi.mock("../src/models/Location.js", () => ({ Location: { find: () => ({ lean: async () => [] }) } }));
vi.mock("../src/models/Job.js", () => ({ Job: { findByIdAndUpdate: mocks.job } }));
vi.mock("../src/models/Scene.js", () => ({ Scene: {
  find: () => ({ select: () => ({ lean: async () => [] }) }), deleteMany: vi.fn(), create: mocks.save,
  findOne: () => ({ sort: () => ({ select: () => ({ lean: mocks.previousScene }) }) }),
} }));

const paragraphs = [
  { idx: 0, text: "พิม: รอเดี๋ยว" },
  { idx: 1, text: "พิม: ตกลง" },
];
const scene = (order: number, fromParagraph: number, toParagraph: number) => ({
  order, fromParagraph, toParagraph, title: "ประตู", summary: "พิมเปิดประตู", characterNames: ["พิม"],
});
const sourcePlan = { scenes: [scene(1, 0, 1)] };
const inserted = {
  ...scene(2, 0, 0), inserted: true, adaptationNote: "เปลี่ยนใจหลังได้ยินเสียงเคาะ",
  actionOnlyBeats: [{ paragraph: 0, action: "พิมชะงักเมื่อได้ยินเสียงเคาะ แล้วไขกลอน", seconds: 6 }],
  addedDialogue: [{ paragraph: 0, position: "after", speakerName: "พิม", lineTh: "ทำไมมาเร็วจัง" }],
};
const adaptedPlan = { scenes: [
  { ...scene(1, 0, 0), actionOnlyBeats: [{ paragraph: 0, action: "พิมวางจานแล้วเอื้อมมือไปล็อกกลอน", seconds: 5 }] },
  inserted,
  { ...scene(3, 1, 1), actionOnlyBeats: [{ paragraph: 1, action: "พิมเปิดประตูแล้วรับกระเป๋ามาวางข้างโต๊ะ", seconds: 8 }] },
] };

function reply(candidate: unknown) {
  mocks.llm.mockImplementationOnce(async ({ schema }: { schema: ZodTypeAny }) => ({
    data: schema.parse(candidate), tokens: { in: 5, out: 10 },
  }));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.episode.mockResolvedValue({ number: 1, paragraphs, targetDurationSec: 24 });
});

it("provides the previous episode ending as context without adding it to source coverage", async () => {
  mocks.episode.mockResolvedValue({ number: 2, paragraphs, targetDurationSec: 14 });
  mocks.previousEpisode.mockResolvedValue({ _id: 'ep1', number: 1, title: 'ก่อนหน้า', paragraphs: [{ text: 'พิมยังอยู่ในร้านเดิม' }] });
  mocks.previousScene.mockResolvedValue({ summary: 'พิมรอในร้าน' });
  mocks.llm.mockImplementationOnce(async ({ user, schema }: { user: string; schema: ZodTypeAny }) => {
    expect(user).toContain('พิมยังอยู่ในร้านเดิม');
    expect(user).toContain('not part of this episode');
    return { data: schema.parse(sourcePlan), tokens: { in: 0, out: 0 } };
  });
  await planSceneBreakdown('project', 'episode');
});

it("saves a closer plan with source coverage, separate inserted action and dialogue for shot generation", async () => {
  reply(sourcePlan);
  reply({ scenes: [adaptedPlan.scenes[0], {
    ...inserted, addedDialogue: [{ ...inserted.addedDialogue[0], audioSource: "เสียงในสาย" }],
  }, adaptedPlan.scenes[2]] });
  await runSceneBreakdown("project", "episode", "job");

  expect(mocks.llm).toHaveBeenCalledTimes(2);
  const clips = mocks.save.mock.calls.map(([clip]) => clip);
  expect(clips.map(clip => clip.estDurationSec).reduce((sum, seconds) => sum + seconds, 0)).toBe(24);
  expect(clips.map(clip => clip.sourceRange)).toEqual([
    { fromParagraph: 0, toParagraph: 0 }, undefined, { fromParagraph: 1, toParagraph: 1 },
  ]);
  expect(clips[1].dramaBeat).toMatchObject({
    manualInsert: true, adaptedTiming: true, adaptationNote: inserted.adaptationNote,
    addedDialogue: [{ ...inserted.addedDialogue[0], audioSource: "phone" }], actionOnlyBeats: inserted.actionOnlyBeats,
  });
  expect(mocks.job).toHaveBeenLastCalledWith("job", expect.objectContaining({ status: "succeeded", "tokens.in": 10 }));
});

it("rejects repeated source dialogue without replacing the saved plan", async () => {
  reply(sourcePlan);
  mocks.llm.mockImplementationOnce(async ({ schema }: { schema: ZodTypeAny }) => {
    const candidate = { scenes: [adaptedPlan.scenes[0], {
      ...inserted, addedDialogue: [{ ...inserted.addedDialogue[0], lineTh: "รอเดี๋ยว!" }],
    }, adaptedPlan.scenes[2]] };
    const result = schema.safeParse(candidate);
    if (result.success) throw new Error("Duplicated dialogue passed validation");
    expect(result.error.issues).toEqual(expect.arrayContaining([expect.objectContaining({ path: ["scenes", 1, "addedDialogue", 0] })]));
    throw new LLMOutputValidationError("Invalid response", result.error.issues, { in: 6, out: 11 });
  });

  await expect(runSceneBreakdown("project", "episode", "job")).rejects.toThrow("ต้องได้อย่างน้อย 14 วินาที");
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.job).toHaveBeenLastCalledWith("job", { "tokens.in": 11, "tokens.out": 21 });
});

it("accepts a source plan exactly ten seconds short without expanding it", async () => {
  mocks.episode.mockResolvedValue({ number: 1, paragraphs, targetDurationSec: 14 });
  reply(sourcePlan);
  const result = await planSceneBreakdown("project", "episode");
  expect(result.adapted).toBe(false);
  expect(result.data.scenes[0].estDurationSec).toBe(4);
  expect(mocks.llm).toHaveBeenCalledTimes(1);
});

it("tries to close an eleven-second gap again and does not save an out-of-range plan", async () => {
  mocks.episode.mockResolvedValue({ number: 1, paragraphs, targetDurationSec: 36 });
  reply(sourcePlan);
  reply(adaptedPlan);
  reply(adaptedPlan);
  await expect(runSceneBreakdown("project", "episode", "job")).rejects.toThrow(/25 วินาที.*ต้องได้อย่างน้อย 26 วินาที/u);
  expect(mocks.llm).toHaveBeenCalledTimes(3);
  expect(mocks.save).not.toHaveBeenCalled();
});

it.each([{ target: 5, accepted: true }, { target: 4, accepted: false }])(
  "applies the ten-second overage limit with a target of $target seconds", async ({ target, accepted }) => {
    mocks.episode.mockResolvedValue({ number: 1, paragraphs, targetDurationSec: target });
    reply({ scenes: [{ ...sourcePlan.scenes[0], actionOnlyBeats: [{ paragraph: 0, action: "พิมหากุญแจที่หล่น", seconds: 13 }] }] });
    const result = planSceneBreakdown("project", "episode");
    if (accepted) await expect(result).resolves.toMatchObject({ data: { scenes: [{ estDurationSec: 15 }] } });
    else await expect(result).rejects.toThrow("these beats need at least 15s");
  },
);

it("repairs an oversized clip using calculated times and keeps the other clips", async () => {
  reply(sourcePlan);
  mocks.llm.mockImplementationOnce(async ({ schema, repair }: {
    schema: ZodTypeAny; repair: (candidate: unknown, issues: readonly ZodIssue[]) => StructuredRepair | undefined;
  }) => {
    const candidate = { scenes: [adaptedPlan.scenes[0], {
      ...inserted, actionOnlyBeats: [{ ...inserted.actionOnlyBeats[0], seconds: 15 }],
    }, adaptedPlan.scenes[2]] };
    const result = schema.safeParse(candidate);
    if (result.success) throw new Error("Oversized clip passed validation");
    const edit = repair(candidate, result.error.issues);
    if (!edit) throw new Error("Missing repair request");
    expect(edit.user).toContain("Fix these specific clips: 2");
    expect(edit.user).toContain('"actionSec":15');
    expect(() => edit.merge({ scenes: [{ ...inserted, fromParagraph: 1 }] })).toThrow("original paragraph anchors");
    return { data: schema.parse(edit.merge({ scenes: [inserted] })), tokens: { in: 5, out: 10 } };
  });

  const result = await planSceneBreakdown("project", "episode");
  expect(result.data.scenes.map(clip => clip.actionOnlyBeats?.[0].seconds)).toEqual([5, 6, 8]);
  expect(result.data.scenes.reduce((sum, clip) => sum + clip.estDurationSec, 0)).toBe(24);
});
