import { characterImageKey, characterReferenceKeys, imageReferenceChoices, locationImageKey, outfitImageKeys, previousCharacterReferenceKeys, propImageKey } from '../../../../src/utils/imageReferenceKeys'
import { MAX_REFERENCE_IMAGES, supportedReferenceImage } from '../../../../src/utils/videoClipInputs'
import type { Character, Scene, Shot } from '../../lib/api'
import type { ImageResource } from '../images/imageResourceStore'
import type { EpisodeImageResources } from '../images/useImageResources'
import { clipImageSlots } from '../video/clipReferences'
import { applyWardrobePictureKeys, sceneOutfit, sceneVisualCastIds, useLatestAutomaticPictures, wardrobePictureKeys, wardrobeReferenceCharacterId } from '../../../../src/utils/sceneWardrobe'
import type { VideoReferenceSlot } from '../../../../src/utils/videoClipInputs'

export function readySceneReference(ref?: ImageResource): ref is Extract<ImageResource, { status: 'ready' }> {
  return ref?.status === 'ready' && ref.refUpdated && supportedReferenceImage(ref.file.name, ref.file.size)
}

function entityId(value?: string | { _id: string } | null) {
  return typeof value === 'string' ? value : value?._id
}

export function editedOutfitReferenceIds(characters: readonly Character[], overrides: ReadonlyMap<string, boolean>) {
  return new Set(characters.filter(character => !character.singleImageReference &&
    outfitImageKeys(character).some(key => overrides.has(key))).map(character => character._id))
}

export function toggleSceneReference(overrides: ReadonlyMap<string, boolean>, outfitKeys: readonly string[],
  key: string, selected: boolean) {
  const next = new Map(overrides)
  for (const other of outfitKeys) next.set(other, false)
  next.set(key, selected)
  return next
}

export function sceneReferenceCatalog(
  episodeNumber: number | undefined,
  scene: Pick<Scene, 'characterIds' | 'locationId' | 'dramaBeat'>,
  shots: readonly Pick<Shot, 'characterIds' | 'locationId' | 'propIds'>[],
  resources: Pick<EpisodeImageResources, 'chars' | 'locs' | 'catalogChars' | 'catalogLocs' | 'props'>,
) {
  const characters = new Set([
    ...resources.chars.map(char => char._id), ...scene.characterIds.map(entityId),
    ...shots.flatMap(shot => (shot.characterIds ?? []).map(entityId)),
  ])
  const locations = new Set([
    ...resources.locs.map(loc => loc._id), entityId(scene.locationId),
    ...(scene.dramaBeat?.supportingLocationIds ?? []), ...shots.map(shot => entityId(shot.locationId)),
  ])
  const props = new Set(shots.flatMap(shot => shot.propIds ?? []))
  const annotate = (entries: ReturnType<typeof imageReferenceChoices>, episodes: number[], usedHere: boolean) => {
    const current = usedHere || (episodeNumber !== undefined && episodes.includes(episodeNumber))
    const numbers = [...new Set([...episodes, ...(current && episodeNumber !== undefined ? [episodeNumber] : [])])].sort((a, b) => a - b)
    return entries.map(entry => ({ ...entry, current, episodes: numbers }))
  }
  return [
    ...resources.catalogChars.flatMap(char => annotate(imageReferenceChoices([char], [], []),
      [...(char.episodes ?? []), ...(char.firstAppearanceEp === undefined ? [] : [char.firstAppearanceEp])], characters.has(char._id))),
    ...resources.catalogLocs.flatMap(loc => annotate(imageReferenceChoices([], [loc], []), loc.episodes ?? [], locations.has(loc._id))),
    ...resources.props.flatMap(prop => annotate(imageReferenceChoices([], [], [prop]), prop.episodes ?? [], props.has(prop._id))),
  ].sort((a, b) => a.name.localeCompare(b.name, 'th'))
}

