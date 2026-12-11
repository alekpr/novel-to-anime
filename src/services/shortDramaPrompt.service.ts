import { z } from "zod";
import type { Types } from "mongoose";
import { callStructured } from "../llm/client.js";
import type { DramaActionBeat } from "../utils/shortDrama.js";
import { checkAiCancellation } from "../llm/aiWork.js";
import { exceedsPromptImageLimit, MAX_REFERENCE_AUDIOS, MAX_REFERENCE_IMAGES, pictureReferenceIndices, PromptImageLimitError, type VideoReferenceSlot } from "../utils/videoClipInputs.js";
import { loadPrompt } from "../llm/prompts.js";
import { Character } from "../models/Character.js";
import { Location } from "../models/Location.js";
import { Scene } from "../models/Scene.js";
import { Shot } from "../models/Shot.js";
import { PropObject } from "../models/PropObject.js";
import { assembleShortDramaH3 } from "../templates/shortDramaH3.js";
import { DRAMA_REPLAN_MESSAGE, fitsDramaScene, isDramaClipDuration } from "../utils/shortDrama.js";
import { countDramaDialogue, type OffscreenAudioSource } from "../utils/dramaDialogue.js";
import { Project } from "../models/Project.js";
import { characterImageKey, characterReferenceKeys, locationImageKey, outfitImageKeys, propImageKey } from "../utils/imageReferenceKeys.js";
import { usesLatinVideoDirection, usesLatinVideoPrompt, usesLatinVocalDirection } from "../utils/videoPromptLanguage.js";
import { knownLatinCharacterName, LatinCharacterName } from "../utils/videoReferenceNames.js";
import { cameraAngleFromDirection, isPortraitRatio, type CameraMovementType, type CameraSetup, type DramaCameraAngle, type PortraitFraming } from "../utils/dramaCamera.js";
import { continuesFromNeighbor, validateSceneCameraHandoff } from "./sceneCameraHandoff.js";
import { planShotBlocking, screenRelativeSide as screenSide } from "../utils/shotBlocking.js";
import { resolveSceneShotReferences } from "./manualPromptReferences.js";
import { explicitVehicleCabinView, vehicleCabinDirections, type VehicleCabinView } from "../utils/vehicleCabin.js";
import { applyWardrobePictureKeys, sceneOutfit, sceneVisualCastIds, useLatestAutomaticPictures, wardrobePictureKeys, type SceneWardrobe } from "../utils/sceneWardrobe.js";

