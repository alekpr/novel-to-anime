import { callStructured, GeminiRequestError, LLMOutputValidationError, type TokenUsage } from "../llm/client.js";
import { checkAiCancellation, enqueueAiWork } from "../llm/aiWork.js";
import { loadPrompt } from "../llm/prompts.js";
import { CameraSetupSchema, ShotListResult, type LLMShotType } from "../schemas/llm.js";
import { z, type RefinementCtx } from "zod";
import type { Types } from "mongoose";
import { Character } from "../models/Character.js";
import { Location } from "../models/Location.js";
import { Episode } from "../models/Episode.js";
import { Scene } from "../models/Scene.js";
import { Shot } from "../models/Shot.js";
import { PropObject } from "../models/PropObject.js";
import { Job } from "../models/Job.js";
import { Project } from "../models/Project.js";
import { queues } from "../queues/jobRunner.js";
import { DRAMA_MAX_CLIP_SECONDS, DRAMA_MIN_CLIP_SECONDS, DRAMA_REPLAN_MESSAGE, alignDramaShotTiming, fitsDramaScene, hasInvalidDramaScenes, isDramaClipDuration, minimumDramaShotDuration, plannedActionOnlySeconds, shotTimeline, type DramaActionBeat } from "../utils/shortDrama.js";
import { dramaSceneTiming } from "../utils/dramaSceneTiming.js";
import { dramaSpeechSeconds, hasScriptStoryContent, hasSpecificActingCue, isImmediateScriptedReply, isOffscreenAudioSource, isSpokenLine, matchScriptedDramaDialogue, plannedDramaDialogue, readScriptDialogue, resolveCastName, resolveScriptedSpeaker, scriptedDramaDialogue, splitMergedDramaDialogue, type AddedDramaLine, type OffscreenAudioSource } from "../utils/dramaDialogue.js";
import { CAMERA_FRAMINGS, CAMERA_MOVEMENTS, cameraAngleFromDirection, cameraDirectionMatchesAngle, cameraMovementFromDirection, DRAMA_CAMERA_ANGLES, DRAMA_CAMERA_LABELS, distinctDramaAngles, fitPortraitFocus,
  isPortraitRatio, portraitFocusCount, type DramaCameraAngle } from "../utils/dramaCamera.js";
import { config } from "../config/index.js";
import { continuesFromNeighbor, readSceneHandoffs } from "./sceneCameraHandoff.js";
import { adjustBoundaryCamera, planShotRepair } from "./shotRepair.js";
import { sceneOutfit, wardrobeFromReferenceEdits, wardrobeReferenceCharacterId, type SceneWardrobe } from "../utils/sceneWardrobe.js";
import { outfitImageKeys } from "../utils/imageReferenceKeys.js";

type SceneLean = Record<string, any>;
type EpisodeLean = Record<string, any>;
type CharLean = Record<string, any>;
type ScriptParagraph = { idx: number; text: string };
type TimedDialogueTurn = Pick<AddedDramaLine, "lineTh" | "audioSource"> & {
  idx: number; speaker: string; source: "original" | "generated"; position?: AddedDramaLine["position"];
};

function sceneScriptParagraphs(scene: SceneLean, episode: EpisodeLean): ScriptParagraph[] {
  if (scene.dramaBeat?.manualInsert) return [];
  const from = scene.sourceRange?.fromParagraph ?? 0;
  const to = scene.sourceRange?.toParagraph ?? Infinity;
  return (episode.paragraphs as ScriptParagraph[]).filter(({ idx }) => idx >= from && idx <= to);
}

type RevisionShot = {
  order: number; durationSec: number; action?: string; camera?: string; cameraMovement?: string; cameraMovementType?: LLMShotType["cameraMovementType"]; narrativePurpose?: string; sfx?: string; direction?: unknown;
  cameraAngle?: DramaCameraAngle; cameraSetup?: unknown; portraitFraming?: unknown; emotion?: string; characterIds?: unknown[]; locationId?: unknown;
  dialogue: { speakerId?: unknown; lineTh?: string; audioSource?: string; source?: string; tone?: string; actionDuringSpeech?: string }[];
};
type ShotRevision = { feedback: string; shots: RevisionShot[]; references?: { labels: string[]; jpeg: string }; referenceKeys?: string[]; durationSec?: number; wardrobe?: SceneWardrobe[] };
const SceneRevisionResult = ShotListResult.extend({
  dialogueChange: z.object({
    kind: z.enum(["add", "edit", "replace"]),
    evidence: z.string().trim().min(1).max(1500),
    speakers: z.array(z.string().trim().min(1)).default([]),
  }).nullish(),
});
type PreparedShotRevision = { shots: LLMShotType[]; note: string; save: () => Promise<void> };
const activeDramaShotWork = new Set<string>();

export class ShotGenerationError extends Error {
  constructor(readonly statusCode: number, message: string, readonly clipProblem = false, readonly tokens?: TokenUsage) {
    super(message);
  }
}

function explainShotValidation(error: LLMOutputValidationError) {
  return [...new Set((error.issues ?? []).map(issue => {
    const { path, message } = issue;
    const shot = typeof path[1] === "number" ? `ช็อต ${path[1] + 1} ` : "";
    if (path.includes("depthOfField")) return `${shot}ขาดคำกำกับระยะชัด`;
    if (path.includes("portraitFraming") || path.includes("framing")) return `${shot}เฟรมแนวตั้งหรือจุดโฟกัสไม่ตรงกับผู้พูด`;
    if (path.includes("cameraAngle")) {
      const handoff = issue.code === "custom" ? issue.params?.cameraHandoff : undefined;
      return `${shot}${typeof handoff === "string" ? handoff : "ข้อมูลมุมกล้องไม่ครบหรือไม่ตรงกับคำอธิบาย"}`;
    }
    if (path.includes("cameraMovement") || path.includes("cameraMovementType")) return `${shot}ข้อมูลการเคลื่อนกล้องไม่ครบหรือขัดกัน`;
    if (path.includes("camera") || path.includes("cameraSetup")) return `${shot}ข้อมูลมุมกล้องหรือเลนส์ขาดหรือขัดกัน`;
    if (path.includes("endBlocking")) return `${shot}ขาดตำแหน่งตัวละครและพร็อพในเฟรมสุดท้าย`;
    if (path.includes("emotion")) return `${shot}ขาดอารมณ์ที่ใช้กำหนดมุมกล้อง`;
    if (/Return only|Remove unplanned dialogue/i.test(message)) return "มีบทพูดนอกแผนจากขั้น Clips";
    if (message.includes("exceeds the 15-second clip limit")) return "บทและการกระทำตามแผนใช้เวลาเกิน 15 วินาที กรุณาแบ่งคลิปใหม่ในขั้น Clips";
    if (/Your shots total|Speech needs|dialogue needs/i.test(message)) return `${shot}เวลาช็อตหรือเวลาพูดไม่พอดีกับแผนคลิป`;
    if (/requested numbered shots/i.test(message)) return "จำนวนช็อตที่ AI ส่งกลับมาไม่ตรงกับรายการที่ขอ";
    if (path.includes("dialogueChange")) return "AI ยังแยกคำกำกับภาพออกจากคำขอแก้บทพูดไม่ชัด";
    if (/supplied replacement dialogue|approved spoken wording/i.test(message)) return "บทพูดที่ AI ส่งกลับมาไม่ตรงกับข้อความที่ต้องใช้";
    if (/silent cutaway/i.test(message)) return `${shot}มีช็อตเงียบคั่นกลางบทสนทนาที่ต้องต่อเนื่อง`;
    if (/requested replacement|requested dialogue edit/i.test(message)) return "AI ยังไม่ได้เปลี่ยนบทพูดตามคำขอ";
    if (path.includes("dialogue") || /required line|spoken line/i.test(message)) return `${shot}บทพูด ผู้พูด หรือแหล่งเสียงไม่ตรงกับแผน`;
    return `${shot}ข้อมูลช็อตไม่ครบตามรูปแบบ`;
  }))].slice(0, 3).join(" · ");
}

const spokenQuote = /([^\r\n]*?)(?:พูดว่า|พูดเป็น|บอกว่า|ตะโกนว่า|สั่งว่า|เปลี่ยนเป็น|แก้เป็น)\s*[:：]?\s*(?:"([^"\r\n]+)"|“([^”\r\n]+)”|‘([^’\r\n]+)’)/gu;

function quotedSpeaker(prefix: string, cast: { name: string; aliases?: string[] }[]) {
  const names = cast.flatMap(character => [character.name, ...(character.aliases ?? [])]
    .filter(Boolean).map(name => ({ name, speaker: character.name }))).sort((a, b) => b.name.length - a.name.length);
  const actor = prefix.trim().replace(/^(?:ให้\s*)?(?:กลุ่ม|ทีม|พวก|เจ้าหน้าที่)?\s*/u, "");
  return (names.find(({ name }) => actor.startsWith(name)) ??
    names.find(({ name }) => prefix.includes(`ให้${name}`) || prefix.includes(`ให้ ${name}`)) ??
    names.find(({ name }) => prefix.trimEnd().endsWith(name)))?.speaker;
}

function requestedDialogueEdit(feedback: string, cast: { name: string; aliases?: string[] }[]) {
  const quotedChanges = [...feedback.matchAll(spokenQuote)];
  if (quotedChanges.length > 1) return;
  const [quoted] = quotedChanges;
  if (quoted && !/เพิ่ม\s*(?:บทพูด|ประโยค|ให้)/u.test(quoted[1])) {
    const speaker = quotedSpeaker(quoted[1], cast);
    const lineTh = (quoted[2] ?? quoted[3] ?? quoted[4]).trim();
    if (speaker && isSpokenLine(lineTh)) return { speaker, lineTh };
  }
  if (/(?:แก้(?:ไข)?|เปลี่ยน|ย่อ|ตัด|ลบ|เขียนใหม่|ไม่ต้องมี|ไม่มี)\s*(?:บทพูด|คำพูด|ประโยคพูด)(?!\s*(?:เพิ่ม|ใหม่|เสริม))/u.test(feedback)) return {};
}

function numberedRevisionShots(feedback: string) {
  const text = feedback.replace(/\\(?=[ \t]*(?:shot|ช็อต)[ \t]*\d)/giu, "\n");
  const headers = [...text.matchAll(/^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?(?:shot|ช็อต)[ \t]*(\d+)(?=[ \t:：.\-)*]|$)[ \t:：.\-)*]*/gimu)];
  return headers.map((header, i) => ({
    order: Number(header[1]),
    direction: text.slice(header.index + header[0].length, headers[i + 1]?.index).trim().replace(/\\$/u, "").trimEnd(),
  }));
}

function suppliedDialogue(text: string, cast: { name: string; aliases?: string[] }[]) {
  const scriptHeading = /(?:^|\n)\s*(?:บทใหม่|บทพูดใหม่|บทพูดทั้งซีน)\s*[:：]/u.test(text);
  return text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).flatMap((line, idx) => {
    const formatted = line.match(/^\*\*([^*:：]+)[:：]\*\*\s*(.+)$/u);
    const tagged = formatted ?? line.match(/^([^:：]+)[:：]\s*(.+)$/u);
    const resolved = tagged && resolveScriptedSpeaker(tagged[1].trim(), cast);
    if (tagged && resolved && cast.some(character => character.name === resolved.speaker) && isSpokenLine(tagged[2])) {
      const content = tagged[2].trim();
      if (!scriptHeading && !formatted && /^(?:เดิน|วิ่ง|หัน|ชะงัก|ก้ม|เงย|ยืน|นั่ง|ถอย|ก้าว|พยักหน้า|มอง|ไม่พูด)/u.test(content)) return [];
      return [{ ...resolved, idx, lineTh: content.replace(/^(?:"(.+)"|“(.+)”|‘(.+)’)$/u, "$1$2$3"), source: "generated" as const }];
    }
    return [];
  });
}

function upstreamStatus(error: unknown) {
  if (error instanceof GeminiRequestError) return error.status;
  if (error && typeof error === "object" && "status" in error && typeof error.status === "number") return error.status;
  return undefined;
}

function isTemporaryUpstreamError(error: unknown): boolean {
  const status = upstreamStatus(error);
  return status === 408 || (status !== undefined && status >= 500) ||
    (error instanceof TypeError && error.message === "fetch failed");
}

