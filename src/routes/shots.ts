import { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import type { Types } from "mongoose";
import { z } from "zod";
import { callStructured, LLMOutputValidationError } from "../llm/client.js";
import { checkAiCancellation, enqueueAiWork } from "../llm/aiWork.js";
import { loadPrompt } from "../llm/prompts.js";
import { buildShotsForScene, prepareShotRevision, refreshFollowingDramaClipOffsets, ShotGenerationError, withDramaShotWork } from "../services/shot.service.js";
import { resolveSceneShotReferences } from "../services/manualPromptReferences.js";
import { suggestShotDetails } from "../services/shotDetailsSuggestion.service.js";
import { SceneShotRevisionInput, ShotDetailsSuggestionInput } from "../schemas/shotDetails.js";
import { CameraSetupSchema } from "../schemas/llm.js";
import { runShortDramaPrompt, type DramaScene } from "../services/shortDramaPrompt.service.js";
import { SceneCameraHandoffError, validateSceneCameraHandoff } from "../services/sceneCameraHandoff.js";
import { CAMERA_MOVEMENTS, type DramaCameraAngle } from "../utils/dramaCamera.js";
import { ProjectActivityError, withProjectActivity } from "../services/projectLifecycle.service.js";
import { Character } from "../models/Character.js";
import { Episode } from "../models/Episode.js";
import { Job } from "../models/Job.js";
import { Scene } from "../models/Scene.js";
import { Shot } from "../models/Shot.js";
import { queues } from "../queues/jobRunner.js";

import { DRAMA_MAX_CLIP_SECONDS, DRAMA_REPLAN_MESSAGE, actionOutsideDialogueSeconds, alignDramaShotTiming, fitsDramaScene, hasInvalidDramaScenes, minimumDramaShotDuration, needsDramaVideoPromptRefresh, plannedActionOnlySeconds, shotTimeline } from "../utils/shortDrama.js";
import { countDramaDialogue, dramaSpeechSeconds, hasSpecificActingCue, isSpokenLine, scriptedDramaDialogue } from "../utils/dramaDialogue.js";
import type { OffscreenAudioSource } from "../utils/dramaDialogue.js";
import { wardrobeFromReferenceEdits, wardrobeReferenceCharacterId } from "../utils/sceneWardrobe.js";
import { MAX_REFERENCE_IMAGES } from "../utils/videoClipInputs.js";

async function invalidateShotApproval(sceneId: unknown) {
  await Scene.findByIdAndUpdate(sceneId, { shotsApproved: false, "clips.$[].stale": true });
}

type ApprovalScene = DramaScene & { projectId: Types.ObjectId; scriptNeedsShots?: boolean; outfitsNeedShots?: boolean };
type TimingShot = { _id: Types.ObjectId; order: number; durationSec: number; dialogue?: { lineTh?: string }[] };
type StoredDialogueLine = {
  speakerId?: Types.ObjectId; lineTh?: string; tone?: string; actionDuringSpeech?: string; audioSource?: OffscreenAudioSource; source?: string; reviewed?: boolean;
};
type StoredDialogueShot = { episodeId: Types.ObjectId; sceneId: Types.ObjectId; updatedAt?: Date; dialogue: StoredDialogueLine[] };
type DialogueScene = ApprovalScene & {
  sourceRange?: { fromParagraph?: number; toParagraph?: number };
  dramaBeat?: NonNullable<ApprovalScene["dramaBeat"]> & { dialogueFromShots?: boolean };
};

const ShotReferencesInput = z.object({
  referenceKeys: z.array(z.string().min(1).max(1000)).max(MAX_REFERENCE_IMAGES),
  editedOutfitIds: z.array(z.string().regex(/^[a-f\d]{24}$/i)).max(100).default([]),
});
const ShotGenerationReferences = z.object({
  referenceKeys: z.array(z.string().min(1).max(1000)).max(MAX_REFERENCE_IMAGES).optional(),
  references: z.object({ labels: z.array(z.string().trim().min(1).max(240)).min(1).max(MAX_REFERENCE_IMAGES),
    jpeg: z.string().min(12).max(2_000_000).regex(/^\/9j\/[a-zA-Z0-9+/]+={0,2}$/) }).strict().optional(),
}).strict().refine(({ referenceKeys, references }) => referenceKeys === undefined ? !references :
  new Set(referenceKeys).size === referenceKeys.length && referenceKeys.length === (references?.labels.length ?? 0));
type ClipDialogueShot = Omit<TimingShot, "dialogue"> & {
  action?: string; emotion?: string; direction?: DialogueTarget["direction"]; dialogue: StoredDialogueLine[];
};
type DialogueTarget = StoredDialogueShot & {
  shotCode: string; order: number; durationSec?: number; action?: string; emotion?: string; characterIds: Types.ObjectId[];
  narrativePurpose?: string; camera?: string; cameraMovement?: string;
  portraitFraming?: { focusCharacterNames?: string[]; placement?: string };
  direction?: { carryIn?: string; blocking?: string; endBlocking?: string; performance?: string };
};
type BibleSpeaker = {
  _id: Types.ObjectId; name: string; aliases?: string[]; role?: string; age?: string; personality?: string; performanceStyle?: string;
  relationships?: { characterId?: Types.ObjectId; type?: string; note?: string }[];
  voice?: { pace?: string; accent?: string; defaultEmotion?: string; speechHabits?: string[]; sampleLines?: string[] };
};
const RemoveDialogueInput = z.object({ lineTh: z.string() });
const ShotTimingInput = z.object({
  baseClipDurationSec: z.number().finite().positive(),
  shots: z.array(z.object({ id: z.string().min(1), updatedAt: z.string().datetime().optional(), durationSec: z.number().min(0.5).max(DRAMA_MAX_CLIP_SECONDS) })).min(1).max(30),
});
const readClipDialogue = (sceneId: Types.ObjectId) => Shot.find({ sceneId }).sort({ order: 1 })
  .select("order durationSec action emotion direction dialogue").lean<ClipDialogueShot[]>();
const dialogueKey = (text: string) => text.normalize("NFC").replace(/[^\p{L}\p{M}\p{N}]/gu, "");

function shotDialoguePlan(
  scene: DialogueScene, lines: StoredDialogueLine[], speakerNames: ReadonlyMap<string, string>, purpose?: string,
) {
  const spoken = lines.filter(line => isSpokenLine(line.lineTh));
  const beats = scene.dramaBeat?.actionOnlyBeats;
  return {
    "dramaBeat.dialogueFromShots": true,
    "dramaBeat.dialoguePurpose": spoken.length ? purpose ?? scene.dramaBeat?.dialoguePurpose ?? "" : "",
    "dramaBeat.dialogueBudgetSec": spoken.length ? Math.ceil(dramaSpeechSeconds(spoken) * 10 - 1e-8) / 10 : 0,
    ...(!spoken.length && beats?.some(beat => beat.overlapWithDialogueSec) && {
      "dramaBeat.actionOnlyBeats": beats.map(({ paragraph, action, seconds }) => ({ paragraph, action, seconds })),
    }),
    "dramaBeat.addedDialogue": spoken.flatMap(line => {
      const speakerName = speakerNames.get(String(line.speakerId));
      return line.source === "generated" && speakerName ? [{
        paragraph: scene.sourceRange?.fromParagraph ?? 0,
        position: "after",
        speakerName,
        lineTh: line.lineTh,
        audioSource: line.audioSource,
      }] : [];
    }),
  };
}

async function updateDialoguePlan(sceneId: Types.ObjectId, invalidate: Record<string, unknown>, useEditedDialogue = false) {
  const scene = await Scene.findById(sceneId).select("dramaBeat sourceRange").lean<DialogueScene>();
  if (!scene?.dramaBeat || (!scene.dramaBeat.dialogueFromShots && !useEditedDialogue)) return Scene.findByIdAndUpdate(sceneId, invalidate);
  const lines = (await readClipDialogue(sceneId)).flatMap(shot => shot.dialogue);
  const ids = [...new Set(lines.filter(line => line.source === "generated").flatMap(line => line.speakerId ? [String(line.speakerId)] : []))];
  const characters = ids.length ? await Character.find({ _id: { $in: ids } }, "name").lean<Pick<BibleSpeaker, "_id" | "name">[]>() : [];
  const names = new Map(characters.map(character => [String(character._id), character.name]));
  return Scene.findByIdAndUpdate(sceneId, { ...invalidate, ...shotDialoguePlan(scene, lines, names) });
}

export async function shotRoutes(app: FastifyInstance) {
  const proposals = new Map<string, { sceneId: string; expiresAt: number; save: () => Promise<void> }>();
  app.get("/shots/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const s = await Shot.findById(id)
      .populate("characterIds", "name appearanceBlock voice")
      .populate("locationId", "name locationBlock");
    if (!s) return reply.code(404).send({ error: "Not found" });
    return s;
  });

  app.patch("/shots/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const changes = req.body as Record<string, unknown> | null;
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) return reply.code(400).send({ error: "ข้อมูลช็อตไม่ถูกต้อง" });
    if ("cameraMovementType" in changes && !z.enum(CAMERA_MOVEMENTS).safeParse(changes.cameraMovementType).success) {
      return reply.code(400).send({ error: "เลือกรูปแบบการเคลื่อนกล้องจากรายการ" });
    }
    if (changes.cameraSetup != null) {
      const setup = CameraSetupSchema.safeParse(changes.cameraSetup);
      if (!setup.success) return reply.code(400).send({ error: "ตรวจขนาดภาพ ระยะเลนส์ ระยะชัด ระดับกล้อง และความเอียงของช็อต" });
      changes.cameraSetup = setup.data;
    }
    const match = req.headers["if-match"];
    const expectedVersion = typeof match === "string" && /^"[^"]+"$/.test(match) ? new Date(match.slice(1, -1)) : undefined;
    if (match !== undefined && (!expectedVersion || !Number.isFinite(expectedVersion.getTime()))) {
      return reply.code(400).send({ error: "เปิดช็อตเวอร์ชันล่าสุดแล้วลองอีกครั้ง" });
    }
    const shot = await Shot.findById(id).select("sceneId").lean();
    if (!shot) return reply.code(404).send({ error: "ไม่พบช็อต" });
    const scene = await Scene.findById(shot.sceneId).select("episodeId dramaBeat estDurationSec").lean<ApprovalScene>();
    const update = async () => {
      if (scene?.dramaBeat) {
        if (Object.keys(changes).some(key => key.startsWith("$") || key.includes(".") || ["sceneId", "episodeId", "order", "shotCode"].includes(key))) {
          return reply.code(400).send({ error: "ต้องคงคลิปและลำดับช็อตเดิมไว้" });
        }
        if ("durationSec" in changes) {
          const seconds = changes.durationSec;
          if (typeof seconds !== "number" || !Number.isFinite(seconds)) return reply.code(400).send({ error: "เวลาช็อตไม่ถูกต้อง" });
          const shots = await Shot.find({ sceneId: shot.sceneId }).sort({ order: 1 }).select("order durationSec dialogue").lean<TimingShot[]>();
          const plan = shots.map(item => String(item._id) === id ? { ...item, durationSec: seconds } : item);
          if (!fitsDramaScene(plan, scene.estDurationSec) || plan.some(item => dramaSpeechSeconds(item.dialogue ?? []) > item.durationSec)) {
            return reply.code(409).send({ error: `เวลาช็อตต้องพอดีกับบทพูด และรวมตรงกับเวลาคลิป ${scene.estDurationSec} วินาที` });
          }
        }
      }
      const options = { new: true, runValidators: true };
      const updated = expectedVersion
        ? await Shot.findOneAndUpdate({ _id: id, updatedAt: expectedVersion }, changes, options)
        : await Shot.findByIdAndUpdate(id, changes, options);
      if (!updated) return expectedVersion
        ? reply.code(412).send({ error: "ช็อตมีการเปลี่ยนแปลง กรุณาโหลดข้อมูลล่าสุดก่อนบันทึกอีกครั้ง" })
        : reply.code(404).send({ error: "ไม่พบช็อต" });
      await invalidateShotApproval(updated.sceneId);
      return updated;
    };
    if (!scene?.dramaBeat) return update();
    try { return await withDramaShotWork(String(scene.episodeId), update); }
    catch (error) {
      if (error instanceof ShotGenerationError) return reply.code(error.statusCode).send({ error: error.message });
      throw error;
    }
  });

  app.post("/shots/:id/suggest-details", async (req, reply) => {
    const { id } = req.params as { id: string };
    const input = ShotDetailsSuggestionInput.safeParse(req.body);
    if (!input.success) return reply.code(400).send({ error: "กรุณาระบุสิ่งที่อยากปรับและตรวจรายละเอียดช็อตก่อนส่งให้ AI" });
    try {
      const suggestion = await enqueueAiWork(queues.llm, () => suggestShotDetails(id, input.data));
      checkAiCancellation();
      return suggestion;
    } catch (error) {
      checkAiCancellation();
      if (error instanceof ShotGenerationError) return reply.code(error.statusCode).send({ error: error.message });
      if (error instanceof LLMOutputValidationError) {
        const labels: Record<string, string> = {
          action: "การกระทำในภาพ", camera: "คำอธิบายมุมกล้อง", cameraAngle: "มุมกล้องที่รอยต่อคลิป",
          cameraSetup: "ขนาดภาพหรือระยะชัด", portraitFraming: "การจัดเฟรมแนวตั้งและผู้พูด",
          direction: "ตำแหน่งหรือการเคลื่อนไหวที่รอยต่อช็อต",
        };
        const fields = [...new Set(error.issues.flatMap(({ code, path }) =>
          code === "custom" && path[0] === "details" && typeof path[1] === "string" && labels[path[1]] ? [labels[path[1]]] : [],
        ))];
        return reply.code(422).send({
          error: fields.length ? `ข้อเสนอ AI ยังไม่ผ่านการตรวจเรื่อง${fields.join(" และ ")}`
            : "AI ส่งรายละเอียดกลับมาในรูปแบบที่อ่านไม่ได้ ช่องแก้ไขยังคงใช้ข้อมูลเดิม",
        });
      }
      throw error;
    }
  });

  app.patch("/scenes/:id/shot-references", async (req, reply) => {
    const { id } = req.params as { id: string };
    const input = ShotReferencesInput.safeParse(req.body);
    if (!input.success) return reply.code(400).send({ error: "ตรวจรายการภาพอ้างอิงอีกครั้ง" });
    const scene = await Scene.findById(id).lean<ApprovalScene>();
    if (!scene) return reply.code(404).send({ error: "ไม่พบซีน" });
    try {
      return await withProjectActivity(String(scene.projectId), () => withDramaShotWork(String(scene.episodeId), async () => {
        if (await Job.exists({ episodeId: scene.episodeId, stage: "S2", status: { $in: ["queued", "running"] } })) {
          return reply.code(409).send({ error: "กำลังแบ่งคลิปใหม่ กรุณารอให้เสร็จก่อนบันทึก Ref" });
        }
        const slots = await resolveSceneShotReferences(scene.projectId, input.data.referenceKeys);
        if (!slots) return reply.code(400).send({ error: "มีภาพอ้างอิงที่ใช้ไม่ได้ กรุณาเลือกภาพใหม่" });
        const keys = slots.flatMap(slot => slot.resourceKey ? [slot.resourceKey] : []);
        const edited = new Set(input.data.editedOutfitIds);
        const candidates = new Set([...keys, ...(scene.shotReferenceKeys ?? [])].map(wardrobeReferenceCharacterId));
        const outfitIds = [...edited].filter(characterId => candidates.has(characterId) ||
          scene.characterIds.some(id => String(id) === characterId));
        const wardrobeCharacters = scene.dramaBeat && outfitIds.length ? await Character.find({
          projectId: scene.projectId, _id: { $in: outfitIds }, status: "approved",
        }).select("outfits.name outfits.usesBaseReference singleImageReference").lean<{
          _id: Types.ObjectId; singleImageReference?: boolean; outfits?: { name?: string; usesBaseReference?: boolean }[];
        }[]>() : [];
        const wardrobe = scene.dramaBeat && wardrobeCharacters.length
          ? wardrobeFromReferenceEdits(wardrobeCharacters, scene.dramaBeat.wardrobe ?? [], keys, edited) : undefined;
        const saved = await Scene.updateOne({ _id: id, updatedAt: scene.updatedAt }, { $set: {
          shotReferenceKeys: keys,
          ...(wardrobe && { "dramaBeat.wardrobe": wardrobe }),
          ...(scene.clips?.length && { "clips.$[].stale": true }),
        } });
        if (!saved.matchedCount) return reply.code(409).send({ error: "ซีนเพิ่งเปลี่ยน กรุณาโหลดข้อมูลก่อนบันทึก Ref" });
        return { referenceKeys: keys };
      }));
    } catch (error) {
      if (error instanceof ProjectActivityError || error instanceof ShotGenerationError) return reply.code(error.statusCode).send({ error: error.message });
      throw error;
    }
  });

  app.post("/scenes/:id/suggest-shot-details", { bodyLimit: 2_020_000 }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const input = SceneShotRevisionInput.safeParse(req.body);
    if (!input.success) return reply.code(400).send({ error: "กรุณาระบุสิ่งที่อยากปรับในซีนก่อนส่งให้ AI" });
    try {
      const scene = await Scene.findById(id).lean<ApprovalScene>();
      if (!scene) return reply.code(404).send({ error: "ไม่พบซีน" });
      const keys = input.data.referenceKeys;
      const selected = await resolveSceneShotReferences(scene.projectId, keys);
      if (keys && !selected) return reply.code(400).send({ error: "มีภาพอ้างอิงที่ใช้ไม่ได้ กรุณาเลือกภาพใหม่" });
      const references = input.data.references && {
        ...input.data.references, labels: selected?.map(slot => slot.name) ?? input.data.references.labels,
      };
      const [episode, characters] = await Promise.all([
        Episode.findById(scene.episodeId).lean(),
        Character.find({ projectId: scene.projectId, status: "approved" }).lean(),
      ]);
      if (!episode) return reply.code(404).send({ error: "ไม่พบตอนของซีนนี้" });
      const { save, note, shots } = await withProjectActivity(String(scene.projectId), () =>
        enqueueAiWork(queues.llm, () => prepareShotRevision(scene, episode, characters, input.data.feedback, references, keys,
          input.data.durationSec, input.data.editedOutfitIds)));
      checkAiCancellation();
      for (const [key, proposal] of proposals) {
        if (proposal.expiresAt <= Date.now() || proposal.sceneId === id) proposals.delete(key);
      }
      if (proposals.size >= 25) proposals.delete(proposals.keys().next().value!);
      const revisionId = randomUUID();
      proposals.set(revisionId, { sceneId: id, expiresAt: Date.now() + 30 * 60_000, save: () =>
        withProjectActivity(String(scene.projectId), () => withDramaShotWork(String(scene.episodeId), save)) });
      return { revisionId, note, shots };
    } catch (error) {
      checkAiCancellation();
      if (error instanceof ShotGenerationError) return reply.code(error.statusCode).send({ error: error.message });
      if (error instanceof LLMOutputValidationError) {
        return reply.code(422).send({ error: "AI ยังจัดข้อเสนอให้เข้ากับเวลา กล้อง หรือรอยต่อของซีนนี้ไม่ได้ กรุณาลองอีกครั้ง" });
      }
      throw error;
    }
  });

  app.post("/scenes/:id/apply-shot-details", async (req, reply) => {
    const { id } = req.params as { id: string };
    const input = z.object({ revisionId: z.string().uuid() }).safeParse(req.body);
    if (!input.success) return reply.code(400).send({ error: "ไม่พบข้อเสนอที่เลือก" });
    const proposal = proposals.get(input.data.revisionId);
    if (!proposal || proposal.sceneId !== id || proposal.expiresAt <= Date.now()) {
      return reply.code(409).send({ error: "ข้อเสนอนี้หมดอายุหรือมีข้อเสนอใหม่แล้ว กรุณาให้ AI เสนออีกครั้ง" });
    }
    try {
      await proposal.save();
      proposals.delete(input.data.revisionId);
      return { saved: true };
    } catch (error) {
      if (error instanceof ShotGenerationError || error instanceof ProjectActivityError) return reply.code(error.statusCode).send({ error: error.message });
      throw error;
    }
  });

  // mark dialogue line reviewed
  app.patch("/shots/:id/dialogue/:idx", async (req, reply) => {
    const { id, idx } = req.params as { id: string; idx: string };
    const body = req.body as { reviewed?: boolean; lineTh?: string; tone?: string; actionDuringSpeech?: string };
    const i = Number(idx);
    if (!Number.isInteger(i) || i < 0) return reply.code(400).send({ error: "Invalid dialogue index" });
    const update: Record<string, unknown> = {};
    if (body.reviewed !== undefined) update[`dialogue.${i}.reviewed`] = body.reviewed;
    if (body.lineTh !== undefined) {
      update[`dialogue.${i}.lineTh`] = body.lineTh;
      update[`dialogue.${i}.reviewed`] = false;
    }
    if (body.tone !== undefined) update[`dialogue.${i}.tone`] = body.tone;
    if (body.actionDuringSpeech !== undefined) update[`dialogue.${i}.actionDuringSpeech`] = body.actionDuringSpeech;
    const save = async () => {
      const s = await Shot.findByIdAndUpdate(id, { $set: update }, { new: true }).lean<StoredDialogueShot>();
      if (!s) return reply.code(404).send({ error: "Not found" });
      if (body.lineTh !== undefined) await updateDialoguePlan(s.sceneId, { shotsApproved: false, "clips.$[].stale": true }, true);
      else if (body.tone !== undefined || body.actionDuringSpeech !== undefined || body.reviewed === false) await invalidateShotApproval(s.sceneId);
      return s;
    };
    if (body.lineTh === undefined) return save();
    const shot = await Shot.findById(id).select("episodeId").lean<Pick<StoredDialogueShot, "episodeId">>();
    if (!shot) return reply.code(404).send({ error: "Not found" });
    try { return await withDramaShotWork(String(shot.episodeId), save); }
    catch (error) {
      if (error instanceof ShotGenerationError) return reply.code(error.statusCode).send({ error: error.message });
      throw error;
    }
  });

  app.delete<{ Params: { id: string; idx: string } }>("/shots/:id/dialogue/:idx", async (req, reply) => {
    const { id, idx } = req.params;
    const index = Number(idx);
    const input = RemoveDialogueInput.safeParse(req.body);
    if (!Number.isInteger(index) || index < 0 || !input.success) return reply.code(400).send({ error: "ข้อมูลบทพูดไม่ถูกต้อง" });
    const shot = await Shot.findById(id).select("episodeId sceneId dialogue updatedAt").lean<StoredDialogueShot>();
    const line = shot?.dialogue[index];
    if (!shot || !line) return reply.code(404).send({ error: "ไม่พบบทพูดนี้" });
    if (line.source !== "generated" || line.lineTh !== input.data.lineTh) {
      return reply.code(409).send({ error: "ลบได้เฉพาะบทเสริมที่เลือก กรุณาเปิดช็อตเวอร์ชันล่าสุด" });
    }
    try {
      return await withDramaShotWork(String(shot.episodeId), async () => {
        const updated = await Shot.findOneAndUpdate({ _id: id, updatedAt: shot.updatedAt ?? null,
          [`dialogue.${index}.source`]: "generated", [`dialogue.${index}.lineTh`]: input.data.lineTh },
        { $set: { dialogue: shot.dialogue.filter((_, i) => i !== index) } }, { new: true });
        if (!updated) return reply.code(409).send({ error: "บทพูดเปลี่ยนแล้ว กรุณาเปิดช็อตเวอร์ชันล่าสุด" });
        await updateDialoguePlan(shot.sceneId, { generatedDialogueRemoved: true, shotsApproved: false, "clips.$[].stale": true });
        return updated;
      });
    } catch (error) {
      if (error instanceof ShotGenerationError) return reply.code(error.statusCode).send({ error: error.message });
      throw error;
    }
  });

  app.patch("/scenes/:id/shot-timing", async (req, reply) => {
    const { id } = req.params as { id: string };
    const input = ShotTimingInput.safeParse(req.body);
    if (!input.success) return reply.code(400).send({ error: "ข้อมูลเวลาช็อตไม่ถูกต้อง" });
    const scene = await Scene.findById(id).lean<ApprovalScene>();
    if (!scene?.dramaBeat) return reply.code(404).send({ error: "ไม่พบคลิปที่ปรับเวลาได้" });
    try {
      return await withProjectActivity(String(scene.projectId), () => withDramaShotWork(String(scene.episodeId), async () => {
        const current = await Scene.findById(id).lean<ApprovalScene>();
        const shots = await Shot.find({ sceneId: id }).sort({ order: 1 }).select("order durationSec dialogue updatedAt")
          .lean<(TimingShot & { updatedAt?: Date })[]>();
        if (!current?.dramaBeat || current.estDurationSec !== input.data.baseClipDurationSec || shots.length !== input.data.shots.length ||
            shots.some((shot, i) => String(shot._id) !== input.data.shots[i].id ||
              (input.data.shots[i].updatedAt !== undefined && shot.updatedAt?.toISOString() !== input.data.shots[i].updatedAt))) {
          return reply.code(409).send({ error: "แผนช็อตเพิ่งเปลี่ยน กรุณาโหลดข้อมูลล่าสุดก่อนบันทึกเวลา" });
        }
        const plan = shots.map((shot, i) => ({ ...shot, durationSec: input.data.shots[i].durationSec }));
        const durationSec = shotTimeline(plan).at(-1)?.end ?? 0;
        if (!fitsDramaScene(plan, durationSec)) {
          return reply.code(400).send({ error: "ความยาวคลิปต้องอยู่ระหว่าง 4–15 วินาทีเต็ม และช็อตปรับได้ทีละ 0.1 วินาที" });
        }
        const shortShot = plan.find(shot => minimumDramaShotDuration([shot]) > shot.durationSec);
        if (shortShot) return reply.code(409).send({ error: `ช็อต ${shortShot.order} ต้องใช้เวลาอย่างน้อย ${minimumDramaShotDuration([shortShot])} วินาทีสำหรับบทพูด` });
        const occupiedSec = dramaSpeechSeconds(shots.flatMap(shot => shot.dialogue ?? [])) + plannedActionOnlySeconds(current.dramaBeat.actionOnlyBeats);
        if (occupiedSec > durationSec + 1e-8) {
          return reply.code(409).send({ error: `บทพูดและการกระทำตามแผนต้องใช้เวลาอย่างน้อย ${Math.ceil(occupiedSec - 1e-8)} วินาที` });
        }

        const changed = plan.flatMap((shot, i) => shot.durationSec === shots[i].durationSec ? [] : [{ shot, before: shots[i].durationSec }]);
        if (!changed.length && durationSec === current.estDurationSec) return { durationSec };
        const writeTimings = (restore: boolean) => Shot.bulkWrite(changed.map(({ shot, before }) => ({ updateOne: {
          filter: { _id: shot._id, sceneId: id, durationSec: restore ? shot.durationSec : before },
          update: { $set: { durationSec: restore ? before : shot.durationSec } },
        } })));
        try {
          if (changed.length && (await writeTimings(false)).matchedCount !== changed.length) {
            throw new ShotGenerationError(409, "ช็อตเพิ่งเปลี่ยน กรุณาตรวจช็อตอีกครั้ง");
          }
          const saved = await Scene.updateOne({ _id: id, updatedAt: current.updatedAt }, { $set: {
            estDurationSec: durationSec, totalDurationSec: durationSec, shotsApproved: false,
            "dramaBeat.clipDurationsSec": [durationSec], ...(current.clips?.length && { "clips.$[].stale": true }),
          } });
          if (!saved.matchedCount) throw new ShotGenerationError(409, "คลิปเพิ่งเปลี่ยน กรุณาตรวจอีกครั้ง");
        } catch (error) {
          if (changed.length) await writeTimings(true);
          throw error;
        }
        await refreshFollowingDramaClipOffsets(current.episodeId, current.order);
        return { durationSec };
      }));
    } catch (error) {
      if (error instanceof ShotGenerationError || error instanceof ProjectActivityError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      throw error;
    }
  });

  app.post("/scenes/:id/approve-shots", async (req, reply) => {
    const { id } = req.params as { id: string };
    const scene = await Scene.findById(id).lean<ApprovalScene>();
    if (!scene) return reply.code(404).send({ error: "ไม่พบฉาก" });
    if (scene.scriptNeedsShots) return reply.code(409).send({ error: "บทของคลิปเปลี่ยนแล้ว กรุณาสร้างช็อตใหม่ก่อนอนุมัติ" });
    if (scene.outfitsNeedShots) return reply.code(409).send({ error: "การเปลี่ยนชุดเปลี่ยนแล้ว กรุณาสร้างช็อตใหม่ก่อนอนุมัติ" });
    if (hasInvalidDramaScenes([scene])) return reply.code(409).send({ error: DRAMA_REPLAN_MESSAGE });

    const approve = async () => {
      const shots = await Shot.find({ sceneId: id }).sort({ order: 1 })
        .select("order durationSec dialogue characterIds narration camera cameraAngle")
        .lean<Array<TimingShot & { dialogue: StoredDialogueLine[]; characterIds: unknown[]; narration?: string;
          camera?: string; cameraAngle?: DramaCameraAngle }>>();
      if (!shots.length) return reply.code(409).send({ error: "สร้างช็อตของฉากนี้ก่อน" });
      if (scene.dramaBeat && !fitsDramaScene(shots, scene.estDurationSec)) {
        return reply.code(409).send({ error: `เวลาช็อตรวม ${shotTimeline(shots).at(-1)?.end} วินาที ต้องตรงกับเวลาคลิป ${scene.estDurationSec} วินาทีจากขั้น Clips` });
      }
      const clipDuration = scene.estDurationSec;
      const speechSec = dramaSpeechSeconds(shots.flatMap(shot => shot.dialogue ?? []));
      const longShot = scene.dramaBeat && shots.find(shot => minimumDramaShotDuration([shot]) > shot.durationSec);
      if (scene.dramaBeat && scene.estDurationSec !== undefined &&
          speechSec + plannedActionOnlySeconds(scene.dramaBeat.actionOnlyBeats) > scene.estDurationSec + 1e-8) {
        return reply.code(409).send({ error: "เวลาพูดรวมกับการกระทำที่ต้องเกิดนอกบทพูดเกินเวลาคลิปจากขั้น Clips" });
      }
      if (scene.dramaBeat?.dialoguePurpose?.trim() && !scene.generatedDialogueRemoved && !countDramaDialogue(shots)) {
        return reply.code(409).send({ error: "ซีนนี้วางไว้ให้มีบทพูด กรุณาสร้างบทพูดพร้อมผู้พูดก่อนอนุมัติ" });
      }
      const adjusted = longShot && clipDuration !== undefined ? alignDramaShotTiming(shots, clipDuration, { preferSilentDonors: true }) : shots;
      if (longShot && (!fitsDramaScene(adjusted, clipDuration) || adjusted.some(shot => minimumDramaShotDuration([shot]) > shot.durationSec))) {
        const required = minimumDramaShotDuration([longShot]);
        return reply.code(409).send({ error: `ช็อต ${longShot.order} มี ${longShot.durationSec} วินาที แต่บทต้องใช้ประมาณ ${required} วินาที และจัดเวลาเพิ่มในคลิป ${clipDuration} วินาทีไม่ได้` });
      }
      if (scene.dramaBeat) await validateSceneCameraHandoff(scene, shots);
      const changed = adjusted.flatMap((shot, i) => shot.durationSec !== shots[i].durationSec ? [{ shot, fromSec: shots[i].durationSec }] : []);
      const approval = { shotCount: shots.length, ...(changed.length && {
        timingAdjustments: changed.map(({ shot, fromSec }) => ({ order: shot.order, fromSec, toSec: shot.durationSec })),
      }) };

      let approvedScene = scene;
      checkAiCancellation();
      if (changed.length) {
        const written = await Shot.bulkWrite(changed.map(({ shot, fromSec }) => ({ updateOne: {
          filter: { _id: shot._id, sceneId: id, durationSec: fromSec },
          update: { $set: { durationSec: shot.durationSec } },
        } })));
        if (written.matchedCount !== changed.length) return reply.code(409).send({ error: "ช็อตเพิ่งเปลี่ยน กรุณาตรวจช็อตอีกครั้ง" });
      }
      if (!scene.shotsApproved || changed.length) {
        await Shot.updateMany({ sceneId: id }, { $set: { "dialogue.$[].reviewed": true } });
        const updated = await Scene.findOneAndUpdate(
          { _id: id, updatedAt: scene.updatedAt }, {
            shotsApproved: true,
            ...(changed.length && { ...(scene.clips.length && { "clips.$[].stale": true }), "dramaBeat.dialogueFromShots": true,
              "dramaBeat.dialogueBudgetSec": Math.ceil(speechSec * 10 - 1e-8) / 10 }),
          }, { new: true },
        ).lean<ApprovalScene>();
        if (!updated) return reply.code(409).send({ error: "ฉากเพิ่งเปลี่ยน กรุณาตรวจช็อตอีกครั้ง" });
        approvedScene = updated;
      }

      if (!needsDramaVideoPromptRefresh(approvedScene)) return { ...approval, promptStatus: "unchanged" };
      try {
        await enqueueAiWork(queues.prompts, () => runShortDramaPrompt(approvedScene));
        return { ...approval, promptStatus: "updated" };
      } catch (error) {
        checkAiCancellation();
        const latest = await Scene.findById(id).select("shotsApproved dramaBeat clips").lean<ApprovalScene>();
        if (latest?.shotsApproved && !needsDramaVideoPromptRefresh(latest)) {
          return { ...approval, promptStatus: "unchanged" };
        }
        if (error instanceof SceneCameraHandoffError) {
          return { ...approval, promptStatus: "failed", promptError: error.message };
        }
        req.log.warn({ sceneId: id, errorType: error instanceof Error ? error.name : "UnknownError" }, "Prompt refresh after shot approval failed");
        return { ...approval, promptStatus: "failed",
          promptError: latest?.shotsApproved
            ? "อนุมัติช็อตแล้ว แต่สร้าง Video Prompt ไม่สำเร็จ กรุณาลองสร้างอีกครั้งที่ซีนนี้"
            : "ช็อตเปลี่ยนระหว่างสร้าง Video Prompt กรุณาตรวจและอนุมัติซีนอีกครั้ง" };
      }
    };

    if (!scene.dramaBeat) return approve();
    try {
      return await withProjectActivity(String(scene.projectId), () => withDramaShotWork(String(scene.episodeId), approve));
    } catch (error) {
      if (error instanceof SceneCameraHandoffError) return reply.code(409).send({ error: error.message });
      if (error instanceof ShotGenerationError || error instanceof ProjectActivityError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      throw error;
    }
  });

  // generate shots for a single scene
  app.post("/scenes/:id/generate-shots", { bodyLimit: 2_020_000 }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const scene = await Scene.findById(id).lean<ApprovalScene & { shotReferenceKeys?: string[] }>();
    if (!scene) return reply.code(404).send({ error: "Scene not found" });
    const input = ShotGenerationReferences.safeParse(req.body ?? {});
    if (!input.success) return reply.code(400).send({ error: "ตรวจภาพอ้างอิงที่เลือกอีกครั้ง" });
    if (input.data.referenceKeys) {
      const saved = scene.shotReferenceKeys;
      if (!saved || saved.length !== input.data.referenceKeys.length || saved.some((key: string, i: number) => key !== input.data.referenceKeys![i]))
        return reply.code(409).send({ error: "รายการ Ref เปลี่ยนแล้ว กรุณาบันทึกก่อนสร้างช็อต" });
    }
    if (hasInvalidDramaScenes([scene])) return reply.code(409).send({ error: DRAMA_REPLAN_MESSAGE });

    const episode = await Episode.findById(scene.episodeId).lean();
    if (!episode) return reply.code(404).send({ error: "Episode not found" });

    const characters = await Character.find({ projectId: scene.projectId, status: "approved" }).lean() as any[];

    try {
      return await withProjectActivity(String(scene.projectId), async () => {
        const slots = input.data.referenceKeys && await resolveSceneShotReferences(scene.projectId, input.data.referenceKeys);
        if (input.data.referenceKeys && !slots) return reply.code(400).send({ error: "มีภาพอ้างอิงที่ใช้ไม่ได้ กรุณาเลือกภาพใหม่" });
        const references = input.data.references && { ...input.data.references, labels: slots!.map(slot => slot.name) };
        const result = await buildShotsForScene(scene, episode, characters, undefined, references);
        const shotCount = await Shot.countDocuments({ sceneId: id });
        return { shotCount, tokensIn: result.tokensIn, tokensOut: result.tokensOut, durationAdjustment: result.durationAdjustment };
      });
    } catch (error) {
      if (error instanceof ShotGenerationError || error instanceof ProjectActivityError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      req.log.error({ err: error, sceneId: id }, "Shot generation failed");
      return reply.code(500).send({ error: `${scene.sceneCode} · บันทึกช็อตไม่สำเร็จ กรุณาลองใหม่อีกครั้ง` });
    }
  });

  // generate dialogue for a shot using LLM
  app.post("/shots/:id/generate-dialogue", async (req, reply) => {
    const { id } = req.params as { id: string };
    const performanceOnly = (req.body as { performanceOnly?: boolean } | undefined)?.performanceOnly === true;
    const target = await Shot.findById(id).select("sceneId episodeId").lean();
    if (!target) return reply.code(404).send({ error: "ไม่พบช็อต" });
    const scene = await Scene.findById(target.sceneId)
      .select("projectId title mood summary estDurationSec dramaBeat sourceRange updatedAt")
      .lean<DialogueScene>();
    if (!scene) return reply.code(404).send({ error: "ไม่พบคลิป" });

    const generate = async () => {
      const shot = await Shot.findById(id).lean<DialogueTarget>();
      if (!shot) return reply.code(404).send({ error: "ไม่พบช็อต" });
      if (performanceOnly && !shot.dialogue.length) {
        return reply.code(409).send({ error: "ช็อตนี้ยังไม่มีบทพูดให้กำกับ" });
      }
      if (!performanceOnly && scene.dramaBeat && shot.dialogue.length) {
        return reply.code(409).send({ error: "ช็อตนี้มีบทพูดแล้ว สามารถแก้ข้อความเดิมได้" });
      }

      const clipShots = scene.dramaBeat || performanceOnly ? await readClipDialogue(shot.sceneId) : [];
      const clipLines = clipShots.flatMap(item => item.dialogue);
      const actionBeats = scene.dramaBeat?.actionOnlyBeats ?? [];
      const clipSpeechRoom = Math.min(scene.estDurationSec ?? 0, DRAMA_MAX_CLIP_SECONDS) - dramaSpeechSeconds(clipLines);
      const reservedActionSec = plannedActionOnlySeconds(actionBeats);
      const speechWithoutOverlap = Math.floor((clipSpeechRoom - reservedActionSec) * 10 + 1e-8) / 10;
      const shotDuration = shot.durationSec ?? 0;
      const durationSec = scene.dramaBeat ? Math.min(shotDuration, Math.floor(clipSpeechRoom * 10 + 1e-8) / 10) : shotDuration;
      if (!performanceOnly && scene.dramaBeat && durationSec <= 0) {
        return reply.code(409).send({ error: "เวลาในช็อตหรือเวลาคลิปหลังหักบทพูดเดิมไม่พอสำหรับบทใหม่" });
      }

      const [bibleCast, episode] = await Promise.all([
        Character.find({ projectId: scene.projectId, ...(scene.dramaBeat && { status: "approved" }) },
          "name aliases role age personality performanceStyle relationships voice.pace voice.accent voice.defaultEmotion voice.speechHabits voice.sampleLines").lean<BibleSpeaker[]>(),
        Episode.findById(shot.episodeId).select("paragraphs").lean<{ paragraphs: { idx: number; text: string }[] }>(),
      ]);
      const names = new Map(bibleCast.map(character => [String(character._id), character.name]));
      const visible = new Set(shot.characterIds.map(String));
      const voiceOnly = new Set(performanceOnly ? shot.dialogue.filter(line => line.audioSource).map(line => String(line.speakerId)) : []);
      const cast = bibleCast.filter(character => visible.has(String(character._id)) || voiceOnly.has(String(character._id)));
      if (!cast.length) return reply.code(409).send({ error: "เลือกช็อตที่มีตัวละครผู้พูดจาก Bible ก่อน" });
      const speakers = new Map(cast.map(character => [character.name, character]));
      const sourceRange = scene.sourceRange;
      const includesParagraph = ({ idx }: { idx: number }) =>
        typeof idx === "number" && idx >= (sourceRange?.fromParagraph ?? 0) && idx <= (sourceRange?.toParagraph ?? Infinity);
      const sceneParagraphs = sourceRange ? (episode?.paragraphs ?? []).filter(includesParagraph) : [];
      const originalLines = sourceRange ? scriptedDramaDialogue(episode?.paragraphs ?? [], bibleCast).filter(includesParagraph) : [];
      const existingDialogue = new Set([
        ...clipLines.map(line => line.lineTh), ...originalLines.map(line => line.lineTh),
      ].filter(isSpokenLine).map(dialogueKey));
      const context = cast.map(({ name, aliases, role, age, personality, performanceStyle, relationships, voice }) => ({
        name, aliases, role, age, personality, performanceStyle,
        relationships: relationships?.map(({ characterId, type, note }) => ({
          character: names.get(String(characterId)), type, note,
        })),
        voice,
      }));
      const savedLines = shot.dialogue.map(line => ({
        speakerName: names.get(String(line.speakerId)), lineTh: line.lineTh, tone: line.tone,
        actionDuringSpeech: line.actionDuringSpeech, audioSource: line.audioSource,
      }));
      const clipTimeline = clipShots.map(item => ({
        order: item.order,
        action: item.action,
        dialogue: item.dialogue.map(line => ({ speaker: names.get(String(line.speakerId)), lineTh: line.lineTh })),
      }));
      const previous = clipShots.find(item => item.order === shot.order - 1);
      const next = clipShots.find(item => item.order === shot.order + 1);
      const DialogueResult = z.object({
        dialoguePurpose: z.string().trim().min(1).optional(),
        acting: z.object({
          emotion: z.string().trim().min(1).max(600),
          performance: z.string().trim().min(1).max(1200),
        }).optional(),
        actionOverlap: z.array(z.object({
          beatNumber: z.number().int().min(1), seconds: z.number().min(0.1).multipleOf(0.1),
        })).default([]),
        dialogue: z.array(z.object({
          speakerName: z.string().trim(),
          lineTh: z.string().trim(),
          tone: z.string().trim().default(""),
          actionDuringSpeech: z.string().trim().max(600).optional(),
        })).min(1),
      }).superRefine(({ dialogue, dialoguePurpose, actionOverlap, acting }, ctx) => {
        if (!dialogue.every(line => speakers.has(line.speakerName) && isSpokenLine(line.lineTh))) {
          ctx.addIssue({ code: "custom", path: ["dialogue"], message: "Use only listed speakers and actual spoken lines." });
        }
        if ((scene.dramaBeat || performanceOnly) && (!acting || !hasSpecificActingCue(acting.emotion) ||
            !hasSpecificActingCue(acting.performance) || dialogue.some(line => !hasSpecificActingCue(line.tone)))) {
          ctx.addIssue({ code: "custom", path: ["acting"], message: "Give the character's reason for feeling this way, playable direction for the shot, and a specific vocal cue for every line." });
        }
        if (performanceOnly) {
          if (actionOverlap.length || dialogue.length !== savedLines.length || dialogue.some((line, index) =>
            line.speakerName !== savedLines[index]?.speakerName || line.lineTh !== savedLines[index]?.lineTh?.trim())) {
            ctx.addIssue({ code: "custom", path: ["dialogue"], message: "Preserve every saved line and its speaker, in order. Change only delivery and performance." });
          }
          return;
        }
        if (!scene.dramaBeat) return;
        const keys = dialogue.map(line => dialogueKey(line.lineTh));
        if (!dialoguePurpose || new Set(keys).size !== keys.length ||
            keys.some(key => existingDialogue.has(key)) || dialogue.some(line => !line.tone)) {
          ctx.addIssue({ code: "custom", path: ["dialogue"], message: "Give each new distinct line a vocal direction and summarize its story purpose." });
        }
        const speech = dramaSpeechSeconds(dialogue);
        if (speech > durationSec + 1e-8) {
          ctx.addIssue({ code: "custom", path: ["timing"], message: `Keep the new dialogue within ${durationSec}s of speech.` });
        }
        const overlapSec = actionOverlap.reduce((sum, item) => sum + item.seconds, 0);
        if (new Set(actionOverlap.map(item => item.beatNumber)).size !== actionOverlap.length ||
            actionOverlap.some(({ beatNumber, seconds }) => !actionBeats[beatNumber - 1] ||
              seconds > actionOutsideDialogueSeconds(actionBeats[beatNumber - 1]) + 1e-8) ||
            overlapSec > Math.ceil(speech * 10 - 1e-8) / 10 + 1e-8 ||
            speech + reservedActionSec - overlapSec > clipSpeechRoom + 1e-8) {
          ctx.addIssue({ code: "custom", path: ["actionOverlap"],
            message: `Only ${Math.max(0, speechWithoutOverlap)}s is available without overlap. Shorten dialogue or allocate enough overlap from compatible numbered actions already in the target shot. Each beat can be listed once and overlap cannot exceed the new speech or the remaining duration of that beat.` });
        }
      });

      const generated = await enqueueAiWork(queues.llm, () => callStructured({
        system: "คุณคือนักเขียนบทและผู้กำกับนักแสดงละครไทย ให้รายละเอียดที่เล่นได้ในเวลาและมุมกล้องที่กำหนด ตอบเป็น JSON เท่านั้น\n\n" + loadPrompt("s3-acting.txt"),
        user: JSON.stringify({
          task: performanceOnly
            ? "ปรับการแสดงร่วมกันของคนในช็อต คัดชื่อผู้พูดและคำพูดทุกคำใน savedLines ตามลำดับ ระบุ acting และปรับ tone กับ actionDuringSpeech ทีละท่อน เก็บการกระทำและปฏิกิริยาของคนพูด คนฟัง และคนอื่นในเฟรมเฉพาะที่มีผลต่อจังหวะ ใส่ actionOverlap เป็น [] คงเวลา กล้อง เหตุการณ์และตำแหน่งต้นช็อตกับท้ายช็อตเดิม หากได้ยินเสียงนอกเฟรม ให้กำกับน้ำเสียงของผู้พูดและเฉพาะพฤติกรรมที่มองเห็นในเฟรม"
            : scene.dramaBeat
            ? `เขียนเฉพาะบทพูดใหม่ของช็อตนี้ให้พูดจบใน ${durationSec} วินาทีและมีน้ำเสียงทุกท่อน เลือกผู้พูดจาก Bible ที่แนบเท่านั้น รักษาข้อเท็จจริงและลำดับเหตุการณ์ของต้นฉบับและช็อตข้างเคียง ไม่ทวนบทที่มีแล้ว ไม่เปิดเผยสิ่งที่ตัวละครยังไม่รู้ พูดระหว่างเคลื่อนไหวได้เมื่อเหมาะสม แผนบทขั้นก่อนเป็นเพียงบริบทและอาจเป็นแผนภาพล้วน ให้สรุป dialoguePurpose ของคลิปหลังเพิ่มบทนี้ โดยคงหน้าที่เดิมส่วนที่ยังสอดคล้อง`
            : "เขียนบทพูด 1–3 ประโยคสำหรับผู้พูดในช็อตและระบุน้ำเสียง",
          bible: context,
          clip: { title: scene.title, mood: scene.mood, summary: scene.summary, entry: scene.dramaBeat?.entry,
            exit: scene.dramaBeat?.exit, previousDialoguePurpose: scene.dramaBeat?.dialoguePurpose },
          timing: scene.dramaBeat && !performanceOnly ? {
            shotDurationSec: shotDuration, maxSpeechSec: durationSec,
            availableWithoutOverlapSec: Math.max(0, Math.min(durationSec, speechWithoutOverlap)),
            actionBeats: actionBeats.map((beat, index) => ({
              beatNumber: index + 1, action: beat.action,
              remainingOutsideSpeechSec: Number(actionOutsideDialogueSeconds(beat).toFixed(1)),
            })),
            instructions: "เมื่อเวลาพูดเกินช่วงว่าง ให้ระบุ actionOverlap เฉพาะช่วงของแอ็กชันที่อยู่ในช็อตนี้และเกิดพร้อมบทใหม่ได้จริง ระบุ beatNumber และจำนวนวินาทีเป็นทศนิยมหนึ่งตำแหน่ง ใช้จังหวะที่เห็นหรือรู้ข้อมูลแล้ว ห้ามพูดถึงสิ่งที่ยังไม่เห็น ห้ามยืมแอ็กชันของช็อตอื่นหรือทับจังหวะที่ต้องเงียบ คงแอ็กชันและเวลาช็อตเดิมทั้งหมด ใช้ [] ถ้าบทพอดีโดยไม่ต้องใช้เวลาร่วม",
          } : { shotDurationSec: shotDuration },
          screenplay: sceneParagraphs.map(({ text }) => text),
          shot: { code: shot.shotCode, order: shot.order, action: shot.action, emotion: shot.emotion,
            narrativePurpose: shot.narrativePurpose, camera: shot.camera, cameraMovement: shot.cameraMovement,
            visibleInShot: shot.characterIds.map(id => names.get(String(id))).filter(Boolean),
            framing: shot.portraitFraming, carryIn: shot.direction?.carryIn, blocking: shot.direction?.blocking,
            endBlocking: shot.direction?.endBlocking, performance: shot.direction?.performance },
          clipTimeline,
          previousPerformance: previous && { emotion: previous.emotion, performance: previous.direction?.performance, endBlocking: previous.direction?.endBlocking },
          nextPerformance: next && { emotion: next.emotion, performance: next.direction?.performance, blocking: next.direction?.blocking },
          ...(performanceOnly && { savedLines }),
          result: { dialoguePurpose: "หน้าที่ของบทพูดในคลิป", acting: { emotion: "อารมณ์และเหตุ", performance: "การเล่นร่วมกันของตัวละครที่มีผลต่อช็อต" },
            dialogue: [{ speakerName: "ชื่อ", lineTh: "บทพูด", tone: "คิวการออกเสียงตามเจตนา", actionDuringSpeech: "การกระทำหรือปฏิกิริยาระหว่างท่อน หรือสตริงว่าง" }], actionOverlap: [] },
        }),
        schema: DialogueResult,
        temperature: 0.7,
      })).catch(error => {
        if ((scene.dramaBeat || performanceOnly) && error instanceof LLMOutputValidationError) {
          checkAiCancellation();
          if (error.issues.some(issue => issue.path[0] === "timing" || issue.path[0] === "actionOverlap")) {
            throw new ShotGenerationError(422, `ช็อตยาว ${shotDuration} วินาที มีเวลาพูดแยกจากแอ็กชัน ${Math.max(0, Math.min(durationSec, speechWithoutOverlap))} วินาที AI ยังจัดให้บทพูดกับแอ็กชันลงจังหวะเดียวกันไม่ได้`);
          }
          if (error.issues.some(issue => issue.path[0] === "acting")) {
            throw new ShotGenerationError(422, "AI ยังให้คิวการแสดงและน้ำเสียงที่ตรงกับบทในช็อตนี้ไม่ได้ กรุณาลองอีกครั้ง");
          }
          throw new ShotGenerationError(422, "AI ยังส่งบทพูดที่ตรงกับผู้พูดและรายละเอียดของช็อตไม่ได้ กรุณาลองอีกครั้ง");
        }
        throw error;
      });
      checkAiCancellation();

      const newLines = generated.data.dialogue.map(line => ({
        speakerId: speakers.get(line.speakerName)!._id,
        lineTh: line.lineTh,
        tone: line.tone,
        ...(line.actionDuringSpeech && { actionDuringSpeech: line.actionDuringSpeech }),
        source: "generated" as const,
        reviewed: false,
      }));
      const acting = generated.data.acting;
      const actingUpdate = acting ? { emotion: acting.emotion, "direction.performance": acting.performance } : {};
      const updated = await Shot.findOneAndUpdate(
        { _id: id, updatedAt: shot.updatedAt ?? null, ...(!performanceOnly && scene.dramaBeat && { "dialogue.0": { $exists: false } }) },
        performanceOnly ? {
          $set: { ...actingUpdate, dialogue: shot.dialogue.map((line, index) => ({
            ...line, tone: generated.data.dialogue[index].tone, actionDuringSpeech: generated.data.dialogue[index].actionDuringSpeech || "",
          })) },
        } : {
          $push: { dialogue: { $each: newLines } }, ...(acting && { $set: actingUpdate }),
        },
        { new: true },
      );
      if (!updated) return reply.code(409).send({ error: "ช็อตเปลี่ยนระหว่างสร้างบทพูด กรุณาตรวจช็อตอีกครั้ง" });

      if (performanceOnly || !scene.dramaBeat) {
        await invalidateShotApproval(shot.sceneId);
        return updated;
      }

      const reconciledLines = clipShots.flatMap(item => String(item._id) === id ? newLines : item.dialogue);
      const overlapByBeat = new Map(generated.data.actionOverlap.map(item => [item.beatNumber, item.seconds]));
      try {
        const saved = await Scene.findOneAndUpdate({ _id: shot.sceneId, updatedAt: scene.updatedAt ?? null }, {
          $set: {
            ...shotDialoguePlan(scene, reconciledLines, names, generated.data.dialoguePurpose),
            ...(overlapByBeat.size && { "dramaBeat.actionOnlyBeats": actionBeats.map((beat, index) => {
              const seconds = overlapByBeat.get(index + 1);
              return seconds ? { ...beat, overlapWithDialogueSec: Number(((beat.overlapWithDialogueSec ?? 0) + seconds).toFixed(1)) } : beat;
            }) }),
            generatedDialogueRemoved: false,
            shotsApproved: false,
            "clips.$[].stale": true,
          },
          $addToSet: { characterIds: { $each: newLines.map(line => line.speakerId) } },
        });
        if (!saved) throw new ShotGenerationError(409, "คลิปเปลี่ยนระหว่างสร้างบทพูด กรุณาตรวจคลิปอีกครั้ง");
      } catch (error) {
        await Shot.findOneAndUpdate({ _id: id, updatedAt: updated.updatedAt }, {
          $set: { dialogue: shot.dialogue, ...(acting && shot.emotion !== undefined && { emotion: shot.emotion }),
            ...(acting && shot.direction && { direction: shot.direction }) },
          ...(acting && (shot.emotion === undefined || !shot.direction) && { $unset: {
            ...(shot.emotion === undefined && { emotion: "" }), ...(!shot.direction && { direction: "" }),
          } }),
        });
        throw error;
      }
      return updated;
    };

    if (!scene.dramaBeat && !performanceOnly) return generate();
    try {
      return await withProjectActivity(String(scene.projectId), () => withDramaShotWork(String(target.episodeId), generate));
    } catch (error) {
      if (error instanceof ShotGenerationError || error instanceof ProjectActivityError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      throw error;
    }
  });

  // mark dialogue reviewed
  app.post("/shots/:id/review-dialogue", async (req, reply) => {
    const { id } = req.params as { id: string };
    const s = await Shot.findByIdAndUpdate(
      id,
      { $set: { "dialogue.$[].reviewed": true } },
      { new: true }
    );
    if (!s) return reply.code(404).send({ error: "Not found" });
    return s;
  });
}
