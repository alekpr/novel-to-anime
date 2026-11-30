import Fastify from "fastify";
import mongoose from "mongoose";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { healthRoutes } from "../src/routes/health.js";

const db = vi.hoisted(() => ({ find: vi.fn(), update: vi.fn(), check: vi.fn() }));
vi.mock("../src/config/index.js", () => ({ config: {
  llm: { provider: "openai", model: "gpt-6.1-terra", apiKey: "test-secret", baseUrl: "https://api.openai.com/v1" },
  rh: { apiKey: "", baseUrl: "" },
} }));
vi.mock("../src/models/LlmSettings.js", () => ({ LlmSettings: { findById: db.find, updateOne: db.update } }));
vi.mock("../src/llm/client.js", () => ({ callStructured: db.check, LLMRequestError: class extends Error {} }));
vi.mock("../src/services/runningHub.service.js", () => ({ readRunningHubSettings: async () => ({}) }));

const app = Fastify();
app.register(healthRoutes);
const ready = vi.spyOn(mongoose.connection, "readyState", "get");
afterAll(async () => { ready.mockRestore(); await app.close(); });
beforeEach(() => {
  vi.resetAllMocks();
  ready.mockReturnValue(1);
  db.find.mockReturnValue({ select: () => ({ lean: async () => null }) });
});

const settings = () => app.inject({ method: "GET", url: "/settings" });
const setModel = (model: string) => app.inject({ method: "PUT", url: "/settings/llm", payload: { model } });

it("lists compatible models and uses the configured default when no preference has been saved", async () => {
  const response = await settings();
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({ llmModel: "gpt-6.1-terra", llmModelOptions: expect.arrayContaining(["gpt-6.2-sol"]) });
  expect(response.body).not.toContain("test-secret");
});

it("persists the model for the current provider and tests that exact saved model", async () => {
  const model = "gpt-6.2-sol";
  expect((await setModel(model)).json()).toEqual({ llmModel: model });
  expect(db.update).toHaveBeenCalledWith({ _id: "openai" }, { $set: { model } }, { upsert: true });
  db.find.mockReturnValue({ select: () => ({ lean: async () => ({ model }) }) });
  expect((await settings()).json().llmModel).toBe(model);
  expect((await app.inject({ method: "POST", url: "/settings/llm/test" })).json()).toEqual({ connected: true, model });
  expect(db.check).toHaveBeenCalledWith(expect.objectContaining({ model }));
});

it("rejects a model from another provider and reports disconnected storage", async () => {
  expect((await setModel("gemini-3.8-flash")).statusCode).toBe(400);
  ready.mockReturnValue(0);
  expect((await setModel("gpt-6.2-sol")).statusCode).toBe(503);
  expect(db.update).not.toHaveBeenCalled();
});