function reportShotModelError(error: unknown, sceneCode: string): never {
  checkAiCancellation();
  const status = upstreamStatus(error);
  if (error instanceof LLMOutputValidationError) {
    const details = explainShotValidation(error) || "คำตอบ AI ไม่ครบหรืออ่านเป็นข้อมูลช็อตไม่ได้";
    throw new ShotGenerationError(502, `${sceneCode} · ${details}`, true, error.tokens);
  }
  if (status === 429) {
    throw new ShotGenerationError(429, `${sceneCode} · ผู้ให้บริการ AI จำกัดจำนวนคำขอหรือโควตา กรุณาลองใหม่ภายหลัง`);
  }
  if (status === 401 || status === 403) {
    throw new ShotGenerationError(502, `${sceneCode} · ผู้ให้บริการ AI ปฏิเสธการเข้าถึง กรุณาตรวจการตั้งค่า API`);
  }
  if (isTemporaryUpstreamError(error)) {
    throw new ShotGenerationError(503, `${sceneCode} · ติดต่อ AI ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง`);
  }
  if (error instanceof Error && /^(Gemini blocked prompt|Content filter blocked response)/.test(error.message)) {
    throw new ShotGenerationError(422, `${sceneCode} · ผู้ให้บริการ AI ปฏิเสธการประมวลผลเนื้อหาของซีนนี้`);
  }
  throw new ShotGenerationError(502, `${sceneCode} · ผู้ให้บริการ AI ตอบกลับไม่สำเร็จ กรุณาลองใหม่อีกครั้ง`);
}

export async function withDramaShotWork<T>(episodeId: string, work: () => Promise<T>) {
  if (activeDramaShotWork.has(episodeId)) {
    throw new ShotGenerationError(409, "ตอนนี้กำลังสร้างหรืออนุมัติช็อต กรุณารอให้งานปัจจุบันเสร็จก่อน");
  }
  activeDramaShotWork.add(episodeId);
  try {
    return await work();
  } finally {
    activeDramaShotWork.delete(episodeId);
  }
}

export function buildShotsForScene(
  scene: SceneLean,
  episode: EpisodeLean,
  characters: CharLean[],
  prevSummary?: string,
  references?: { labels: string[]; jpeg: string },
) {
  const generate = () => generateShotsForScene(scene, episode, characters, prevSummary, undefined, false, references);
  return scene.dramaBeat ? withDramaShotWork(String(scene.episodeId), generate) : generate();
}

export async function prepareShotRevision(scene: SceneLean, episode: EpisodeLean, characters: CharLean[],
  feedback: string, references?: ShotRevision["references"], referenceKeys?: string[], durationSec?: number, editedOutfitIds: string[] = []) {
  if (durationSec !== undefined && (!scene.dramaBeat || !isDramaClipDuration(durationSec))) {
    throw new ShotGenerationError(400, "ระบุเวลารวมระหว่าง 4–15 วินาทีเต็ม");
  }
  const editedIds = new Set(editedOutfitIds);
  const selectedCast = (referenceKeys ?? []).map(wardrobeReferenceCharacterId);
  if (editedIds.size && (!scene.dramaBeat || !referenceKeys || [...editedIds].some(id =>
    !characters.some(character => String(character._id) === id && !character.singleImageReference && character.outfits?.length) ||
    selectedCast.filter(characterId => characterId === id).length > 1))) {
    throw new ShotGenerationError(400, "ตรวจชุดที่เลือกในภาพอ้างอิงอีกครั้ง");
  }
  const wardrobe = editedIds.size
    ? wardrobeFromReferenceEdits(characters.map(character => ({ ...character, _id: character._id })),
      scene.dramaBeat.wardrobe ?? [], referenceKeys ?? [], editedIds)
    : undefined;
  const shots = await Shot.find({ sceneId: scene._id }).sort({ order: 1 })
    .select("order durationSec action camera cameraMovement cameraMovementType narrativePurpose sfx cameraAngle cameraSetup portraitFraming emotion direction characterIds locationId dialogue").lean<RevisionShot[]>();
  if (!shots.length) throw new ShotGenerationError(409, "สร้างช็อตของซีนนี้ก่อน");
  const { revision } = await generateShotsForScene(scene, episode, characters, undefined, {
    feedback, shots, references, referenceKeys, durationSec, wardrobe,
  });
  return revision!;
}

export async function refreshFollowingDramaClipOffsets(episodeId: unknown, changedOrder: number, removedSceneId?: string) {
  const scenes = await Scene.find({ episodeId }).sort({ order: 1 }).select("_id order estDurationSec dramaBeat clips.startOffsetSec")
    .lean<{ _id: Types.ObjectId; order: number; estDurationSec?: number; dramaBeat?: unknown; clips?: { startOffsetSec?: number }[] }[]>();
  let offset = 0;
  const updates = scenes.flatMap(scene => {
    if (String(scene._id) === removedSceneId) return [];
    const startOffsetSec = offset;
    offset += scene.estDurationSec ?? 0;
    if (scene.order <= changedOrder || !scene.dramaBeat || !scene.clips?.some(clip => clip.startOffsetSec !== startOffsetSec)) return [];
    return [{ updateOne: { filter: { _id: scene._id },
      update: { $set: { "clips.$[].startOffsetSec": startOffsetSec } }, timestamps: false } }];
  });
  if (updates.length) await Scene.bulkWrite(updates);
}

