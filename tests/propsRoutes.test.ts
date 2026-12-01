import Fastify from "fastify";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { propRoutes } from "../src/routes/props.js";

const mocks = vi.hoisted(() => ({
  projectExists: vi.fn(),
  countCharacters: vi.fn(),
  createProp: vi.fn(),
}));

vi.mock("../src/models/Project.js", () => ({ Project: { exists: mocks.projectExists } }));
vi.mock("../src/models/Character.js", () => ({ Character: { countDocuments: mocks.countCharacters } }));
vi.mock("../src/models/PropObject.js", () => ({ PropObject: { create: mocks.createProp } }));
vi.mock("../src/services/projectLifecycle.service.js", () => ({
  ProjectActivityError: class extends Error { statusCode = 409 },
  withProjectActivity: (_id: string, work: () => Promise<unknown>) => work(),
}));

const projectId = "000000000000000000000001";
const ownerId = "000000000000000000000002";
const app = Fastify();
app.register(propRoutes);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.projectExists.mockResolvedValue(true);
  mocks.countCharacters.mockResolvedValue(1);
  mocks.createProp.mockImplementation(async value => ({ _id: "000000000000000000000003", ...value }));
});
afterAll(() => app.close());

describe("creating project props", () => {
  it("creates a normalized prop through the project route", async () => {
    const response = await app.inject({
      method: "POST",
      url: `/projects/${projectId}/props`,
      payload: {
        name: " REBUILD ",
        aliases: ["คู่มือ", "คู่มือ"],
        category: "document",
        ownedBy: [ownerId],
        episodes: [2, 1, 2],
      },
    });

    expect(response.statusCode).toBe(201);
    expect(mocks.createProp).toHaveBeenCalledWith({
      projectId,
      name: "REBUILD",
      aliases: ["คู่มือ"],
      category: "document",
      description: "",
      visualPrompt: "",
      significance: "",
      ownedBy: [ownerId],
      episodes: [1, 2],
      status: "draft",
    });
  });

  it("rejects owners that are not characters in the project", async () => {
    mocks.countCharacters.mockResolvedValue(0);
    const response = await app.inject({
      method: "POST", url: `/projects/${projectId}/props`,
      payload: { name: "Dagger", ownedBy: [ownerId] },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toContain("ไม่ได้อยู่ในโปรเจกต์นี้");
    expect(mocks.createProp).not.toHaveBeenCalled();
  });
});