export function sceneReferenceSelection(
  scene: Pick<Scene, 'clips' | 'characterIds' | 'locationId' | 'dramaBeat' | 'shotReferenceKeys'>,
  shots: readonly Pick<Shot, 'characterIds' | 'locationId' | 'propIds' | 'dialogue'>[],
  resources: Pick<EpisodeImageResources, 'chars' | 'locs' | 'props' | 'references'>,
  overrides: ReadonlyMap<string, boolean>,
) {
  const savedSlots = (scene.clips ?? []).filter(clip => !clip.stale).flatMap(clip => clipImageSlots(clip, resources))
  const visibleIds = new Set(shots.flatMap(shot => (shot.characterIds ?? []).map(entityId)))
  const offscreenIds = new Set(shots.flatMap(shot => shot.dialogue.filter(line => line.audioSource).map(line => entityId(line.speakerId))))
  const castIds = new Set(sceneVisualCastIds(scene.characterIds, shots).map(entityId))
  const wardrobe = new Map(scene.dramaBeat?.wardrobe?.map(entry => [entry.characterId, entry]))
  const changes = scene.dramaBeat?.outfitChanges ?? []
  const transitionIds = new Set(changes.map(change => change.characterId))
  const characterKeys = resources.chars.flatMap(character => {
    if (!castIds.has(character._id) || (offscreenIds.has(character._id) && !visibleIds.has(character._id))) return []
    if (character.singleImageReference) return characterReferenceKeys(character)
    if (!character.outfits?.length) return [characterImageKey(character._id)]
    const key = sceneOutfit(character, wardrobe.get(character._id)).key
    return key ? [key] : []
  })
  const locationKeys = [entityId(scene.locationId), ...(scene.dramaBeat?.supportingLocationIds ?? []), ...shots.map(shot => entityId(shot.locationId))]
    .flatMap(id => id ? [locationImageKey(id)] : [])
  const propKeys = shots.flatMap(shot => (shot.propIds ?? []).map(propImageKey))
  const defaults = scene.shotReferenceKeys ?? (savedSlots.length
    ? savedSlots.flatMap(slot => slot.key ? [slot.key] : [])
    : [...characterKeys, ...changes.flatMap(change => {
      const character = resources.chars.find(item => item._id === change.characterId)
      return character?.singleImageReference ? [characterImageKey(change.characterId)] : [change.fromKey, change.toKey]
    }), ...locationKeys, ...propKeys])
  const formerKeys = new Map(resources.chars.flatMap(character => previousCharacterReferenceKeys(character)
    .map(key => [key, characterReferenceKeys(character)[0]] as const)))
  const currentDefaults = useLatestAutomaticPictures(defaults, resources.chars.filter(character => !transitionIds.has(character._id)), [...wardrobe.values()])
  const readyDefaults = [...new Set(currentDefaults.map(key => formerKeys.get(key) ?? key)
    .filter(key => readySceneReference(resources.references[key])))]
    .slice(0, MAX_REFERENCE_IMAGES)

  const checked = new Set<string>()
  for (const [key, selected] of overrides) {
    if (selected) checked.add(key)
  }
  for (const key of readyDefaults) {
    if (overrides.get(key) !== false) checked.add(key)
  }
  const editedOutfits = editedOutfitReferenceIds(resources.chars, overrides)
  const referencedIds = new Set([...checked].map(wardrobeReferenceCharacterId))
  const locked = wardrobePictureKeys(resources.chars, [...wardrobe.values()].filter(choice => !transitionIds.has(choice.characterId) && !editedOutfits.has(choice.characterId) &&
    (castIds.has(choice.characterId) || referencedIds.has(choice.characterId)) &&
    (choice.source !== 'auto' || scene.shotReferenceKeys === undefined || referencedIds.has(choice.characterId)) &&
    (scene.shotReferenceKeys === undefined || referencedIds.has(choice.characterId) ||
      !resources.chars.find(character => character._id === choice.characterId)?.singleImageReference) &&
    (!offscreenIds.has(choice.characterId) || visibleIds.has(choice.characterId))))
  return applyWardrobePictureKeys([...checked], locked)
    .filter(key => overrides.get(key) !== false && readySceneReference(resources.references[key])).slice(0, MAX_REFERENCE_IMAGES)
}

export function sceneAttachedReferences(
  scene: Pick<Scene, 'clips' | 'characterIds' | 'locationId' | 'dramaBeat' | 'shotReferenceKeys'>,
  shots: Parameters<typeof sceneReferenceSelection>[1],
  resources: Parameters<typeof sceneReferenceSelection>[2],
) {
  const catalog = new Map(imageReferenceChoices(resources.chars, resources.locs, resources.props).map(item => [item.resourceKey, item]))
  const formerKeys = new Map(resources.chars.flatMap(character => previousCharacterReferenceKeys(character)
    .map(key => [key, characterReferenceKeys(character)[0]] as const)))
  const slots = (scene.clips ?? []).filter(clip => !clip.stale).flatMap(clip => clipImageSlots(clip, resources))
  const automatic = scene.shotReferenceKeys === undefined && slots.length === 0
  const entries: { key?: string; name?: string; role?: VideoReferenceSlot['role'] }[] = scene.shotReferenceKeys === undefined && !automatic
    ? slots
    : (scene.shotReferenceKeys ?? sceneReferenceSelection(scene, shots, resources, new Map())).map(key => ({ key }))

  const unique = new Set<string>()
  return { automatic, images: entries.flatMap(entry => {
    const key = entry.key && (formerKeys.get(entry.key) ?? entry.key)
    const id = key ?? JSON.stringify([entry.role, entry.name])
    if (unique.has(id)) return []
    unique.add(id)
    const item = key ? catalog.get(key) : undefined
    const reference = key ? resources.references[key] : undefined
    return [{ id, name: item?.name ?? entry.name ?? reference?.name ?? 'ภาพอ้างอิง', role: item?.role ?? entry.role, reference }]
  }) }
}
