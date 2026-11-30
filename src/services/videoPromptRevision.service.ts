import { isObjectIdOrHexString } from "mongoose";
import type { Types } from "mongoose";
import { z } from "zod";
import { callStructured, LLMOutputValidationError, LLMRequestError } from "../llm/client.js";
import { checkAiCancellation } from "../llm/aiWork.js";
import { loadPrompt } from "../llm/prompts.js";
import { Episode } from "../models/Episode.js";
import { GenerationTask } from "../models/GenerationTask.js";
import { Scene } from "../models/Scene.js";
import { Shot } from "../models/Shot.js";
import { changedVideoPromptLines, usesLatinVideoDirection, usesLatinVideoPrompt, videoPromptShots, videoPromptStructure, videoShotCameraDetails } from "../utils/videoPromptLanguage.js";
import { exceedsPromptImageLimit, MAX_REFERENCE_IMAGES, PromptImageLimitError, PROMPT_IMAGE_LIMIT_MESSAGE, validAudioReferenceBindings, validPictureSlots, videoRatio, type VideoAudioReferenceSlot, type VideoReferenceSlot } from "../utils/videoClipInputs.js";
import { CAMERA_FRAMINGS, DRAMA_CAMERA_ANGLES, estimatePortraitFrameHeightM, isPortraitRatio, PORTRAIT_DIALOGUE_MAX_FRAME_HEIGHT_M } from "../utils/dramaCamera.js";
import { withProjectActivity } from "./projectLifecycle.service.js";
import { runningHubVideoKey } from "./runningHubVideo.service.js";
import { applyShotReferences, referencesForShot, shotReferenceCandidates, stripShotReferenceLines, type ShotReferenceScope } from "./shotRevisionReferences.js";
import { ManualReferenceSelection, resolveManualPromptReferences } from "./manualPromptReferences.js";
import { readPreviousBlocking } from "./sceneCameraHandoff.js";

export const VideoPromptRevisionInput = z.object({
  comment: z.string().trim().min(1).max(2000),
  promptVersion: z.number().int().positive(),
  sourceJobId: z.string().regex(/^[a-f0-9]{24}$/i).optional(),
  readyReferenceKeys: z.array(z.string().max(1000)).optional(),
});
export const ManualVideoPromptInput = z.object({
  videoPrompt: z.string().max(100_000).refine(prompt => !!prompt.trim()),
  promptVersion: z.number().int().positive(),
  referenceSelection: ManualReferenceSelection.optional(),
});

const cameraFeedback = /กล้อง|มุม(?:ภาพ|สูง|ต่ำ)|ภาพ(?:ระยะ)?ใกล้|ภาพ(?:ระยะ)?กว้าง|ระยะภาพ|เฟรม|เลนส์|ซูม|โฟกัส|ถ่ายใกล้|ถ่ายกว้าง|จับหน้า|\bcamera\b|\bframing\b|\blens\b|close[ -]?up|wide shot|\bzoom\b|\d+\s*mm\b/iu;

export class VideoPromptRevisionError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message); }
}

type RevisionScene = {
  _id: Types.ObjectId;
  projectId: Types.ObjectId;
  episodeId?: Types.ObjectId;
  order?: number;
  title?: string;
  summary?: string;
  timeOfDay?: string;
  sourceRange?: { fromParagraph: number; toParagraph: number };
  locationId?: Types.ObjectId;
  characterIds?: Types.ObjectId[];
  dramaBeat?: { entry?: string; exit?: string; dialoguePurpose?: string; supportingLocationIds?: Types.ObjectId[];
    continuesPrevious?: boolean; continuesPreviousEpisode?: boolean; sourceTimeJump?: boolean };
  shotsApproved?: boolean;
  clips: { clipCode: string; videoPrompt?: string; promptVersion?: number; durationSec?: number; stale?: boolean; referenceSlots?: VideoReferenceSlot[];
    audioReferenceSlots?: VideoAudioReferenceSlot[]; shotIds?: Types.ObjectId[] }[];
};
type ApprovedShot = ShotReferenceScope & { _id: Types.ObjectId; order: number; cameraSetup?: { subjectDistanceM?: number } };
type ScriptParagraph = { idx: number; text: string };
type SourceVideo = {
  _id: Types.ObjectId;
  params?: { promptVersion?: number };
  outputs: { type?: string; url?: string }[];
};

