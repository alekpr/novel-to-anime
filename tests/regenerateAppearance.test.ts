import Fastify from "fastify";
import { Types } from "mongoose";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { callStructured, LLMOutputValidationError } from "../src/llm/client.js";
import { Character } from "../src/models/Character.js";
import { Episode } from "../src/models/Episode.js";
import { Project } from "../src/models/Project.js";
import { characterRoutes } from "../src/routes/characters.js";

vi.mock("../src/llm/client.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/llm/client.js")>(),
  callStructured: vi.fn(),
}));
vi.mock("../src/services/projectLifecycle.service.js", () => ({
  ProjectActivityError: class extends Error {},
  withProjectActivity: (_id: string, run: () => Promise<unknown>) => run(),
}));

const projectId = new Types.ObjectId();
const updatedAt = new Date("2026-11-01T00:00:00Z");
const character = {
  _id: new Types.ObjectId(), projectId, updatedAt, name: "มะลิ", role: "main", episodes: [1, 2],
  firstAppearanceEp: 1, status: "approved", appearanceBlock: "Short black bob",
  outfits: [
    { name: "ชุดทำงาน", description: "เสื้อเชิ้ตสีขาว", outfitPrompt: "Short black bob, wearing a white button-up shirt." },
    { name: "ชุดวันหยุด", description: "เสื้อยืดแดง", outfitPrompt: "Red T-shirt and jeans" },
  ],
};
const app = Fastify();
app.register(characterRoutes);
afterAll(() => app.close());
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(callStructured).mockReset();
});

beforeEach(() => {
  vi.spyOn(Character, "findById").mockReturnValue({ lean: async () => character } as never);
  vi.spyOn(Character, "find").mockReturnValue({
    select: () => ({ limit: () => ({ lean: async () => [] }) }),
  } as never);
  vi.spyOn(Project, "findById").mockReturnValue({
    select: () => ({ lean: async () => ({
      title: "ร้านกาแฟของมะลิ", genre: "ดราม่าร่วมสมัย", language: "th",
      styleGuide: { artStyle: "Ultra-realistic Live-action Cinematic" },
      storySource: { text: "มะลิเปิดร้านกาแฟในกรุงเทพฯ ปัจจุบัน" },
    }) }),
  } as never);
  vi.spyOn(Episode, "findOne").mockReturnValue({
    sort: () => ({ select: () => ({ lean: async () => ({
      number: 2, title: "เปิดร้าน", paragraphs: [{ text: "มะลิทำงานที่ร้านกาแฟในกรุงเทพฯ" }],
    }) }) }),
  } as never);
  vi.spyOn(Character, "findOneAndUpdate").mockResolvedValue(character as never);
});

function regen(episodeNumber = 2) {
  return app.inject({
    method: "POST", url: `/characters/${character._id}/regenerate-appearance`, payload: { episodeNumber },
  });
}

it("uses story context and saves the new design to the same outfit slot", async () => {
  vi.mocked(callStructured).mockImplementation(async ({ user, system, schema }) => {
    expect(JSON.parse(user)).toMatchObject({
      project: { title: "ร้านกาแฟของมะลิ", genre: "ดราม่าร่วมสมัย", storyExcerpt: "มะลิเปิดร้านกาแฟในกรุงเทพฯ ปัจจุบัน" },
      episode: { number: 2, storyExcerpts: ["มะลิทำงานที่ร้านกาแฟในกรุงเทพฯ"] },
      character: { existingOutfits: expect.arrayContaining([character.outfits[0].outfitPrompt, character.outfits[1].outfitPrompt]) },
    });
    expect(system).toContain("only when supported by the story");
    expect(system).not.toMatch(/cultivation sect|anime character designer/i);
    return {
      data: schema.parse({
        appearanceBlock: character.appearanceBlock,
        wardrobe: "Sage linen overshirt, indigo apron and black straight-leg trousers",
        wardrobeDescription: "เสื้อคลุมลินินสีเขียวหม่น ผ้ากันเปื้อนสีคราม และกางเกงดำทรงตรง",
      }),
      tokens: { in: 0, out: 0 },
    };
  });
  const response = await regen();

  expect(response.statusCode).toBe(200);
  expect(Episode.findOne).toHaveBeenCalledWith({ projectId, number: 2 });
  const [filter, update] = vi.mocked(Character.findOneAndUpdate).mock.calls[0];
  expect(filter).toMatchObject({ updatedAt, status: { $ne: "merged" } });
  expect(update).toMatchObject({
    $set: {
      "appearance.defaultOutfit": "Sage linen overshirt, indigo apron and black straight-leg trousers",
      "outfits.0.description": "เสื้อคลุมลินินสีเขียวหม่น ผ้ากันเปื้อนสีคราม และกางเกงดำทรงตรง",
      "outfits.0.outfitPrompt": expect.stringContaining("Sage linen overshirt"),
      "outfits.0.outfitSheetPrompt": expect.stringContaining("Wardrobe: Sage linen overshirt"),
      characterSheetPrompt: expect.stringContaining("Wardrobe: Sage linen overshirt"),
    },
    $inc: { version: 1 },
  });
  expect(update?.$set).not.toHaveProperty("outfits.0.name");
});

it.each(["WHITE button-up shirt!", "Red T-shirt and jeans"])("rejects the existing wardrobe %s before writing", async wardrobe => {
  vi.mocked(callStructured).mockImplementation(async ({ schema }) => {
    expect(schema.safeParse({
      appearanceBlock: character.appearanceBlock, wardrobe, wardrobeDescription: "คำอธิบาย",
    }).success).toBe(false);
    throw new LLMOutputValidationError("duplicate wardrobe");
  });

  expect((await regen(7)).statusCode).toBe(422);
  expect(Episode.findOne).toHaveBeenCalledWith({ projectId, number: 1 });
  expect(Character.findOneAndUpdate).not.toHaveBeenCalled();
});