async function generateShotsForScene(
  scene: SceneLean,
  episode: EpisodeLean,
  characters: CharLean[],
  prevSummary?: string,
  revision?: ShotRevision,
  preserveSavedDialogue = false,
  generationReferences?: { labels: string[]; jpeg: string },
): Promise<{ sceneSummary: string; tokensIn: number; tokensOut: number; durationAdjustment?: { fromSec: number; toSec: number }; revision?: PreparedShotRevision }> {
  const shortDrama = !!scene.dramaBeat;
  const plannedDurationSec = scene.estDurationSec ?? 30;
  if (hasInvalidDramaScenes([scene])) throw new Error(DRAMA_REPLAN_MESSAGE);
  const useGemini = config.llm.provider === "gemini";
  const [{ previous, next }, project, insertedLocation] = await Promise.all([
    readSceneHandoffs({ episodeId: scene.episodeId, order: scene.order, locationId: scene.locationId, timeOfDay: scene.timeOfDay,
      dramaBeat: scene.dramaBeat, characterIds: scene.characterIds }, episode),
    Project.findById(scene.projectId).select("styleGuide.aspectRatio").lean<{ styleGuide?: { aspectRatio?: string } }>(),
    scene.dramaBeat?.manualInsert && scene.locationId
      ? Location.findById(scene.locationId).select("name locationBlock").lean<{ name: string; locationBlock?: string }>()
      : undefined,
  ]);
  const aspectRatio = project?.styleGuide?.aspectRatio ?? (shortDrama ? "9:16" : "16:9");
  const portrait = isPortraitRatio(aspectRatio);
  const dialogueBudgetSec = scene.dramaBeat?.dialogueBudgetSec as number | undefined;
  const previousSummary = (previous?.crossEpisode ? previous.summary : prevSummary ?? previous?.summary) ?? episode.summary ?? "";

  const charactersById = new Map(characters.map(character => [String(character._id), character]));
  const savedCastIds = (scene.characterIds ?? []) as Types.ObjectId[];
  const initialCastIds = revision && shortDrama ? [...new Set([
    ...(revision.shots.some(shot => Array.isArray(shot.characterIds))
      ? revision.shots.flatMap(shot => shot.characterIds ?? []) : savedCastIds).map(String),
    ...revision.shots.flatMap(shot => shot.dialogue.flatMap(line => line.speakerId ? [String(line.speakerId)] : [])),
  ])] : savedCastIds.map(String);
  const existingCast = new Set(initialCastIds);
  const referencedCast = new Set(revision?.referenceKeys?.map(wardrobeReferenceCharacterId));
  const excludedCast = new Set<string>();
  if (revision && shortDrama) {
    const requests = [...revision.feedback.matchAll(/(?:ไม่ต้องมี|ไม่ให้มี|ไม่เอา|เอาออกทั้งซีน[:：]?|ตัดตัวละคร|ไม่มี)\s*([^\r\n]{1,100})/gu)];
    for (const character of characters) {
      if ([character.name, ...(character.aliases ?? [])].some(name => name?.trim() && requests.some(match => match[1].startsWith(name)))) {
        excludedCast.add(String(character._id));
      }
    }
  }
  const sceneChars = initialCastIds.flatMap(id => !excludedCast.has(id) ? charactersById.get(id) ?? [] : []);
  if (revision) sceneChars.push(...characters.filter(character => {
    const id = String(character._id);
    return !existingCast.has(id) && !excludedCast.has(id) && (referencedCast.has(id) ||
      [character.name, ...(character.aliases ?? [])].some(name => name?.trim() && revision.feedback.includes(name)));
  }));
  let dialoguePurpose = scene.dramaBeat?.dialoguePurpose as string | undefined;
  // Older plans had no dialogue marker. Give the first scene with approved cast a spoken beat.
  if (shortDrama && !scene.dramaBeat.timingOnly && dialoguePurpose === undefined && sceneChars.length) {
    const firstCastScene = await Scene.findOne({
      episodeId: scene.episodeId,
      dramaBeat: { $exists: true },
      characterIds: { $in: characters.map(character => character._id) },
    }).sort({ order: 1 }).select("_id").lean();
    if (String(firstCastScene?._id) === String(scene._id)) {
      dialoguePurpose = "ใช้คำพูดสั้น ๆ ขยับเหตุการณ์สำคัญของซีน";
    }
  }
  if (dialoguePurpose && !sceneChars.length) {
    throw new ShotGenerationError(409, `${scene.sceneCode} · เพิ่มตัวละครที่อนุมัติในซีนที่ต้องมีบทพูดก่อน`, true);
  }

  const charMap = new Map((shortDrama ? sceneChars : characters).map((c) => [c.name, c]));
  const wardrobeChoices = new Map((revision?.wardrobe ?? (scene.dramaBeat?.wardrobe ?? []) as SceneWardrobe[])
    .map(choice => [String(choice.characterId), choice]));
  const wardrobe = shortDrama ? sceneChars.flatMap(character => {
    const id = String(character._id);
    const saved = wardrobeChoices.get(id);
    const outfit = sceneOutfit({ ...character, _id: character._id }, saved).outfit;
    if (saved?.outfitKey && !outfit) throw new ShotGenerationError(409, `ไม่พบชุด ${saved.outfit} กรุณาตรวจชุดที่เลือกในซีน`);
    return outfit ? [{ character: character.name, outfit: outfit.name, description: outfit.outfitPrompt || outfit.description }] : [];
  }) : [];
  const outfitChanges = ((scene.dramaBeat?.outfitChanges ?? []) as { characterId: unknown; fromKey: string; toKey: string }[]).map(change => {
    const character = charactersById.get(String(change.characterId));
    const keys = character ? outfitImageKeys({ ...character, _id: String(character._id) }) : [];
    const from = keys.indexOf(change.fromKey), to = keys.indexOf(change.toKey);
    if (!character || from < 0 || to < 0 || from === to) throw new ShotGenerationError(409, "ตรวจชุดก่อนและหลังเปลี่ยนในซีนอีกครั้ง");
    return { character: character.name, from: character.outfits[from], to: character.outfits[to] };
  });
  const approvedCast = [...charMap.values()].map(c => ({ name: c.name as string, aliases: c.aliases as string[] | undefined }));

  // Gemini: ใช้ CHAR_N | DeepSeek: ใช้ชื่อจริง
  const charIndexMap = new Map(sceneChars.map((c, i) => [c.name as string, `CHAR_${i + 1}`]));
  const charReverseMap = new Map(sceneChars.map((c, i) => [`CHAR_${i + 1}`, c.name as string]));
  const characterTokens = [...charIndexMap].sort(([a], [b]) => b.length - a.length);
  const toPromptNames = (value: string) => useGemini
    ? characterTokens.reduce((text, [name, token]) => text.split(name).join(token), value)
    : value;
  const toCharacterName = (ref: string) => charReverseMap.get(ref.trim().toUpperCase()) ?? resolveCastName(ref, approvedCast) ?? ref.trim();
  const replaceChar = (text: string) => useGemini
    ? text.replace(/CHAR_\d+/g, token => charReverseMap.get(token) ?? token)
    : text;
  const handoffText = (neighbor: typeof previous, includeFrame = true) => neighbor
    ? [neighbor.sceneCode, neighbor.angle, neighbor.camera, includeFrame ? neighbor.frame : undefined]
      .filter((value): value is string => !!value).map(toPromptNames).join(" | ")
    : "none";
  const boundaryAngles = (angle?: DramaCameraAngle) => angle
    ? DRAMA_CAMERA_ANGLES.filter(candidate => distinctDramaAngles(candidate, angle)) : undefined;
  const openingAngles = boundaryAngles(previous?.angle);
  const closingAngles = boundaryAngles(next?.angle);
  const singleShotAngles = openingAngles && closingAngles
    ? openingAngles.filter(angle => closingAngles.includes(angle)) : undefined;
  const continuing = continuesFromNeighbor(scene, previous);
  const insertedExit = scene.dramaBeat?.manualInsert && next && continuesFromNeighbor(next, scene) ? next.frame : undefined;
  const openingHandoff = continuing ? `Same-place, same-time opening: match the final physical blocking of ${previous?.sceneCode ?? "the previous clip"}${previous?.crossEpisode ? " at the end of the previous episode" : ""}.
Previous ending state: ${toPromptNames(previous?.endBlocking ?? scene.dramaBeat?.entry ?? "Hold the continuing characters in their final positions.")}
At the first instant, preserve the actors' positions relative to landmarks, distance, posture, eyelines and held props. Change viewpoint on the same side of the axis. Continue the action already in progress or the next reply from there. Do not replay an entrance or approach.` : "";

  const charContext = toPromptNames(JSON.stringify(sceneChars.map(character => ({
    name: character.name,
    personality: character.personality,
    performanceStyle: character.performanceStyle,
    speechHabits: character.voice?.speechHabits,
    voice: character.voice && { pace: character.voice.pace, defaultEmotion: character.voice.defaultEmotion, pitch: character.voice.pitch, timbre: character.voice.timbre, accent: character.voice.accent },
    ...(shortDrama && {
      pace: character.voice?.pace,
      sampleLines: character.voice?.sampleLines?.slice(0, 2),
      relationships: (character.relationships as { characterId?: unknown; type?: string; note?: string }[] | undefined)
        ?.flatMap(({ characterId, type, note }) => {
          const other = sceneChars.find(item => String(item._id) === String(characterId));
          return other ? [{ character: other.name, type, note }] : [];
        }),
    }),
  }))));

  const override = scene.scriptOverride as { action: string; dialogue: { speakerName: string; lineTh: string; audioSource?: OffscreenAudioSource }[]; actionSeconds?: number } | undefined;
  const overrideParagraphs = override ? [{ idx: 0, text: override.action }, ...override.dialogue.map((line, index) => ({ idx: index + 1, text: `${line.speakerName}: ${line.lineTh}` }))] : undefined;
  const sceneParagraphs = overrideParagraphs ?? sceneScriptParagraphs(scene, episode);
  const script = shortDrama && (override || !scene.dramaBeat?.manualInsert) ? readScriptDialogue(overrideParagraphs ?? episode.paragraphs,
    characters.map(character => ({ name: character.name as string, aliases: character.aliases as string[] | undefined }))) : undefined;
  const paragraphIds = new Set(sceneParagraphs.map(paragraph => paragraph.idx));
  const scriptedLines = override ? override.dialogue.map((line, index) => ({ idx: index + 1, speaker: line.speakerName, lineTh: line.lineTh, audioSource: line.audioSource }))
    : script?.turns.filter(turn => paragraphIds.has(turn.idx)) ?? [];
  const scriptedParagraphs = new Set(scriptedLines.map(line => line.idx));
  const spokenOnly = new Set<number>();
  const sceneText = sceneParagraphs.flatMap(paragraph => {
    const text = script ? (script.narrativeByParagraph.get(paragraph.idx) ?? []).join("\n").trim() : paragraph.text;
    if (!text && scriptedParagraphs.has(paragraph.idx)) spokenOnly.add(paragraph.idx);
    return text ? [`[${paragraph.idx}] ${text}`] : [];
  }).join("\n\n");
  const priorShots = revision?.shots ?? (!scene.scriptNeedsShots && (preserveSavedDialogue || scene.dramaBeat?.dialogueFromShots)
    ? await Shot.find({ sceneId: scene._id }).sort({ order: 1 }).select("order dialogue locationId").lean<Pick<RevisionShot, "order" | "dialogue" | "locationId">[]>()
    : undefined);
  const savedDialogueShots = revision || (!scene.scriptNeedsShots && (scene.dramaBeat?.dialogueFromShots || scene.generatedDialogueRemoved)) ||
    priorShots?.some(shot => shot.dialogue?.some(line => isSpokenLine(line.lineTh))) ? priorShots : undefined;
  const baselineDialogue = savedDialogueShots ? savedDialogueShots.flatMap(shot => shot.dialogue.flatMap(line => isSpokenLine(line.lineTh) &&
    !excludedCast.has(String(line.speakerId)) ? [{
    idx: shot.order * 2, speaker: charactersById.get(String(line.speakerId))?.name as string ?? "ผู้พูดที่ไม่ได้อนุมัติ",
    lineTh: line.lineTh, audioSource: isOffscreenAudioSource(line.audioSource) ? line.audioSource :
      shortDrama && shot.locationId && String(shot.locationId) !== String(scene.locationId) ? "phone" as const : undefined,
    source: line.source === "generated" ? "generated" as const : "original" as const,
  }] : [])) : shortDrama ? plannedDramaDialogue(scriptedLines.map(line => ({
    ...line, ...resolveScriptedSpeaker(line.speaker, approvedCast),
  })), (override ? [] : (scene.dramaBeat.addedDialogue ?? []) as AddedDramaLine[]).map(line => ({ ...line, speakerName: toCharacterName(line.speakerName) })))
    .map(line => override ? { ...line, source: "generated" as const } : line) : [];
  const actionParagraphs = new Set(savedDialogueShots ? [] : sceneParagraphs.flatMap(({ idx, text }) =>
    !scriptedParagraphs.has(idx) && hasScriptStoryContent(text) ? [idx] : []));
  const numberedShots = revision ? numberedRevisionShots(revision.feedback) : [];
  const countInstruction = revision?.feedback.match(/(?:จำนวน(?:ช็อต)?(?:เป็น)?|(?:ลด|เพิ่ม)เหลือ|(?:ขอ|ให้มี|เปลี่ยนเป็น|แบ่งเป็น|เหลือ|ทั้งหมด))\s*(\d+)\s*(?:ช็อต|shots?\b)/iu);
  const statedCount = countInstruction ? Number(countInstruction[1]) : undefined;
  const completeNumberedPlan = numberedShots.length > 0 && numberedShots.every(({ order }, i) => order === i + 1) &&
    (numberedShots.length > 1 || statedCount === 1);
  const requestedShotCount = completeNumberedPlan ? numberedShots.length : statedCount;
  if (completeNumberedPlan && statedCount !== undefined && statedCount !== numberedShots.length) {
    throw new ShotGenerationError(400, "จำนวนช็อตที่ขอกับรายการ Shot ที่เขียนไว้ไม่ตรงกัน");
  }
  if (statedCount === 0 || (numberedShots.length > 1 && numberedShots[0].order === 1 && !completeNumberedPlan)) {
    throw new ShotGenerationError(400, "ตรวจเลขช็อตให้เรียงต่อกันจาก 1");
  }
  const pinnedDialogue = numberedShots.flatMap(({ order, direction }) => [...direction.matchAll(spokenQuote)].flatMap(match => {
    if (/(?:หลังจาก|ตัดหลัง|ก่อนที่|ตัดก่อน)/u.test(match[1])) return [];
    const lineTh = (match[2] ?? match[3] ?? match[4]).trim();
    return isSpokenLine(lineTh) ? [{ order, lineTh, speaker: quotedSpeaker(match[1], approvedCast) }] : [];
  }));
  const replacement = revision ? suppliedDialogue(revision.feedback, approvedCast) : [];
  const pinnedEdit = pinnedDialogue.length === 1 && pinnedDialogue[0].speaker ? pinnedDialogue[0] : undefined;
  const requestedEdit = !replacement.length && revision ? pinnedEdit ?? requestedDialogueEdit(revision.feedback, approvedCast) : undefined;
  const repeatsSavedLine = requestedEdit?.lineTh && baselineDialogue.some(line =>
    line.speaker === requestedEdit.speaker && line.lineTh.normalize("NFC") === requestedEdit.lineTh.normalize("NFC"));
  const dialogueEdit = repeatsSavedLine ? undefined : requestedEdit;
  const allowsDialogueAddition = !!revision && /(?<!ไม่)(?<!ห้าม)(?:เพิ่ม\s*(?:บทพูด|คำพูด|ประโยค)|เพิ่มให้[^\r\n]{0,40}?(?:พูด|ถาม|ตอบ|ตะโกน))/u.test(revision.feedback);
  const exactLine = dialogueEdit?.speaker && dialogueEdit.lineTh ? { speaker: dialogueEdit.speaker, lineTh: dialogueEdit.lineTh } : undefined;
  const sameSpeaker = exactLine ? baselineDialogue.filter(line => line.speaker === exactLine.speaker) : [];
  const replaceTurn = sameSpeaker.length === 1 ? sameSpeaker[0] : undefined;
  const requiredDialogue = replacement.length ? replacement : !dialogueEdit ? baselineDialogue : exactLine
    ? (replaceTurn ? baselineDialogue.map(line => line === replaceTurn
      ? { ...line, lineTh: exactLine.lineTh, source: "generated" as const } : line)
      : baselineDialogue.filter(line => line.speaker !== exactLine.speaker))
    : [];
  const dialogueSignature = (lines: readonly { speaker: string; lineTh: string }[]) =>
    JSON.stringify(lines.map(line => [line.speaker, line.lineTh.trim().normalize("NFC")]));
  const sameTurn = (a: { speaker: string; lineTh: string }, b: { speaker: string; lineTh: string }) =>
    a.speaker === b.speaker && a.lineTh.trim().normalize("NFC") === b.lineTh.trim().normalize("NFC");
  const allowsSilentEdit = revision && /(?:ตัด|ลบ|ไม่มี|ไม่ต้องมี)\s*(?:บทพูด|คำพูด|ประโยคพูด)/u.test(revision.feedback);
  function validateDialogueEdit(spoken: { speaker: string; lineTh: string; source: string; audioSource?: unknown }[], ctx: RefinementCtx) {
    if (replacement.length) {
      if (spoken.length !== replacement.length || replacement.some((line, i) =>
        !sameTurn(line, spoken[i]) || spoken[i].source !== "generated" || spoken[i].audioSource !== line.audioSource)) {
        ctx.addIssue({ code: "custom", path: ["shots"], message:
          "Use exactly the supplied replacement dialogue in order, with its exact wording, speakers and audio sources. Mark each new line as generated." });
      }
      return;
    }
    if (!dialogueEdit) return;
    const issue = () => ctx.addIssue({ code: "custom", path: ["shots"], message:
      "Apply the requested dialogue edit. Include the exact requested replacement when supplied, omit the superseded line, and preserve unrelated dialogue." });
    if (exactLine) {
      if (!spoken.some(line => line.source === "generated" && sameTurn(line, exactLine)) ||
          (replaceTurn && !sameTurn(replaceTurn, exactLine) && matchScriptedDramaDialogue([replaceTurn], spoken))) issue();
    } else if (dialogueSignature(spoken) === dialogueSignature(baselineDialogue) ||
        (!spoken.length && baselineDialogue.length > 0 && !allowsSilentEdit)) issue();
  }
  const unresolvedSpeakers = [...new Set(requiredDialogue.filter(line => !charMap.has(line.speaker)).map(line => line.speaker))];
  if (unresolvedSpeakers.length) {
    throw new ShotGenerationError(409, `${scene.sceneCode} · จับคู่ผู้พูด ${unresolvedSpeakers.join(", ")} กับตัวละครที่อนุมัติในคลิปไม่ได้ กรุณาตรวจรายชื่อตัวละครหรือชื่อเรียกอื่นใน Bible`, true);
  }
  const requiredSpeechSec = dramaSpeechSeconds(exactLine && !replaceTurn ? [...requiredDialogue, exactLine] : requiredDialogue);
  const callerLocations = shortDrama && [...baselineDialogue, ...requiredDialogue].some(line => line.audioSource === "phone")
    ? await Location.find({ projectId: scene.projectId, status: "approved" }).select("name").lean<{ _id: Types.ObjectId; name: string }[]>() : [];
  const callerLocationsByName = new Map(callerLocations.filter(({ _id }) => String(_id) !== String(scene.locationId)).map(location => [location.name, location]));
  if (savedDialogueShots && !requiredDialogue.length) dialoguePurpose = undefined;
  if (dialogueEdit && !exactLine) dialoguePurpose = undefined;
  const storedActionOnlyBeats = (override ? [{ paragraph: 0, action: override.action, seconds: override.actionSeconds ?? 0 }] : scene.dramaBeat?.actionOnlyBeats ?? []) as DramaActionBeat[];
  const actionOnlyBeats = savedDialogueShots || scene.dramaBeat?.adaptedTiming
    ? storedActionOnlyBeats : storedActionOnlyBeats.filter(beat => !spokenOnly.has(beat.paragraph));
  const actionOnlySec = revision ? 0 : plannedActionOnlySeconds(actionOnlyBeats);
  const plannedSpeechSec = revision && !replacement.length && !exactLine ? 0 :
    requiredDialogue.length ? requiredSpeechSec : dialoguePurpose ? dialogueBudgetSec ?? 0 : 0;
  const minimumPlanSec = dramaSceneTiming(plannedSpeechSec, actionOnlySec).minimumSec;
  const writtenDuration = shortDrama && revision?.feedback.match(/(?:รวม(?:ทั้งหมด)?|ความยาว(?:รวม)?|เวลารวม)\s*(?:เป็น|ที่)?\s*(\d+)\s*วินาที/u);
  const adaptedDuration = !revision && scene.dramaBeat?.adaptedTiming ? plannedDurationSec : undefined;
  const explicitDuration = revision?.durationSec ?? (writtenDuration ? Number(writtenDuration[1]) : adaptedDuration);
  if (explicitDuration !== undefined && !isDramaClipDuration(explicitDuration)) {
    throw new ShotGenerationError(400, "ระบุเวลารวมระหว่าง 4–15 วินาทีเต็ม");
  }
  const flexibleDuration = shortDrama && !!revision && explicitDuration === undefined;
  const revisionTime = flexibleDuration
    ? `Choose a whole-second duration from ${Math.max(DRAMA_MIN_CLIP_SECONDS, minimumPlanSec)} to ${DRAMA_MAX_CLIP_SECONDS}s based on the requested action, performance, slow motion and dialogue. The old runtime is context; it can be shorter or longer.`
    : "";
  const sceneDurationSec = explicitDuration ?? (flexibleDuration ? Math.max(DRAMA_MIN_CLIP_SECONDS, minimumPlanSec) :
    shortDrama ? Math.max(plannedDurationSec, minimumPlanSec) : plannedDurationSec);
  if (explicitDuration !== undefined && minimumPlanSec > explicitDuration) {
    throw new ShotGenerationError(409, `${scene.sceneCode} · บทและการกระทำตามแผนต้องใช้เวลาอย่างน้อย ${minimumPlanSec} วินาที`, true);
  }
  if (requestedShotCount && shortDrama && requestedShotCount * 0.5 > (flexibleDuration ? DRAMA_MAX_CLIP_SECONDS : sceneDurationSec)) {
    throw new ShotGenerationError(409, `${scene.sceneCode} · ${requestedShotCount} ช็อตต้องใช้เวลาอย่างน้อย ${requestedShotCount * 0.5} วินาที`, true);
  }
  if (shortDrama && sceneDurationSec > DRAMA_MAX_CLIP_SECONDS) {
    throw new ShotGenerationError(409, `${scene.sceneCode} · บทและการกระทำตามแผนต้องใช้เวลาอย่างน้อย ${sceneDurationSec} วินาที เกินเพดาน ${DRAMA_MAX_CLIP_SECONDS} วินาที กรุณาแบ่งคลิปใหม่ในขั้น Clips`, true);
  }
  const maxSpeech = (duration: number) => Math.round((duration - actionOnlySec) * 10) / 10;
  const speechAllowance = (duration: number) => revision || requiredDialogue.length
    ? maxSpeech(duration) : Math.min(maxSpeech(duration), dialogueBudgetSec ?? maxSpeech(sceneDurationSec));

  const charNameField = useGemini ? `"characterNames": ["CHAR_1"]` : `"characterNames": ["ชื่อตัวละคร"]`;
  const speakerField = useGemini ? `"speakerName": "CHAR_1"` : `"speakerName": "ชื่อตัวละคร"`;

  // ดึง props ของ project
  const sceneProps = await PropObject.find({ projectId: scene.projectId, referenceOnly: { $ne: true } }, { name: 1 }).lean() as unknown as Array<{ name: string }>;
  const propContext = sceneProps.length > 0 ? sceneProps.map(p => `- ${p.name}`).join("\n") : "(none)";

  const revisionContext = revision ? revision.shots.map(({ dialogue, characterIds, cameraSetup, locationId, ...shot }) => ({
    ...shot,
    cameraSetup: CameraSetupSchema.safeParse(cameraSetup).data,
    phoneCallerLocation: [...callerLocationsByName.values()].find(location => String(location._id) === String(locationId))?.name,
    visible: characterIds?.map(id => charactersById.get(String(id))?.name).filter(Boolean),
    dialogue: dialogue.map(line => ({ speaker: charactersById.get(String(line.speakerId))?.name,
      ...(!shortDrama && { lineTh: line.lineTh, source: line.source ?? "original", audioSource: line.audioSource }),
      tone: line.tone, actionDuringSpeech: line.actionDuringSpeech })),
  })) : undefined;
  const userPrompt = `
${revision ? `## Whole-clip revision
Feedback: ${toPromptNames(revision.feedback)}
Review all existing shots and design a complete replacement. ${requestedShotCount
    ? `Return exactly ${requestedShotCount} requested numbered shots in order. For a complete numbered shot list, each instruction belongs to its own shot. Keep those cuts and design cinematic framing, camera movement, foreground and depth around the requested action. Play simultaneous action and speech within that shot.\n${completeNumberedPlan ? numberedShots.map(({ order, direction }) => `Shot ${order}: ${toPromptNames(direction)}`).join("\n") : ""}`
    : "Merge or split shots as necessary and use consecutive order numbers starting at 1."} Reconsider the saved angles and moves when the feedback calls for a different visual approach. ${revisionTime || "Use the supplied clip duration."} ${replacement.length
  ? 'The user supplied a complete new dialogue list. Use only those exact lines, in order, with source: "generated".'
  : dialogueEdit
  ? `Apply the user's dialogue edit. Old lines shown below are context. Only the required list is locked. Replace or remove requested lines, and keep unrelated dialogue. Mark changed or new lines as source: "generated".${exactLine ? ` Include this exact requested replacement as its own spoken line, without paraphrasing or retaining the line it replaces: ${JSON.stringify({ ...exactLine, speaker: toPromptNames(exactLine.speaker), lineTh: toPromptNames(exactLine.lineTh) })}.` : ""}`
  : 'Keep all recorded lines in the same order with their wording, source and audio source unless the user asks for a dialogue change. Interpret free-form feedback directly. A spoken quote or a plain-language instruction about what a character should say can be a dialogue change. An existing line mentioned as a cue to cut, move or act is not a dialogue change. When you infer a requested dialogue change, return dialogueChange with kind ("add", "edit", or "replace"), evidence (a verbatim excerpt from Feedback), and speakers (approved names whose existing dialogue should change for "edit"). Use "replace" only for an explicitly requested whole new script. Keep unaffected lines and mark changes or additions as generated. Omit dialogueChange for visual edits or instructions to keep speech. Use exact wording when the user supplies it.'} Keep the action and blocking at clip boundaries physically continuous, and revise internal action as requested. Plan speech and motion together. In sceneSummary explain briefly in Thai what changed.
${pinnedDialogue.length ? `Copy each of these spoken lines verbatim into the specified shot, with the given speaker when supplied. Do not move it to a different shot: ${toPromptNames(JSON.stringify(pinnedDialogue))}` : ""}
${revision.references ? `Use only the deliberately selected reference images in the numbered sheet. Their visual details take precedence over old shot notes for the matching person, set or prop. A reference may establish physical placement, for example which seat each person occupies, without dictating the filming angle. If the request only adds visual references, carry over each compatible shot's camera, lens, framing and depth of field. If you change a shot, give a complete cameraSetup with focalLengthMm, framing and depthOfField. Tiles in order: ${JSON.stringify(revision.references.labels)}. Do not add picture tags to the shot descriptions.`
  : revision.referenceKeys ? "The user selected zero images. Plan from the script and feedback without a visual reference." : ""}
${revision.referenceKeys ? "Keep the script and physical handoff. Treat old shot notes as continuity context only. Do not carry over wardrobe, set decoration or prop appearance solely from notes about an unselected image." : ""}
Current shot context: ${toPromptNames(JSON.stringify(revisionContext))}` : ""}
## Scene: ${scene.sceneCode}
${excludedCast.size ? `The user removed these characters from this clip. Do not show them, give them lines, or describe them in the new shot plan: ${[...excludedCast].map(id => charactersById.get(id)?.name).join(", ")}.` : ""}
${wardrobe.length ? `Use the selected or automatic Bible wardrobe for this clip: ${toPromptNames(JSON.stringify(wardrobe))}. For any listed outfit change, this is the starting outfit only.` : ""}
${outfitChanges.length ? `The following characters change clothing during this clip. Each is the SAME person in both outfits: ${toPromptNames(JSON.stringify(outfitChanges))}. Place the transformation according to the story; show the start and end state clearly, and carry the intermediate state across any cut. Do not invent a change time if the script is ambiguous; report uncertainty in sceneSummary.` : ""}
TimeOfDay: ${scene.timeOfDay ?? ""} | Existing director's mood note: ${scene.mood ?? ""} | Frame: ${aspectRatio} | ${flexibleDuration ? `Previous duration: ${plannedDurationSec}s (context)` : `Total duration: ${shortDrama ? sceneDurationSec : scene.estDurationSec ?? 30}s`}
${shortDrama ? `Beat: ${toPromptNames(scene.summary ?? "")}
${scene.dramaBeat.adaptationNote ? `Story adjustment: ${toPromptNames(scene.dramaBeat.adaptationNote)}. Split into shots at distinct actions or reveals when it makes the beat clearer. Stay within the clip duration and keep immediate replies together.` : ""}
${insertedLocation ? `Setting from Bible: ${toPromptNames([insertedLocation.name, insertedLocation.locationBlock].filter(Boolean).join(" · "))}` : ""}
${continuing ? openingHandoff : scene.dramaBeat.entry ? `Start frame: ${toPromptNames(scene.dramaBeat.entry)}` : ""}
${scene.dramaBeat.cutFromPrevious?.cue ? `Opening cut cue (${scene.dramaBeat.cutFromPrevious.kind}): ${toPromptNames(scene.dramaBeat.cutFromPrevious.cue)}. Play this as the opening image or sound, without an extra hold.` : ""}
${scene.dramaBeat.exit ? `End frame: ${toPromptNames(scene.dramaBeat.exit)}` : ""}
${insertedExit ? `For this inserted clip, finish in a physical state that leads directly into the existing next opening: ${toPromptNames(insertedExit)}. Show only the events of this clip.` : ""}
${actionOnlyBeats.length ? `${revision ? "Previous action beats for context. Retain the story beats that still apply and re-plan their timing." : `Keep these actions in order, reserving ${actionOnlySec}s in total outside speech. For any timed overlap, give the visual cue first whenever it triggers the spoken line:`}
${actionOnlyBeats.map(beat => `[${beat.paragraph}] ${toPromptNames(beat.action)} (~${beat.seconds}s total${beat.overlapWithDialogueSec ? `, with ${beat.overlapWithDialogueSec}s concurrent with dialogue if present` : ""})`).join("\n")}` : ""}
${dialoguePurpose ? `Dialogue purpose: ${toPromptNames(dialoguePurpose)}. Carry the whole exchange that advances this beat, with each speaker visible.` : ""}
${requiredDialogue.length ? `Dialogue in playback order. ${revision ? "Keep these lines unless the feedback calls for changing them. Use the exact supplied wording for new lines." : "Use only these lines with the full wording and approved speakers."} Use one dialogue entry per line. Lines tagged generated must keep source: "generated" for review. Give every retained or requested line enough natural speaking time within ${flexibleDuration ? "the selected runtime" : `${maxSpeech(sceneDurationSec)}s of speech`}:
${requiredDialogue.map((line: TimedDialogueTurn) => `[${line.idx}, ${line.source}] ${toPromptNames(line.speaker)}${line.audioSource ? ` [audioSource: ${line.audioSource}]` : ""}: ${toPromptNames(line.lineTh)} (~${dramaSpeechSeconds([line]).toFixed(1)}s)${line.position ? ` [${line.position} paragraph ${line.idx}]` : ""}`).join("\n")}`
    : dialogueEdit ? `There are no locked lines. Follow the requested edit using at most ${speechAllowance(sceneDurationSec)}s for speech.`
    : revision ? `No dialogue is saved for this clip. Add a short line only if the feedback asks for dialogue, using at most ${speechAllowance(sceneDurationSec)}s for speech.`
    : dialoguePurpose ? `The plan supplies a dialogue purpose without written lines. Write only the shortest turn needed for that purpose, within ${speechAllowance(sceneDurationSec)}s of speech. Fill the rest with planned action and reactions.` : "This clip is planned without dialogue. Keep it silent."}
Previous scene closing shot: ${handoffText(previous, !continuing)}
Next scene opening shot: ${handoffText(next)}
Choose the opening and closing camera angles from the scripted beat, active speaker, and performance. When an adjacent shot already exists, use a visibly different physical camera angle while maintaining continuity.
cameraAngle values: ${DRAMA_CAMERA_ANGLES.join(", ")}. A front/three-quarter, three-quarter/profile, or high/overhead pair is too similar at a scene cut.
${openingAngles ? `Allowed opening cameraAngle after ${previous?.sceneCode}: ${openingAngles.join(", ")}.` : ""}
${closingAngles ? `Allowed closing cameraAngle before ${next?.sceneCode}: ${closingAngles.join(", ")}.` : ""}
${singleShotAngles ? `For a single-shot clip, its cameraAngle must satisfy both cuts: ${singleShotAngles.join(", ")}.` : ""}
Render this scene as one clip. ${flexibleDuration ? "The sum of shot durations must be your chosen whole-second clip duration." : explicitDuration !== undefined ? `Fit the complete replacement to exactly ${sceneDurationSec}s.` : `Fit the shots to ${sceneDurationSec}s if possible. If the required dialogue or planned action genuinely needs more time, the system can extend the clip to the shortest whole-second duration that fits, at most ${DRAMA_MAX_CLIP_SECONDS}s. Do not add content to justify a longer duration.`} End on the planned handoff.
Generate only this beat. Keep approved names and preserve the original spoken language.` : `
${openingHandoff}
Previous scene closing shot: ${handoffText(previous, !continuing)}
Next scene opening shot: ${handoffText(next)}
At each scene boundary, change the physical viewpoint while continuing the action and keeping the screen direction. If the duration requires multiple clips, plan distinct angles at natural cut points.
cameraAngle values: ${DRAMA_CAMERA_ANGLES.join(", ")}.`}

## Characters in this scene
${charContext || "(none)"}

## Props from Bible (use exact names in propNames field)
${propContext}

## Previous summary
${toPromptNames(previousSummary) || "(start of EP)"}

## Scene text
${toPromptNames(sceneText)}

## Return JSON:
\`\`\`json
{
  "shots": [
    {
      "order": 1,
      "shotType": "${portrait ? "medium" : "wide"}",
      "camera": "${shortDrama ? "มุมรับภาพและระดับเทียบกับสายตา เช่น มุมสูงเล็กน้อยจากด้านหน้าเฉียงสามส่วนสี่" : "ตำแหน่ง ระดับ และการเคลื่อนกล้องภาษาไทย"}",${shortDrama ? `
      "cameraMovement": "แฮนด์เฮลด์ถอยรับเฟิร์นตั้งแต่เธอเริ่มขัดขืน คงหน้าและปากไว้ในเฟรมจนจบคำร้อง",
      "cameraMovementType": "handheld",
      "narrativePurpose": "สิ่งที่อยากให้คนดูเข้าใจหรือรู้สึกเพิ่มขึ้นจากช็อตนี้",` : ""}
      "cameraSetup": { "focalLengthMm": 65, "framing": "${portrait ? "medium close-up" : "medium-wide shot"}", "depthOfField": "บอกระดับระยะชัด สิ่งที่ชัด และฉากหลังที่ยังต้องอ่านได้" },
      "cameraAngle": "${shortDrama ? "three-quarter" : "side-profile"}",${portrait ? `\n      "portraitFraming": { "layout": "single", "focusCharacterNames": [${useGemini ? '"CHAR_1"' : '"ชื่อตัวละคร"'}], "placement": "ตัวละครอยู่ระยะหน้า มีพื้นที่ด้านที่หันมอง" },` : ""}
      "durationSec": 4,
      "direction": { "carryIn": "การเคลื่อนไหวที่เริ่มมาแล้วและดำเนินต่อทันที หรือค่าว่าง", "blocking": "ตำแหน่ง/ทิศ/พร็อพ", "endBlocking": "ท่า ตำแหน่งเทียบกับฉาก ระยะระหว่างคน ทิศมอง และของในมือในเฟรมสุดท้าย", "performance": "การเล่นร่วมกันของตัวละครที่มีผลต่อช็อต หรือค่าว่างเมื่อไม่มีนักแสดง", "cut": "ชนิด/จังหวะตัด", "backgroundActivity": "กิจกรรมคน สิ่งของ หรือสิ่งแวดล้อมที่เหมาะกับช็อต หรือเสียงบรรยากาศเมื่อไม่มีการเคลื่อนไหวที่เหมาะสม" },
      "breakQuality": "hard",
      ${charNameField},
      "propNames": [],
      "action": "บรรยายการกระทำภาษาไทย",
      "emotion": "อารมณ์ภาษาไทย",
      "dialogue": [{ ${speakerField}, "lineTh": "บทพูดภาษาไทย", "tone": "${shortDrama ? "คิวการออกเสียงตามเจตนาและจังหวะของท่อน" : "tone in English"}"${shortDrama ? ', "actionDuringSpeech": "การกระทำหรือปฏิกิริยาที่เกิดขณะพูด หรือสตริงว่าง"' : ""}, "source": "original" }],
      "narration": "คำบรรยายภาษาไทย หรือ null",
      "sfx": "${shortDrama ? "เสียงในฉากที่ต้องได้ยินพร้อมจังหวะภาพ หรือค่าว่างเมื่อไม่มีเสียงเด่น" : ""}",
      "music": ""
    }
  ],
  "sceneSummary": "สรุปภาษาไทย",
  "sceneMood": "อารมณ์รวมของคลิปและสิ่งที่ทำให้อารมณ์เปลี่ยนตามบท"
}
\`\`\`

**กฎภาษา:** camera, action, emotion, narration, sceneSummary ต้องเป็นภาษาไทย | ${shortDrama ? "tone และ actionDuringSpeech เป็นภาษาไทยเพื่อให้ทีมตรวจในขั้น Shots" : "tone เป็น English"}
**Enum rules:** shotType: wide/medium/close-up/OTS/insert/POV — breakQuality: hard/soft/avoid — source: original/generated
**Camera setup:** focalLengthMm is a numeric full-frame-equivalent focal length chosen for the shot. framing must be one of ${CAMERA_FRAMINGS.join(", ")}. Describe depthOfField in Thai by identifying what stays sharp and how soft the background should be. Leave camera-to-subject measurements out of all notes. The JSON shows example values only.
${shortDrama ? `**Camera movement:** Choose cameraMovementType from ${CAMERA_MOVEMENTS.join(", ")}. Match it to cameraMovement in Thai. Treat saved angles and movement as continuity context when reworking the coverage.` : ""}
${shortDrama ? `**Scripted sound sources:** For a phone line, either show a tight close-up of the receiving phone with audioSource: "phone" and all visible mouths quiet during that line, or cut to the approved caller speaking at their actual location. For a caller-side shot, set phoneCallerLocation to an exact name from the list below, omit audioSource for the caller and show their face. Use a caller-side location only when established by the story. Use a separate shot for this location, with only the caller's phone dialogue. For "offscreen" lines outside a call, keep audioSource: "offscreen" and leave the unseen speaker out of the visible cast. If a visible reply shares the receiving shot, move focus to the speaker after the incoming line ends.
Approved caller-side location names: ${JSON.stringify([...callerLocationsByName.keys()])}. If no established location can be matched, use the receiving phone close-up.` : ""}
**Null rules:** sfx, music, camera, action, emotion ต้องเป็น string ใช้ "" แทน null
`.trim();

  function visibleSpeakers(shot: LLMShotType) {
    return [...new Set(shot.dialogue.filter(line => !(shortDrama && line.audioSource) && isSpokenLine(line.lineTh))
      .map(line => toCharacterName(line.speakerName)))];
  }

  function normalizePortraitShot(shot: LLMShotType) {
    if (!portrait || !shot.portraitFraming) return shot;
    const framing = shot.portraitFraming;
    return { ...shot, portraitFraming: fitPortraitFocus({ ...framing, focusCharacterNames: framing.focusCharacterNames.map(toCharacterName) },
      shot.characterNames.map(toCharacterName).filter(name => charMap.has(name)), visibleSpeakers(shot)) };
  }

  function validatePortraitShots(shots: LLMShotType[], ctx: RefinementCtx) {
    if (!portrait) return;
    shots.forEach((shot, index) => {
      const framing = shot.portraitFraming;
      const visible = new Set(shot.characterNames.map(toCharacterName));
      const focusNames = framing?.focusCharacterNames.map(toCharacterName) ?? [];
      const focus = new Set(focusNames);
      const speakers = visibleSpeakers(shot);
      const expectedFocus = portraitFocusCount(framing?.layout);
      if (!framing || (expectedFocus !== undefined && focus.size !== expectedFocus) ||
          [...focus].some(name => !visible.has(name))) {
        ctx.addIssue({ code: "custom", path: ["shots", index, "portraitFraming"], message:
          "Supply the 9:16 composition and place the layout's focal character(s) from characterNames in the frame." });
      }
      if (!speakers.length) return;
      const shotSize = shot.cameraSetup.framing;
      const readableSize = shotSize === "medium close-up" || shotSize === "close-up" || (shortDrama && shotSize === "medium shot");
      if (expectedFocus === undefined || ["wide", "establishing", "insert"].includes(shot.shotType) || !readableSize) {
        ctx.addIssue({ code: "custom", path: ["shots", index, "cameraSetup", "framing"], message:
          "Use a medium close-up (chest up) or a close-up (head and shoulders) of the active speaker in a portrait dialogue shot. " +
          (shortDrama ? "Use a medium shot if the face and a meaningful gesture need to read together. " : "") +
          "Use a single, tight over-the-shoulder or a tight two-shot with a clear focus handoff." });
      }
      if (speakers.some((name, turn) => name !== focusNames[turn])) {
        ctx.addIssue({ code: "custom", path: ["shots", index, "portraitFraming", "focusCharacterNames"], message:
          "The camera's focus must follow the order of speaking: " + speakers.join(", ") +
          ". List these speakers first, in this order, and keep listener reactions secondary while a line is spoken." });
      }
    });
  }

  const schema = shortDrama ? SceneRevisionResult.transform(result => {
    const prepared = result.shots.map(shot => normalizePortraitShot({
      ...shot,
      cameraMovementType: shot.cameraMovementType ?? cameraMovementFromDirection(shot.cameraMovement),
      dialogue: shot.dialogue.flatMap(line => {
        const lineTh = replaceChar(line.lineTh);
        const parts = splitMergedDramaDialogue(requiredDialogue, {
          speaker: toCharacterName(line.speakerName), lineTh, audioSource: line.audioSource,
        });
        return parts ? parts.map((part, index) => ({
          ...line, lineTh: part.lineTh, source: part.source, actionDuringSpeech: index === 0 ? line.actionDuringSpeech : undefined,
        })) : [{ ...line, lineTh }];
      }),
    }));
    const speechSeconds = dramaSpeechSeconds(prepared.flatMap(shot => shot.dialogue));
    const requestedRuntime = flexibleDuration ? Math.ceil((shotTimeline(prepared).at(-1)?.end ?? 0) - 1e-8) : sceneDurationSec;
    const minimum = Math.max(requestedRuntime, sceneDurationSec, Math.ceil(minimumDramaShotDuration(prepared)),
      dramaSceneTiming(speechSeconds, actionOnlySec).minimumSec);
    const target = explicitDuration !== undefined ? sceneDurationSec : Math.min(minimum, DRAMA_MAX_CLIP_SECONDS);
    return { ...result, shots: alignDramaShotTiming(prepared, target), minimum, target, speechSeconds };
  }).superRefine(({ shots: alignedShots, minimum, target, speechSeconds, dialogueChange }, ctx) => {
    if (minimum > DRAMA_MAX_CLIP_SECONDS) {
      ctx.addIssue({ code: "custom", path: ["shots"], message:
        `This shot allocation needs ${minimum}s and exceeds the 15-second clip limit. Keep the approved dialogue and combine compatible shots or concurrent actions.` });
    }
    if (adaptedDuration !== undefined && minimum > adaptedDuration && minimum <= DRAMA_MAX_CLIP_SECONDS) {
      ctx.addIssue({ code: "custom", path: ["shots"], message:
        `Your shots total at least ${minimum}s. Fit the ${adaptedDuration}s clip by combining compatible shots or concurrent actions while keeping the full planned dialogue.` });
    }
    validatePortraitShots(alignedShots, ctx);
    if (!alignedShots.at(-1)?.direction?.endBlocking) {
      ctx.addIssue({ code: "custom", path: ["shots", alignedShots.length - 1, "direction", "endBlocking"], message:
        "Describe the actual final frame for the next clip: positions relative to the set, distance between people, posture, eyelines and props." });
    }
    const inferred = revision && !dialogueEdit && !replacement.length ? dialogueChange : undefined;
    let lockedDialogue: readonly TimedDialogueTurn[] = requiredDialogue;
    let permitsExtraDialogue = !!dialogueEdit || allowsDialogueAddition;
    if (inferred) {
      const evidence = replaceChar(inferred.evidence);
      const speakers = inferred.speakers.map(toCharacterName);
      const recognized = revision!.feedback.includes(evidence) &&
        /บทพูด|บทใหม่|คำพูด|ประโยค|พูด|ตอบ|ถาม|บอก|เรียก|ตะโกน|กระซิบ|เตือน|สั่ง|ขอร้อง/u.test(evidence) &&
        !/ไม่(?:ต้อง)?เพิ่ม|ห้ามเพิ่ม|ไม่มี(?:บทพูด|คำพูด)เพิ่ม|(?:ให้)?คง(?:บท|คำพูด)|เก็บ(?:บท|คำพูด)เดิม/u.test(evidence) &&
        (inferred.kind !== "replace" || /บท(?:พูด)?ใหม่|(?:บทพูด|คำพูด).*ทั้ง(?:หมด|ซีน)|เปลี่ยนบททั้ง/u.test(evidence)) &&
        (inferred.kind !== "edit" || (speakers.length > 0 && speakers.every(name => approvedCast.some(character =>
          character.name === name && [name, ...(character.aliases ?? [])].some(alias => evidence.includes(alias))))));
      if (!recognized) {
        ctx.addIssue({ code: "custom", path: ["dialogueChange"], message:
          "Give a verbatim instruction that requests a dialogue change and name the affected speakers, or omit dialogueChange and keep the saved lines." });
      } else {
        permitsExtraDialogue = true;
        if (inferred.kind === "replace") lockedDialogue = [];
        if (inferred.kind === "edit") lockedDialogue = requiredDialogue.filter(line => !speakers.includes(line.speaker));
      }
    }
    if (dialoguePurpose && !permitsExtraDialogue && !alignedShots.some(shot => shot.dialogue.some(line => isSpokenLine(line.lineTh)))) {
      ctx.addIssue({ code: "custom", path: ["shots"], message:
        "This scene requires at least one spoken line from an approved speaker. Keep scripted phone or offscreen lines in dialogue with their audioSource. Do not use narration or an ellipsis as a line." });
    }
    const spoken = alignedShots.flatMap((shot, shotIndex) => shot.dialogue.map(line => ({
      speaker: toCharacterName(line.speakerName), lineTh: replaceChar(line.lineTh), audioSource: line.audioSource, source: line.source, shotIndex,
    })));
    const matches = matchScriptedDramaDialogue(lockedDialogue, spoken);
    validateDialogueEdit(spoken, ctx);
    const callerShotLines = new Map<number, number>();
    if (!matches) {
      ctx.addIssue({ code: "custom", path: ["shots"], message:
        "Keep every required line, including planned additions, in order and with its listed speaker. Do not shorten the line or drop the reply. Split at a natural phrase only if necessary." });
    } else {
      const covered = matches.reduce((count, { start, end }) => count + end - start + 1, 0);
      if (revision) {
        if (!permitsExtraDialogue && covered !== spoken.length && !replacement.length) {
          ctx.addIssue({ code: "custom", path: ["shots"], message: "Remove unplanned dialogue. Keep the saved lines when feedback only changes the visuals." });
        }
        spoken.forEach((line, index) => {
          if (line.source !== "generated" && !matches.some(({ start, end }) => index >= start && index <= end) &&
              !(dialogueEdit && baselineDialogue.some(saved => saved.source === line.source && sameTurn(line, saved)))) {
            ctx.addIssue({ code: "custom", path: ["shots", line.shotIndex, "dialogue"], message:
              'Put user-requested dialogue in its own entry with source "generated".' });
          }
        });
      } else if ((requiredDialogue.length || !dialoguePurpose) && covered !== spoken.length) {
        ctx.addIssue({ code: "custom", path: ["shots"], message:
          "Remove unplanned dialogue. Use only the source lines and additions already listed in the clip plan; use action and reactions for the remaining time." });
      }
      for (let i = 0; i < matches.length; i++) {
        const { start, end } = matches[i];
        const locked = lockedDialogue[i];
        if (revision && end === start && !sameTurn(locked, spoken[start])) {
          ctx.addIssue({ code: "custom", path: ["shots", spoken[start].shotIndex, "dialogue"],
            message: "Copy the approved spoken wording and punctuation exactly." });
        }
        if ((savedDialogueShots || locked.source === "generated") &&
            spoken.slice(start, end + 1).some(line => line.source !== locked.source)) {
          ctx.addIssue({ code: "custom", path: ["shots", spoken[start].shotIndex, "dialogue"], message:
            `The required line at ${locked.idx} must have source "${locked.source}".` });
        }
        const expectedSource = locked.audioSource;
        const matchedLines = spoken.slice(start, end + 1);
        const callerSide = expectedSource === "phone" && matchedLines.every(line => !line.audioSource &&
          callerLocationsByName.has(alignedShots[line.shotIndex].phoneCallerLocation ?? ""));
        if (callerSide) for (const line of matchedLines) {
          callerShotLines.set(line.shotIndex, (callerShotLines.get(line.shotIndex) ?? 0) + 1);
        }
        if ((savedDialogueShots || expectedSource) && !callerSide && matchedLines.some(line => line.audioSource !== expectedSource)) {
          ctx.addIssue({ code: "custom", path: ["shots", spoken[start].shotIndex, "dialogue"], message:
            expectedSource === "phone" ? `Paragraph ${locked.idx} must use audioSource "phone" in a phone close-up, or an on-camera caller at an approved phoneCallerLocation.`
              : expectedSource ? `Paragraph ${locked.idx} is heard with audioSource "${expectedSource}". Keep its approved speaker out of the frame.`
              : `The speaker at ${locked.idx} must remain visible. Omit audioSource for this line.` });
        }
        const checkSilentGap = (from: number, to: number, immediateReply: boolean) => {
          const startShot = spoken[from].shotIndex;
          const endShot = spoken[to].shotIndex;
          const interruption = alignedShots.findIndex((shot, index) =>
            index > startShot && index < endShot && !shot.dialogue.some(line => isSpokenLine(line.lineTh)));
          if (interruption < 0) return;
          ctx.addIssue({ code: "custom", path: ["shots", interruption], message:
            `There is a silent cutaway ${immediateReply ? "in the exchange leading into" : "inside the spoken line in"} paragraph ${locked.idx}. Play the action under the dialogue or after the exchange.`,
          params: { silentCutaway: { startShot, endShot } } });
        };
        checkSilentGap(start, end, false);
        if (i > 0 && isImmediateScriptedReply(lockedDialogue[i - 1], locked, actionParagraphs)) {
          checkSilentGap(matches[i - 1].end, start, true);
        }
      }
    }
    if (!fitsDramaScene(alignedShots, target)) {
      const returnedDuration = shotTimeline(alignedShots).at(-1)?.end ?? 0;
      ctx.addIssue({ code: "custom", path: ["shots"], message:
        `Your shots total ${returnedDuration}s. Fit them to exactly ${target}s in tenths. Allocate time to the full spoken exchange first, and combine actions that can happen while the characters speak.` });
    }
    if (revision && minimum > target) {
      ctx.addIssue({ code: "custom", path: ["shots"], message: `Your shots total more than the selected ${target}s. Preserve the requested beats and fit timing by overlapping compatible action with speech.` });
    }
    const first = alignedShots[0].cameraAngle;
    const last = alignedShots.at(-1)?.cameraAngle;
    if (!first || (previous?.angle && !distinctDramaAngles(first, previous.angle))) {
      ctx.addIssue({ code: "custom", path: ["shots", 0, "cameraAngle"],
        message: openingAngles ? `Use one allowed opening angle after ${previous?.sceneCode}: ${openingAngles.join(", ")}.` : "Give the opening shot a physical camera angle.",
        ...(first && previous?.angle && { params: { cameraHandoff: `มุมเปิดใกล้กับมุมปิดของ ${previous.sceneCode} (${DRAMA_CAMERA_LABELS[previous.angle]})` } }),
      });
    }
    if (!last || (next?.angle && !distinctDramaAngles(last, next.angle))) {
      ctx.addIssue({ code: "custom", path: ["shots", alignedShots.length - 1, "cameraAngle"],
        message: closingAngles ? `Use one allowed closing angle before ${next?.sceneCode}: ${closingAngles.join(", ")}.` : "Give the closing shot a physical camera angle.",
        ...(last && next?.angle && { params: { cameraHandoff: `มุมปิดใกล้กับมุมเปิดของ ${next.sceneCode} (${DRAMA_CAMERA_LABELS[next.angle]})` } }),
      });
    }
    alignedShots.forEach((shot, index) => {
      const visible = new Set(shot.characterNames.map(toCharacterName));
      if (shot.phoneCallerLocation && (!callerShotLines.get(index) || callerShotLines.get(index) !== shot.dialogue.length || (index === 0 && continuing))) {
        ctx.addIssue({ code: "custom", path: ["shots", index, "phoneCallerLocation"], message:
          "Use the separate caller location only for a shot of the scripted phone speaker. If this clip continues the previous blocking, start at the receiving location." });
      }
      if (shot.dialogue.some(line => line.audioSource === "phone") &&
          !["close-up", "extreme close-up", "insert close-up"].includes(shot.cameraSetup.framing)) {
        ctx.addIssue({ code: "custom", path: ["shots", index, "cameraSetup", "framing"], message:
          "Use a close-up of the receiving phone while the caller is heard. Keep visible mouths quiet until the incoming line ends." });
      }
      const missing = [
        [!shot.direction, "direction", "Supply all direction fields."],
        [(scene.dramaBeat.timingOnly || revision) && !shot.narrativePurpose, "narrativePurpose", "State what the audience learns or feels from this shot."],
        [(scene.dramaBeat.timingOnly || revision) && !shot.cameraMovement, "cameraMovement", "State how the camera moves or holds."],
        [!shot.camera.trim(), "camera", "Describe the camera's viewpoint and elevation relative to the subject."],
        [!shot.cameraAngle, "cameraAngle", "Give the physical camera angle."],
        [!shot.action.trim(), "action", "Describe the visible action."],
        [[...visible].some(name => !charMap.has(name)), "characterNames", "Use approved cast names for the characters visible in this shot."],
      ] as const;
      for (const [invalid, field, message] of missing) {
        if (invalid) ctx.addIssue({ code: "custom", path: ["shots", index, field], message });
      }
      const movement = cameraMovementFromDirection(shot.cameraMovement);
      if (shot.cameraMovementType === "static" && movement && movement !== "static") {
        ctx.addIssue({ code: "custom", path: ["shots", index, "cameraMovementType"], message:
          "The camera notes name a moving shot. Match the cameraMovementType to the cameraMovement description and keep its start cue and subject." });
      }
      if (!shot.emotion.trim() || (visible.size > 0 && !hasSpecificActingCue(shot.emotion))) {
        ctx.addIssue({ code: "custom", path: ["shots", index, "emotion"], message:
          "Name the character's emotional beat or shift that motivates this camera setup and cut." });
      }
      if (visible.size > 0 && shot.direction && !hasSpecificActingCue(shot.direction.performance)) {
        ctx.addIssue({ code: "custom", path: ["shots", index, "direction", "performance"], message:
          "Direct the visible performers as one beat. Include the other characters' purposeful actions or reactions, and omit incidental gestures." });
      }
      shot.dialogue.forEach((line, lineIndex) => {
        const speaker = toCharacterName(line.speakerName);
        if (!charMap.has(speaker) || !isSpokenLine(line.lineTh) ||
            visible.has(speaker) === Boolean(line.audioSource)) {
          ctx.addIssue({ code: "custom", path: ["shots", index, "dialogue", lineIndex], message:
            "Use an approved speaker. Show ordinary speakers in characterNames. A scripted phone/offscreen speaker must have audioSource and stay out of characterNames." });
        }
        if (!hasSpecificActingCue(line.tone)) {
          ctx.addIssue({ code: "custom", path: ["shots", index, "dialogue", lineIndex, "tone"], message:
            "Describe how this line is actually spoken in this moment, including audible pace, emphasis or dynamics and the character's intent." });
        }
      });
      if (shot.cameraAngle && !cameraDirectionMatchesAngle(shot.camera, shot.cameraAngle)) {
        ctx.addIssue({ code: "custom", path: ["shots", index, "camera"], message: "The camera description must show the same physical angle as cameraAngle." });
      }
      const speech = dramaSpeechSeconds(shot.dialogue.map(line => ({ lineTh: replaceChar(line.lineTh) })));
      if (speech > shot.durationSec) {
        ctx.addIssue({ code: "custom", path: ["shots", index, "dialogue"], message:
          `The dialogue needs about ${speech.toFixed(1)}s. Give the full line enough time within the scene; move or combine visual action to make room.` });
      }
    });
    const speechLimitSec = speechAllowance(target);
    if (Math.ceil(speechSeconds * 10 - 1e-8) / 10 > speechLimitSec) {
      ctx.addIssue({ code: "custom", path: ["shots"], message:
        `Speech needs ${speechSeconds.toFixed(1)}s; the clip allows only ${speechLimitSec}s for speech. Keep saved lines and necessary standalone action. ${revision ? "Use a shorter version of a requested addition if its exact wording was not specified; explain in sceneSummary if a requested line cannot fit." : "Remove improvised or repeated lines and avoid splitting a line unless necessary."}` });
    }
  }) : ShotListResult.transform(result => ({ ...result, shots: result.shots.map(normalizePortraitShot) })).superRefine(({ shots }, ctx) => {
    validatePortraitShots(shots, ctx);
    shots.forEach((shot, index) => {
      if (!shot.cameraAngle) {
        ctx.addIssue({ code: "custom", path: ["shots", index, "cameraAngle"], message:
          "Give the planned physical camera angle using one of the supplied values." });
      }
    });
    if (revision) {
      let savedIndex = 0;
      const validDialogue = shots.every(shot => shot.dialogue.every(line => {
        const speaker = toCharacterName(line.speakerName);
        const saved = requiredDialogue[savedIndex];
        if (saved && speaker === saved.speaker && replaceChar(line.lineTh) === saved.lineTh && line.source === saved.source) {
          savedIndex++;
          return true;
        }
        return (line.source === "generated" || (dialogueEdit && baselineDialogue.some(previous =>
          previous.source === line.source && sameTurn(previous, { speaker, lineTh: replaceChar(line.lineTh) })))) &&
          !line.audioSource && isSpokenLine(line.lineTh) &&
          charMap.has(speaker) && shot.characterNames.map(toCharacterName).includes(speaker);
      }));
      if (shotTimeline(shots).at(-1)?.end !== sceneDurationSec || shots.some(shot => dramaSpeechSeconds(shot.dialogue) > shot.durationSec) ||
          !validDialogue || savedIndex !== requiredDialogue.length) {
        ctx.addIssue({ code: "custom", path: ["shots"], message: "Keep the supplied duration and required lines in order. Mark requested changes as generated and give the approved speaker time to finish." });
      }
      validateDialogueEdit(shots.flatMap(shot => shot.dialogue.map(line => ({
        speaker: toCharacterName(line.speakerName), lineTh: replaceChar(line.lineTh), source: line.source,
      }))), ctx);
    }
  });
  const validatedSchema = schema.superRefine(({ shots }, ctx) => {
    shots.forEach((shot, index) => {
      if (!shot.direction?.backgroundActivity?.trim()) ctx.addIssue({ code: "custom", path: ["shots", index, "direction", "backgroundActivity"], message: "Describe a context-appropriate background or environmental activity in every shot, or fitting ambient sound if no visible movement is appropriate." });
    });
    if (requestedShotCount && shots.length !== requestedShotCount) {
      ctx.addIssue({ code: "custom", path: ["shots"], message: `Return exactly ${requestedShotCount} requested numbered shots in order.` });
    }
    if (revision && shots.some((shot, index) => shot.order !== index + 1)) {
      ctx.addIssue({ code: "custom", path: ["shots"], message: "Number the complete shot list consecutively starting at 1." });
    }
    for (const { order, lineTh, speaker } of pinnedDialogue) {
      const index = shots.findIndex(shot => shot.order === order);
      if (index < 0 || !shots[index].dialogue.some(line => (!speaker || toCharacterName(line.speakerName) === speaker) &&
          replaceChar(line.lineTh).trim().normalize("NFC") === lineTh.normalize("NFC"))) {
        ctx.addIssue({ code: "custom", path: index < 0 ? ["shots"] : ["shots", index, "dialogue"], message:
          `Put the exact user-supplied spoken line in shot ${order}${speaker ? ` with speaker ${toPromptNames(speaker)}` : ""}: ${toPromptNames(lineTh)}` });
      }
    }
  });
  const generationSchema = shortDrama && !revision && (openingAngles || closingAngles)
    ? z.unknown().transform((candidate, ctx) => {
      const original = validatedSchema.safeParse(candidate);
      if (original.success) return original.data;
      if (original.error.issues.every(issue => issue.code === "custom" && issue.params?.cameraHandoff)) {
        const draft = SceneRevisionResult.safeParse(candidate);
        if (draft.success) {
          const targets = new Set(original.error.issues.map(issue => issue.path[1]));
          const shots = draft.data.shots.map((shot, index, all) => {
            if (!targets.has(index)) return shot;
            const allowed = all.length === 1 ? singleShotAngles ?? openingAngles ?? closingAngles
              : index === 0 ? openingAngles : closingAngles;
            return allowed ? adjustBoundaryCamera(shot, allowed) : shot;
          });
          const repaired = validatedSchema.safeParse({ ...draft.data, shots });
          if (repaired.success) return repaired.data;
        }
      }
      original.error.issues.forEach(issue => ctx.addIssue(issue));
      return z.NEVER;
    }) : validatedSchema;
  const request = {
    system: [
      ...(shortDrama ? [loadPrompt("s3-short-drama.txt"), loadPrompt("s3-acting.txt")] : [loadPrompt("s3-shots.txt"), loadPrompt("s3-drama-editing.txt")]),
      ...(portrait ? [loadPrompt("s3-portrait-framing.txt"), ...(shortDrama ? [
        "For cinematic portrait coverage, use a medium shot when a readable face and a meaningful gesture need to share the composition. While speech continues in the same shot, move or shift focus to reveal a meaningful action or listener reaction; keep speaker identity and timing clear, and do not change its scripted audio source. Use a separate detail or reaction shot where the saved dialogue timing leaves room.",
      ] : [])] : []),
      loadPrompt("vehicle-continuity.txt"),
    ].join("\n\n"),
    repair: (candidate: unknown, issues: Parameters<typeof planShotRepair>[1]) => planShotRepair(candidate, issues, {
      durationSec: sceneDurationSec, aspectRatio,
      previousCut: continuing ? openingHandoff : handoffText(previous),
      nextCut: handoffText(next),
      ...(shortDrama && { openingAngles, closingAngles }),
      cast: approvedCast.map(character => toPromptNames(character.name)),
      ...(revision && { revision: {
        feedback: toPromptNames(revision.feedback), referenceLabels: revision.references?.labels,
        savedShots: revision.shots.map(({ order, camera, cameraAngle, cameraSetup }) => ({
          order, camera, cameraAngle, cameraSetup: CameraSetupSchema.safeParse(cameraSetup).data,
        })),
      } }),
    }),
    user: userPrompt + (generationReferences ? `\n\nUse the selected numbered reference sheet for the characters, locations and props. Match their visual appearance without changing the script or approved continuity. Tiles in order: ${JSON.stringify(generationReferences.labels)}.` : ""),
    schema: generationSchema,
    temperature: 0.3,
    maxTokens: 16000,
    ...((revision?.references || generationReferences) && { image: { mimeType: "image/jpeg" as const, data: (revision?.references ?? generationReferences)!.jpeg } }),
  };
  const { data, tokens } = await callStructured(request)
    .catch(error => isTemporaryUpstreamError(error) ? callStructured(request) : Promise.reject(error))
    .catch(error => reportShotModelError(error, scene.sceneCode));
  const shots = data.shots;
  const revisedDialogue = shortDrama && revision ? shots.flatMap(shot => shot.dialogue.map(line => ({
    speaker: toCharacterName(line.speakerName), lineTh: replaceChar(line.lineTh),
  }))) : undefined;
  const keptDialogue = revisedDialogue && matchScriptedDramaDialogue(requiredDialogue, revisedDialogue);
  const hasAddedDialogue = revisedDialogue && keptDialogue &&
    keptDialogue.reduce((count, { start, end }) => count + end - start + 1, 0) < revisedDialogue.length;
  const dialogueChanged = revisedDialogue && dialogueSignature(revisedDialogue) !== dialogueSignature(baselineDialogue);
  const mood = data.sceneMood || (!scene.mood && scene.dramaBeat?.timingOnly ? shots[0]?.emotion : undefined);

  const epPrefix = `EP${String(episode.number).padStart(2, "0")}`;
  const sceneCode = scene.sceneCode ?? `${epPrefix}-S${String(scene.order).padStart(2, "0")}`;
  const episodeId = scene.episodeId;

  const totalDur = shortDrama ? shotTimeline(shots).at(-1)!.end : shots.reduce((sum, sh) => sum + sh.durationSec, 0);
  const durationAdjustment = shortDrama && totalDur !== plannedDurationSec ? { fromSec: plannedDurationSec, toSec: totalDur } : undefined;
  const usedCast = new Set(shots.flatMap(shot => [...shot.characterNames, ...shot.dialogue.map(line => line.speakerName)].map(toCharacterName)));
  const revisedCastIds = revision ? sceneChars.filter(character => usedCast.has(character.name)).map(character => character._id) : [];
  const save = async () => {
    checkAiCancellation();
    const writing = await Scene.updateOne(
      { _id: scene._id, updatedAt: scene.updatedAt },
      { shotsApproved: false, ...((!revision || hasAddedDialogue || dialogueChanged) &&
        { generatedDialogueRemoved: !!dialogueChanged && revisedDialogue?.length === 0 }), "clips.$[].stale": true },
    );
    if (!writing.matchedCount) throw new ShotGenerationError(409, "ซีนเปลี่ยนระหว่างสร้างช็อต กรุณาสร้างใหม่");

    for (const sh of shots) {
      const shotCode = `${sceneCode}-SH${String(sh.order).padStart(2, "0")}`;

      // map ชื่อ/CHAR_N → ObjectId
      const characterIds = sh.characterNames
        .map(ref => charMap.get(toCharacterName(ref))?._id)
        .filter(Boolean);

      // resolve propNames → propIds
      const propIds = sh.propNames?.length
        ? (await PropObject.find({ projectId: scene.projectId, name: { $in: sh.propNames }, referenceOnly: { $ne: true } }, { _id: 1 }).lean()).map(p => p._id)
        : [];

      const dialogue = sh.dialogue.map((d) => ({
        speakerId: charMap.get(toCharacterName(d.speakerName))?._id,
        lineTh: replaceChar(d.lineTh),
        tone: replaceChar(d.tone),
        ...(shortDrama && d.actionDuringSpeech && { actionDuringSpeech: replaceChar(d.actionDuringSpeech) }),
        ...(shortDrama && d.audioSource && { audioSource: d.audioSource }),
        source: d.source,
        reviewed: d.source === "original",
      }));

      await Shot.findOneAndUpdate(
        { episodeId, shotCode },
        {
          $set: {
            sceneId: scene._id,
            episodeId,
            order: sh.order,
            shotCode,
            shotType: sh.shotType,
            camera: replaceChar(sh.camera),
            cameraMovement: replaceChar(sh.cameraMovement ?? ""),
            cameraMovementType: sh.cameraMovementType,
            narrativePurpose: replaceChar(sh.narrativePurpose ?? ""),
            cameraSetup: sh.cameraSetup,
            cameraAngle: sh.cameraAngle ?? cameraAngleFromDirection(sh.camera) ?? null,
            portraitFraming: portrait && sh.portraitFraming ? {
              ...sh.portraitFraming,
              focusCharacterNames: sh.portraitFraming.focusCharacterNames.map(toCharacterName),
              placement: replaceChar(sh.portraitFraming.placement),
            } : null,
            durationSec: sh.durationSec,
            breakQuality: sh.breakQuality,
            characterIds,
            propIds,
            locationId: callerLocationsByName.get(sh.phoneCallerLocation ?? "")?._id ?? scene.locationId ?? null,
            action: replaceChar(sh.action),
            emotion: replaceChar(sh.emotion),
            direction: sh.direction && {
              ...(sh.direction.carryIn && { carryIn: replaceChar(sh.direction.carryIn) }),
              blocking: replaceChar(sh.direction.blocking),
              ...(sh.direction.endBlocking ? { endBlocking: replaceChar(sh.direction.endBlocking) } : {}),
              performance: replaceChar(sh.direction.performance),
              cut: replaceChar(sh.direction.cut),
              backgroundActivity: replaceChar(sh.direction.backgroundActivity),
            },
            dialogue,
            narration: sh.narration && replaceChar(sh.narration),
            sfx: replaceChar(sh.sfx),
            music: sh.music,
          },
        },
        { upsert: true, new: true }
      );
    }

    await Shot.deleteMany({ sceneId: scene._id, order: { $nin: shots.map(sh => sh.order) } });
    await Scene.findByIdAndUpdate(scene._id, {
      shotCount: shots.length,
      ...(!revision && scene.outfitsNeedShots && { outfitsNeedShots: false }),
      ...(override && !revision && { scriptNeedsShots: false, "dramaBeat.dialogueFromShots": true }),
      totalDurationSec: totalDur,
      ...(revision && (shortDrama || revisedCastIds.some(id => !existingCast.has(String(id)))) && {
        characterIds: shortDrama ? revisedCastIds : [...savedCastIds, ...revisedCastIds.filter(id => !existingCast.has(String(id)))],
      }),
      ...(mood && { mood: replaceChar(mood) }),
      ...(revision?.referenceKeys && { shotReferenceKeys: revision.referenceKeys.filter(key =>
        !excludedCast.has(wardrobeReferenceCharacterId(key) ?? "")) }),
      ...(revision?.wardrobe && { "dramaBeat.wardrobe": revision.wardrobe }),
      ...((hasAddedDialogue || dialogueChanged) && revisedDialogue && {
        "dramaBeat.dialogueFromShots": true,
        "dramaBeat.dialogueBudgetSec": Math.ceil(dramaSpeechSeconds(revisedDialogue) * 10 - 1e-8) / 10,
      }),
      ...(!revision && shortDrama && !savedDialogueShots && requiredDialogue.length > 0 && {
        ...(dialogueBudgetSec === 0 && { "dramaBeat.dialogueBudgetSec": Math.ceil(requiredSpeechSec * 10 - 1e-8) / 10 }),
        ...(storedActionOnlyBeats.length !== actionOnlyBeats.length && { "dramaBeat.actionOnlyBeats": actionOnlyBeats }),
      }),
      ...(shortDrama && revision && actionOnlyBeats.length > 0 && { "dramaBeat.actionOnlyBeats": [] }),
      ...(durationAdjustment && { estDurationSec: totalDur, "dramaBeat.clipDurationsSec": [totalDur] }),
    });
    if (durationAdjustment) await refreshFollowingDramaClipOffsets(episodeId, scene.order);
  };

  if (revision) {
    const preview = shots.map(shot => ({
      ...shot, action: replaceChar(shot.action), emotion: replaceChar(shot.emotion), camera: replaceChar(shot.camera),
      cameraMovement: shot.cameraMovement && replaceChar(shot.cameraMovement),
      narrativePurpose: shot.narrativePurpose && replaceChar(shot.narrativePurpose),
      sfx: replaceChar(shot.sfx),
      direction: shot.direction && {
        carryIn: shot.direction.carryIn ? replaceChar(shot.direction.carryIn) : undefined,
        blocking: replaceChar(shot.direction.blocking), performance: replaceChar(shot.direction.performance),
        endBlocking: shot.direction.endBlocking ? replaceChar(shot.direction.endBlocking) : undefined,
        cut: replaceChar(shot.direction.cut), backgroundActivity: replaceChar(shot.direction.backgroundActivity),
      },
      characterNames: shot.characterNames.map(toCharacterName),
      portraitFraming: shot.portraitFraming && { ...shot.portraitFraming, placement: replaceChar(shot.portraitFraming.placement),
        focusCharacterNames: shot.portraitFraming.focusCharacterNames.map(toCharacterName) },
      dialogue: shot.dialogue.map(line => ({ ...line, speakerName: toCharacterName(line.speakerName), lineTh: replaceChar(line.lineTh),
        tone: replaceChar(line.tone), actionDuringSpeech: line.actionDuringSpeech ? replaceChar(line.actionDuringSpeech) : undefined })),
    }));
    return { sceneSummary: data.sceneSummary, tokensIn: tokens.in, tokensOut: tokens.out,
      revision: { shots: preview, note: replaceChar(data.sceneSummary), save } };
  }
  await save();

  return { sceneSummary: data.sceneSummary || previousSummary, tokensIn: tokens.in, tokensOut: tokens.out, durationAdjustment };
}

