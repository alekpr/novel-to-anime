import { isObjectIdOrHexString, type Types } from "mongoose";
import { Character } from "../models/Character.js";
import { Location } from "../models/Location.js";
import { PropObject } from "../models/PropObject.js";
import { characterImageKey, characterReferenceKeys, locationImageKey, outfitImageKeys, propImageKey } from "../utils/imageReferenceKeys.js";
import { MAX_REFERENCE_IMAGES, PromptImageLimitError, type VideoReferenceSlot } from "../utils/videoClipInputs.js";

export type ShotReferenceScope = { characterIds?: Types.ObjectId[]; locationId?: Types.ObjectId; propIds?: Types.ObjectId[] };
type Candidate = Omit<VideoReferenceSlot, "index" | "shotOnly"> & { resourceKey: string; description: string; entityId: string };
export type ShotReferenceSelection = { candidate: Candidate; use: string };
type ReferenceEntity = { _id: Types.ObjectId; name?: string; description?: string };
type CharacterReference = ReferenceEntity & {
  appearanceBlock?: string;
  referenceWardrobe?: string;
  outfits?: { name?: string; description?: string; outfitPrompt?: string; referenceAppearance?: string; usesBaseReference?: boolean }[];
};

export async function shotReferenceCandidates(projectId: Types.ObjectId, shots: ShotReferenceScope[],
  sceneLocations: Types.ObjectId[], readyKeys: readonly string[], slots: readonly VideoReferenceSlot[]) {
  if (!readyKeys.length) return [];
  const readyPropIds = readyKeys.flatMap(key => {
    try {
      const parsed: unknown = JSON.parse(key);
      return Array.isArray(parsed) && parsed[0] === "prop" && typeof parsed[1] === "string" && isObjectIdOrHexString(parsed[1]) ? [parsed[1]] : [];
    } catch { return []; }
  });
  const shotPropIds = shots.flatMap(shot => shot.propIds ?? []);
  const [characters, locations, props] = await Promise.all([
    Character.find({ projectId, status: "approved", _id: { $in: shots.flatMap(shot => shot.characterIds ?? []) } })
      .select("name outfits appearanceBlock referenceWardrobe singleImageReference").lean<(CharacterReference & { singleImageReference?: boolean })[]>(),
    Location.find({ projectId, status: "approved", _id: { $in: [...sceneLocations, ...shots.flatMap(shot => shot.locationId ? [shot.locationId] : [])] } })
      .select("name locationBlock description").lean<(ReferenceEntity & { locationBlock?: string })[]>(),
    PropObject.find({ projectId, status: "approved", $or: [
      { _id: { $in: shotPropIds } }, { _id: { $in: readyPropIds }, referenceOnly: true },
    ] }).select("name visualPrompt description referenceOnly").lean<(ReferenceEntity & { visualPrompt?: string; referenceOnly?: boolean })[]>(),
  ]);
  const candidates: Candidate[] = [
    ...characters.flatMap(char => {
      const entityId = String(char._id);
      const base = { entityId, role: "character" as const, name: char.name ?? "Character" };
      if (char.singleImageReference) return [{ ...base, resourceKey: characterReferenceKeys(char)[0],
        description: [char.appearanceBlock || char.outfits?.[0]?.referenceAppearance, char.referenceWardrobe || char.outfits?.[0]?.outfitPrompt].filter(Boolean).join(". ") }];
      const keys = outfitImageKeys({ _id: entityId, outfits: char.outfits });
      const chosenWardrobe = slots.find(slot => !slot.shotOnly && slot.resourceKey && keys.includes(slot.resourceKey))?.resourceKey;
      return char.outfits?.length ? char.outfits.map((outfit, index) => ({
        ...base, name: outfit.name && !outfit.usesBaseReference ? `${base.name} · ${outfit.name}` : base.name, resourceKey: keys[index],
        description: [outfit.referenceAppearance || char.appearanceBlock, outfit.outfitPrompt || outfit.description].filter(Boolean).join(". "),
      })).filter(ref => !chosenWardrobe || ref.resourceKey === chosenWardrobe) : [{ ...base, resourceKey: characterImageKey(entityId), description: [char.appearanceBlock, char.referenceWardrobe].filter(Boolean).join(". ") }];
    }),
    ...locations.map(loc => ({ entityId: String(loc._id), role: "location" as const, name: loc.name ?? "Location",
      resourceKey: locationImageKey(String(loc._id)), description: loc.locationBlock || loc.description || "" })),
    ...props.map(prop => ({ entityId: String(prop._id), role: prop.referenceOnly ? "extra" as const : "prop" as const, name: prop.name ?? "Prop",
      resourceKey: propImageKey(String(prop._id)), description: prop.referenceOnly
        ? [prop.description, prop.visualPrompt].filter(Boolean).join(". ") : prop.visualPrompt || prop.description || "" })),
  ];
  const ready = new Set(readyKeys);
  return candidates.filter(ref => ready.has(ref.resourceKey));
}

