import Fastify from "fastify";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { Episode } from "../src/models/Episode.js";
import { Project } from "../src/models/Project.js";
import { projectRoutes } from "../src/routes/projects.js";

vi.mock("../src/services/projectStory.service.js", () => ({
  prepareProjectEpisodes: async () => ({
    genre: "drama",
    drafts: [{ number: 1, title: "First episode", paragraphs: [{ idx: 0, text: "A story." }] }],
  }),
  ProjectStoryError: class extends Error {},
}));

const app = Fastify();
app.register(projectRoutes);
afterAll(() => app.close());
afterEach(() => vi.restoreAllMocks());

function createProject(payload: object) {
  return app.inject({ method: "POST", url: "/projects", payload: { title: "Test project", ...payload } });
}

it("saves the cinematic style for new projects with the existing defaults for the other settings", async () => {
  const insert = vi.spyOn(Project.collection, "insertOne")
    .mockImplementation(async project => ({ acknowledged: true, insertedId: project._id }));
  const response = await createProject({});

  expect(response.statusCode).toBe(201);
  expect(insert.mock.calls[0]?.[0].styleGuide).toEqual({
    artStyle: "Ultra-realistic Live-action Cinematic",
    aspectRatio: "16:9",
    promptPrefix: "DY",
    negativePrompt: "",
    targetVideoModel: "minimax-h3",
  });
});

it.each(["manual", "story", "outline"])("saves the chosen settings when creating a %s project", async mode => {
  const insert = vi.spyOn(Project.collection, "insertOne")
    .mockImplementation(async project => ({ acknowledged: true, insertedId: project._id }));
  vi.spyOn(Episode.collection, "insertMany")
    .mockResolvedValue({ acknowledged: true, insertedCount: 1, insertedIds: {} });
  const styleGuide = { artStyle: "Noir", aspectRatio: "2:1", promptPrefix: "", negativePrompt: "Text overlays" };
  const response = await createProject({
    styleGuide,
    ...(mode === "manual" ? {} : { storySource: { mode, text: "A story.", episodeCount: 1 } }),
  });

  expect(response.statusCode).toBe(201);
  expect(insert.mock.calls[0]?.[0].styleGuide).toMatchObject(styleGuide);
  expect(response.json().styleGuide).toMatchObject(styleGuide);
});
