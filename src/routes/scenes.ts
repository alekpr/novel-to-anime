import { FastifyInstance } from "fastify";
import { isObjectIdOrHexString, type Types } from "mongoose";
import { z } from "zod";
import { Character } from "../models/Character.js";
import { Episode } from "../models/Episode.js";
import { GenerationTask } from "../models/GenerationTask.js";
import { Job } from "../models/Job.js";
import { Location } from "../models/Location.js";
import { Scene } from "../models/Scene.js";
import { Shot } from "../models/Shot.js";
import { generateBgmPrompt, getBgmPrompt } from "../services/bgm.service.js";
import { generateDialogueScript, getDialogueScript } from "../services/dialogue.service.js";
import { ProjectActivityError, withProjectActivity } from "../services/projectLifecycle.service.js";
import { refreshFollowingDramaClipOffsets, ShotGenerationError, withDramaShotWork } from "../services/shot.service.js";
import { dramaSpeechSeconds, isSpokenLine } from "../utils/dramaDialogue.js";
import { isDramaClipDuration } from "../utils/shortDrama.js";
import { sceneOutfit, wardrobeReferenceCharacterId, type SceneWardrobe } from "../utils/sceneWardrobe.js";

const objectId = z.string().refine(isObjectIdOrHexString).transform(id => id.toLowerCase());
type ScenePosition = { _id: Types.ObjectId; order: number; sceneCode: string; dramaBeat?: unknown };
const InsertSceneInput = z.object({
  afterSceneId: objectId.optional(),
  beforeSceneId: objectId.optional(),
  title: z.string().trim().min(1).max(150),
  summary: z.string().trim().min(1).max(2400),
  durationSec: z.number().refine(isDramaClipDuration),
  timeOfDay: z.string().trim().max(80).optional(),
  locationId: objectId.optional(),
  characterIds: z.array(objectId).max(30),
  dialogue: z.array(z.object({ speakerId: objectId, lineTh: z.string().trim().max(500).refine(isSpokenLine) })).max(20),
}).refine(input => !!(input.afterSceneId || input.beforeSceneId));
const WardrobeInput = z.object({
  wardrobe: z.array(z.object({ characterId: objectId, outfitKey: z.string().min(1).max(1000).nullable() })).min(1).max(30),
});