function revisionSource(source?: SourceVideo | null) {
  return {
    sourceJobId: source ? String(source._id) : undefined,
    sourceVideoCount: source?.outputs.filter(output => output.type === "video" && output.url).length ?? 0,
    sourcePromptVersion: source?.params?.promptVersion,
  };
}

function feasibleCamera(original: string, revised: string, portrait: boolean, approvedDistance?: number) {
  const before = videoShotCameraDetails(original);
  const after = videoShotCameraDetails(revised);
  if (after.angle && after.angle !== before.angle && !DRAMA_CAMERA_ANGLES.some(angle => angle === after.angle)) return false;
  if (after.setup === before.setup && after.distance === before.distance) return true;
  const setup = after.setup?.match(/^(\d+(?:\.\d+)?) mm (.+)$/i);
  const framing = setup?.[2].toLowerCase();
  const focalLength = Number(setup?.[1]);
  const distance = after.distance === undefined ? approvedDistance : Number(after.distance);
  if (!CAMERA_FRAMINGS.some(size => size === framing) || !Number.isFinite(focalLength) || focalLength <= 0 ||
      (distance !== undefined && (!Number.isFinite(distance) || distance <= 0))) return false;
  const visibleSpeech = revised.split(/\r?\n/u).some(line => /<d>/i.test(line) &&
    !/(?:\bsays |\)\s+)(?:through the phone speaker|from offscreen)/i.test(line));
  if (!portrait || !visibleSpeech) return true;
  if (framing !== "medium close-up" && framing !== "close-up") return false;
  return distance === undefined || estimatePortraitFrameHeightM(focalLength, distance) <= PORTRAIT_DIALOGUE_MAX_FRAME_HEIGHT_M[framing];
}

async function editableClip(sceneId: string, clipCode: string, promptVersion: number) {
  if (!isObjectIdOrHexString(sceneId)) throw new VideoPromptRevisionError(404, "ไม่พบซีนนี้");
  const scene = await Scene.findById(sceneId).select("projectId episodeId order title summary timeOfDay sourceRange locationId characterIds dramaBeat shotsApproved clips").lean<RevisionScene>();
  const clip = scene?.clips.find(clip => clip.clipCode === clipCode);
  if (!scene || !clip) throw new VideoPromptRevisionError(404, "ไม่พบคลิปนี้");
  if (clip.stale || !clip.videoPrompt?.trim() || (scene.dramaBeat && !scene.shotsApproved)) {
    throw new VideoPromptRevisionError(409, "กรุณาสร้าง Video Prompt ล่าสุดในขั้น 6 ก่อนปรับจากคอมเมนต์");
  }
  const version = clip.promptVersion ?? 1;
  if (promptVersion !== version) throw new VideoPromptRevisionError(409, "พรอมป์เปลี่ยนแล้ว กรุณาตรวจเวอร์ชันล่าสุดแล้วลองอีกครั้ง");
  return { scene, clip, version, original: clip.videoPrompt };
}

type EditableClip = Awaited<ReturnType<typeof editableClip>>;

function sameWardrobe(original: string, revised: string, priorSlots: VideoReferenceSlot[], slots: VideoReferenceSlot[]) {
  const wardrobe = (prompt: string) => [...prompt.matchAll(/^Wardrobe for <Subject (\d+)>:[^\r\n]+/gmu)];
  const saved = wardrobe(original);
  if (!saved.length) return true;
  if (JSON.stringify(saved.map(line => line[0])) !== JSON.stringify(wardrobe(revised).map(line => line[0]))) return false;
  const refKey = (prompt: string, subject: string, pictures: VideoReferenceSlot[]) => {
    const index = prompt.match(new RegExp(`^<Subject ${subject}>: <Picture (\\d+)>`, "m"))?.[1];
    return index ? pictures.find(slot => slot.index === Number(index))?.resourceKey : undefined;
  };
  return saved.every(([, subject]) => refKey(original, subject, priorSlots) === refKey(revised, subject, slots));
}

