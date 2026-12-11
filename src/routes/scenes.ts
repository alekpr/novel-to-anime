import { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { isObjectIdOrHexString, type Types } from "mongoose";
import { z } from "zod";
import { callStructured } from "../llm/client.js";
import { checkAiCancellation, enqueueAiWork } from "../llm/aiWork.js";
import { queues } from "../queues/jobRunner.js";
import { outfitImageKeys } from "../utils/imageReferenceKeys.js";
import { MAX_REFERENCE_IMAGES } from "../utils/videoClipInputs.js";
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
import { dramaSpeechSeconds, isSpokenLine, readScriptDialogue, OFFSCREEN_AUDIO_SOURCES } from "../utils/dramaDialogue.js";
import { readNeighbor } from "../services/sceneCameraHandoff.js";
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
  const scriptProposals = new Map<string, { sceneId: string; expiresAt: number; updatedAt: Date; data: {
    action: string; dialogue: { speakerName: string; speakerId: string; lineTh: string; audioSource?: 'phone' | 'offscreen' }[];
    continuity: string; actionSeconds: number; comment: string; speechSeconds: number; minimumSeconds: number;
  } }>();
  app.get("/episodes/:id/scenes", async (req) => {
    const { id } = req.params as { id: string };
    return Scene.find({ episodeId: id })
      .sort({ order: 1 })
      .populate("locationId", "name")
      .populate("characterIds", "name role");
  });

  app.post("/scenes/:id/suggest-script", async (req, reply) => {
    const { id } = req.params as { id: string };
    const input = z.object({ comment: z.string().trim().min(1).max(2400) }).strict().safeParse(req.body);
    if (!input.success || !isObjectIdOrHexString(id)) return reply.code(400).send({ error: "กรุณาระบุแนวทางแก้บท" });
    const scene = await Scene.findById(id).lean<{
      _id: Types.ObjectId; projectId: Types.ObjectId; episodeId: Types.ObjectId; order: number; sceneCode: string; updatedAt: Date;
      summary?: string; estDurationSec?: number; characterIds: Types.ObjectId[]; locationId?: Types.ObjectId; timeOfDay?: string;
      sourceRange?: { fromParagraph?: number; toParagraph?: number }; dramaBeat?: unknown;
      scriptOverride?: { action: string; dialogue: { speakerName: string; lineTh: string; audioSource?: 'phone' | 'offscreen' }[] };
    }>();
    if (!scene?.dramaBeat) return reply.code(404).send({ error: "ไม่พบคลิปที่แก้บทได้" });
    try {
      return await withProjectActivity(String(scene.projectId), async () => {
        const [episode, characters, shots] = await Promise.all([
          Episode.findById(scene.episodeId).lean<{ projectId: Types.ObjectId; number: number; paragraphs: { idx: number; text: string }[] }>(),
          Character.find({ projectId: scene.projectId, _id: { $in: scene.characterIds }, status: "approved" })
            .select("name aliases personality performanceStyle voice.pace voice.defaultEmotion").lean<{ _id: Types.ObjectId; name: string; aliases?: string[]; personality?: string; performanceStyle?: string }[]>(),
          Shot.find({ sceneId: scene._id }).sort({ order: 1 }).select("order action dialogue").lean<{ action?: string; dialogue?: { speakerId?: Types.ObjectId; lineTh?: string; audioSource?: 'phone' | 'offscreen' }[] }[]>(),
        ]);
        if (!episode || !characters.length) return reply.code(409).send({ error: "ไม่พบตอนหรือตัวละครที่อนุมัติในคลิป" });
        const [previous, next] = await Promise.all([readNeighbor(scene, true, episode), readNeighbor(scene, false, episode)]);
        const paragraphs = episode.paragraphs.filter(p => p.idx >= (scene.sourceRange?.fromParagraph ?? 0) && p.idx <= (scene.sourceRange?.toParagraph ?? -1));
        const parsed = readScriptDialogue(paragraphs, characters);
        const names = new Map(characters.map(character => [String(character._id), character.name]));
        const savedLines = shots.flatMap(shot => (shot.dialogue ?? []).flatMap(line => line.lineTh && line.speakerId && names.has(String(line.speakerId))
          ? [{ speakerName: names.get(String(line.speakerId))!, lineTh: line.lineTh, audioSource: line.audioSource }] : []));
        const original = scene.scriptOverride ?? { action: scene.summary ?? paragraphs.map(p => p.text).join("\n"),
          dialogue: savedLines.length ? savedLines : parsed.turns.map(line => ({ speakerName: line.speaker, lineTh: line.lineTh })) };
        const schema = z.object({ action: z.string().trim().min(1).max(2400),
          dialogue: z.array(z.object({ speakerName: z.string(), lineTh: z.string().trim().min(1).max(500),
            audioSource: z.enum(OFFSCREEN_AUDIO_SOURCES).nullish() })).max(30),
          actionSeconds: z.number().min(0).max(60), continuity: z.string().trim().min(1).max(1200),
        }).superRefine(({ dialogue }, ctx) => dialogue.forEach((line, index) => {
          if (!characters.some(character => character.name === line.speakerName)) ctx.addIssue({ code: "custom", path: ["dialogue", index, "speakerName"], message: "Use an approved character's exact name." });
        }));
        const { data } = await enqueueAiWork(queues.llm, () => callStructured({
          system: "เสนอแก้บทซีนภาษาไทยตามคอมเมนต์ผู้ใช้ โดยรักษาบุคลิก เหตุการณ์และตำแหน่งที่ต่อจากซีนก่อนและส่งต่อซีนถัดไป แจ้งความขัดแย้งหรือความไม่แน่ใจใน continuity ไม่อ้างว่าตรวจผ่านเมื่อหลักฐานไม่พอ ใช้เฉพาะชื่อตัวละครที่กำหนด บทพูดเป็นคำพูดจริง action เป็นเหตุการณ์ใหม่สั้น ๆ actionSeconds คือเวลาการกระทำที่ต้องเกิดนอกบทพูด ไม่รวมสิ่งที่ทำพร้อมพูด พยายามให้เหมาะกับเวลาคลิปโดยไม่เร่งผิดธรรมชาติ ส่ง JSON {action,dialogue:[{speakerName,lineTh,audioSource:null}],actionSeconds,continuity}",
          user: JSON.stringify({ comment: input.data.comment, original, originalSource: paragraphs, characters, durationSec: scene.estDurationSec,
            previous: previous && { sceneCode: previous.sceneCode, summary: previous.summary, endBlocking: previous.endBlocking, locationId: previous.locationId },
            next: next && { sceneCode: next.sceneCode, summary: next.summary, frame: next.frame, locationId: next.locationId } }),
          schema, temperature: 0.3,
        }));
        const dialogue = data.dialogue.map(line => ({ speakerName: line.speakerName, speakerId: String(characters.find(c => c.name === line.speakerName)!._id),
          lineTh: line.lineTh, ...(line.audioSource && { audioSource: line.audioSource }) }));
        const speechSeconds = Math.ceil(dramaSpeechSeconds(dialogue) * 10) / 10;
        const minimumSeconds = Math.ceil(speechSeconds + data.actionSeconds);
        checkAiCancellation();
        for (const [key, proposal] of scriptProposals) if (proposal.expiresAt <= Date.now() || proposal.sceneId === id) scriptProposals.delete(key);
        if (scriptProposals.size >= 25) scriptProposals.delete(scriptProposals.keys().next().value!);
        const proposalId = randomUUID();
        const proposal = { action: data.action, dialogue, continuity: data.continuity, actionSeconds: data.actionSeconds,
          comment: input.data.comment, speechSeconds, minimumSeconds };
        scriptProposals.set(proposalId, { sceneId: id, expiresAt: Date.now() + 30 * 60_000, updatedAt: scene.updatedAt, data: proposal });
        return { proposalId, original, proposal, durationSec: scene.estDurationSec, fits: minimumSeconds <= (scene.estDurationSec ?? 0) };
      });
    } catch (error) {
      if (error instanceof ProjectActivityError) return reply.code(error.statusCode).send({ error: error.message });
      req.log.error({ err: error, sceneId: id }, "Script suggestion failed");
      return reply.code(502).send({ error: "AI เสนอแก้บทไม่สำเร็จ กรุณาลองอีกครั้ง" });
    }
  });

  app.post("/scenes/:id/apply-script", async (req, reply) => {
    const { id } = req.params as { id: string };
    const input = z.object({ proposalId: z.string().uuid() }).strict().safeParse(req.body);
    const proposal = input.success && scriptProposals.get(input.data.proposalId);
    if (!proposal || proposal.sceneId !== id || proposal.expiresAt <= Date.now()) return reply.code(409).send({ error: "ข้อเสนอหมดอายุ กรุณาให้ AI เสนออีกครั้ง" });
    const scene = await Scene.findById(id).lean<{ projectId: Types.ObjectId; episodeId: Types.ObjectId; estDurationSec?: number }>();
    if (!scene) return reply.code(404).send({ error: "ไม่พบคลิป" });
    if (proposal.data.minimumSeconds > (scene.estDurationSec ?? 0)) return reply.code(422).send({ error: "บทใหม่ใช้เวลาเกินคลิป กรุณาปรับคอมเมนต์หรือเวลาคลิปก่อน" });
    try {
      return await withProjectActivity(String(scene.projectId), () => withDramaShotWork(String(scene.episodeId), async () => {
        const saved = await Scene.updateOne({ _id: id, updatedAt: proposal.updatedAt }, { $set: {
          scriptOverride: { action: proposal.data.action, dialogue: proposal.data.dialogue, comment: proposal.data.comment,
            continuity: proposal.data.continuity, actionSeconds: proposal.data.actionSeconds },
          "dramaBeat.actionOnlyBeats": [{ paragraph: 0, action: proposal.data.action, seconds: proposal.data.actionSeconds }],
          "dramaBeat.dialogueBudgetSec": proposal.data.speechSeconds, "dramaBeat.dialogueFromShots": false,
          generatedDialogueRemoved: false,
          summary: proposal.data.action, scriptNeedsShots: true, shotsApproved: false, "clips.$[].stale": true,
        } });
        if (!saved.matchedCount) return reply.code(409).send({ error: "ข้อมูลซีนเปลี่ยนแล้ว กรุณาเสนอแก้บทอีกครั้ง" });
        scriptProposals.delete(input.data.proposalId);
        return { saved: true };
      }));
    } catch (error) {
      if (error instanceof ProjectActivityError || error instanceof ShotGenerationError) return reply.code(error.statusCode).send({ error: error.message });
      throw error;
    }
  });

  app.post("/scenes/:id/analyze-wardrobe", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isObjectIdOrHexString(id)) return reply.code(404).send({ error: "ไม่พบคลิป" });
    const scene = await Scene.findById(id).lean<{
      _id: Types.ObjectId; projectId: Types.ObjectId; episodeId: Types.ObjectId; order: number; updatedAt: Date;
      title?: string; summary?: string; timeOfDay?: string; locationId?: Types.ObjectId; characterIds: Types.ObjectId[];
      sourceRange?: { fromParagraph?: number; toParagraph?: number }; dramaBeat?: { wardrobe?: SceneWardrobe[]; sourceTimeJump?: boolean }; clips?: unknown[]; shotReferenceKeys?: string[];
    }>();
    if (!scene?.dramaBeat) return reply.code(404).send({ error: "ไม่พบคลิปที่เลือกชุดได้" });
    const beat = scene.dramaBeat;
    try {
      return await withProjectActivity(String(scene.projectId), () => withDramaShotWork(String(scene.episodeId), async () => {
        const [episode, characters, location] = await Promise.all([
          Episode.findById(scene.episodeId).lean<{ projectId: Types.ObjectId; number: number; paragraphs: { idx: number; text: string }[] }>(),
          Character.find({ projectId: scene.projectId, _id: { $in: scene.characterIds }, status: "approved" })
            .select("name outfits.name outfits.description outfits.outfitPrompt outfits.usesBaseReference singleImageReference")
            .lean<{ _id: Types.ObjectId; name: string; singleImageReference?: boolean; outfits?: { name: string; description?: string; outfitPrompt?: string; usesBaseReference?: boolean }[] }[]>(),
          scene.locationId ? Location.findById(scene.locationId).select("name description").lean<{ name: string; description?: string }>() : undefined,
        ]);
        if (!episode) return reply.code(404).send({ error: "ไม่พบตอน" });
        let previous = await Scene.findOne({ episodeId: scene.episodeId, order: { $lt: scene.order } }).sort({ order: -1 })
          .select("sceneCode summary locationId timeOfDay dramaBeat.wardrobe dramaBeat.outfitChanges").lean<{ sceneCode: string; summary?: string; locationId?: Types.ObjectId; timeOfDay?: string; dramaBeat?: { wardrobe?: SceneWardrobe[]; outfitChanges?: { characterId: Types.ObjectId; toKey: string }[] } }>();
        if (!previous && episode.number > 1) {
          const priorEpisode = await Episode.findOne({ projectId: scene.projectId, number: episode.number - 1 }).select("_id").lean<{ _id: Types.ObjectId }>();
          if (priorEpisode) previous = await Scene.findOne({ episodeId: priorEpisode._id }).sort({ order: -1 })
            .select("sceneCode summary locationId timeOfDay dramaBeat.wardrobe dramaBeat.outfitChanges").lean<typeof previous>();
        }
        const saved = beat.wardrobe ?? [];
        const autoCharacters = characters.filter(character => character.outfits?.length &&
          !saved.some(choice => String(choice.characterId) === String(character._id) && choice.outfitKey && choice.source !== "auto"));
        if (!autoCharacters.length) return { wardrobe: saved };
        const options = autoCharacters.map(character => ({ id: String(character._id), name: character.name,
          outfits: character.outfits!.map((outfit, index) => ({ index: index + 1, name: outfit.name, description: outfit.description, visual: outfit.outfitPrompt })),
          previousOutfit: (() => {
            const change = previous?.dramaBeat?.outfitChanges?.find(item => String(item.characterId) === String(character._id));
            const keys = outfitImageKeys({ ...character, _id: String(character._id) });
            return (change && character.outfits?.[keys.indexOf(change.toKey)]?.name) ||
              previous?.dramaBeat?.wardrobe?.find(choice => String(choice.characterId) === String(character._id))?.outfit;
          })() }));
        const from = scene.sourceRange?.fromParagraph, to = scene.sourceRange?.toParagraph;
        const source = episode.paragraphs?.filter(paragraph => from !== undefined && to !== undefined && paragraph.idx >= from && paragraph.idx <= to)
          .map(paragraph => paragraph.text).join("\n").slice(0, 10000);
        const schema = z.object({ choices: z.array(z.object({ characterId: z.string(), outfitIndex: z.number().int().positive(), reason: z.string().trim().min(1).max(400) })) })
          .superRefine(({ choices }, ctx) => {
            if (choices.length !== options.length || options.some(option => choices.filter(choice => choice.characterId === option.id && choice.outfitIndex <= option.outfits.length).length !== 1))
              ctx.addIssue({ code: "custom", path: ["choices"], message: "Choose exactly one valid outfit for each supplied character." });
          });
        const { data } = await enqueueAiWork(queues.llm, () => callStructured({
          system: "เลือกชุดตัวละครจากตัวเลือกที่มีเท่านั้น โดยพิจารณาบท เหตุการณ์ สถานที่ เวลา และชุดในคลิปก่อนหน้า รักษาความต่อเนื่องเมื่อไม่มีหลักฐานว่าเปลี่ยนชุด ถ้าบทระบุว่าต้องเปลี่ยนให้เลือกชุดที่ตรงบท อย่าเดาว่าเป็นชุดล่าสุด เขียนเหตุผลสั้นภาษาไทยโดยบอกหลักฐานหรือความไม่แน่ใจ ส่ง JSON choices: [{characterId, outfitIndex, reason}]",
          user: JSON.stringify({ scene: { title: scene.title, summary: scene.summary, timeOfDay: scene.timeOfDay, location, source, sourceTimeJump: scene.dramaBeat?.sourceTimeJump },
            previous: previous && { sceneCode: previous.sceneCode, summary: previous.summary, sameLocation: !!scene.locationId && String(previous.locationId) === String(scene.locationId), timeOfDay: previous.timeOfDay }, characters: options }),
          schema, temperature: 0.1,
        }));
        const choices = data.choices.map(choice => {
          const character = autoCharacters.find(item => String(item._id) === choice.characterId)!;
          const index = choice.outfitIndex - 1;
          return { characterId: character._id, outfit: character.outfits![index].name,
            outfitKey: outfitImageKeys({ ...character, _id: String(character._id) })[index], source: "auto" as const, reason: choice.reason };
        });
        const chosenIds = new Set(choices.map(choice => String(choice.characterId)));
        const wardrobe = [...saved.filter(choice => !chosenIds.has(String(choice.characterId))), ...choices];
        const changedOutfit = choices.some(choice => {
          const character = autoCharacters.find(item => String(item._id) === String(choice.characterId))!;
          const old = saved.find(item => String(item.characterId) === String(choice.characterId));
          return sceneOutfit(character, old).key !== choice.outfitKey;
        });
        const referenceKeys = scene.shotReferenceKeys?.map(key => {
          const choice = choices.find(item => String(item.characterId) === wardrobeReferenceCharacterId(key));
          if (!choice) return key;
          const character = autoCharacters.find(item => String(item._id) === String(choice.characterId));
          return character?.singleImageReference ? key : choice.outfitKey;
        });
        checkAiCancellation();
        const result = await Scene.updateOne({ _id: id, updatedAt: scene.updatedAt }, { $set: {
          "dramaBeat.wardrobe": wardrobe, ...(referenceKeys && { shotReferenceKeys: referenceKeys }),
          ...(scene.clips?.length && changedOutfit && { "clips.$[].stale": true }),
        } });
        if (!result.matchedCount) return reply.code(409).send({ error: "ข้อมูลคลิปเปลี่ยนระหว่างวิเคราะห์ กรุณาลองใหม่" });
        return { wardrobe };
      }));
    } catch (error) {
      if (error instanceof ProjectActivityError || error instanceof ShotGenerationError) return reply.code(error.statusCode).send({ error: error.message });
      req.log.error({ err: error, sceneId: id }, "Wardrobe analysis failed");
      return reply.code(502).send({ error: "AI เลือกชุดไม่สำเร็จ กรุณาลองอีกครั้ง" });
    }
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
      dramaBeat?: { wardrobe?: SceneWardrobe[]; outfitChanges?: { characterId: Types.ObjectId }[] }; clips?: unknown[]; shotReferenceKeys?: string[];
    }>() : null;
    if (!scene?.dramaBeat) return reply.code(404).send({ error: "ไม่พบซีนที่เลือกชุดได้" });
    if (cast.some(characterId => scene.dramaBeat?.outfitChanges?.some(change => String(change.characterId) === characterId)))
      return reply.code(409).send({ error: "แก้ชุดเริ่มต้นใน Change Outfit แล้วบันทึกการเปลี่ยนชุด" });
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

  app.patch("/scenes/:id/outfit-changes", async (req, reply) => {
    const { id } = req.params as { id: string };
    const input = z.object({ changes: z.array(z.object({ characterId: objectId, fromKey: z.string().min(1).max(1000), toKey: z.string().min(1).max(1000) }).strict()).max(30) }).strict().safeParse(req.body);
    if (!input.success || !isObjectIdOrHexString(id)) return reply.code(400).send({ error: "ตรวจชุดก่อนและหลังเปลี่ยนอีกครั้ง" });
    const changes = input.data.changes;
    if (new Set(changes.map(change => change.characterId)).size !== changes.length || changes.some(change => change.fromKey === change.toKey))
      return reply.code(400).send({ error: "เลือกชุดเริ่มต้นและชุดหลังเปลี่ยนให้ต่างกัน" });
    const scene = await Scene.findById(id).lean<{ projectId: Types.ObjectId; episodeId: Types.ObjectId; updatedAt?: Date;
      characterIds: Types.ObjectId[]; shotReferenceKeys?: string[]; clips?: unknown[];
      dramaBeat?: { wardrobe?: SceneWardrobe[]; outfitChanges?: { characterId: Types.ObjectId; fromKey: string; toKey: string }[] } }>();
    if (!scene?.dramaBeat) return reply.code(404).send({ error: "ไม่พบซีน" });
    try {
      return await withProjectActivity(String(scene.projectId), () => withDramaShotWork(String(scene.episodeId), async () => {
        const characters = await Character.find({ _id: { $in: changes.map(change => change.characterId) }, projectId: scene.projectId, status: "approved" })
          .select("name outfits.name outfits.usesBaseReference singleImageReference").lean<{ _id: Types.ObjectId; name: string; singleImageReference?: boolean; outfits?: { name: string; usesBaseReference?: boolean }[] }[]>();
        const selections = changes.map(change => {
          const character = characters.find(item => String(item._id) === change.characterId);
          if (!character || !scene.characterIds.some(item => String(item) === change.characterId)) return undefined;
          const keys = outfitImageKeys({ ...character, _id: change.characterId });
          const from = keys.indexOf(change.fromKey), to = keys.indexOf(change.toKey);
          if (from < 0 || to < 0 || from === to) return undefined;
          return { characterId: change.characterId, outfit: character.outfits![from].name, outfitKey: change.fromKey, source: "manual" as const };
        });
        if (selections.some(selection => !selection)) return reply.code(400).send({ error: "เลือกได้เฉพาะชุดต่างกันของตัวละครที่อยู่ในซีน" });
        const ids = new Set(changes.map(change => change.characterId));
        const wardrobe = [...(scene.dramaBeat!.wardrobe ?? []).filter(choice => !ids.has(String(choice.characterId))), ...selections];
        const oldTargets = new Set((scene.dramaBeat!.outfitChanges ?? []).map(change => change.toKey));
        const selected = scene.shotReferenceKeys?.filter(key => !oldTargets.has(key) && !changes.some(change => wardrobeReferenceCharacterId(key) === change.characterId));
        if (selected) for (const change of changes) {
          const character = characters.find(item => String(item._id) === change.characterId)!;
          for (const key of character.singleImageReference ? [JSON.stringify(["character", change.characterId])] : [change.fromKey, change.toKey]) if (!selected.includes(key)) selected.push(key);
        }
        if (selected && selected.length > MAX_REFERENCE_IMAGES) return reply.code(400).send({ error: `ภาพ Ref เกิน ${MAX_REFERENCE_IMAGES} รูป กรุณาลดภาพอ้างอิงอื่นก่อน` });
        const result = await Scene.updateOne({ _id: id, updatedAt: scene.updatedAt }, { $set: {
          "dramaBeat.wardrobe": wardrobe, "dramaBeat.outfitChanges": changes,
          ...(selected && { shotReferenceKeys: selected }), outfitsNeedShots: true, shotsApproved: false, ...(scene.clips?.length && { "clips.$[].stale": true }),
        } });
        if (!result.matchedCount) return reply.code(409).send({ error: "ซีนเปลี่ยนแล้ว กรุณาลองใหม่" });
        return { changes };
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
