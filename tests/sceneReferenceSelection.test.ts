import { expect, it, vi } from "vitest";
import { characterImageKey, locationImageKey, outfitImageKeys, propImageKey } from "../src/utils/imageReferenceKeys.js";
import { MAX_REFERENCE_IMAGES } from "../src/utils/videoClipInputs.js";
import { editedOutfitReferenceIds, sceneAttachedReferences, sceneReferenceCatalog, sceneReferenceSelection, toggleSceneReference } from "../web/src/features/shots/sceneReferenceSelection.js";
import { sceneOutfit, sceneVisualCastIds, wardrobeFromReferenceEdits } from "../src/utils/sceneWardrobe.js";
import type { Character, Clip, Location, PropObject } from "../web/src/lib/api.js";
import type { ImageResource } from "../web/src/features/images/imageResourceStore.js";

vi.mock("../web/src/features/images/imageResourceStore.js", () => ({ inspectImageWorkspace: vi.fn() }));

const lead = { _id: "lead", name: "วิน", outfits: [{ name: "ชุดเดิม" }, { name: "สูท" }] } as Character;
const caller = { _id: "caller", name: "ฟ้า" } as Character;
const location = { _id: "house", name: "บ้าน" } as Location;
const support = { _id: "hall", name: "โถง" } as Location;
const prop = { _id: "phone", name: "โทรศัพท์" } as PropObject;
const other = { _id: "bag", name: "กระเป๋า" } as PropObject;
const ready: ImageResource = { status: "ready", name: "ref.jpg", file: new File(["image"], "ref.jpg"), revision: "ref-1", refUpdated: true };
const [firstOutfit, plannedOutfit] = outfitImageKeys(lead);
const keys = [firstOutfit, plannedOutfit, characterImageKey(caller._id), locationImageKey(location._id),
  locationImageKey(support._id), propImageKey(prop._id), propImageKey(other._id)];
const resources = {
  chars: [lead, caller], locs: [location, support], props: [prop, other],
  references: Object.fromEntries(keys.map(key => [key, ready])),
};
const scene = {
  characterIds: [lead, caller], locationId: location,
  dramaBeat: { entry: "", exit: "", supportingLocationIds: [support._id], wardrobe: [{ characterId: lead._id, outfit: "สูท", outfitKey: plannedOutfit, source: "auto" as const, reason: "ฉากสัมภาษณ์" }] },
};
const shots = [{
  characterIds: [lead], locationId: location, propIds: [prop._id],
  dialogue: [{ speakerId: caller, lineTh: "รับสายด้วย", source: "original" as const, audioSource: "phone" as const, reviewed: true }],
}];

it('keeps both selected pictures for a character changing outfits', () => {
  const transition = { ...scene, dramaBeat: { ...scene.dramaBeat,
    wardrobe: [{ characterId: lead._id, outfit: 'ชุดเดิม', outfitKey: firstOutfit }],
    outfitChanges: [{ characterId: lead._id, fromKey: firstOutfit, toKey: plannedOutfit }] } };
  const selection = sceneReferenceSelection(transition, shots, resources, new Map());
  expect(selection).toContain(firstOutfit);
  expect(selection).toContain(plannedOutfit);
});

it("checks ready visual references from the scene plan and current shots before a prompt exists", () => {
  expect(sceneReferenceSelection(scene, shots, resources, new Map())).toEqual([
    plannedOutfit, locationImageKey(location._id), locationImageKey(support._id), propImageKey(prop._id),
  ]);
});

it("shows a saved reference even if the file is missing and honors an explicitly empty selection", () => {
  const key = propImageKey(prop._id);
  const missing = { status: "missing", name: "phone.jpg" } as const;
  const current = { ...resources, references: { ...resources.references, [key]: missing } };
  expect(sceneAttachedReferences({ ...scene, shotReferenceKeys: [key] }, shots, current)).toEqual({
    automatic: false, images: [{ id: key, name: prop.name, role: "prop", reference: missing }],
  });
  expect(sceneAttachedReferences({ ...scene, shotReferenceKeys: [] }, shots, current)).toEqual({ automatic: false, images: [] });
});

it("uses active prompt pictures before falling back to automatic references", () => {
  const clip = { referenceSlots: [{ index: 1, role: "location", name: location.name }] } as Clip;
  const attached = sceneAttachedReferences({ ...scene, clips: [clip] }, shots, resources);
  expect(attached).toEqual({ automatic: false, images: [{
    id: locationImageKey(location._id), name: location.name, role: "location", reference: ready,
  }] });
  const fallback = sceneAttachedReferences({ ...scene, clips: [{ ...clip, stale: true }] }, shots, resources);
  expect(fallback.automatic).toBe(true);
  expect(fallback.images.map(image => image.id)).toContain(plannedOutfit);
});

it("updates the saved prompt's automatic outfit and keeps manual choices through workspace refreshes", () => {
  const clip = {
    referenceSlots: [
      { index: 1, role: "character", name: "วิน · ชุดเดิม", resourceKey: firstOutfit },
      { index: 2, role: "location", name: "บ้าน" },
    ],
  } as Clip;
  const overrides = new Map([[plannedOutfit, false], [propImageKey(other._id), true]]);
  const activeScene = { ...scene, clips: [clip] };
  expect(sceneReferenceSelection(activeScene, shots, resources, new Map())).toEqual([plannedOutfit, locationImageKey(location._id)]);
  expect(sceneReferenceSelection(activeScene, shots, resources, overrides)).toEqual([propImageKey(other._id), locationImageKey(location._id)]);
  const refreshing = { ...resources, references: { ...resources.references, [locationImageKey(location._id)]: { ...ready, refUpdated: false } } };
  expect(sceneReferenceSelection(activeScene, shots, refreshing, overrides)).toEqual([propImageKey(other._id)]);
  expect(sceneReferenceSelection({ ...scene, clips: [{ ...clip, stale: true }] }, shots, resources, new Map())).toContain(plannedOutfit);
  expect(sceneReferenceSelection({ ...activeScene, shotReferenceKeys: [propImageKey(other._id)] }, shots, resources, new Map()))
    .toEqual([propImageKey(other._id)]);
  expect(sceneReferenceSelection({ ...activeScene, shotReferenceKeys: [] }, shots, resources, new Map())).toEqual([]);
});