async function storeClipPrompt<T extends object>({ scene, clip, version, original }: EditableClip,
  videoPrompt: string, revision: T, referenceSlots?: VideoReferenceSlot[]) {
  if (!sameWardrobe(original, videoPrompt, clip.referenceSlots ?? [], referenceSlots ?? clip.referenceSlots ?? [])) {
    throw new VideoPromptRevisionError(422, "ชุดและภาพของตัวละครต้องตรงกับที่เลือกในขั้น 4 กรุณาเปลี่ยนชุดที่ขั้น 4 ก่อน");
  }
  const promptVersion = version + 1;
  const promptRevision = { ...revision, updatedAt: new Date(), changedLines: changedVideoPromptLines(original, videoPrompt) };
  const saved = await Scene.updateOne({
    _id: scene._id, projectId: scene.projectId, ...(scene.dramaBeat ? { shotsApproved: true } : {}),
    clips: { $elemMatch: {
      clipCode: clip.clipCode, videoPrompt: original, promptVersion: clip.promptVersion ?? null,
      durationSec: clip.durationSec ?? null, stale: { $ne: true },
    } },
  }, { $set: {
    "clips.$.videoPrompt": videoPrompt, "clips.$.promptVersion": promptVersion, "clips.$.promptRevision": promptRevision,
    ...(referenceSlots ? { "clips.$.referenceSlots": referenceSlots } : {}),
  } });
  if (!saved.matchedCount) throw new VideoPromptRevisionError(409, "พรอมป์เปลี่ยนระหว่างปรับ กรุณาตรวจเวอร์ชันล่าสุดแล้วลองอีกครั้ง");
  return { videoPrompt, promptVersion, promptRevision };
}

function videoJobFilter(scene: RevisionScene, clipCode: string) {
  return { projectId: scene.projectId, workflowKey: runningHubVideoKey,
    "target.type": "scene", "target.id": scene._id, "params.clipCode": clipCode };
}

const completedVideo = { status: "succeeded", outputs: { $elemMatch: { type: "video", url: /\S/ } } };

export async function saveManualVideoPrompt(sceneId: string, clipCode: string, input: z.infer<typeof ManualVideoPromptInput>) {
  const current = await editableClip(sceneId, clipCode, input.promptVersion);
  if (input.videoPrompt === current.original && !input.referenceSelection) throw new VideoPromptRevisionError(400, "ข้อความพรอมป์ยังเหมือนเดิม");
  if (current.clip.audioReferenceSlots && !validAudioReferenceBindings(input.videoPrompt, current.clip.audioReferenceSlots)) {
    throw new VideoPromptRevisionError(422, "หมายเลข Audio และผู้พูดต้องตรงกับไฟล์อ้างอิงที่บันทึกไว้");
  }
  return withProjectActivity(String(current.scene.projectId), async () => {
    let referenceSlots: VideoReferenceSlot[] | undefined;
    if (input.referenceSelection) {
      referenceSlots = await resolveManualPromptReferences(current.scene.projectId, current.clip.referenceSlots ?? [], input.referenceSelection);
      if (!referenceSlots) throw new VideoPromptRevisionError(422, "ภาพอ้างอิงที่เลือกไม่พร้อมใช้งานหรือเป็นภาพซ้ำ กรุณาตรวจรายการในขั้น 5");
      if (!validPictureSlots(input.videoPrompt, referenceSlots)) {
        throw new VideoPromptRevisionError(422, "หมายเลข Picture ในพรอมป์ต้องตรงกับภาพที่เลือก");
      }
    }
    const source = await GenerationTask.findOne({ ...videoJobFilter(current.scene, clipCode), ...completedVideo })
      .sort({ createdAt: -1 }).select("outputs params.promptVersion").lean<SourceVideo>();
    const saved = await storeClipPrompt(current, input.videoPrompt, { kind: "manual" as const, ...revisionSource(source) }, referenceSlots);
    return { ...saved, ...(referenceSlots && { referenceSlots }) };
  });
}