// ---- S3 job: รัน parallel ทุก scene ----
export async function runShotList(
  projectId: string,
  episodeId: string,
  jobId: string,
  { regenerateAll = false }: { regenerateAll?: boolean } = {},
): Promise<void> {
  const episode = await Episode.findById(episodeId).lean();
  if (!episode) throw new Error(`Episode ${episodeId} not found`);

  const scenes = await Scene.find({ episodeId }).sort({ order: 1 }).lean<SceneLean[]>();
  if (scenes.length === 0) throw new Error("No scenes found — run S2 first");
  if (hasInvalidDramaScenes(scenes)) throw new Error(DRAMA_REPLAN_MESSAGE);

  await Job.findByIdAndUpdate(jobId, { status: "running", progress: 0.05, statusMessage: "เตรียมข้อมูล…" });

  const characters = await Character.find({ projectId, status: "approved" }).lean<CharLean[]>();
  const approvedCast = characters.map(character => ({ name: character.name as string, aliases: character.aliases as string[] | undefined }));
  const sourceDialogue = scriptedDramaDialogue(episode.paragraphs, approvedCast);
  let prevSummary = episode.summary ?? "";
  let totalTokensIn = 0;
  let totalTokensOut = 0;
  let completedScenes = 0;
  let checkedScenes = 0;
  const clipFailures: string[] = [];
  const episodeData = episode;
  const reportProgress = () => Job.findByIdAndUpdate(jobId, {
    progress: 0.05 + (checkedScenes / scenes.length) * 0.9,
    statusMessage: `ช็อตพร้อม ${completedScenes}/${scenes.length} คลิป${clipFailures.length ? ` · ต้องแก้ ${clipFailures.length} คลิป` : ""}`,
    "tokens.in": totalTokensIn,
    "tokens.out": totalTokensOut,
  });

  async function generateScene(scene: typeof scenes[number], generate: typeof buildShotsForScene = buildShotsForScene) {
    checkAiCancellation();
    await Job.findByIdAndUpdate(jobId, { statusMessage: `AI กำลังสร้างช็อต ${scene.sceneCode}…` });
    const result = await generate(scene, episodeData, characters, prevSummary);
    completedScenes++;
    totalTokensIn += result.tokensIn;
    totalTokensOut += result.tokensOut;
    prevSummary = result.sceneSummary;
  }

  if (scenes.some(scene => scene.dramaBeat)) {
    await withDramaShotWork(episodeId, async () => {
      type SavedShot = { sceneId: unknown; order: number; durationSec: number; dialogue?: { lineTh?: string }[] };
      const byScene = new Map<string, SavedShot[]>();
      const saved = await Shot.find({ episodeId }).sort({ order: 1 }).select("sceneId order durationSec dialogue.lineTh")
        .lean<SavedShot[]>();
      for (const shot of saved) {
        const key = String(shot.sceneId);
        const entries = byScene.get(key) ?? [];
        entries.push(shot);
        byScene.set(key, entries);
      }
      for (const scene of scenes) {
        checkAiCancellation();
        const current = byScene.get(String(scene._id)) ?? [];
        const hasMissingDialogue = !!scene.dramaBeat && !scene.dramaBeat.dialogueFromShots && !scene.generatedDialogueRemoved &&
          !current.some(shot => shot.dialogue?.some(line => isSpokenLine(line.lineTh))) &&
          ((scene.dramaBeat.addedDialogue as AddedDramaLine[] | undefined)?.some(line => isSpokenLine(line.lineTh)) ||
            (!scene.dramaBeat.manualInsert && sourceDialogue.some(line =>
              line.idx >= (scene.sourceRange?.fromParagraph ?? 0) && line.idx <= (scene.sourceRange?.toParagraph ?? Infinity))));
        const hasCompleteShots = !!scene.dramaBeat && !scene.scriptNeedsShots && !scene.outfitsNeedShots && current.length === scene.shotCount &&
          scene.totalDurationSec === scene.estDurationSec && fitsDramaScene(current, scene.estDurationSec) && !hasMissingDialogue;
        if (hasCompleteShots && !regenerateAll) {
          completedScenes++;
          prevSummary = typeof scene.summary === "string" ? scene.summary : prevSummary;
        } else {
          try {
            await generateScene(scene, (clip, ep, cast, summary) =>
              generateShotsForScene(clip, ep, cast, summary, undefined, hasCompleteShots));
          } catch (error) {
            checkAiCancellation();
            if (!(error instanceof ShotGenerationError) || !error.clipProblem) throw error;
            clipFailures.push(error.message);
            totalTokensIn += error.tokens?.in ?? 0;
            totalTokensOut += error.tokens?.out ?? 0;
            prevSummary = typeof scene.summary === "string" ? scene.summary : prevSummary;
          }
        }
        checkedScenes++;
        await reportProgress();
      }
    });
  } else {
    const tasks = await Promise.allSettled(scenes.map(scene => enqueueAiWork(queues.llm, async () => {
      await generateScene(scene);
      checkedScenes++;
      await reportProgress();
    })));
    const failed = tasks.find(task => task.status === "rejected");
    if (failed) throw failed.reason;
  }

  checkAiCancellation();
  if (clipFailures.length) throw new ShotGenerationError(422,
    `${regenerateAll
      ? `สร้างช็อตใหม่สำเร็จ ${completedScenes}/${scenes.length} คลิป`
      : `ช็อตพร้อม ${completedScenes}/${scenes.length} คลิป · กดสร้างช็อตที่ยังขาดเพื่อทำต่อ`}\n${clipFailures.join("\n")}`);
  await Episode.findByIdAndUpdate(episodeId, { status: "shots_review" });
  await Job.findByIdAndUpdate(jobId, {
    status: "succeeded",
    progress: 1,
    "tokens.in": totalTokensIn,
    "tokens.out": totalTokensOut,
    finishedAt: new Date(),
  });
}
