import path from "node:path";
import { constants } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import type { Types } from "mongoose";
import { config } from "../config/index.js";
import { Character } from "../models/Character.js";
import { Episode } from "../models/Episode.js";
import { Job } from "../models/Job.js";
import { Location } from "../models/Location.js";
import { PropObject } from "../models/PropObject.js";
import { Scene } from "../models/Scene.js";
import { Shot } from "../models/Shot.js";
import { characterImageKey, characterReferenceKeys, previousCharacterReferenceKeys } from "../utils/imageReferenceKeys.js";
import { sceneOutfit } from "../utils/sceneWardrobe.js";
import { withProjectActivity } from "./projectLifecycle.service.js";

export class CharacterMergeError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message); }
}

type ObjectId = Types.ObjectId;
type CastEntry = {
  _id: ObjectId; name: string; updatedAt?: Date; status: "draft" | "approved" | "merged"; mergedInto?: ObjectId;
  aliases?: string[]; episodes?: number[]; firstAppearanceEp?: number; locationIds?: ObjectId[];
  outfits?: { name?: string; description?: string; outfitPrompt?: string; outfitSheetPrompt?: string; usedInScenes?: string[]; usesBaseReference?: boolean }[];
  appearance?: { defaultOutfit?: string }; referenceWardrobe?: string; characterSheetPrompt?: string;
  voice?: { audioReference?: string }; referenceImages?: { url?: string; approved?: boolean }[];
  relationships?: { characterId?: ObjectId; type?: string; note?: string }[];
};
type AffectedScene = {
  _id: ObjectId; updatedAt?: Date; characterIds?: ObjectId[]; clips?: { clipCode: string }[];
  shotReferenceKeys?: string[];
  dramaBeat?: { wardrobe?: { characterId: ObjectId; outfit: string; outfitKey?: string }[]; addedDialogue?: { speakerName?: string }[] };
};
type AffectedShot = {
  _id: ObjectId; sceneId: ObjectId; updatedAt?: Date; characterIds: ObjectId[];
  dialogue: { speakerId?: ObjectId }[];
  portraitFraming?: { focusCharacterNames: string[] };
  prompts?: { voice?: { speakerId?: ObjectId }[] };
};
const findCharacter = (projectId: string, id: string) => Character.findOne({ _id: id, projectId }).lean<CastEntry>();
const activeMerges = new Set<string>();
const unique = <T>(items: T[]) => [...new Map(items.map(item => [String(item), item])).values()];

function mergedWardrobe(source: CastEntry, target: CastEntry) {
  const outfits = [...(target.outfits ?? [])];
  const sourceOutfits = source.outfits ?? [];
  const usedNames = new Set(sourceOutfits.map(outfit => outfit.name?.trim().toLowerCase()));
  if (!outfits.length && sourceOutfits.length) {
    let name = "ชุดหลัก";
    while (usedNames.has(name)) name += " (เดิม)";
    outfits.push({ name, description: target.referenceWardrobe || target.appearance?.defaultOutfit || "",
      outfitPrompt: target.referenceWardrobe || "", outfitSheetPrompt: target.characterSheetPrompt || "", usedInScenes: [] });
  }
  for (const outfit of sourceOutfits) {
    const normalize = (name?: string | null) => (name ?? "").trim().normalize("NFC").toLowerCase();
    if (!outfits.some(item => normalize(item.name) === normalize(outfit.name))) {
      const { usesBaseReference: _baseReference, ...copied } = outfit;
      outfits.push(copied);
    }
  }
  const primary = { ...target, outfits, singleImageReference: true };
  const to = characterReferenceKeys(primary)[0];
  const from = unique([
    characterImageKey(String(target._id)), ...previousCharacterReferenceKeys(primary),
    ...characterReferenceKeys(source), ...previousCharacterReferenceKeys(source), characterImageKey(String(source._id)),
  ]).filter(key => key !== to);
  const imageMappings = from.map(key => ({ from: key, to }));
  return { outfits, imageMappings };
}