export async function reviseVideoPrompt(sceneId: string, clipCode: string, input: z.infer<typeof VideoPromptRevisionInput>) {
  const current = await editableClip(sceneId, clipCode, input.promptVersion);
  const { scene, clip, original } = current;
  if (exceedsPromptImageLimit(original, clip.referenceSlots?.length)) throw new VideoPromptRevisionError(422, PROMPT_IMAGE_LIMIT_MESSAGE);
  const promptShots = videoPromptShots(original);
  if (!promptShots.length) {
    throw new VideoPromptRevisionError(422, "ไม่พบแผนช็อตในพรอมป์ กรุณาสร้างพรอมป์ใหม่ในขั้น 6");
  }

  return withProjectActivity(String(scene.projectId), async () => {
    const jobFilter = videoJobFilter(scene, clipCode);
    const activeFilter = { ...jobFilter, status: { $in: ["queued", "running"] } };
    const source = input.sourceJobId ? await GenerationTask.findOne({
      ...jobFilter, ...completedVideo, _id: input.sourceJobId,
    }).select("outputs params.promptVersion").lean<SourceVideo>() : undefined;
    if (input.sourceJobId && !source) throw new VideoPromptRevisionError(409, "ไม่พบวิดีโอต้นทางของคลิปนี้ กรุณาโหลดข้อมูลอีกครั้ง");
    if (await GenerationTask.exists(activeFilter)) {
      throw new VideoPromptRevisionError(409, "รอให้คลิปที่กำลังสร้างเสร็จก่อนปรับพรอมป์");
    }

    const allowCameraEdits = cameraFeedback.test(input.comment);
    const cameraInstruction = allowCameraEdits
      ? "Apply requested camera changes to the relevant shot directions and the approved lens and shot size in the heading when applicable. Describe the framing and camera move in cinematic language. Keep the format and opening and closing physical camera angles, and keep on-camera speakers' faces clear."
      : "Keep the camera angles and lens, framing, and distance labels exactly as written.";
    const range = scene.sourceRange;
    const clipIndex = scene.clips.indexOf(clip);
    const clipOpening = clipIndex === 0 && scene.episodeId && scene.order !== undefined
      ? { ...scene, episodeId: scene.episodeId, order: scene.order } : undefined;
    const [details, episode] = await Promise.all([
      Shot.find({ sceneId: scene._id }).sort({ order: 1 })
        .select("order shotCode characterIds propIds locationId action emotion direction portraitFraming durationSec camera cameraAngle cameraMovement narrativePurpose cameraSetup dialogue sfx")
        .lean<ApprovedShot[]>(),
      scene.episodeId && (range || clipOpening) ? Episode.findById(scene.episodeId).select(range ? "paragraphs number" : "number")
        .lean<{ paragraphs?: ScriptParagraph[]; number?: number }>() : undefined,
    ]);
    const script = range ? episode?.paragraphs?.filter(p => p.idx >= range.fromParagraph && p.idx <= range.toParagraph) : undefined;
    const prior = clipOpening ? await readPreviousBlocking(clipOpening, { projectId: scene.projectId, number: episode?.number }) : undefined;
    const openingHandoff = prior ? { clip: prior.sceneCode, fromPreviousEpisode: prior.crossEpisode,
      physicalState: prior.endBlocking, closingAngle: prior.angle } : undefined;
    const detailsById = new Map(details.map(shot => [String(shot._id), shot]));
    const clipShots = (clip.shotIds ?? []).map(id => detailsById.get(String(id)));
    const sceneLocations = [scene.locationId, ...(scene.dramaBeat?.supportingLocationIds ?? [])].filter((id): id is Types.ObjectId => !!id);
    const slots = clip.referenceSlots ?? [];
    const knownRefs = !/<Picture\s+\d+>/i.test(original) || slots.length > 0;
    const candidates = await shotReferenceCandidates(scene.projectId, clipShots.filter((shot): shot is ApprovedShot => !!shot), sceneLocations,
      knownRefs ? input.readyReferenceKeys ?? [] : [], slots);
    const shots = promptShots.map((shot, i) => {
      const approvedShot = clipShots[i];
      return { ...shot, approvedShot, candidates: referencesForShot(candidates, approvedShot, sceneLocations) };
    });
    const structureOptions = { allowCameraEdits, ignoreReferenceTags: true };
    const structure = videoPromptStructure(original, structureOptions);
    const refTags = new Set([...original.matchAll(/<(?:Subject|Picture)\s+\d+>/gi)].map(match => match[0].toLowerCase().replace(/\s+/gu, " ")));
    const shotRevision = z.object({
      shotNumber: z.number().int().positive(), shotPrompt: z.string().trim().min(1).max(30_000),
      references: z.array(z.object({ key: z.string(), use: z.string().trim().min(1).max(200) })).max(MAX_REFERENCE_IMAGES).default([]),
    });
    const schema = z.object({ revisions: z.array(shotRevision).min(1).max(shots.length) }).transform(({ revisions }, ctx) => {
      const byNumber = new Map(revisions.map(revision => [revision.shotNumber, revision]));
      if (byNumber.size !== revisions.length || revisions.some(revision => !shots.some(shot => shot.number === revision.shotNumber))) {
        ctx.addIssue({ code: "custom", message: "Revise only valid shot numbers from this clip, once each." });
        return z.NEVER;
      }
      const portrait = isPortraitRatio(videoRatio(original) ?? "");
      const refEdits: Parameters<typeof applyShotReferences>[2] = [];
      let rewritten = "";
      let cursor = 0;
      for (const shot of shots) {
        const revision = byNumber.get(shot.number);
        if (!revision) continue;
        const edited = revision.shotPrompt;
        const blocks = videoPromptShots(edited);
        if (blocks.length !== 1 || blocks[0].text !== edited || blocks[0].number !== shot.number || !usesLatinVideoPrompt(edited) ||
            [...edited.matchAll(/<(?:Subject|Picture)\s+\d+>/gi)].some(match => !refTags.has(match[0].toLowerCase().replace(/\s+/gu, " "))) ||
            /^\s*(?:(?:Shot reference|User feedback|Revision notes?|BACKGROUND ACTIVITY, SOUND AND EDITING|overall_soundscape)\s*[:\n]|Wardrobe for <Subject )/im.test(edited) ||
            !feasibleCamera(shot.text, edited, portrait, shot.approvedShot?.cameraSetup?.subjectDistanceM)) {
          ctx.addIssue({ code: "custom", message: `Return the original shot heading and only one complete shot block per revision. Use a feasible camera and let the system bind picture tags. ${cameraInstruction}` });
          return z.NEVER;
        }
        const selections = revision.references.flatMap(ref => {
          const candidate = shot.candidates.find(item => item.resourceKey === ref.key);
          return candidate && usesLatinVideoDirection(ref.use) && !/[<>\r\n]/u.test(ref.use) ? [{ candidate, use: ref.use }] : [];
        });
        if (selections.length !== revision.references.length || new Set(revision.references.map(ref => ref.key)).size !== revision.references.length) {
          ctx.addIssue({ code: "custom", message: `For shot ${shot.number}, select only updated image keys from its candidates and describe each use in English.` });
          return z.NEVER;
        }
        rewritten += original.slice(cursor, shot.start) + edited;
        cursor = shot.end;
        refEdits.push({ end: rewritten.length, references: selections });
      }
      rewritten += original.slice(cursor);
      if (videoPromptStructure(rewritten, structureOptions) !== structure) {
        ctx.addIssue({ code: "custom", message: "Keep each shot's timing, exact dialogue, opening blocking and speaker tags." });
        return z.NEVER;
      }
      try {
        const result = applyShotReferences(slots, rewritten, refEdits);
        if (changedVideoPromptLines(original, result.videoPrompt).length) return { videoPrompt: result.videoPrompt, shotNumbers: [...byNumber.keys()].sort((a, b) => a - b), referenceSlots: result.slots, selectedReferences: result.references };
        ctx.addIssue({ code: "custom", message: "Apply an actual change to the production directions or image selections that addresses the feedback." });
      } catch (error) {
        if (!(error instanceof PromptImageLimitError)) throw error;
        ctx.addIssue({ code: "custom", message: `This clip supports only ${MAX_REFERENCE_IMAGES} pictures. Use fewer additional images or reuse existing slots.` });
      }
      return z.NEVER;
    });
    let revision: z.infer<typeof schema>;
    const previousClip = videoPromptShots(scene.clips[clipIndex - 1]?.videoPrompt ?? "").at(-1)?.text;
    const nextClip = videoPromptShots(scene.clips[clipIndex + 1]?.videoPrompt ?? "")[0]?.text;
    try {
      const { data } = await callStructured({
        system: `Read the scene script and Step 4 shot plan before revising this clip. Use the story beat, the approved dialogue, and what is happening on either side of each cut to decide which parts of the clip need to change for the feedback. Return only the relevant shot blocks; revise several together when the feedback affects a continuous sequence or adjoining performances. Keep each action feasible within its exact time. Carry positions, action, eyelines, screen direction and wardrobe across cuts. A Wardrobe for <Subject N> line in continuity is a locked selection from Step 4. Keep that outfit throughout the revised directions and omit conflicting clothing requested in a comment. When openingHandoff is present, begin revisions to the first shot from that clip's final physical state, including across episode boundaries. Preserve positions relative to the set, eyelines and held props and continue movement in progress without replaying it. Omit any closing transition from the prior episode. For dialogue through the phone speaker, frame the receiving device tightly and keep visible mouths still during that line; resume visible speech only on the approved reply. Preserve any approved cut to a caller speaking at their own location. Preserve each original [Shot N] heading and timing; write production directions in English and copy the dialogue tags verbatim with their original speakers. ${cameraInstruction} Re-evaluate image references for every rewritten shot. Select the relevant updated image keys from its candidates, considering what actually appears in that shot. Reuse existing images when they still fit. The system binds those keys to pictures; do not write new Picture tags or a Shot reference line. Return JSON: {"revisions":[{"shotNumber":1,"shotPrompt":"[Shot 1] ...","references":[{"key":"exact candidate resourceKey","use":"the phone's chipped corner as it turns in his hand"}]}]}. Use an empty references array if none of the available photos help.\n\n${loadPrompt("vehicle-continuity.txt")}`,
        user: JSON.stringify({ scene: { title: scene.title, summary: scene.summary, timeOfDay: scene.timeOfDay,
          entry: scene.dramaBeat?.entry, exit: scene.dramaBeat?.exit, dialoguePurpose: scene.dramaBeat?.dialoguePurpose },
          script, sceneShotPlan: details, feedback: input.comment,
          continuity: original.slice(0, promptShots[0].start), openingHandoff, previousClip, nextClip, slots, maxPictures: MAX_REFERENCE_IMAGES,
          shots: shots.map(({ number, text, approvedShot, candidates: references }) => ({ number, text: stripShotReferenceLines(text), approvedShotId: approvedShot?._id, references })),
        }),
        schema,
        temperature: 0.2,
        maxRetries: 1,
      });
      revision = data;
    } catch (error) {
      checkAiCancellation();
      if (error instanceof LLMOutputValidationError) {
        throw new VideoPromptRevisionError(422, "AI ยังปรับช็อตให้ตรงคอมเมนต์โดยรักษาเวลา บทพูด ความต่อเนื่อง และภาพอ้างอิงไม่เกิน 9 รูปไม่ได้");
      }
      if (error instanceof LLMRequestError && error.status === 429) throw new VideoPromptRevisionError(429, error.message);
      throw new VideoPromptRevisionError(502, "AI ปรับพรอมป์ไม่สำเร็จ กรุณาลองอีกครั้ง");
    }
    if (await GenerationTask.exists(activeFilter)) {
      throw new VideoPromptRevisionError(409, "มีงานสร้างวิดีโอเริ่มขึ้นระหว่างปรับพรอมป์ กรุณารอให้งานเสร็จแล้วลองอีกครั้ง");
    }

    const { videoPrompt, referenceSlots, shotNumbers, selectedReferences } = revision;
    checkAiCancellation();
    const saved = await storeClipPrompt(current, videoPrompt, {
      comment: input.comment, ...revisionSource(source), shotNumbers, selectedReferences,
    }, referenceSlots);
    return { ...saved, referenceSlots };
  });
}
