import { z } from "zod";
import type { Types } from "mongoose";
import { callStructured } from "../llm/client.js";
import { loadPrompt } from "../llm/prompts.js";
import { Character } from "../models/Character.js";
import { Location } from "../models/Location.js";
import { Scene } from "../models/Scene.js";
import { Shot } from "../models/Shot.js";
import { PropObject } from "../models/PropObject.js";
import { assembleShortDramaH3 } from "../templates/shortDramaH3.js";
import { DRAMA_REPLAN_MESSAGE, fitsDramaScene, isDramaClipDuration } from "../utils/shortDrama.js";
import { countDramaDialogue } from "../utils/dramaDialogue.js";
import { Project } from "../models/Project.js";
import { characterImageKey, locationImageKey, outfitImageKeys, propImageKey } from "../utils/imageReferenceKeys.js";
import { usesLatinVideoDirection, usesLatinVideoPrompt } from "../utils/videoPromptLanguage.js";
import { cameraAngleFromDirection, isPortraitRatio, type CameraSetup, type DramaCameraAngle, type PortraitFraming } from "../utils/dramaCamera.js";
import { continuesFromNeighbor, validateSceneCameraHandoff } from "./sceneCameraHandoff.js";

const DirectionText = z.string().trim().min(1)
  .refine(usesLatinVideoDirection, "Write all production directions in English without dialogue tags.");