async function copyVoiceReference(source: CastEntry, target: CastEntry) {
  if (target.voice?.audioReference) return target.voice.audioReference;
  const ref = source.voice?.audioReference;
  const match = ref?.match(/^audio-ref\/([a-f0-9]{24})\/ref\.(mp3|wav|m4a|aac|ogg|flac)$/i);
  if (!match || match[1] !== String(source._id)) return undefined;
  const next = `audio-ref/${target._id}/ref.${match[2]}`;
  const assets = path.join(config.dataDir, "assets");
  await mkdir(path.dirname(path.join(assets, next)), { recursive: true });
  try {
    await copyFile(path.join(assets, ref!), path.join(assets, next), constants.COPYFILE_EXCL);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  return next;
}

export async function mergeCharactersInBible(projectId: string, sourceId: string, targetId: string) {
  if (sourceId === targetId) throw new CharacterMergeError(400, "เลือกรายการตัวละครคนละรายการ");
  if (activeMerges.has(projectId)) throw new CharacterMergeError(409, "กำลังรวมตัวละครในโปรเจกต์นี้");
  activeMerges.add(projectId);
  try {
    return await withProjectActivity(projectId, async () => {
      const [source, target] = await Promise.all([findCharacter(projectId, sourceId), findCharacter(projectId, targetId)]);
      if (!source || !target) throw new CharacterMergeError(404, "ไม่พบตัวละครทั้งสองรายการในโปรเจกต์นี้");
      if (target.mergedInto || target.status === "merged" || (source.mergedInto && String(source.mergedInto) !== targetId)) {
        throw new CharacterMergeError(409, "รายการถูก Merge ไปแล้ว กรุณาเลือกจาก Bible ล่าสุด");
      }
      const { outfits, imageMappings } = mergedWardrobe(source, target);
      const result = { targetId, imageMappings };
      if (source.status === "merged") return result;
      if (await Job.exists({ projectId, status: { $in: ["queued", "running"] } })) {
        throw new CharacterMergeError(409, "รอให้งานที่กำลังอัปเดตโปรเจกต์เสร็จก่อน Merge");
      }

      const id = source._id;
      const primary = target._id;
      const reserved = await Character.updateOne({ _id: id, projectId, updatedAt: source.updatedAt },
        { $set: { mergedInto: primary } });
      if (!reserved.matchedCount) throw new CharacterMergeError(409, "รายการที่จะรวมเพิ่งเปลี่ยน กรุณาลอง Merge อีกครั้ง");
      const replace = (value?: ObjectId) => String(value) === sourceId ? primary : value;
      const names = (name: string) => name === source.name ? target.name : name;
      const voice = { ...(source.voice ?? {}), ...(target.voice ?? {}), audioReference: await copyVoiceReference(source, target) };
      const mergedRelationships = [...(target.relationships ?? []), ...(source.relationships ?? [])]
        .map(relationship => ({ ...relationship, characterId: replace(relationship.characterId) }))
        .filter(relationship => String(relationship.characterId) !== targetId);
      const updated = await Character.updateOne({ _id: primary, projectId, updatedAt: target.updatedAt }, { $set: {
        status: source.status === "approved" ? "approved" : target.status,
        needsReview: false,
        singleImageReference: true,
        aliases: unique([...(target.aliases ?? []), source.name, ...(source.aliases ?? [])]).filter(name => name && name !== target.name),
        episodes: unique([...(target.episodes ?? []), ...(source.episodes ?? []),
          ...(source.firstAppearanceEp ? [source.firstAppearanceEp] : []), ...(target.firstAppearanceEp ? [target.firstAppearanceEp] : [])]).sort((a, b) => a - b),
        outfits, voice,
        locationIds: unique([...(target.locationIds ?? []), ...(source.locationIds ?? [])]),
        referenceImages: [...new Map([...(source.referenceImages ?? []), ...(target.referenceImages ?? [])]
          .map(image => [image.url, image])).values()],
        relationships: [...new Map(mergedRelationships.map(rel => [JSON.stringify([rel.characterId, rel.type, rel.note]), rel])).values()],
      } });
      if (!updated.matchedCount) throw new CharacterMergeError(409, "รายการหลักเพิ่งเปลี่ยน กรุณาลอง Merge อีกครั้ง");

      const episodes = await Episode.distinct("_id", { projectId });
      const shotFilter = { episodeId: { $in: episodes }, $or: [
        { characterIds: id }, { "dialogue.speakerId": id }, { "prompts.voice.speakerId": id },
      ] };
      const shots = await Shot.find(shotFilter).select("sceneId characterIds dialogue portraitFraming prompts.voice updatedAt").lean<AffectedShot[]>();
      const affectedSceneIds = shots.map(shot => shot.sceneId);
      const overlappingCastScenes = new Set(shots.filter(shot => shot.characterIds.some(id => String(id) === sourceId) &&
        shot.characterIds.some(id => String(id) === targetId)).map(shot => String(shot.sceneId)));
      const keyMap = new Map(imageMappings.map(({ from, to }) => [from, to]));
      const scenes = await Scene.find({ projectId, $or: [
        { _id: { $in: affectedSceneIds } }, { characterIds: id }, { "dramaBeat.wardrobe.characterId": id },
        { "dramaBeat.addedDialogue.speakerName": source.name }, { shotReferenceKeys: { $in: [...keyMap.keys()] } },
        { "clips.speakerCharacterIds": id }, { "clips.audioReferenceSlots.characterId": sourceId },
        { "clips.referenceSlots.resourceKey": { $in: [...keyMap.keys()] } },
      ] }).select("characterIds dramaBeat.wardrobe dramaBeat.addedDialogue shotReferenceKeys clips.clipCode updatedAt").lean<AffectedScene[]>();
      for (const scene of scenes) {
        const wardrobe = scene.dramaBeat?.wardrobe ?? [];
        const hasTargetWardrobe = wardrobe.some(entry => String(entry.characterId) === targetId);
        const update = await Scene.updateOne({ _id: scene._id, updatedAt: scene.updatedAt }, { $set: {
          characterIds: unique((scene.characterIds ?? []).map(replace)),
          ...(scene.dramaBeat && { "dramaBeat.wardrobe": wardrobe
            .filter(entry => !hasTargetWardrobe || String(entry.characterId) !== sourceId)
            .map(entry => {
              if (String(entry.characterId) !== sourceId) return entry;
              const name = outfits.find(outfit => outfit.name?.normalize("NFC").trim().toLowerCase() ===
                entry.outfit.normalize("NFC").trim().toLowerCase())?.name ?? entry.outfit;
              const outfitKey = entry.outfitKey ? sceneOutfit({ _id: primary, outfits }, { characterId: primary, outfit: name }).key : undefined;
              return { characterId: primary, outfit: name, ...(outfitKey && { outfitKey }) };
            }) }),
          ...(scene.dramaBeat?.addedDialogue && { "dramaBeat.addedDialogue": scene.dramaBeat.addedDialogue.map(line =>
            ({ ...line, speakerName: line.speakerName && names(line.speakerName) })) }),
          ...(scene.shotReferenceKeys && { shotReferenceKeys: unique(scene.shotReferenceKeys.map(key => keyMap.get(key) ?? key)) }),
          ...(overlappingCastScenes.has(String(scene._id)) && { shotsApproved: false }),
          ...(scene.clips?.length && { "clips.$[].stale": true }),
        } });
        if (!update.matchedCount) throw new CharacterMergeError(409, "คลิปเพิ่งเปลี่ยน กรุณาลอง Merge อีกครั้ง");
      }
      for (const shot of shots) {
        const update = await Shot.updateOne({ _id: shot._id, updatedAt: shot.updatedAt }, { $set: {
          characterIds: unique(shot.characterIds.map(replace)),
          dialogue: shot.dialogue.map(line => ({ ...line, speakerId: replace(line.speakerId) })),
          ...(shot.portraitFraming && { "portraitFraming.focusCharacterNames": unique(shot.portraitFraming.focusCharacterNames.map(names)) }),
          ...(shot.prompts?.voice && { "prompts.voice": shot.prompts.voice.map(line => ({ ...line, speakerId: replace(line.speakerId) })) }),
        } });
        if (!update.matchedCount) throw new CharacterMergeError(409, "ช็อตเพิ่งเปลี่ยน กรุณาลอง Merge อีกครั้ง");
      }
      await Location.updateMany({ projectId, characterIds: id }, { $addToSet: { characterIds: primary } });
      await Location.updateMany({ projectId, characterIds: id }, { $pull: { characterIds: id } });
      await PropObject.updateMany({ projectId, ownedBy: id }, { $addToSet: { ownedBy: primary } });
      await PropObject.updateMany({ projectId, ownedBy: id }, { $pull: { ownedBy: id } });
      await Character.updateMany({ projectId, _id: { $nin: [id, primary] }, "relationships.characterId": id },
        { $set: { "relationships.$[relationship].characterId": primary } }, { arrayFilters: [{ "relationship.characterId": id }] });
      await Character.updateOne({ _id: id, projectId, mergedInto: primary }, { $set: { status: "merged", needsReview: false } });
      return result;
    });
  } finally {
    activeMerges.delete(projectId);
  }
}