export async function sceneRoutes(app: FastifyInstance) {
  app.get("/episodes/:id/scenes", async (req) => {
    const { id } = req.params as { id: string };
    return Scene.find({ episodeId: id })
      .sort({ order: 1 })
      .populate("locationId", "name")
      .populate("characterIds", "name role");
  });

  app.post("/episodes/:id/scenes/insert", async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = InsertSceneInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "ตรวจตำแหน่ง ชื่อ เหตุการณ์ และความยาวซีน 4–15 วินาทีเต็ม" });
    const input = parsed.data;
    const episode = isObjectIdOrHexString(id) ? await Episode.findById(id).select("projectId").lean() : null;
    if (!episode) return reply.code(404).send({ error: "ไม่พบตอน" });
    const episodeId = String(episode._id);
    try {
      return await withProjectActivity(String(episode.projectId), () => withDramaShotWork(episodeId, async () => {
        if (await Job.exists({ episodeId, stage: "S2", status: { $in: ["queued", "running"] } })) {
          return reply.code(409).send({ error: "กำลังแบ่งคลิปของตอนนี้ กรุณารอให้เสร็จก่อนแทรกซีน" });
        }
        const scenes = await Scene.find({ episodeId }).sort({ order: 1 }).select("order sceneCode dramaBeat").lean<ScenePosition[]>();
        const previousIndex = input.afterSceneId ? scenes.findIndex(scene => String(scene._id) === input.afterSceneId) : -1;
        const previous = scenes[previousIndex];
        const next = scenes[previousIndex + 1];
        const anchor = previous ?? next;
        if ((input.afterSceneId && previousIndex < 0) ||
            (next ? String(next._id) : undefined) !== input.beforeSceneId ||
            !anchor?.dramaBeat || (next && !next.dramaBeat)) {
          return reply.code(409).send({ error: "ตำแหน่งซีนเปลี่ยนแล้ว กรุณาเลือกตำแหน่งใหม่" });
        }
        const order = previous && next ? previous.order + (next.order - previous.order) / 2
          : previous ? previous.order + 1 : anchor.order - 1;
        if (!Number.isFinite(order) || (previous && order <= previous.order) || (next && order >= next.order)) {
          return reply.code(409).send({ error: "ไม่สามารถแทรกซีนเพิ่มที่ตำแหน่งนี้ได้ กรุณาเลือกตำแหน่งอื่น" });
        }
        const projectId = episode.projectId;
        const ids = [...new Set(input.characterIds)];
        const [characters, location] = await Promise.all([
          Character.find({ _id: { $in: ids }, projectId, status: "approved" }).select("name").lean(),
          input.locationId ? Location.exists({ _id: input.locationId, projectId, status: "approved" }) : null,
        ]);
        const names = new Map(characters.map(character => [String(character._id), character.name]));
        if (names.size !== ids.length || (input.locationId && !location) ||
            input.dialogue.some(line => !names.has(line.speakerId))) {
          return reply.code(400).send({ error: "ใช้ตัวละครและสถานที่ที่อนุมัติใน Bible และเลือกผู้พูดจากตัวละครของซีน" });
        }
        const dialogueBudgetSec = Math.ceil(dramaSpeechSeconds(input.dialogue) * 10 - 1e-8) / 10;
        if (dialogueBudgetSec > input.durationSec) {
          return reply.code(422).send({ error: `บทพูดใช้ประมาณ ${dialogueBudgetSec} วินาที กรุณาย่อบทหรือเพิ่มเวลาซีน` });
        }
        // Keep every previous scene code stable because shots, prompts and footage use it.
        const stem = anchor.sceneCode.replace(/-I\d+$/u, "");
        const usedCodes = new Set(scenes.map(scene => scene.sceneCode));
        let suffix = 1;
        while (usedCodes.has(`${stem}-I${String(suffix).padStart(2, "0")}`)) suffix++;
        const sceneCode = `${stem}-I${String(suffix).padStart(2, "0")}`;
        const saved = await Scene.create({
          episodeId, projectId, order, sceneCode, title: input.title, summary: input.summary,
          locationId: input.locationId, timeOfDay: input.timeOfDay, characterIds: ids,
          estDurationSec: input.durationSec,
          dramaBeat: {
            manualInsert: true, timingOnly: true, clipDurationsSec: [input.durationSec], dialogueBudgetSec,
            dialoguePurpose: input.dialogue.length ? "ใช้บทพูดที่ผู้ใช้บันทึกไว้ตามลำดับ" : "",
            addedDialogue: input.dialogue.map(({ speakerId, lineTh }, paragraph) => ({
              paragraph, speakerName: names.get(speakerId), lineTh, position: "after",
            })),
          },
        });
        try {
          await refreshFollowingDramaClipOffsets(episodeId, order);
        } catch (error) {
          await Scene.deleteOne({ _id: saved._id });
          await refreshFollowingDramaClipOffsets(episodeId, order).catch(restoreError => {
            req.log.error({ err: restoreError, episodeId }, "Could not restore clip offsets after scene insert");
          });
          throw error;
        }
        return reply.code(201).send({ id: String(saved._id), sceneCode });
      }));
    } catch (error) {
      if (error instanceof ProjectActivityError || error instanceof ShotGenerationError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      if (error && typeof error === "object" && "code" in error && error.code === 11000) {
        return reply.code(409).send({ error: "รายการซีนเพิ่งเปลี่ยน กรุณาเลือกตำแหน่งอีกครั้ง" });
      }
      throw error;
    }
  });

  app.delete("/episodes/:episodeId/scenes/:sceneId", async (req, reply) => {
    const { episodeId: rawEpisodeId, sceneId: rawSceneId } = req.params as { episodeId: string; sceneId: string };
    const episodeId = objectId.safeParse(rawEpisodeId);
    const sceneId = objectId.safeParse(rawSceneId);
    if (!episodeId.success || !sceneId.success) return reply.code(404).send({ error: "ไม่พบซีนนี้ในตอน" });
    const episode = await Episode.findById(episodeId.data).select("projectId").lean();
    if (!episode) return reply.code(404).send({ error: "ไม่พบตอน" });

    try {
      await withProjectActivity(String(episode.projectId), () => withDramaShotWork(episodeId.data, async () => {
        const scene = await Scene.findById(sceneId.data).lean<{
          _id: Types.ObjectId; episodeId: Types.ObjectId; order: number; dramaBeat?: unknown;
        }>();
        if (!scene) return; // A repeated request after a successful deletion is harmless.
        if (String(scene.episodeId) !== episodeId.data) throw new ShotGenerationError(404, "ไม่พบซีนนี้ในตอน");

        if (await Job.exists({ episodeId: scene.episodeId, stage: { $in: ["S2", "S3", "S4a", "S4b", "S5"] },
          status: { $in: ["queued", "running"] } })) {
          throw new ShotGenerationError(409, "ตอนนี้มีงานเกี่ยวกับคลิปกำลังทำอยู่ กรุณารอให้งานเสร็จก่อนลบซีน");
        }
        if (await GenerationTask.exists({ "target.type": "scene", "target.id": scene._id,
          status: { $in: ["pending", "queued", "running"] } })) {
          throw new ShotGenerationError(409, "ซีนนี้กำลังสร้างวิดีโอ กรุณารอให้งานเสร็จหรือยกเลิกงานก่อนลบซีน");
        }

        try {
          if (scene.dramaBeat) await refreshFollowingDramaClipOffsets(scene.episodeId, scene.order, sceneId.data);
          await Shot.deleteMany({ sceneId: scene._id, episodeId: scene.episodeId });
          await Scene.deleteOne({ _id: scene._id, episodeId: scene.episodeId });
        } catch (error) {
          if (scene.dramaBeat) await refreshFollowingDramaClipOffsets(scene.episodeId, scene.order).catch(restoreError => {
            req.log.error({ err: restoreError, sceneId: sceneId.data }, "Could not restore clip offsets after scene deletion failed");
          });
          throw error;
        }
      }));
      return reply.code(204).send();
    } catch (error) {
      if (error instanceof ProjectActivityError || error instanceof ShotGenerationError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      throw error;
    }
  });

  app.get("/scenes/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const s = await Scene.findById(id)
      .populate("locationId", "name locationBlock")
      .populate("characterIds", "name appearanceBlock");
    if (!s) return reply.code(404).send({ error: "Not found" });
    return s;
  });

  app.patch("/scenes/:id/wardrobe", async (req, reply) => {
    const { id } = req.params as { id: string };
    const input = WardrobeInput.safeParse(req.body);
    if (!input.success) return reply.code(400).send({ error: "ตรวจรายการชุดของตัวละครอีกครั้ง" });
    const cast = input.data.wardrobe.map(choice => choice.characterId);
    if (new Set(cast).size !== cast.length) return reply.code(400).send({ error: "เลือกได้หนึ่งชุดต่อตัวละครในซีน" });
    const scene = isObjectIdOrHexString(id) ? await Scene.findById(id).lean<{
      projectId: Types.ObjectId; episodeId: Types.ObjectId; updatedAt?: Date; characterIds?: Types.ObjectId[];
      dramaBeat?: { wardrobe?: SceneWardrobe[] }; clips?: unknown[]; shotReferenceKeys?: string[];
    }>() : null;
    if (!scene?.dramaBeat) return reply.code(404).send({ error: "ไม่พบซีนที่เลือกชุดได้" });
    try {
      return await withProjectActivity(String(scene.projectId), () => withDramaShotWork(String(scene.episodeId), async () => {
        const chosen = input.data.wardrobe.flatMap(choice => choice.outfitKey ? [{ ...choice, outfitKey: choice.outfitKey }] : []);
        const referencedCast = new Set(scene.shotReferenceKeys?.map(wardrobeReferenceCharacterId));
        const addedCast = chosen.map(choice => choice.characterId).filter(characterId =>
          !referencedCast.has(characterId) && !scene.characterIds?.some(id => String(id) === characterId));
        if (addedCast.length) {
          const visible = await Shot.find({ sceneId: id }).distinct("characterIds");
          if (addedCast.some(characterId => !visible.some(id => String(id) === characterId))) {
            return reply.code(400).send({ error: "เลือกชุดได้เฉพาะตัวละครที่อยู่ในซีนนี้" });
          }
        }
        const characters = await Character.find({ _id: { $in: chosen.map(choice => choice.characterId) }, projectId: scene.projectId, status: "approved" })
          .select("outfits.name outfits.usesBaseReference").lean<{ _id: Types.ObjectId; outfits?: { name?: string; usesBaseReference?: boolean }[] }[]>();
        const selections = chosen.map(({ characterId, outfitKey }) => {
          const character = characters.find(item => String(item._id) === characterId);
          const outfit = character && sceneOutfit(character, { characterId, outfitKey, outfit: "" }).outfit?.name;
          return outfit ? { characterId, outfit, outfitKey } : undefined;
        });
        if (selections.some(choice => !choice)) return reply.code(409).send({ error: "ชุดที่เลือกไม่อยู่ใน Bible แล้ว กรุณาเลือกใหม่" });
        const automatic = input.data.wardrobe.flatMap(choice => choice.outfitKey ? [] : [{ characterId: choice.characterId, outfit: "" }]);
        const wardrobe = [...(scene.dramaBeat?.wardrobe ?? []).filter(choice => !cast.includes(String(choice.characterId))), ...selections, ...automatic];
        const saved = await Scene.updateOne({ _id: id, updatedAt: scene.updatedAt }, {
          $set: { "dramaBeat.wardrobe": wardrobe, ...(scene.clips?.length && { "clips.$[].stale": true }) },
          ...(addedCast.length && { $addToSet: { characterIds: { $each: addedCast } } }),
        });
        if (!saved.matchedCount) return reply.code(409).send({ error: "ซีนเพิ่งเปลี่ยน กรุณาโหลดข้อมูลก่อนบันทึกชุด" });
        return { wardrobe };
      }));
    } catch (error) {
      if (error instanceof ProjectActivityError || error instanceof ShotGenerationError) return reply.code(error.statusCode).send({ error: error.message });
      throw error;
    }
  });

  app.patch("/scenes/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const current = await Scene.findById(id).lean();
    if (!current) return reply.code(404).send({ error: "Not found" });
    const changes = req.body as Record<string, unknown>;
    const update = current.dramaBeat
      ? {
          $set: {
            ...Object.fromEntries(Object.entries(changes).filter(([key]) =>
              ["title", "summary", "timeOfDay", "mood"].includes(key))),
            shotsApproved: false,
            "clips.$[].stale": true,
          },
        }
      : changes;
    const s = await Scene.findByIdAndUpdate(id, update, { new: true });
    if (!s) return reply.code(404).send({ error: "Not found" });
    return s;
  });

  app.post("/scenes/:id/approve", async (req, reply) => {
    const { id } = req.params as { id: string };
    const s = await Scene.findByIdAndUpdate(id, { status: "approved" }, { new: true });
    if (!s) return reply.code(404).send({ error: "Not found" });
    return s;
  });

  // ดู shots ของ scene
  app.get("/scenes/:id/shots", async (req) => {
    const { id } = req.params as { id: string };
    return Shot.find({ sceneId: id })
      .sort({ order: 1 })
      .populate("characterIds", "name")
      .populate("dialogue.speakerId", "name")
      .populate("locationId", "name");
  });

  app.get("/scenes/:id/bgm", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      return { bgmPrompt: await getBgmPrompt(id) };
    } catch (e) {
      return reply.code(404).send({ error: (e as Error).message });
    }
  });

  app.post("/scenes/:id/generate-bgm", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      return { bgmPrompt: await generateBgmPrompt(id) };
    } catch (e) {
      return reply.code(422).send({ error: (e as Error).message });
    }
  });

  app.get("/scenes/:id/dialogue-script", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      return { dialogueScript: await getDialogueScript(id) };
    } catch (e) {
      return reply.code(404).send({ error: (e as Error).message });
    }
  });

  app.post("/scenes/:id/generate-dialogue-script", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      return { dialogueScript: await generateDialogueScript(id) };
    } catch (e) {
      return reply.code(422).send({ error: (e as Error).message });
    }
  });
}
