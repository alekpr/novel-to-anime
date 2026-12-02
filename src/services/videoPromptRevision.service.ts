import { isObjectIdOrHexString } from "mongoose";
import type { Types } from "mongoose";
import { z } from "zod";
import { GenerationTask } from "../models/GenerationTask.js";
import { Scene } from "../models/Scene.js";
import { changedVideoPromptLines } from "../utils/videoPromptLanguage.js";
import { validAudioReferenceBindings, validPictureSlots, type VideoAudioReferenceSlot, type VideoReferenceSlot } from "../utils/videoClipInputs.js";
import { withProjectActivity } from "./projectLifecycle.service.js";
import { runningHubVideoKey } from "./runningHubVideo.service.js";
import { ManualReferenceSelection, resolveManualPromptReferences } from "./manualPromptReferences.js";

export const ManualVideoPromptInput = z.object({
  videoPrompt: z.string().max(100_000).refine(prompt => !!prompt.trim()),
  promptVersion: z.number().int().positive(),
  referenceSelection: ManualReferenceSelection.optional(),
});

export class VideoPromptRevisionError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message); }
}

type RevisionScene = {
  _id: Types.ObjectId;
  projectId: Types.ObjectId;
  dramaBeat?: unknown;
  shotsApproved?: boolean;
  clips: { clipCode: string; videoPrompt?: string; promptVersion?: number; durationSec?: number; stale?: boolean; referenceSlots?: VideoReferenceSlot[];
    audioReferenceSlots?: VideoAudioReferenceSlot[] }[];
};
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

async function editableClip(sceneId: string, clipCode: string, promptVersion: number) {
  if (!isObjectIdOrHexString(sceneId)) throw new VideoPromptRevisionError(404, "ไม่พบซีนนี้");
  const scene = await Scene.findById(sceneId).select("projectId dramaBeat shotsApproved clips").lean<RevisionScene>();
  const clip = scene?.clips.find(clip => clip.clipCode === clipCode);
  if (!scene || !clip) throw new VideoPromptRevisionError(404, "ไม่พบคลิปนี้");
  if (clip.stale || !clip.videoPrompt?.trim() || (scene.dramaBeat && !scene.shotsApproved)) {
    throw new VideoPromptRevisionError(409, "กรุณาสร้าง Video Prompt ล่าสุดในขั้น Data Prompt ก่อนแก้ไขพรอมป์");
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
    throw new VideoPromptRevisionError(422, "ชุดและภาพของตัวละครต้องตรงกับที่เลือกในขั้น Shots กรุณาเปลี่ยนชุดที่ขั้น Shots ก่อน");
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
      if (!referenceSlots) throw new VideoPromptRevisionError(422, "ภาพอ้างอิงที่เลือกไม่พร้อมใช้งานหรือเป็นภาพซ้ำ กรุณาตรวจรายการใน Bible & Ref");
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
