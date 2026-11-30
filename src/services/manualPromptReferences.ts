import { isObjectIdOrHexString, type Types } from "mongoose";
import { z } from "zod";
import { Character } from "../models/Character.js";
import { Location } from "../models/Location.js";
import { PropObject } from "../models/PropObject.js";
import { characterReferenceKeys, imageReferenceChoices, previousCharacterReferenceKeys } from "../utils/imageReferenceKeys.js";
import { MAX_REFERENCE_IMAGES, type VideoReferenceSlot } from "../utils/videoClipInputs.js";

export const ManualReferenceSelection = z.array(z.union([
  z.object({ existingIndex: z.number().int().positive() }),
  z.object({ resourceKey: z.string().min(1).max(1000) }),
])).min(1).max(MAX_REFERENCE_IMAGES);

type NamedReference = { _id: Types.ObjectId; name: string };

export async function resolveManualPromptReferences(projectId: Types.ObjectId, existing: VideoReferenceSlot[],
  selection: z.infer<typeof ManualReferenceSelection>, approvedOnly = true) {
  const ids = { character: new Set<string>(), location: new Set<string>(), prop: new Set<string>() };
  for (const entry of selection) {
    if (!("resourceKey" in entry)) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(entry.resourceKey); } catch { return; }
    if (!Array.isArray(parsed)) return;
    const [kind, id]: unknown[] = parsed;
    if (typeof id !== "string" || !isObjectIdOrHexString(id)) return;
    if (kind === "outfit" || kind === "character") ids.character.add(id);
    else if (kind === "location" || kind === "prop") ids[kind].add(id);
    else return;
  }
  const filter = (values: Set<string>) => ({ projectId, ...(approvedOnly && { status: "approved" }), _id: { $in: [...values] } });
  const [characters, locations, props] = await Promise.all([
    ids.character.size ? Character.find(filter(ids.character)).select("name outfits.name outfits.usesBaseReference singleImageReference")
      .lean<(NamedReference & { outfits?: { name?: string; usesBaseReference?: boolean }[]; singleImageReference?: boolean })[]>() : [],
    ids.location.size ? Location.find(filter(ids.location)).select("name").lean<NamedReference[]>() : [],
    ids.prop.size ? PropObject.find(filter(ids.prop)).select("name referenceOnly").lean<(NamedReference & { referenceOnly?: boolean })[]>() : [],
  ]);
  const available = new Map(imageReferenceChoices(characters, locations, props).map(slot => [slot.resourceKey, slot]));
  const formerKeys = new Map(characters.flatMap(character =>
    previousCharacterReferenceKeys(character).map(key => [key, characterReferenceKeys(character)[0]] as const)));
  const mergedKeys = new Set(formerKeys.values());
  const slots: VideoReferenceSlot[] = [];
  const selectedImages = new Set<string>();
  for (const entry of selection) {
    const canonicalKey = "resourceKey" in entry ? formerKeys.get(entry.resourceKey) : undefined;
    const slot = "existingIndex" in entry ? existing.find(item => item.index === entry.existingIndex) : available.get(canonicalKey ?? entry.resourceKey);
    if (!slot) return;
    const key = slot.resourceKey ?? JSON.stringify([slot.role, slot.name]);
    if (selectedImages.has(key)) {
      if (!approvedOnly && mergedKeys.has(key)) continue;
      return;
    }
    selectedImages.add(key);
    const { name, role, resourceKey } = slot;
    slots.push({ index: slots.length + 1, name, role, ...(resourceKey && { resourceKey }) });
  }
  return slots;
}

export function resolveSceneShotReferences(projectId: Types.ObjectId, keys?: string[]) {
  return keys === undefined ? undefined : resolveManualPromptReferences(projectId, [], keys.map(resourceKey => ({ resourceKey })), false);
}
