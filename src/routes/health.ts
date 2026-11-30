import { FastifyInstance } from "fastify";
import mongoose from "mongoose";
import { z } from "zod";
import { config } from "../config/index.js";
import { callStructured, LLMRequestError } from "../llm/client.js";
import { readRunningHubSettings } from "../services/runningHub.service.js";
import { llmModelOptions, readLlmModelPreference, saveLlmModelPreference } from "../services/llmSettings.service.js";

const connectionCheck = z.object({ ok: z.literal(true) });
const llmSettingsInput = z.object({ model: z.string().trim().min(1).max(200) });

export async function healthRoutes(app: FastifyInstance) {
  app.get("/health", async () => {
    const mongoOk = mongoose.connection.readyState === 1;
    const llmKeyOk = config.llm.apiKey.length > 0;
    const rhKeyOk = mongoOk ? !!(await readRunningHubSettings()).apiKey : !!config.rh.apiKey;

    return {
      status: mongoOk ? "ok" : "degraded",
      mongo: mongoOk ? "connected" : "disconnected",
      llmKey: llmKeyOk ? "set" : "missing",
      rhKey: rhKeyOk ? "set" : "missing",
    };
  });

  app.get("/settings", async () => {
    const [preferredModel, rhSettings] = await Promise.all([
      readLlmModelPreference(),
      mongoose.connection.readyState === 1 ? readRunningHubSettings() : config.rh,
    ]);
    const rhKeySet = !!rhSettings.apiKey;
    return {
      llmProvider: config.llm.provider,
      llmModel: preferredModel ?? config.llm.model,
      llmModelOptions: llmModelOptions(),
      llmBaseUrl: config.llm.baseUrl,
      llmKeySet: config.llm.apiKey.length > 0,
      rhBaseUrl: config.rh.baseUrl,
      rhKeySet,
      rhKeyPreview: rhKeySet ? "บันทึกแล้ว" : "",
      dataDir: config.dataDir,
      maxConcurrentImage: config.rh.maxConcurrentImage,
      maxConcurrentVideo: config.rh.maxConcurrentVideo,
    };
  });

  app.put("/settings/llm", async (req, reply) => {
    const input = llmSettingsInput.safeParse(req.body);
    if (!input.success || !llmModelOptions().includes(input.data.model)) {
      return reply.code(400).send({ error: "เลือกโมเดลจากรายการของผู้ให้บริการ AI ที่ใช้อยู่" });
    }
    if (mongoose.connection.readyState !== 1) {
      return reply.code(503).send({ error: "MongoDB ยังไม่เชื่อมต่อ กรุณาลองบันทึกโมเดลอีกครั้ง" });
    }
    await saveLlmModelPreference(input.data.model);
    return { llmModel: input.data.model };
  });

  app.post("/settings/llm/test", async (_req, reply) => {
    try {
      const model = await readLlmModelPreference() ?? config.llm.model;
      await callStructured({
        system: "This is an API connection check. Return JSON only.",
        user: 'Return exactly {"ok":true}.',
        schema: connectionCheck,
        maxTokens: 2048,
        maxRetries: 0,
        model,
      });
      return { connected: true, model };
    } catch (error) {
      if (error instanceof LLMRequestError) {
        const message = error.status === 422 ? "โมเดลไม่ตอบผลทดสอบการเชื่อมต่อ" : error.message;
        return reply.code(error.status === 429 ? 429 : 502).send({ error: message });
      }
      return reply.code(502).send({ error: "ทดสอบ AI ไม่สำเร็จ กรุณาตรวจการตั้งค่า API Key และโมเดล" });
    }
  });
}
