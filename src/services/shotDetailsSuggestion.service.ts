import { z } from "zod";
import type { Types } from "mongoose";
import { callStructured } from "../llm/client.js";
import { loadPrompt } from "../llm/prompts.js";
import { Character } from "../models/Character.js";
import { Episode } from "../models/Episode.js";
import { Location } from "../models/Location.js";
import { PropObject } from "../models/PropObject.js";
import { Scene } from "../models/Scene.js";
import { Shot } from "../models/Shot.js";
import { CAMERA_MOVEMENTS, cameraAngleFromDirection, cameraDirectionMatchesAngle, distinctDramaAngles, portraitFocusCount } from "../utils/dramaCamera.js";
import { dramaSpeechSeconds, isSpokenLine } from "../utils/dramaDialogue.js";
import { continuesFromNeighbor, readSceneHandoffs } from "./sceneCameraHandoff.js";
import { ShotDetailsSuggestionPatch, ShotDetailsSuggestionResult, type ShotDetailsSuggestion, type ShotDetailsSuggestionInput } from "../schemas/shotDetails.js";
import { CameraSetupSchema } from "../schemas/llm.js";
import { ShotGenerationError } from "./shot.service.js";
import type { DramaScene } from "./shortDramaPrompt.service.js";

type StoredShot = Omit<Partial<ShotDetailsSuggestion["details"]>, "direction"> & {
  _id: Types.ObjectId;
  sceneId: Types.ObjectId;
  updatedAt?: Date;
  order: number;
  durationSec: number;
  characterIds: Types.ObjectId[];
  propIds?: Types.ObjectId[];
  direction?: Partial<ShotDetailsSuggestion["details"]["direction"]>;
  dialogue: { speakerId?: Types.ObjectId; lineTh?: string; tone?: string; actionDuringSpeech?: string; audioSource?: string }[];
};

type EditableDetails = ShotDetailsSuggestion["details"];
type ShotScene = DramaScene & { sourceRange?: { fromParagraph: number; toParagraph: number } };
type StoryEpisode = { projectId: Types.ObjectId; number: number; paragraphs?: { idx: number; text: string }[] };

function scriptForScene(scene: ShotScene, episode: StoryEpisode | null) {
  const range = scene.sourceRange;
  return range ? episode?.paragraphs?.filter(p => p.idx >= range.fromParagraph && p.idx <= range.toParagraph)
    .map(p => p.text).join("\n").slice(0, 12_000) : undefined;
}