export function referencesForShot(candidates: Candidate[], shot: ShotReferenceScope | undefined, sceneLocations: Types.ObjectId[]) {
  return candidates.filter(ref => {
    if (ref.role === "extra") return true;
    if (ref.role === "character") return shot?.characterIds?.some(id => String(id) === ref.entityId);
    if (ref.role === "prop") return shot?.propIds?.some(id => String(id) === ref.entityId);
    return sceneLocations.some(id => String(id) === ref.entityId) || String(shot?.locationId) === ref.entityId;
  });
}

export const stripShotReferenceLines = (text: string) => text.split(/\r?\n/u).filter(line => !line.startsWith("Shot reference: ")).join("\n");

export function applyShotReferences(existing: readonly VideoReferenceSlot[], prompt: string,
  revisions: { end: number; references: ShotReferenceSelection[] }[]) {
  const slots = [...existing].sort((a, b) => a.index - b.index);
  const used = new Set([...prompt.replace(/<d>[\s\S]*?<\/d>/gi, "").matchAll(/<Picture\s+(\d+)>/gi)].map(match => Number(match[1])));
  const selectedKeys = new Set(revisions.flatMap(revision => revision.references.map(({ candidate }) => candidate.resourceKey)));
  const references = new Map<number, string>();
  const edits = [...revisions].sort((a, b) => a.end - b.end).map(revision => {
    const lines = revision.references.map(({ candidate, use }) => {
      let slot = slots.find(item => item.resourceKey === candidate.resourceKey);
      if (!slot) {
        const reusable = slots.findIndex(item => item.shotOnly && !used.has(item.index) && !selectedKeys.has(item.resourceKey ?? ""));
        const index = reusable < 0 ? slots.length + 1 : slots[reusable].index;
        if (index > MAX_REFERENCE_IMAGES) throw new PromptImageLimitError();
        slot = { index, role: candidate.role, name: candidate.name, resourceKey: candidate.resourceKey, shotOnly: true };
        if (reusable < 0) slots.push(slot);
        else slots[reusable] = slot;
      }
      used.add(slot.index);
      references.set(slot.index, slot.name);
      return `\nShot reference: Use <Picture ${slot.index}> for ${use.replace(/[.]+$/u, "")}.`;
    });
    return { end: revision.end, text: lines.join("") };
  });
  let withReferences = prompt;
  for (const { end, text } of edits.reverse()) {
    withReferences = withReferences.slice(0, end) + text + withReferences.slice(end);
  }
  const kept = slots.filter(slot => !slot.shotOnly || used.has(slot.index));
  const indices = new Map(kept.map((slot, i) => [slot.index, i + 1]));
  const videoPrompt = withReferences.replace(/<d>[\s\S]*?<\/d>|<Picture\s+(\d+)>/gi, (tag, index) => {
    const next = indices.get(Number(index));
    return next !== undefined && next !== Number(index) ? `<Picture ${next}>` : tag;
  });
  return { videoPrompt, slots: kept.map((slot, i) => ({ ...slot, index: i + 1 })),
    references: [...references].map(([index, name]) => ({ index: indices.get(index)!, name })) };
}