const SpokenDelivery = z.string().trim().max(100).regex(/^(?:in an? [a-zA-Z][a-zA-Z ,'-]* voice)?$/,
  'Use an English phrase like "in a low, steady voice", or an empty string.').catch("");
const VisualDirection = z.object({
  overview: DirectionText,
  references: z.array(z.object({ subject: z.number().int(), description: DirectionText })),
  blocking: DirectionText,
  openingBlocking: z.string().trim().refine(usesLatinVideoDirection).default(""),
  soundAndEditing: DirectionText,
  shots: z.array(z.object({
    order: z.number().int(),
    direction: DirectionText,
    portraitFraming: z.string().trim().refine(usesLatinVideoDirection).default(""),
    spokenDelivery: z.array(z.object({
      language: z.string().trim().max(50).regex(/^[a-zA-Z]+(?:[ -][a-zA-Z]+)*$/, "Name the language of the original line in English."),
      cue: SpokenDelivery,
      actionDuringSpeech: z.string().trim().refine(usesLatinVideoDirection).default(""),
    })),
  })),
});

export type DramaScene = {
  _id: Types.ObjectId;
  projectId: Types.ObjectId;
  episodeId: Types.ObjectId;
  updatedAt: Date;
  sceneCode: string;
  order: number;
  title?: string;
  estDurationSec?: number;
  summary?: string;
  mood?: string;
  timeOfDay?: string;
  locationId?: Types.ObjectId;
  characterIds: Types.ObjectId[];
  shotsApproved?: boolean;
  clips: { promptVersion?: number; videoPrompt?: string; stale?: boolean }[];
  dramaBeat?: {
    entry: string;
    exit: string;
    continuesPrevious?: boolean;
    dialoguePurpose?: string;
    supportingLocationIds?: Types.ObjectId[];
    wardrobe?: { characterId: Types.ObjectId; outfit: string }[];
  };
};
export type CharacterReference = {
  _id: Types.ObjectId;
  name: string;
  appearanceBlock?: string;
  referenceWardrobe?: string;
  appearance?: { defaultOutfit?: string };
  outfits?: { name: string; outfitPrompt?: string; description?: string; referenceAppearance?: string }[];
  voice?: { pitch?: string; timbre?: string; accent?: string; audioReference?: string };
};
export type PropReference = {
  _id: Types.ObjectId;
  name: string;
  visualPrompt?: string;
  description?: string;
};
type ApprovedShot = {
  _id: Types.ObjectId;
  shotCode: string;
  order: number;
  durationSec: number;
  camera?: string;
  cameraAngle?: DramaCameraAngle;
  cameraSetup?: CameraSetup;
  portraitFraming?: PortraitFraming | null;
  action?: string;
  emotion?: string;
  direction?: { blocking: string; performance: string; cut: string; backgroundActivity: string };
  sfx?: string;
  music?: string;
  characterIds: Types.ObjectId[];
  propIds?: Types.ObjectId[];
  dialogue: { speakerId?: Types.ObjectId; lineTh?: string; tone?: string; reviewed?: boolean }[];
  narration?: string | null;
};

export async function runShortDramaPrompt(scene: DramaScene) {
  const sceneDurationSec = scene.estDurationSec;
  if (!isDramaClipDuration(sceneDurationSec)) throw new Error(DRAMA_REPLAN_MESSAGE);
  if (!scene.dramaBeat || !scene.shotsApproved) {
    throw new Error("อนุมัติ All ของซีนในหน้า Shots ก่อนสร้างพรอมป์");
  }

  const beat = scene.dramaBeat;
  const locationIds = [scene.locationId, ...(beat.supportingLocationIds ?? [])].filter(Boolean);
  const [characters, locations, shots, earlierScenes, project] = await Promise.all([
    Character.find({ _id: { $in: scene.characterIds }, status: "approved" }).lean<CharacterReference[]>(),
    Location.find({ _id: { $in: locationIds }, status: "approved" }).lean<Array<{ _id: Types.ObjectId; name: string; locationBlock?: string; description?: string }>>(),
    Shot.find({ sceneId: scene._id }).sort({ order: 1 }).lean<ApprovedShot[]>(),
    Scene.find({ episodeId: scene.episodeId, order: { $lt: scene.order } })
      .select("estDurationSec").lean<{ estDurationSec?: number }[]>(),
    Project.findById(scene.projectId).select("styleGuide").lean<{ styleGuide?: { aspectRatio?: string; artStyle?: string } }>(),
  ]);
  const styleGuide = project?.styleGuide;
  const portrait = isPortraitRatio(styleGuide?.aspectRatio ?? "9:16");
  if (!fitsDramaScene(shots, sceneDurationSec) || shots.some(shot => !shot.direction || shot.dialogue.some(line => !line.reviewed))) {
    throw new Error("ตรวจเวลารวมของช็อตและอนุมัติบทพูดของซีนอีกครั้ง");
  }
  if (beat.dialoguePurpose && !countDramaDialogue(shots, true)) {
    throw new Error("ซีนนี้ต้องมีบทพูดที่ผ่านการอนุมัติก่อนสร้างพรอมป์");
  }
  const previous = await validateSceneCameraHandoff(scene, shots);
  const continuing = continuesFromNeighbor(scene, previous);
  const previousEndBlocking = continuing ? previous?.endBlocking || beat.entry : undefined;
  const sceneStartSec = earlierScenes.reduce((sum, earlier) => sum + (earlier.estDurationSec ?? 0), 0);
  const charactersById = new Map(characters.map(c => [c._id.toString(), c]));
  const locationsById = new Map(locations.map(l => [l._id.toString(), l]));
  const subjectForCharacter = new Map<string, number>();

  const references: Parameters<typeof assembleShortDramaH3>[0]["references"] = scene.characterIds.map((id, i) => {
    const character = charactersById.get(id.toString());
    if (!character) throw new Error("มีตัวละครในซีนที่ยังไม่อนุมัติ");
    subjectForCharacter.set(id.toString(), i + 1);
    const chosen = beat.wardrobe?.find(entry => entry.characterId?.equals(id));
    const outfit = chosen ? character.outfits?.find(item => item.name === chosen.outfit) : character.outfits?.[0];
    if (chosen && !outfit) throw new Error(`ไม่พบชุด ${chosen.outfit} ของ ${character.name} ใน Bible`);
    const characterId = id.toString();
    return {
      name: outfit?.name ? `${character.name} · ${outfit.name}` : character.name,
      role: "character",
      resourceKey: outfit
        ? outfitImageKeys({ ...character, _id: characterId })[character.outfits!.indexOf(outfit)]
        : characterImageKey(characterId),
      description: [outfit?.referenceAppearance || character.appearanceBlock,
        outfit?.outfitPrompt || outfit?.description || character.referenceWardrobe || character.appearance?.defaultOutfit].filter(Boolean).join(". "),
    };
  });

  for (const id of locationIds) {
    const location = locationsById.get(String(id));
    if (!location) throw new Error("มีสถานที่ในซีนที่ยังไม่อนุมัติ");
    references.push({ name: location.name, role: "location", resourceKey: locationImageKey(String(id)),
      description: location.locationBlock || location.description || "" });
  }

  const propIds = [...new Set(shots.flatMap(shot => (shot.propIds ?? []).map(String)))];
  const props = propIds.length
    ? await PropObject.find({ projectId: scene.projectId, _id: { $in: propIds } }).select("name visualPrompt description").lean<PropReference[]>()
    : [];
  const propsById = new Map(props.map(prop => [String(prop._id), prop]));
  const subjectForProp = new Map<string, number>();
  for (const id of propIds) {
    const prop = propsById.get(id);
    if (!prop) continue;
    references.push({ name: prop.name, role: "prop", resourceKey: propImageKey(id),
      description: prop.visualPrompt || prop.description || "" });
    subjectForProp.set(id, references.length);
  }

  const approvedShots = shots.map(shot => ({
    order: shot.order,
    durationSec: shot.durationSec,
    camera: shot.camera,
    cameraAngle: shot.cameraAngle ?? cameraAngleFromDirection(shot.camera),
    cameraSetup: shot.cameraSetup,
    portraitFraming: portrait ? shot.portraitFraming ?? undefined : undefined,
    action: shot.action,
    emotion: shot.emotion,
    direction: shot.direction,
    sfx: shot.sfx,
    music: shot.music,
    cast: shot.characterIds.map(id => subjectForCharacter.get(id.toString())).filter(Boolean),
    propSubjects: [...new Set((shot.propIds ?? []).map(String))].flatMap(id => {
      const subject = subjectForProp.get(id);
      return subject === undefined ? [] : [subject];
    }),
    dialogue: shot.dialogue.map(line => {
      const speakerId = line.speakerId?.toString() ?? "";
      const subject = subjectForCharacter.get(speakerId);
      if (!subject || !line.lineTh?.trim() || !shot.characterIds.some(id => id.toString() === speakerId)) {
        throw new Error(`ตรวจผู้พูดของ ${shot.shotCode}`);
      }
      const voice = charactersById.get(speakerId)?.voice;
      const tone = [voice?.accent, voice?.pitch, voice?.timbre, line.tone].filter(Boolean).join(". ");
      return { subject, text: line.lineTh, tone };
    }),
    narration: shot.narration,
  }));

  const { data } = await callStructured({
    system: loadPrompt("s4-short-drama.txt"),
    user: JSON.stringify({
      title: scene.title, summary: scene.summary, mood: scene.mood, timeOfDay: scene.timeOfDay,
      durationSec: sceneDurationSec, aspectRatio: styleGuide?.aspectRatio ?? "9:16",
      opening: continuing ? undefined : beat.entry, ending: beat.exit,
      previousEndBlocking,
      references: references.map(({ name, role, description }, i) => ({ subject: i + 1, name, role, description })),
      shots: approvedShots.map(shot => ({
        ...shot,
        dialogue: shot.dialogue.map(({ subject, tone, text }) => ({ subject, tone, originalLine: text })),
      })),
    }),
    schema: VisualDirection.refine(
      result => (!previousEndBlocking || !!result.openingBlocking) && result.references.length === references.length &&
        result.references.every((reference, i) => reference.subject === i + 1) &&
        result.shots.length === approvedShots.length && result.shots.every((shot, i) =>
        shot.order === approvedShots[i].order && shot.spokenDelivery.length === approvedShots[i].dialogue.length &&
        (!approvedShots[i].portraitFraming || !!shot.portraitFraming)),
      "Return each reference and shot in order, translate previousEndBlocking into openingBlocking when supplied, preserve each portrait framing plan, and return one spokenDelivery per line.",
    ),
    temperature: 0.2,
  });

  // Resolve audio slots: characters ที่มี audioReference และมี picture slot ในคลิปนี้
  const audioSlots = [...subjectForCharacter.entries()].flatMap(([charId, subjectN]) => {
    const audioRef = charactersById.get(charId)?.voice?.audioReference;
    return audioRef ? [{ imageIndex: subjectN, path: audioRef }] : [];
  });

  const { prompt, references: referenceSlots } = assembleShortDramaH3({
    overview: data.overview,
    blocking: data.blocking,
    openingBlocking: continuing ? data.openingBlocking : undefined,
    soundAndEditing: data.soundAndEditing,
    audioSlots: audioSlots.length ? audioSlots : undefined,
    references: references.map((reference, i) => ({ ...reference, description: data.references[i].description })),
    shots: approvedShots.map((shot, i) => ({
      durationSec: shot.durationSec,
      cameraAngle: shot.cameraAngle,
      cameraSetup: shot.cameraSetup,
      direction: data.shots[i].direction,
      portraitFraming: data.shots[i].portraitFraming,
      propSubjects: shot.propSubjects,
      dialogue: shot.dialogue.map(({ subject, text }, lineIndex) => ({
        subject, text,
        language: data.shots[i].spokenDelivery[lineIndex].language,
        delivery: data.shots[i].spokenDelivery[lineIndex].cue,
        actionDuringSpeech: data.shots[i].spokenDelivery[lineIndex].actionDuringSpeech,
      })),
      voiceoverText: shot.narration?.trim() || undefined,
    })),
    aspectRatio: styleGuide?.aspectRatio,
    artStyle: styleGuide?.artStyle,
  });
  if (!usesLatinVideoPrompt(prompt)) throw new Error("Video Prompt ต้องใช้ภาษาอังกฤษ ยกเว้นบทพูดที่อยู่ในแท็ก <d>");
  const clip = {
    clipCode: `${scene.sceneCode}-C01`,
    shotIds: shots.map(shot => shot._id),
    startOffsetSec: sceneStartSec,
    durationSec: sceneDurationSec,
    videoPrompt: prompt,
    referenceSlots,
    speakerCharacterIds: [...new Set(shots.flatMap(shot => shot.dialogue.map(line => String(line.speakerId))))],
    promptVersion: (scene.clips[0]?.promptVersion ?? 0) + 1,
    stale: false,
  };

  const result = await Scene.updateOne(
    { _id: scene._id, updatedAt: scene.updatedAt, shotsApproved: true },
    {
      $set: { clips: [clip], totalDurationSec: sceneDurationSec, "dramaBeat.clipDurationsSec": [sceneDurationSec] },
      $unset: { videoPromptDraft: "" },
    },
  );
  if (!result.matchedCount) throw new Error("ซีนเปลี่ยนระหว่างสร้างพรอมป์ กรุณาตรวจและสร้างอีกครั้ง");

  return { clips: [{ durationSec: sceneDurationSec, prompt }], validationErrors: [] };
}
