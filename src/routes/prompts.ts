import { FastifyInstance } from "fastify";
import { aiSignal, checkAiCancellation } from "../llm/aiWork.js";
import { isObjectIdOrHexString } from "mongoose";
import { z } from "zod";
import { Scene } from "../models/Scene.js";
import { Episode } from "../models/Episode.js";
import { Shot } from "../models/Shot.js";
import { runPromptGeneration } from "../services/prompt.service.js";
import type { DramaScene } from "../services/shortDramaPrompt.service.js";
import { ManualVideoPromptInput, reviseVideoPrompt, saveManualVideoPrompt, VideoPromptRevisionError, VideoPromptRevisionInput } from "../services/videoPromptRevision.service.js";
import { ProjectActivityError } from "../services/projectLifecycle.service.js";
import { DRAMA_REPLAN_MESSAGE, hasInvalidDramaScenes } from "../utils/shortDrama.js";
import { countDramaDialogue, DRAMA_DIALOGUE_REQUIRED, isSilentInsertedScene } from "../utils/dramaDialogue.js";
import { buildEpisodeSubtitles, SubtitleExportError, type SubtitleScene } from "../utils/episodeSubtitles.js";
import { hasMissingClipPrompts, PromptImageLimitError } from "../utils/videoClipInputs.js";
import { SceneCameraHandoffError } from "../services/sceneCameraHandoff.js";

const ClipReviewInput = z.object({ passed: z.boolean(), promptVersion: z.number().int().positive() });

async function episodeHasApprovedDialogue(scenes: readonly { _id: unknown; dramaBeat?: unknown; shotsApproved?: unknown; generatedDialogueRemoved?: unknown }[]) {
  const approvedDramaScenes = scenes.filter(scene => scene.dramaBeat && scene.shotsApproved === true);
  if (approvedDramaScenes.some(scene => scene.generatedDialogueRemoved === true)) return true;
  const approvedDramaSceneIds = approvedDramaScenes.map(scene => scene._id);
  const shots = await Shot.find({ sceneId: { $in: approvedDramaSceneIds }, "dialogue.reviewed": true })
    .select("characterIds dialogue").lean();
  return countDramaDialogue(shots, true) > 0;
}