const directionLanguage = "Write this direction in English. Describe any Thai dialogue cue in English without quoting it or using dialogue tags.";
const DirectionText = z.string().trim().min(1).refine(usesLatinVideoDirection, directionLanguage);
const OptionalDirection = z.string().trim().max(400).refine(usesLatinVideoDirection, directionLanguage).default("");
const SpokenDelivery = z.string().trim().max(240);
const SpokenLanguage = z.string().trim().max(50).regex(/^[a-zA-Z]+(?:[ -][a-zA-Z]+)*$/);
const DeliveryFields = z.object({
  language: SpokenLanguage,
  cue: SpokenDelivery,
  actionDuringSpeech: SpokenDelivery.refine(usesLatinVideoDirection, directionLanguage),
});
const cabinViews = Object.keys(vehicleCabinDirections) as [VehicleCabinView, ...VehicleCabinView[]];
const reversedDrive = /\bleft[ -]hand[ -]driv(?:e|ing)\b/iu;
const cameraDistance = /\bcamera\b[^.!?\n]{0,100}\b\d+(?:\.\d+)?\s*(?:m|met(?:er|re)s?|cm|feet|ft)\b/iu;
const driverInNearForeground = /\b(?:driver(?:'s seat)?|steering wheel|wheel rim)\b[^,.!?;]{0,32}\b(?:near side|near foreground|nearest (?:the )?camera)\b/iu;
const incomingCut = /^ตัด(?:(?:ตรง|เข้ามา|เข้าภาพ|ทันที)\s*)?จาก/u;

function outgoingCut(cut?: string) {
  if (!cut || !incomingCut.test(cut)) return cut;
  const departure = cut.indexOf("ตัดออก");
  return departure < 0 ? cut : cut.slice(departure);
}
const VisualDirection = z.object({
  overview: DirectionText,
  references: z.array(z.object({ subject: z.number().int(), description: DirectionText, characterName: z.string().trim().nullish(),
    wardrobe: z.preprocess(value => typeof value === "string" && !value.trim() ? undefined : value, DirectionText.nullish()) })),
  blocking: OptionalDirection,
  openingBlocking: z.string().trim().refine(usesLatinVideoDirection, directionLanguage).default(""),
  soundAndEditing: OptionalDirection,
  shots: z.array(z.object({
    order: z.number().int(),
    direction: DirectionText.refine(text => text.length <= 520, "Keep the shot to one or two concise sentences of visible action."),
    environmentalActivity: DirectionText,
    startBlocking: OptionalDirection,
    endBlocking: OptionalDirection,
    carryIn: OptionalDirection,
    cameraMotion: OptionalDirection.nullish(),
    vehicleCabinView: z.enum(cabinViews).nullish(),
    depthOfField: OptionalDirection,
    sound: OptionalDirection,
    cut: OptionalDirection,
    spokenDelivery: z.array(z.object({
      lineNumber: z.number().int().nullish(),
      language: z.string().nullish(),
      cue: z.string().nullish(),
      actionDuringSpeech: z.string().nullish(),
    })).nullish(),
  })),
});

async function bindSpokenDelivery(
  shots: readonly { order: number; dialogue: readonly { text: string; tone?: string; actionDuringSpeech?: string }[] }[],
  directions: z.infer<typeof VisualDirection>["shots"],
) {
  const repairs: Record<string, {
    originalLine: string; tone?: string; actionDuringSpeech?: string; translate: (keyof z.infer<typeof DeliveryFields>)[];
  }> = {};
  const shape: Record<string, z.ZodType<Partial<z.infer<typeof DeliveryFields>>, z.ZodTypeDef, unknown>> = {};
  const bound = shots.map(({ order, dialogue }) => {
    const entries = directions.find(shot => shot.order === order)?.spokenDelivery ?? [];
    return dialogue.map(({ text, tone, actionDuringSpeech }, index) => {
      const matches = entries.filter(entry => entry.lineNumber === index + 1);
      const entry = matches.length === 1 ? matches[0] : undefined;
      const cue = SpokenDelivery.safeParse(entry?.cue);
      const action = DeliveryFields.shape.actionDuringSpeech.safeParse(entry?.actionDuringSpeech);
      const delivery = {
        language: /\p{Script=Thai}/u.test(text) ? "Thai" : SpokenLanguage.safeParse(entry?.language).data ?? "",
        cue: cue.success && usesLatinVocalDirection(cue.data, text) ? cue.data : "",
        actionDuringSpeech: action.data ?? "",
      };
      const translate: (keyof typeof delivery)[] = [];
      if (!delivery.language) translate.push("language");
      if (tone?.trim() && !delivery.cue) translate.push("cue");
      if (actionDuringSpeech?.trim() && !delivery.actionDuringSpeech) translate.push("actionDuringSpeech");
      const key = `shot_${order}_line_${index + 1}`;
      if (translate.length) {
        repairs[key] = { originalLine: text, tone, actionDuringSpeech, translate };
        shape[key] = DeliveryFields.extend({
          cue: SpokenDelivery.refine(value => usesLatinVocalDirection(value, text)),
        }).partial().superRefine((fields, ctx) => {
          for (const field of translate) {
            if (!fields[field]) ctx.addIssue({ code: "custom", path: [field], message: "Supply the requested English field." });
          }
        });
      }
      return { key, delivery };
    });
  });
  const repaired = Object.keys(repairs).length ? (await callStructured({
    system: "Return a JSON object with the exact input keys. For each key return only the fields listed in translate. Name the spoken language in English. Translate the saved tone into cue and the saved simultaneous action or listener reaction into actionDuringSpeech as requested. Keep both brief, in English. Do not write, translate or paraphrase the spoken line itself.",
    user: JSON.stringify(repairs),
    schema: z.object(shape),
    temperature: 0.2,
  })).data : {};
  return bound.map(lines => lines.map(({ key, delivery }) => ({
    language: repairs[key]?.translate.includes("language") ? repaired[key]!.language! : delivery.language,
    cue: repairs[key]?.translate.includes("cue") ? repaired[key]!.cue! : delivery.cue,
    actionDuringSpeech: repairs[key]?.translate.includes("actionDuringSpeech") ? repaired[key]!.actionDuringSpeech! : delivery.actionDuringSpeech,
  })));
}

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
  generatedDialogueRemoved?: boolean;
  shotReferenceKeys?: string[];
  clips: { clipCode?: string; durationSec?: number; shotIds?: Types.ObjectId[]; promptVersion?: number; videoPrompt?: string;
    stale?: boolean; referenceSlots?: VideoReferenceSlot[]; promptRevision?: { kind?: string } }[];
  dramaBeat?: {
    entry?: string;
    exit?: string;
    sourceTimeJump?: boolean;
    continuesPrevious?: boolean;
    continuesPreviousEpisode?: boolean;
    dialoguePurpose?: string;
    dialogueBudgetSec?: number;
    actionOnlyBeats?: DramaActionBeat[];
    supportingLocationIds?: Types.ObjectId[];
    wardrobe?: SceneWardrobe[];
    outfitChanges?: { characterId: Types.ObjectId; fromKey: string; toKey: string }[];
  };
};
export type CharacterReference = {
  _id: Types.ObjectId;
  name: string;
  aliases?: string[];
  personality?: string;
  performanceStyle?: string;
  appearanceBlock?: string;
  referenceWardrobe?: string;
  appearance?: { defaultOutfit?: string };
  outfits?: { name: string; outfitPrompt?: string; description?: string; referenceAppearance?: string; usesBaseReference?: boolean }[];
  singleImageReference?: boolean;
  voice?: { pitch?: string; timbre?: string; accent?: string; pace?: string; defaultEmotion?: string; speechHabits?: string[]; audioReference?: string };
};
export type PropReference = {
  _id: Types.ObjectId;
  name: string;
  visualPrompt?: string;
  description?: string;
  referenceOnly?: boolean;
};
type ApprovedShot = {
  _id: Types.ObjectId;
  shotCode: string;
  order: number;
  durationSec: number;
  camera?: string;
  cameraMovement?: string;
  cameraMovementType?: CameraMovementType;
  narrativePurpose?: string;
  cameraAngle?: DramaCameraAngle;
  cameraSetup?: CameraSetup;
  portraitFraming?: PortraitFraming | null;
  action?: string;
  emotion?: string;
  direction?: { carryIn?: string; blocking: string; endBlocking?: string; performance: string; cut: string; backgroundActivity: string };
  sfx?: string;
  music?: string;
  locationId?: Types.ObjectId;
  characterIds: Types.ObjectId[];
  propIds?: Types.ObjectId[];
  dialogue: { speakerId?: Types.ObjectId; lineTh?: string; tone?: string; actionDuringSpeech?: string; reviewed?: boolean; audioSource?: OffscreenAudioSource }[];
};

export async function runShortDramaPrompt(scene: DramaScene) {
  const sceneDurationSec = scene.estDurationSec;
  if (!isDramaClipDuration(sceneDurationSec)) throw new Error(DRAMA_REPLAN_MESSAGE);
  if (!scene.dramaBeat || !scene.shotsApproved) {
    throw new Error("อนุมัติ All ของซีนในหน้า Shots ก่อนสร้างพรอมป์");
  }

  const beat = scene.dramaBeat;
  const selectedSlots = await resolveSceneShotReferences(scene.projectId, scene.shotReferenceKeys);
  if (scene.shotReferenceKeys !== undefined && !selectedSlots) {
    throw new Error("ภาพอ้างอิงที่เลือกในขั้น Shots เปลี่ยนแล้ว กรุณาตรวจรายการอีกครั้ง");
  }
  const selected = selectedSlots?.map(slot => {
    const [kind, id] = JSON.parse(slot.resourceKey!) as [string, string];
    return { ...slot, kind, id };
  });
  const extraIds = (role: VideoReferenceSlot["role"]) => selected?.filter(slot => slot.role === role).map(slot => slot.id) ?? [];
  const shotQuery = Promise.resolve(Shot.find({ sceneId: scene._id }).sort({ order: 1 }).lean<ApprovedShot[]>());
  const [characters, shots, earlierScenes, project] = await Promise.all([
    shotQuery.then(currentShots => Character.find({
      _id: { $in: [...sceneVisualCastIds(scene.characterIds, currentShots), ...extraIds("character"),
        ...currentShots.flatMap(shot => shot.dialogue.flatMap(line => line.speakerId ? [line.speakerId] : []))] },
      ...(selected ? { $or: [{ status: "approved" }, { _id: { $in: extraIds("character") } }] } : { status: "approved" }),
    }).lean<CharacterReference[]>()),
    shotQuery,
    Scene.find({ episodeId: scene.episodeId, order: { $lt: scene.order } })
      .select("estDurationSec").lean<{ estDurationSec?: number }[]>(),
    Project.findById(scene.projectId).select("styleGuide").lean<{ styleGuide?: { aspectRatio?: string; artStyle?: string } }>(),
  ]);
  const styleGuide = project?.styleGuide;
  const portrait = isPortraitRatio(styleGuide?.aspectRatio ?? "9:16");
  if (!fitsDramaScene(shots, sceneDurationSec) || shots.some(shot => !shot.direction || shot.dialogue.some(line => !line.reviewed))) {
    throw new Error("ตรวจเวลารวมของช็อตและอนุมัติบทพูดของซีนอีกครั้ง");
  }
  if (beat.dialoguePurpose && !scene.generatedDialogueRemoved && !countDramaDialogue(shots, true)) {
    throw new Error("ซีนนี้ต้องมีบทพูดที่ผ่านการอนุมัติก่อนสร้างพรอมป์");
  }
  const previous = await validateSceneCameraHandoff(scene, shots);
  const continuing = continuesFromNeighbor({ ...scene, locationId: shots[0]?.locationId ?? scene.locationId }, previous);
  const previousEndBlocking = continuing ? previous?.endBlocking || beat.entry : undefined;
  const sceneStartSec = earlierScenes.reduce((sum, earlier) => sum + (earlier.estDurationSec ?? 0), 0);
  const charactersById = new Map(characters.map(c => [c._id.toString(), c]));
  const wardrobe = new Map((beat.wardrobe ?? []).map(choice => [String(choice.characterId), choice]));
  const outfitChanges = beat.outfitChanges ?? [];
  const remoteLocations = [...new Set(shots.flatMap(shot => shot.locationId && String(shot.locationId) !== String(scene.locationId) ? [String(shot.locationId)] : []))];
  const selectedLocations = extraIds("location");
  const locationIds = [...new Set([...(selected ? selectedLocations : [scene.locationId, ...(beat.supportingLocationIds ?? [])].filter(Boolean).map(String)), ...remoteLocations])];
  const locations = await Location.find({ _id: { $in: locationIds }, ...(selected
    ? { $or: [{ status: "approved" }, { _id: { $in: selectedLocations } }] } : { status: "approved" }) })
    .lean<Array<{ _id: Types.ObjectId; name: string; locationBlock?: string; description?: string }>>();
  const locationsById = new Map(locations.map(l => [l._id.toString(), l]));
  const subjectForCharacter = new Map<string, number>();
  const visibleCharacterIds = new Set(shots.flatMap(shot => shot.characterIds.map(String)));
  const audioOnlyCharacterIds = new Set(shots.flatMap(shot => shot.dialogue.flatMap(line =>
    line.audioSource && line.speakerId && !visibleCharacterIds.has(String(line.speakerId)) ? [String(line.speakerId)] : [],
  )));

  type Reference = Parameters<typeof assembleShortDramaH3>[0]["references"][number] & {
    sourceCharacterName?: string; entityId: string; identityOnly?: boolean; selectedWardrobe?: string;
  };
  function characterReference(id: string, key?: string, picture = true): Reference {
    const character = charactersById.get(id);
    if (!character) throw new Error("มีตัวละครในซีนที่ยังไม่อนุมัติ");
    const outfitKeys = outfitImageKeys({ ...character, _id: id });
    const choice = wardrobe.get(id);
    const planned = sceneOutfit(character, choice);
    const index = key && !character.singleImageReference && !choice?.outfitKey ? outfitKeys.indexOf(key) : planned.index;
    const outfit = character.outfits?.[index];
    const identity = character.singleImageReference ? character.appearanceBlock || character.outfits?.[0]?.referenceAppearance : outfit?.referenceAppearance || character.appearanceBlock;
    if (choice?.outfitKey && !outfit) throw new Error(`ไม่พบชุด ${choice.outfit} ของ ${character.name} ใน Bible`);
    const outfitDescription = outfit?.outfitPrompt?.trim() || outfit?.description?.trim() || outfit?.name;
    return {
      entityId: id,
      name: picture && !character.singleImageReference && !outfit?.usesBaseReference && outfit?.name ? `${character.name} · ${outfit.name}` : character.name,
      role: "character",
      characterName: knownLatinCharacterName(character),
      sourceCharacterName: character.name,
      ...(picture && character.singleImageReference && (index > 0 || choice?.outfitKey) && { identityOnly: true }),
      ...((choice?.outfitKey || (character.singleImageReference && index > 0) || !picture) && outfitDescription &&
        { selectedWardrobe: outfitDescription }),
      ...(picture ? { resourceKey: character.singleImageReference ? characterReferenceKeys(character)[0] : key ?? outfitKeys[index] ?? characterImageKey(id) } : { picture: false as const }),
      description: picture ? [identity,
        outfit?.outfitPrompt || outfit?.description || character.referenceWardrobe || character.appearance?.defaultOutfit].filter(Boolean).join(". ")
        : "Character in the approved shot plan. Use their specified actions and blocking.",
    };
  }

  function locationReference(id: string, picture = true): Reference {
    const location = locationsById.get(id);
    if (!location) throw new Error("มีสถานที่ในซีนที่ยังไม่อนุมัติ");
    return { entityId: id, name: location.name, role: "location", ...(picture ? { resourceKey: locationImageKey(id) } : { picture: false }),
      description: `${location.name}. ${location.locationBlock || location.description || ""}` };
  }

  const propIds = [...new Set(shots.flatMap(shot => (shot.propIds ?? []).map(String)))];
  const chosenPropIds = selected ? [...new Set([...extraIds("prop"), ...extraIds("extra")])] : propIds;
  const props = chosenPropIds.length
    ? await PropObject.find({ projectId: scene.projectId, _id: { $in: chosenPropIds } }).select("name visualPrompt description referenceOnly").lean<PropReference[]>()
    : [];
  const propsById = new Map(props.map(prop => [String(prop._id), prop]));
  function propReference(id: string): Reference | undefined {
    const prop = propsById.get(id);
    return prop && { entityId: id, name: prop.name, role: prop.referenceOnly ? "extra" : "prop", resourceKey: propImageKey(id),
      description: [prop.name, ...(prop.referenceOnly ? [prop.description, prop.visualPrompt] : [prop.visualPrompt || prop.description])]
        .filter(Boolean).join(". ") };
  }

  const cast = [...new Set(sceneVisualCastIds(scene.characterIds, shots).map(String))].filter(id => !audioOnlyCharacterIds.has(id));
  const referencedCast = new Set([...cast, ...extraIds("character")]);
  const selectedPictureCast = new Set(extraIds("character"));
  const lockedPictures = wardrobePictureKeys(characters, (beat.wardrobe ?? []).filter(choice => {
    const id = String(choice.characterId);
    return referencedCast.has(id) && (!charactersById.get(id)?.singleImageReference || selectedPictureCast.has(id));
  }));
  const transitionTargets = new Set(outfitChanges.map(change => change.toKey));
  const effectiveSlots = selected && applyWardrobePictureKeys(
    useLatestAutomaticPictures(selected.filter(slot => !transitionTargets.has(slot.resourceKey!)).map(slot => slot.resourceKey!), characters, beat.wardrobe ?? []), lockedPictures).map(key => {
    const existing = selected.find(slot => slot.resourceKey === key);
    if (existing) return existing;
    const [, id] = JSON.parse(key) as [string, string];
    return { resourceKey: key, id, role: "character" as const, name: charactersById.get(id)?.name ?? "" };
  });
  const references: Reference[] = effectiveSlots
    ? effectiveSlots.map(slot => {
      if (slot.role === "character") return characterReference(slot.id, slot.resourceKey);
      if (slot.role === "location") return locationReference(slot.id);
      const reference = propReference(slot.id);
      if (!reference) throw new Error(`ไม่พบพร็อพที่เลือก ${slot.name}`);
      return reference;
    }).concat(cast.filter(id => !effectiveSlots.some(slot => slot.role === "character" && slot.id === id))
      .map(id => characterReference(id, undefined, false)),
    remoteLocations.filter(id => !selectedLocations.includes(id)).map(id => locationReference(id, false)))
    : [
      ...cast.map(id => characterReference(id)),
      ...locationIds.map(id => locationReference(String(id))),
      ...propIds.flatMap(id => {
        const reference = propReference(id);
        return reference?.role === "prop" ? [reference] : [];
      }),
    ];
  const transitionReferences = outfitChanges.map(change => {
    const id = String(change.characterId);
    const character = charactersById.get(id);
    if (!character) throw new Error("ไม่พบตัวละครที่เปลี่ยนชุดในซีน");
    const keys = outfitImageKeys({ ...character, _id: id });
    const target = character.outfits?.[keys.indexOf(change.toKey)];
    if (!target || !keys.includes(change.fromKey) || change.fromKey === change.toKey) throw new Error(`ตรวจชุดก่อนและหลังเปลี่ยนของ ${character.name}`);
    if (selected && !character.singleImageReference && (!selected.some(slot => slot.resourceKey === change.fromKey) || !selected.some(slot => slot.resourceKey === change.toKey)))
      throw new Error(`ต้องเลือก Ref ทั้งสองชุดของ ${character.name} ก่อนสร้าง Prompt`);
    const reference: Reference = { entityId: `outfit-change-${id}`, role: "extra", name: `${character.name} · ${target.name} (ชุดหลังเปลี่ยน)`,
      ...(character.singleImageReference ? { picture: false as const } : { resourceKey: change.toKey }),
      description: `Wardrobe reference only, same person as ${character.name}; not another character. ${target.outfitPrompt || target.description || target.name}` };
    references.push(reference);
    return { characterId: id, targetSubject: references.length };
  });
  const subjectForProp = new Map<string, number>();
  const subjectForLocation = new Map<string, number>();
  references.forEach(({ role, entityId }, i) => {
    if (role === "character" && !subjectForCharacter.has(entityId)) subjectForCharacter.set(entityId, i + 1);
    if (role === "prop") subjectForProp.set(entityId, i + 1);
    if (role === "location") subjectForLocation.set(entityId, i + 1);
  });
  function vehicleCabinReference(locationId?: Types.ObjectId) {
    const id = String(locationId ?? scene.locationId ?? "");
    const name = locationsById.get(id)?.name ?? "";
    if (/ภายในรถ|ห้องโดยสาร|\bcabin\b|\b(?:car|van|vehicle) interior\b/iu.test(name)) return subjectForLocation.get(id);
  }
  if (references.filter(ref => ref.picture !== false).length > MAX_REFERENCE_IMAGES) throw new PromptImageLimitError();

  const audioOnlySubjects = [...audioOnlyCharacterIds].map((id, i) => {
    if (!charactersById.has(id)) throw new Error("มีผู้พูดนอกเฟรมที่ยังไม่ได้อนุมัติในซีนนี้");
    const subject = references.length + i + 1;
    subjectForCharacter.set(id, subject);
    return { subject, name: charactersById.get(id)!.name };
  });

  const blockingPlan = planShotBlocking(shots, scene.locationId, previousEndBlocking);
  const approvedShots = shots.map((shot, i) => ({
    order: shot.order,
    durationSec: shot.durationSec,
    camera: shot.camera,
    vehicleCabinView: explicitVehicleCabinView(shot.camera),
    vehicleCabinReferenceSubject: vehicleCabinReference(shot.locationId),
    cameraMovement: shot.cameraMovement,
    cameraMovementType: shot.cameraMovementType,
    narrativePurpose: shot.narrativePurpose,
    cameraAngle: shot.cameraAngle ?? cameraAngleFromDirection(shot.camera),
    cameraSetup: shot.cameraSetup,
    locationSubject: shot.locationId && remoteLocations.includes(String(shot.locationId)) ? subjectForLocation.get(String(shot.locationId)) : undefined,
    portraitFraming: portrait ? shot.portraitFraming ?? undefined : undefined,
    action: shot.action,
    emotion: shot.emotion,
    direction: shot.direction && { ...shot.direction, cut: outgoingCut(shot.direction.cut) },
    ...blockingPlan[i],
    sfx: shot.sfx,
    cast: shot.characterIds.map(id => subjectForCharacter.get(id.toString())).filter(Boolean),
    propSubjects: [...new Set((shot.propIds ?? []).map(String))].flatMap(id => {
      const subject = subjectForProp.get(id);
      return subject === undefined ? [] : [subject];
    }),
    dialogue: shot.dialogue.map(line => {
      const speakerId = line.speakerId?.toString() ?? "";
      const subject = subjectForCharacter.get(speakerId);
      const visible = shot.characterIds.some(id => id.toString() === speakerId);
      if (!subject || !line.lineTh?.trim() || visible === Boolean(line.audioSource)) {
        throw new Error(`ตรวจผู้พูดของ ${shot.shotCode}`);
      }
      const profile = charactersById.get(speakerId)?.voice;
      const voice = profile && { accent: profile.accent, pitch: profile.pitch, timbre: profile.timbre, pace: profile.pace, defaultEmotion: profile.defaultEmotion, speechHabits: profile.speechHabits };
      return { subject, text: line.lineTh, tone: line.tone, voice, actionDuringSpeech: line.actionDuringSpeech, audioSource: line.audioSource };
    }),
  }));
  const speakerCharacterIds = [...new Set(shots.flatMap(shot => shot.dialogue.map(line => String(line.speakerId))))];
  const audioReferenceSlots = speakerCharacterIds.flatMap(characterId => {
    const character = charactersById.get(characterId);
    const subject = subjectForCharacter.get(characterId);
    return subject && character?.voice?.audioReference?.trim() ? [{ characterId, subject, name: character.name }] : [];
  }).slice(0, MAX_REFERENCE_AUDIOS).map((slot, i) => ({ ...slot, index: i + 1 }));

  const { data } = await callStructured({
    system: [loadPrompt("s4-short-drama.txt"), loadPrompt("vehicle-continuity.txt")].join("\n\n"),
    user: JSON.stringify({
      title: scene.title, summary: scene.summary, mood: scene.mood, timeOfDay: scene.timeOfDay,
      durationSec: sceneDurationSec, aspectRatio: styleGuide?.aspectRatio ?? "9:16",
      opening: continuing ? undefined : beat.entry, ending: approvedShots.at(-1)?.direction?.endBlocking?.trim() || beat.exit,
      actionsWithDialogue: beat.actionOnlyBeats?.flatMap(({ action, overlapWithDialogueSec }) =>
        overlapWithDialogueSec ? [{ action, overlapWithDialogueSec }] : []),
      previousEndBlocking,
      outfitChanges: transitionReferences.map(change => ({ subject: subjectForCharacter.get(change.characterId), targetWardrobeSubject: change.targetSubject,
        instruction: "Same person; begin in the selected initial outfit and change to the target outfit at the story's transition. Carry any partial transformation across cuts." })),
      ...(continuing && previous?.crossEpisode && { previousEpisodeClosingClip: previous.sceneCode }),
      references: references.map(({ name, role, description, characterName, sourceCharacterName, picture, identityOnly, selectedWardrobe }, i) =>
        ({ subject: i + 1, name, role, description, characterName, sourceCharacterName, identityOnly, selectedWardrobe, ...(picture === false && { picture: false }) })),
      audioOnlySubjects,
      characterPerformance: characters.flatMap(character => {
        const subject = subjectForCharacter.get(String(character._id));
        return subject ? [{ subject, personality: character.personality, performanceStyle: character.performanceStyle,
          voice: character.voice && { pace: character.voice.pace, defaultEmotion: character.voice.defaultEmotion, speechHabits: character.voice.speechHabits } }] : [];
      }),
      shots: approvedShots.map(({ sameSetAsPrevious, ...shot }) => ({
        ...shot,
        cameraSetup: shot.cameraSetup && { focalLengthMm: shot.cameraSetup.focalLengthMm, framing: shot.cameraSetup.framing,
          depthOfField: shot.cameraSetup.depthOfField, height: shot.cameraSetup.height, tilt: shot.cameraSetup.tilt },
        dialogue: shot.dialogue.map(({ text, ...delivery }, index) => ({ ...delivery, lineNumber: index + 1, originalLine: text })),
      })),
    }),
    schema: VisualDirection.superRefine((result, ctx) => {
      const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
      if (previousEndBlocking && !result.openingBlocking) {
        issue(["openingBlocking"], "Translate the supplied previousEndBlocking.");
      }
      if (selected && pictureReferenceIndices(JSON.stringify(result)).size) {
        issue(["references"], "Use Subject IDs only. The app assigns Picture labels.");
      }
      for (const field of ["blocking", "openingBlocking"] as const) {
        const description = result[field];
        if (reversedDrive.test(description) || (screenSide.test(description) && /\b(?:driver|passenger|steering wheel)\b/iu.test(description))) {
          issue([field], "Describe driver and passenger placement by vehicle-relative roles, without screen coordinates. The app sets those sides for each camera view.");
        }
      }
      const subjects = result.references.map(reference => reference.subject);
      if (subjects.length !== references.length || references.some((_, i) => !subjects.includes(i + 1))) {
        issue(["references"], `Return exactly one reference for each visual subject 1 through ${references.length}. Do not include audioOnlySubjects here.`);
      }
      result.references.forEach(({ subject, characterName, description, wardrobe }, index) => {
        const approved = references[subject - 1];
        if (reversedDrive.test(description)) issue(["references", index, "description"], "Every vehicle is right-hand drive.");
        if (approved?.role === "character" && !approved.characterName && !LatinCharacterName.safeParse(characterName).success) {
          issue(["references", index, "characterName"], `Supply the Latin-letter name for Subject ${subject}.`);
        }
        if (approved?.selectedWardrobe && !usesLatinVideoDirection(approved.selectedWardrobe) && !wardrobe) {
          issue(["references", index, "wardrobe"], `Translate the selected outfit for Subject ${subject}; keep the saved garment details.`);
        }
      });
      const orders = result.shots.map(shot => shot.order);
      if (orders.length !== approvedShots.length || approvedShots.some(shot => !orders.includes(shot.order))) {
        issue(["shots"], `Return exactly one shot for each approved order: ${approvedShots.map(shot => shot.order).join(", ")}.`);
      }
      result.shots.forEach((shot, i) => {
        const approvedShot = approvedShots.find(approved => approved.order === shot.order);
        if (!approvedShot) return;
        const path = ["shots", i];
        const cabinView = approvedShot.vehicleCabinView ?? shot.vehicleCabinView;
        for (const field of ["startBlocking", "endBlocking", "carryIn"] as const) {
          if (approvedShot.blockingToTranslate[field] && !shot[field]) {
            issue([...path, field], "Translate the saved physical state for this shot.");
          }
          if (reversedDrive.test(shot[field]) || screenSide.test(shot[field])) {
            issue([...path, field], "Anchor physical positions to the set, props or other people, without assigning screen sides.");
          }
        }
        for (const [field, description] of [["direction", shot.direction], ["cameraMotion", shot.cameraMotion ?? ""]] as const) {
          if (cabinView && screenSide.test(description)) {
            issue([...path, field], "Leave left/right screen placement out of this cabin direction. Use vehicle-relative roles; the app inserts the correct screen sides for the camera view.");
          }
          if (reversedDrive.test(description)) issue([...path, field], "Every vehicle is right-hand drive.");
          if (cabinView === "driver-side-far" && driverInNearForeground.test(description)) {
            issue([...path, field], "Keep the driver and wheel beyond the console on the far side, clear of the near foreground.");
          }
          if (cameraDistance.test(description)) {
            issue([...path, field], "Translate camera measurements into a visible framing or move, using eyeline and the subject as anchors.");
          }
        }
        const firstCut = shots[0]?.direction?.cut ?? "";
        if (shot.order === approvedShots[0].order && incomingCut.test(firstCut) && firstCut.includes("แผนที่") &&
            /\b(?:open|start|begin|cut)\b[^.!?]{0,45}\b(?:on|with|from) (?:an? |the )?(?:overhead |top-down )?map\b/iu.test(`${shot.direction} ${shot.cut}`)) {
          issue([...path, "cut"], "Begin on the current shot. The preceding map belongs to the previous clip; return only the current shot's outgoing cut cue.");
        }
        if (approvedShot.cameraSetup?.depthOfField?.trim() && !shot.depthOfField) {
          issue([...path, "depthOfField"], "Keep what stays sharp and what softens from the approved shot.");
        }
        if (approvedShot.cameraMovementType && approvedShot.cameraMovementType !== "static" &&
            approvedShot.cameraMovement?.trim() && !shot.cameraMotion) {
          issue([...path, "cameraMotion"], "Translate the saved moving camera cue. Keep its start trigger, path or subject, and endpoint when supplied.");
        }
        if (approvedShot.sfx?.trim() && !shot.sound) {
          issue([...path, "sound"], "Translate every saved in-scene sound cue for this shot.");
        }
        if (approvedShot.direction?.cut?.trim() && !shot.cut) {
          issue([...path, "cut"], "Translate the saved cut point into English.");
        }
      });
    }).transform(result => ({
      ...result,
      references: result.references.sort((a, b) => a.subject - b.subject),
      shots: result.shots.sort((a, b) => a.order - b.order),
    })),
    repair: (candidate, issues) => {
      if (!previousEndBlocking || !candidate || typeof candidate !== 'object' || Array.isArray(candidate) ||
          !issues.length || issues.some(issue => issue.path.length !== 1 || issue.path[0] !== 'openingBlocking')) return undefined;
      return {
        system: 'Translate the provided previousEndBlocking into concise English as openingBlocking. Preserve physical positions, posture, eyelines, held objects and ongoing motion. Use the supplied Subject IDs when known; do not add actions or screen-left/right placement. Return JSON {"openingBlocking":"..."} only.',
        user: JSON.stringify({ previousEndBlocking, characters: references.map((ref, index) => ({ subject: index + 1, name: ref.name, sourceCharacterName: ref.sourceCharacterName })) }),
        maxTokens: 1200,
        merge: response => ({ ...candidate, openingBlocking: response && typeof response === 'object' && !Array.isArray(response) ? (response as { openingBlocking?: unknown }).openingBlocking : undefined }),
      };
    },
    temperature: 0.2,
  });

  const spokenDelivery = await bindSpokenDelivery(approvedShots, data.shots);
  const { prompt, references: referenceSlots } = assembleShortDramaH3({
    overview: data.overview,
    blocking: data.blocking,
    openingBlocking: continuing ? data.openingBlocking : undefined,
    soundAndEditing: data.soundAndEditing,
    outfitChanges: transitionReferences.map(change => {
      const subject = subjectForCharacter.get(change.characterId);
      if (!subject) throw new Error("ไม่พบตัวละครสำหรับการเปลี่ยนชุดในช็อต");
      return { subject, targetSubject: change.targetSubject, targetDescription: data.references[change.targetSubject - 1].description };
    }),
    references: references.map((reference, i) => ({ ...reference,
      description: reference.identityOnly ? "Use the picture for facial identity only. " + data.references[i].description : data.references[i].description,
      wardrobe: reference.selectedWardrobe && (usesLatinVideoDirection(reference.selectedWardrobe) ? reference.selectedWardrobe : data.references[i].wardrobe ?? undefined),
      characterName: reference.role === "character" ? reference.characterName ?? data.references[i].characterName ?? undefined : undefined })),
    audioOnlySubjects: audioOnlySubjects.map(({ subject }) => subject),
    audioReferences: audioReferenceSlots,
    shots: approvedShots.map((shot, i) => ({
      durationSec: shot.durationSec,
      cameraAngle: shot.cameraAngle,
      cameraMovementType: shot.cameraMovementType,
      cameraMotion: shot.cameraMovementType !== "static" && shot.cameraMovement?.trim() ? data.shots[i].cameraMotion ?? undefined : undefined,
      cameraSetup: shot.cameraSetup,
      locationSubject: shot.locationSubject,
      vehicleCabinView: shot.vehicleCabinView ?? data.shots[i].vehicleCabinView ?? undefined,
      vehicleCabinReferenceSubject: shot.vehicleCabinReferenceSubject,
      direction: `${data.shots[i].direction} ${data.shots[i].environmentalActivity}`,
      startBlocking: (shot.sameSetAsPrevious && approvedShots[i - 1]?.blockingToTranslate.endBlocking && data.shots[i - 1].endBlocking) ||
        (shot.blockingToTranslate.startBlocking ? data.shots[i].startBlocking : undefined),
      endBlocking: shot.blockingToTranslate.endBlocking ? data.shots[i].endBlocking : undefined,
      carryIn: shot.blockingToTranslate.carryIn ? data.shots[i].carryIn : undefined,
      depthOfField: data.shots[i].depthOfField,
      sound: data.shots[i].sound,
      cut: data.shots[i].cut,
      propSubjects: shot.propSubjects,
      dialogue: shot.dialogue.map(({ subject, text, audioSource }, lineIndex) => ({
        subject, text, audioSource,
        language: spokenDelivery[i][lineIndex].language,
        delivery: spokenDelivery[i][lineIndex].cue,
        actionDuringSpeech: spokenDelivery[i][lineIndex].actionDuringSpeech,
      })),
    })),
    aspectRatio: styleGuide?.aspectRatio,
    artStyle: styleGuide?.artStyle,
  });
  if (exceedsPromptImageLimit(prompt)) throw new PromptImageLimitError();
  if (!usesLatinVideoPrompt(prompt)) throw new Error("Video Prompt ต้องใช้ภาษาอังกฤษ โดยอ้างคำเดิมจากบทพูดใน Vocal direction ได้");
  const clip = {
    clipCode: `${scene.sceneCode}-C01`,
    shotIds: shots.map(shot => shot._id),
    startOffsetSec: sceneStartSec,
    durationSec: sceneDurationSec,
    videoPrompt: prompt,
    referenceSlots,
    speakerCharacterIds,
    audioReferenceSlots,
    promptVersion: (scene.clips[0]?.promptVersion ?? 0) + 1,
    stale: false,
  };

  checkAiCancellation();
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