it("switches the wardrobe to a checked outfit and clears the override when it is unchecked", () => {
  const saved = [{ characterId: lead._id, outfit: "สูท", outfitKey: plannedOutfit }];
  const active = { ...scene, shotReferenceKeys: [plannedOutfit], dramaBeat: { ...scene.dramaBeat, wardrobe: saved } };
  const choose = toggleSceneReference(new Map(), [firstOutfit, plannedOutfit], firstOutfit, true);
  const edited = editedOutfitReferenceIds([lead], choose);
  const checked = sceneReferenceSelection(active, shots, resources, choose);
  expect(checked).toEqual([firstOutfit]);
  expect(wardrobeFromReferenceEdits([lead], saved, checked, edited)).toEqual([
    { characterId: lead._id, outfit: "ชุดเดิม", outfitKey: firstOutfit },
  ]);
  const unchecked = sceneReferenceSelection(active, shots, resources,
    toggleSceneReference(choose, [firstOutfit, plannedOutfit], firstOutfit, false));
  expect(unchecked).toEqual([]);
  const automatic = wardrobeFromReferenceEdits([lead], saved, unchecked, edited);
  expect(automatic[0].outfitKey).toBeUndefined();
  expect(sceneOutfit(lead, automatic[0]).outfit?.name).toBe("ชุดเดิม");
});

it("uses the saved shots for the visual cast, without bringing back characters from the earlier clip plan", () => {
  const unused = { ...lead, _id: "unused" };
  const previousCast = [lead, caller, unused];
  expect(sceneVisualCastIds(previousCast, shots)).toEqual([lead]);
  expect(sceneReferenceSelection({ ...scene, characterIds: previousCast }, shots, {
    ...resources, chars: [lead, caller, unused],
    references: { ...resources.references, [outfitImageKeys(unused)[1]]: ready },
  }, new Map())).not.toContain(outfitImageKeys(unused)[1]);
});

it("caps the defaults while preserving an explicit choice if more references become ready", () => {
  const locations = Array.from({ length: MAX_REFERENCE_IMAGES + 1 }, (_, index) => String(index));
  const references = Object.fromEntries(locations.map(id => [locationImageKey(id), ready]));
  const oversizedScene = { characterIds: [], dramaBeat: { entry: "", exit: "", supportingLocationIds: locations } };
  const manualKey = locationImageKey(locations.at(-1)!);
  const checked = sceneReferenceSelection(oversizedScene, [], { ...resources, references }, new Map([[manualKey, true]]));
  expect(checked).toHaveLength(MAX_REFERENCE_IMAGES);
  expect(checked).toContain(manualKey);
  const removed = sceneReferenceSelection(oversizedScene, [], { ...resources, references }, new Map([[locationImageKey(locations[0]), false]]));
  expect(removed).toHaveLength(MAX_REFERENCE_IMAGES - 1);
});

it("lists references from other episodes without including them in the current episode filter", () => {
  const otherCharacter = { _id: "other-char", name: "คนเฝ้าประตู", episodes: [2] } as Character;
  const otherLocation = { _id: "other-location", name: "โรงงาน", episodes: [2, 3] } as Location;
  const otherExtra = { ...other, referenceOnly: true, episodes: [2] };
  const current = sceneReferenceCatalog(5, scene, shots, {
    chars: [lead, caller], locs: [location], catalogChars: [lead, caller, otherCharacter],
    catalogLocs: [location, support, otherLocation], props: [prop, otherExtra],
  });
  const byKey = new Map(current.map(entry => [entry.resourceKey, entry]));
  expect(byKey.get(characterImageKey(otherCharacter._id))).toMatchObject({ current: false, episodes: [2] });
  expect(byKey.get(locationImageKey(otherLocation._id))).toMatchObject({ current: false, episodes: [2, 3] });
  expect(byKey.get(locationImageKey(support._id))).toMatchObject({ current: true, episodes: [5] });
  expect(byKey.get(propImageKey(prop._id))).toMatchObject({ current: true, episodes: [5] });
  expect(byKey.get(propImageKey(otherExtra._id))).toMatchObject({ role: "extra", current: false, episodes: [2] });

  const selectedAcrossEpisodes = new Map([[propImageKey(otherExtra._id), true]]);
  expect(sceneReferenceSelection(scene, shots, resources, selectedAcrossEpisodes)).toContain(propImageKey(otherExtra._id));
});

it("uses the merged character's single image even when a clip saved two old outfit keys", () => {
  const merged = { ...lead, singleImageReference: true };
  const key = characterImageKey(lead._id);
  expect(sceneReferenceSelection({ ...scene, shotReferenceKeys: [plannedOutfit, firstOutfit] }, shots,
    { ...resources, chars: [merged, caller], references: { ...resources.references, [key]: ready } }, new Map())).toEqual([key]);
});