export async function suggestShotDetails(id: string, input: z.infer<typeof ShotDetailsSuggestionInput>) {
  const shot = await Shot.findById(id).lean<StoredShot>();
  if (!shot) throw new ShotGenerationError(404, "ไม่พบช็อต");
  if (input.updatedAt !== undefined && new Date(input.updatedAt).getTime() !== shot.updatedAt?.getTime()) {
    throw new ShotGenerationError(409, "ช็อตมีการเปลี่ยนแปลง กรุณาเปิดช็อตเวอร์ชันล่าสุด");
  }
  const scene = await Scene.findById(shot.sceneId).lean<ShotScene>();
  if (!scene) throw new ShotGenerationError(404, "ไม่พบคลิปของช็อตนี้");

  const [episode, siblings, characters, location, props] = await Promise.all([
    Episode.findById(scene.episodeId).select("projectId number paragraphs").lean<StoryEpisode>(),
    Shot.find({ sceneId: shot.sceneId, _id: { $ne: shot._id } })
      .sort({ order: 1 }).select("order action camera cameraAngle direction dialogue.lineTh")
      .lean<Pick<StoredShot, "order" | "action" | "camera" | "cameraAngle" | "direction" | "dialogue">[]>(),
    Character.find({ _id: { $in: [...shot.characterIds, ...shot.dialogue.map(line => line.speakerId).filter(Boolean)] } })
      .select("name personality performanceStyle relationships voice.pace voice.speechHabits voice.defaultEmotion voice.pitch voice.timbre voice.accent").lean<{
        _id: Types.ObjectId; name: string; personality?: string; performanceStyle?: string;
        relationships?: { characterId?: Types.ObjectId; type?: string; note?: string }[];
        voice?: { pace?: string; speechHabits?: string[]; defaultEmotion?: string; pitch?: string; timbre?: string; accent?: string };
      }[]>(),
    scene.locationId ? Location.findById(scene.locationId).select("name locationBlock")
      .lean<{ name: string; locationBlock?: string }>() : undefined,
    shot.propIds?.length ? PropObject.find({ _id: { $in: shot.propIds } }).select("name description")
      .lean<{ name: string; description?: string }[]>() : [],
  ]);
  const neighbors = scene.dramaBeat ? await readSceneHandoffs(scene, episode ?? undefined) : undefined;
  const earlier = siblings.filter(item => item.order < shot.order).at(-1);
  const later = siblings.find(item => item.order > shot.order);
  const previousCut = !earlier ? neighbors?.previous : undefined;
  const nextCut = !later ? neighbors?.next : undefined;
  const names = new Map(characters.map(character => [String(character._id), character.name]));
  const visible = shot.characterIds.map(characterId => names.get(String(characterId))).filter(Boolean);
  const onCamera = [...new Set(shot.dialogue.filter(line => !line.audioSource && isSpokenLine(line.lineTh))
    .map(line => names.get(String(line.speakerId))).filter(Boolean))];
  const draft = {
    action: shot.action ?? "", emotion: shot.emotion ?? "", camera: shot.camera ?? "",
    cameraMovement: shot.cameraMovement ?? undefined, cameraMovementType: shot.cameraMovementType,
    narrativePurpose: shot.narrativePurpose ?? undefined, sfx: shot.sfx ?? undefined,
    cameraAngle: shot.cameraAngle ?? undefined,
    cameraSetup: CameraSetupSchema.safeParse(shot.cameraSetup).data, portraitFraming: shot.portraitFraming ?? undefined,
    ...input.draft,
    direction: {
      blocking: "", endBlocking: "", performance: "", cut: "", backgroundActivity: "",
      ...shot.direction, ...input.draft.direction,
    },
  };
  const script = scriptForScene(scene, episode);

  const schema = ShotDetailsSuggestionResult.superRefine(({ details }, ctx) => {
    const issue = (field: string, message: string) => ctx.addIssue({ code: "custom", path: ["details", field], message });
    if (!details.action || !details.camera) issue("action", "Describe the visible action and camera.");
    if (draft.direction.endBlocking && !details.direction.endBlocking) issue("direction", "Keep the endBlocking description.");
    if (Boolean(details.cameraAngle) !== Boolean(draft.cameraAngle) ||
        Boolean(details.cameraSetup) !== Boolean(draft.cameraSetup) ||
        Boolean(details.portraitFraming) !== Boolean(draft.portraitFraming)) {
      issue("cameraSetup", "Retain the structured camera fields provided in the draft; omit each field that was not provided.");
    }
    if (details.cameraSetup && !details.cameraSetup.depthOfField) issue("cameraSetup", "Describe what stays sharp and how soft the background should be.");
    const angle = details.cameraAngle ?? cameraAngleFromDirection(details.camera);
    if (angle && !cameraDirectionMatchesAngle(details.camera, angle)) issue("camera", "Match the prose camera description to the chosen angle.");
    if (angle && ((previousCut?.angle && !distinctDramaAngles(angle, previousCut.angle)) ||
                  (nextCut?.angle && !distinctDramaAngles(angle, nextCut.angle)))) {
      issue("cameraAngle", "Choose a distinct physical camera angle at the clip boundary.");
    }
    const portrait = details.portraitFraming;
    if (!portrait) return;
    const focus = new Set(portrait.focusCharacterNames);
    const count = portraitFocusCount(portrait.layout);
    if (!portrait.placement || focus.size !== portrait.focusCharacterNames.length ||
        (count !== undefined && focus.size !== count) || [...focus].some(name => !visible.includes(name)) ||
        onCamera.some((name, i) => name !== portrait.focusCharacterNames[i])) {
      issue("portraitFraming", "Focus only on visible cast, in speaking order, with the focal count required by the portrait layout.");
    }
    if (!onCamera.length || !draft.cameraSetup) return;
    const setup = details.cameraSetup;
    const size = setup?.framing;
    const readableSize = size === "medium close-up" || size === "close-up" || (scene.dramaBeat && size === "medium shot");
    if (!readableSize || count === undefined) {
      issue("portraitFraming", "For visible speech in portrait, keep the face prominent. A medium shot can show a meaningful gesture together with the speaker in a drama clip.");
    }
  });

  const patchSchema = ShotDetailsSuggestionPatch.transform(({ details, note }) => ({
    note,
    details: {
      ...draft, ...details,
      direction: { ...draft.direction, ...details.direction },
      cameraSetup: details.cameraSetup ? { ...draft.cameraSetup, ...details.cameraSetup } : draft.cameraSetup,
      portraitFraming: details.portraitFraming ? { ...draft.portraitFraming, ...details.portraitFraming } : draft.portraitFraming,
    },
  })).pipe(schema);

  const { data } = await callStructured({
    system: `กำกับด้วยภาษาภาพยนตร์ แก้เฉพาะช็อตปัจจุบันตาม feedback ใช้ draft เป็นรายละเอียดตั้งต้น หากไม่มีรายละเอียดการแสดงหรือน้ำเสียง ให้อนุมานจากนิสัย บทพูด และสถานการณ์โดยไม่ขัดกับข้อมูลที่มี
ตอบ JSON รูปแบบ {"details":{"action":"ข้อความที่แก้","direction":{"blocking":"ข้อความที่แก้"}},"note":"สรุปสั้น ๆ เป็นภาษาไทย"} ตัวอย่างนี้แสดงรูปแบบเท่านั้น
details ส่งเฉพาะช่องที่ต้องเปลี่ยน ระบบจะเก็บค่าเดิมในช่องที่ละไว้ ชื่อช่องที่อนุญาตคือ action, camera, cameraMovement, cameraMovementType, narrativePurpose, sfx, emotion, cameraAngle, cameraSetup, portraitFraming, direction ใช้ cameraAngle, cameraSetup และ portraitFraming เมื่อช็อตมีข้อมูลชุดนั้นอยู่แล้วเท่านั้น direction ใช้ช่อง carryIn, blocking, endBlocking, performance, cut, backgroundActivity cameraMovementType ใช้เฉพาะเมื่อจำเป็นต้องเปลี่ยนประเภทการเคลื่อนกล้อง เลือกค่าจาก ${CAMERA_MOVEMENTS.join(", ")} และให้ cameraMovement อธิบายรายละเอียดที่สอดคล้องกัน ห้ามใส่ข้อมูลบริบท เช่น order, durationSec, dialogue, props หรือ breakQuality ในผลลัพธ์
คำขอผู้ใช้แก้รายละเอียดการจัดฉากเดิมภายในช็อตได้ ให้ปรับทุกช่องที่อ้างถึงการกระทำหรือสภาพเดิมให้สอดคล้องกัน ใช้บทและแผนคลิปเป็นบริบทรักษาเหตุการณ์หลัก รักษาบทพูด ผู้พูด ตัวละครในภาพ พร็อพ เวลา ลำดับช็อต และการส่งต่อตำแหน่งจากช็อตข้างเคียง ถ้าต้องแก้ช็อตข้างเคียงด้วย ให้บอกว่าติดอะไรใน note และเสนอเฉพาะส่วนที่ทำได้ในช็อตนี้
เลือกภาพจากสิ่งที่คนดูต้องสังเกตในจังหวะนั้น เช่น มือที่เปลี่ยนแรงจับ สายตาของคนฟัง หรือสิ่งที่เพิ่งถูกเผย ให้การเคลื่อนกล้องเริ่มได้ระหว่างการแสดงหรือบทพูด ระบุคิวเริ่ม สิ่งที่ตาม และเฟรมจบ ถ้าค้างกล้องให้บอกว่าคนดูต้องจับอะไรในเฟรมนั้น ถ้าเปลี่ยนมุม ให้รักษาแกนและใช้มุมต่างจากคลิปข้างเคียงที่อยู่ตรงรอยตัด สำหรับแนวตั้งให้เห็นหน้าผู้พูดชัดพออ่านอารมณ์ ใช้ภาพระยะกลางได้เมื่อสีหน้าและท่าทางสำคัญต้องอยู่ในภาพเดียวกัน ระบุระยะชัดเฉพาะที่เกี่ยวข้อง เว้นตัวเลขระยะจากกล้องถึงตัวละคร ถ้ามีเสียงจากโทรศัพท์ ให้คงภาพใกล้เครื่องฝั่งคนรับและไม่มีคนในเฟรมขยับปากตามเสียงปลายสาย\n\n${loadPrompt("vehicle-continuity.txt")}`,
    user: JSON.stringify({
      feedback: input.feedback,
      bible: characters.map(({ name, personality, performanceStyle, voice, relationships }) => ({
        name, personality, performanceStyle, voice, relationships: relationships?.map(({ characterId, type, note }) =>
          ({ character: names.get(String(characterId)), type, note })),
      })),
      story: { title: scene.title, summary: scene.summary, mood: scene.mood, durationSec: scene.estDurationSec, plan: scene.dramaBeat, location, script },
      shot: {
        order: shot.order, durationSec: shot.durationSec, estimatedSpeechSec: dramaSpeechSeconds(shot.dialogue),
        dialogue: shot.dialogue.map(line => ({ speaker: names.get(String(line.speakerId)), text: line.lineTh,
          tone: line.tone, audioSource: line.audioSource, actionDuringSpeech: line.actionDuringSpeech })),
        visible, onCamera, props, draft,
      },
      previousShot: earlier, nextShot: later,
      previousCut: previousCut && { clip: previousCut.sceneCode, angle: previousCut.angle,
        endBlocking: continuesFromNeighbor(scene, previousCut) ? previousCut.endBlocking : undefined },
      nextCut: nextCut && { clip: nextCut.sceneCode, angle: nextCut.angle,
        openingBlocking: continuesFromNeighbor(nextCut, { ...scene, crossEpisode: nextCut.crossEpisode }) ? nextCut.frame : undefined },
    }),
    schema: patchSchema,
    temperature: 0.2,
    maxTokens: 6000,
  });
  return data;
}