export async function promptRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string } }>("/episodes/:id/subtitles", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const { id } = req.params;
    const episode = isObjectIdOrHexString(id) ? await Episode.findById(id).select("number").lean() : null;
    if (!episode) return reply.code(404).send({ error: "ไม่พบตอนนี้" });

    const scenes = await Scene.find({ episodeId: id }).sort({ order: 1, _id: 1 })
      .select("sceneCode estDurationSec clips.clipCode clips.durationSec clips.stale clips.videoPrompt").lean<SubtitleScene[]>();
    try {
      return {
        filename: `EP${String(episode.number).padStart(2, "0")}-subtitles.srt`,
        ...buildEpisodeSubtitles(scenes),
      };
    } catch (error) {
      if (error instanceof SubtitleExportError) return reply.code(409).send({ error: error.message });
      throw error;
    }
  });

  app.post<{ Params: { sceneId: string; clipCode: string } }>("/scenes/:sceneId/clips/:clipCode/revise-prompt", async (req, reply) => {
    const body = VideoPromptRevisionInput.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "ใส่คอมเมนต์ 1–2,000 ตัวอักษรและตรวจเวอร์ชันของพรอมป์" });
    try {
      return await reviseVideoPrompt(req.params.sceneId, req.params.clipCode, body.data);
    } catch (error) {
      if (error instanceof VideoPromptRevisionError || error instanceof ProjectActivityError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      throw error;
    }
  });

  app.patch<{ Params: { sceneId: string; clipCode: string } }>("/scenes/:sceneId/clips/:clipCode/prompt", async (req, reply) => {
    const body = ManualVideoPromptInput.safeParse(req.body);
    if (!body.success) {
      const invalidSelection = body.error.issues.some(issue => issue.path[0] === "referenceSelection");
      return reply.code(400).send({ error: invalidSelection ? "กรุณาเลือกภาพอ้างอิง 1–9 รูปจากรายการ"
        : "กรุณาใส่พรอมป์ไม่เกิน 100,000 ตัวอักษรและตรวจเวอร์ชันของพรอมป์" });
    }
    try {
      return await saveManualVideoPrompt(req.params.sceneId, req.params.clipCode, body.data);
    } catch (error) {
      if (error instanceof VideoPromptRevisionError || error instanceof ProjectActivityError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      throw error;
    }
  });

  app.patch<{ Params: { sceneId: string; clipCode: string } }>("/scenes/:sceneId/clips/:clipCode/review", async (req, reply) => {
    const { sceneId, clipCode } = req.params;
    if (!isObjectIdOrHexString(sceneId)) return reply.code(404).send({ error: "ไม่พบซีน" });
    const input = ClipReviewInput.safeParse(req.body);
    if (!input.success) return reply.code(400).send({ error: "ข้อมูลสถานะหรือเวอร์ชันของพรอมป์ไม่ถูกต้อง" });

    const { passed, promptVersion } = input.data;
    const result = await Scene.updateOne({
      _id: sceneId,
      clips: { $elemMatch: {
        clipCode, stale: { $ne: true }, videoPrompt: /\S/,
        promptVersion: promptVersion === 1 ? { $in: [1, null] } : promptVersion,
      } },
    }, passed ? { $set: { "clips.$.reviewedPromptVersion": promptVersion } }
      : { $unset: { "clips.$.reviewedPromptVersion": "" } });
    if (!result.matchedCount) return reply.code(409).send({ error: "คลิปหรือพรอมป์เปลี่ยนแล้ว กรุณาตรวจเวอร์ชันล่าสุด" });
    return { passed };
  });

  // สร้าง prompt ทุก scene ของ episode พร้อมกัน (concurrency 2)
  app.post<{ Body: { missingOnly?: boolean } }>("/episodes/:id/generate-all-prompts", async (req, reply) => {
    const { id } = req.params as { id: string };
    const missingOnly = req.body?.missingOnly === true;
    const ep = await Episode.findById(id).lean();
    if (!ep) return reply.code(404).send({ error: "Episode not found" });

    const scenes = await Scene.find({ episodeId: id })
      .select(`_id sceneCode dramaBeat shotsApproved estDurationSec generatedDialogueRemoved${missingOnly ? " clips.videoPrompt" : ""}`)
      .sort({ order: 1 }).lean<Pick<DramaScene, "_id" | "sceneCode" | "dramaBeat" | "shotsApproved" | "estDurationSec" | "generatedDialogueRemoved" | "clips">[]>();
    if (scenes.length === 0) return reply.code(400).send({ error: "No scenes found" });
    const targets = missingOnly ? scenes.filter(hasMissingClipPrompts) : scenes;
    if (!targets.length) return { total: 0, results: [] };
    if (!missingOnly && hasInvalidDramaScenes(targets)) return reply.code(409).send({ error: DRAMA_REPLAN_MESSAGE });

    if (!missingOnly && targets.some(scene => scene.dramaBeat && !scene.shotsApproved)) {
      return reply.code(409).send({ error: "อนุมัติ All ให้ครบทุกซีนก่อนสร้างพรอมป์ทั้งตอน" });
    }
    if (targets.some(scene => scene.dramaBeat && !isSilentInsertedScene(scene)) && !await episodeHasApprovedDialogue(scenes)) {
      return reply.code(409).send({ error: DRAMA_DIALOGUE_REQUIRED });
    }

    // รัน concurrency 2 เพื่อไม่ให้ rate limit
    const results: { sceneCode: string; clipCount: number; errors: string[] }[] = [];
    const queue = [...targets];
    async function worker() {
      while (queue.length > 0 && !aiSignal()?.aborted) {
        const scene = queue.shift()!;
        const { sceneCode } = scene;
        try {
          if (hasInvalidDramaScenes([scene])) throw new Error(DRAMA_REPLAN_MESSAGE);
          if (scene.dramaBeat && !scene.shotsApproved) throw new Error("อนุมัติช็อตของคลิปนี้ในขั้น 4 ก่อนสร้างพรอมป์");
          const r = await runPromptGeneration(scene._id.toString(), { missingOnly });
          if (missingOnly && !r.clips.length && !r.validationErrors.length) continue;
          results.push({ sceneCode, clipCount: r.clips.length, errors: r.validationErrors });
        } catch (error) {
          results.push({ sceneCode, clipCount: 0, errors: [error instanceof Error ? error.message : String(error)] });
        }
      }
    }
    await Promise.all([worker(), worker()]);
    checkAiCancellation();
    const byCode = new Map(results.map(result => [result.sceneCode, result]));
    return { total: targets.length, results: targets.flatMap(({ sceneCode }) => byCode.get(sceneCode) ?? []) };
  });

  // S4a+S4b: สร้าง video prompt + แบ่ง clips สำหรับ scene เดียว
  app.post("/scenes/:id/generate-prompt", async (req, reply) => {
    const { id } = req.params as { id: string };
    const scene = await Scene.findById(id).lean();
    if (!scene) return reply.code(404).send({ error: "Scene not found" });
    if (hasInvalidDramaScenes([scene])) return reply.code(409).send({ error: DRAMA_REPLAN_MESSAGE });

    if (scene.dramaBeat && !scene.shotsApproved) {
      return reply.code(409).send({ error: "อนุมัติ All ของซีนในหน้า Shots ก่อน" });
    }
    if (scene.dramaBeat && !isSilentInsertedScene(scene)) {
      const scenes = await Scene.find({ episodeId: scene.episodeId, shotsApproved: true }).select("dramaBeat shotsApproved generatedDialogueRemoved").lean();
      if (!await episodeHasApprovedDialogue(scenes)) return reply.code(409).send({ error: DRAMA_DIALOGUE_REQUIRED });
    }
    try {
      const result = await runPromptGeneration(id);
      return {
        clipCount: result.clips.length,
        totalDurationSec: result.clips.reduce((s, c) => s + c.durationSec, 0),
        validationErrors: result.validationErrors,
      };
    } catch (error) {
      if (error instanceof SceneCameraHandoffError) return reply.code(409).send({ error: error.message });
      if (error instanceof PromptImageLimitError) return reply.code(422).send({ error: error.message });
      throw error;
    }
  });

  // ดู clips ของ scene (พร้อม prompt)
  app.get("/scenes/:id/clips", async (req, reply) => {
    const { id } = req.params as { id: string };
    const scene = await Scene.findById(id).select("sceneCode clips videoPromptDraft").lean();
    if (!scene) return reply.code(404).send({ error: "Not found" });
    return scene;
  });

  // ดู prompt ของ clip เดียว
  app.get("/scenes/:id/clips/:clipIndex", async (req, reply) => {
    const { id, clipIndex } = req.params as { id: string; clipIndex: string };
    const scene = await Scene.findById(id).select("clips").lean() as unknown as {
      clips: Array<{ clipCode: string; durationSec: number; videoPrompt: string; promptVersion: number }>;
    } | null;
    if (!scene) return reply.code(404).send({ error: "Not found" });
    const clip = scene.clips[parseInt(clipIndex, 10)];
    if (!clip) return reply.code(404).send({ error: "Clip not found" });
    return clip;
  });
}
