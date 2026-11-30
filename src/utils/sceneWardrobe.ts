import { characterReferenceKeys, outfitImageKeys } from "./imageReferenceKeys.js";

export type SceneWardrobe = { characterId: unknown; outfit: string; outfitKey?: string };
type WardrobeCharacter = {
  _id: unknown;
  singleImageReference?: boolean;
  outfits?: readonly { name?: string; usesBaseReference?: boolean; outfitPrompt?: string; description?: string }[];
};

export function sceneVisualCastIds<T>(plannedIds: readonly T[], shots: readonly { characterIds?: readonly T[] }[]) {
  return shots.length ? shots.flatMap(shot => shot.characterIds ?? []) : plannedIds;
}

export function sceneOutfit(character: WardrobeCharacter, selection?: SceneWardrobe) {
  const keys = outfitImageKeys({ ...character, _id: String(character._id) });
  const index = selection?.outfitKey ? keys.indexOf(selection.outfitKey) : keys.length - 1;
  const outfit = character.outfits?.[index];
  return { index, outfit, key: keys[index], pictureKey: character.singleImageReference ? characterReferenceKeys(character)[0] : keys[index] };
}

export function wardrobePictureKeys(characters: readonly WardrobeCharacter[], wardrobe: readonly SceneWardrobe[]) {
  const keys = new Map<string, string>();
  for (const choice of wardrobe) {
    if (!choice.outfitKey) continue;
    const character = characters.find(item => String(item._id) === String(choice.characterId));
    const key = character && sceneOutfit(character, choice).pictureKey;
    if (key) keys.set(String(choice.characterId), key);
  }
  return keys;
}

export function useLatestAutomaticPictures(keys: readonly string[], characters: readonly WardrobeCharacter[],
  wardrobe: readonly SceneWardrobe[]) {
  const manual = new Set(wardrobe.filter(choice => choice.outfitKey).map(choice => String(choice.characterId)));
  const pictures = new Map(characters.filter(character => !manual.has(String(character._id)))
    .map(character => [String(character._id), sceneOutfit(character).pictureKey]));
  return [...new Set(keys.map(key => pictures.get(wardrobeReferenceCharacterId(key) ?? "") ?? key))];
}

export function wardrobeReferenceCharacterId(key: string) {
  try {
    const slot: unknown = JSON.parse(key);
    if (Array.isArray(slot) && (slot[0] === "character" || slot[0] === "outfit") && typeof slot[1] === "string") return slot[1];
  } catch { return undefined; }
}

export function wardrobeFromReferenceEdits(characters: readonly WardrobeCharacter[], saved: readonly SceneWardrobe[],
  selectedKeys: readonly string[], editedIds: ReadonlySet<string>) {
  const wardrobe = [...saved];
  for (const character of characters) {
    const characterId = String(character._id);
    if (!editedIds.has(characterId) || character.singleImageReference) continue;
    const previous = wardrobe.findIndex(choice => String(choice.characterId) === characterId);
    if (previous !== -1) wardrobe.splice(previous, 1);
    const outfitKeys = outfitImageKeys({ ...character, _id: characterId });
    const outfitKey = selectedKeys.find(key => outfitKeys.includes(key));
    const outfit = character.outfits?.[outfitKeys.indexOf(outfitKey ?? "")]?.name;
    wardrobe.push(outfitKey && outfit ? { characterId, outfit, outfitKey } : { characterId, outfit: "" });
  }
  return wardrobe;
}

export function applyWardrobePictureKeys(keys: readonly string[], wardrobe: ReadonlyMap<string, string>) {
  const effective = new Map(wardrobe);
  const result = keys.flatMap(key => {
    const id = wardrobeReferenceCharacterId(key);
    if (!id || !wardrobe.has(id)) return [key];
    const chosen = effective.get(id);
    effective.delete(id);
    return chosen ? [chosen] : [];
  });
  return [...result, ...effective.values()];
}
