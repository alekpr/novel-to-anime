import Fastify from "fastify";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sceneRoutes } from "../src/routes/scenes.js";

const mocks = vi.hoisted(() => ({
  findScene: vi.fn(),
  updateScene: vi.fn(),
  countCharacters: vi.fn(),
}));

vi.mock("../src/models/Scene.js", () => ({
  Scene: { findById: mocks.findScene, findByIdAndUpdate: mocks.updateScene },
}));
vi.mock("../src/models/Character.js", () => ({
  Character: { countDocuments: mocks.countCharacters },
}));
vi.mock("../src/models/Shot.js", () => ({ Shot: {} }));
vi.mock("../src/services/bgm.service.js", () => ({ generateBgmPrompt: vi.fn(), getBgmPrompt: vi.fn() }));
vi.mock("../src/services/dialogue.service.js", () => ({ generateDialogueScript: vi.fn(), getDialogueScript: vi.fn() }));

const sceneId = "000000000000000000000001";
const projectId = "000000000000000000000002";
const characterIds = ["000000000000000000000003", "000000000000000000000004"];
const app = Fastify();
app.register(sceneRoutes);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.findScene.mockReturnValue({ lean: async () => ({
    _id: sceneId, projectId, dramaBeat: { entry: "start" }, clips: [{ stale: false }],
  }) });
  mocks.countCharacters.mockResolvedValue(characterIds.length);
  mocks.updateScene.mockResolvedValue({ _id: sceneId, projectId, characterIds });
});
afterAll(() => app.close());

describe("editing scene characters", () => {
  it("accepts characterIds on a drama scene and invalidates downstream production", async () => {
    const response = await app.inject({
      method: "PATCH", url: `/scenes/${sceneId}`, payload: { characterIds },
    });

    expect(response.statusCode).toBe(200);
    expect(mocks.countCharacters).toHaveBeenCalledWith({ _id: { $in: characterIds }, projectId });
    expect(mocks.updateScene).toHaveBeenCalledWith(sceneId, {
      $set: {
        characterIds,
        shotsApproved: false,
        "clips.$[].stale": true,
      },
    }, { new: true, runValidators: true });
  });

  it("rejects a character from another project instead of silently saving it", async () => {
    mocks.countCharacters.mockResolvedValue(1);
    const response = await app.inject({
      method: "PATCH", url: `/scenes/${sceneId}`, payload: { characterIds },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toContain("ไม่ได้อยู่ในโปรเจกต์นี้");
    expect(mocks.updateScene).not.toHaveBeenCalled();
  });

  it("allows clearing every character from a scene", async () => {
    const response = await app.inject({
      method: "PATCH", url: `/scenes/${sceneId}`, payload: { characterIds: [] },
    });

    expect(response.statusCode).toBe(200);
    expect(mocks.countCharacters).not.toHaveBeenCalled();
    expect(mocks.updateScene).toHaveBeenCalledWith(sceneId, {
      $set: { characterIds: [], shotsApproved: false, "clips.$[].stale": true },
    }, { new: true, runValidators: true });
  });
});
