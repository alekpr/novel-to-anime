import type { Clip } from '../../lib/api'
import { characterImageKey, imageReferenceChoices, outfitImageKeys } from '../../../../src/utils/imageReferenceKeys'
import { exceedsPromptImageLimit, MAX_REFERENCE_AUDIOS, PROMPT_IMAGE_LIMIT_MESSAGE, supportedReferenceImage } from '../../../../src/utils/videoClipInputs'
import { inspectImageWorkspace } from '../images/imageResourceStore'
import type { EpisodeImageResources } from '../images/useImageResources'

type ReferenceResources = Pick<EpisodeImageResources, 'chars' | 'locs' | 'props'>

export function clipImageSlots(clip: Clip, resources: ReferenceResources) {
  const names = new Map<string, string[]>()
  for (const { role, name, resourceKey } of imageReferenceChoices(resources.chars, resources.locs, resources.props)) {
    const label = JSON.stringify([role, name])
    names.set(label, [...(names.get(label) ?? []), resourceKey])
  }

  return (clip.referenceSlots ?? []).slice().sort((a, b) => a.index - b.index).map(slot => {
    const matches = names.get(JSON.stringify([slot.role, slot.name]))
    return { ...slot, key: slot.resourceKey ?? (matches?.length === 1 ? matches[0] : undefined) }
  })
}

export function clipAudioSlots(clip: Clip, resources: ReferenceResources) {
  const characters = new Map(resources.chars.map(char => [char._id, char]))
  const speakerIds = clip.speakerCharacterIds ?? legacySpeakerIds(clip, resources)
  const speakers = [...new Set(speakerIds)].flatMap(id => {
    const char = characters.get(id)
    return char ? [char] : []
  })
  const available = speakers.flatMap(char => char.voice?.audioReference
    ? [{ charId: char._id, name: char.name, audioRef: char.voice.audioReference }]
    : [])
  const assigned = clip.audioReferenceSlots?.slice().sort((a, b) => a.index - b.index)
  const unassigned = assigned ? available.filter(char => !assigned.some(slot => slot.characterId === char.charId)) : []
  return {
    attached: assigned ? assigned.map(({ index, characterId, name }) => ({
      index, charId: characterId, name, audioRef: characters.get(characterId)?.voice?.audioReference,
    })) : available.slice(0, MAX_REFERENCE_AUDIOS).map((audio, i) => ({ ...audio, index: i + 1 })),
    overLimit: assigned ? (assigned.length >= MAX_REFERENCE_AUDIOS ? unassigned : []) : available.slice(MAX_REFERENCE_AUDIOS),
    unassigned: assigned && assigned.length < MAX_REFERENCE_AUDIOS ? unassigned : [],
    missing: speakers.filter(char => !char.voice?.audioReference && !assigned?.some(slot => slot.characterId === char._id)),
  }
}

// Existing H3 clips bind the speaker's Subject number to the same Picture number.
function legacySpeakerIds(clip: Clip, resources: ReferenceResources) {
  const characterIdsByKey = new Map(resources.chars.flatMap(char =>
    [characterImageKey(char._id), ...outfitImageKeys(char)].map(key => [key, char._id] as const),
  ))
  const characterIdsBySubject = new Map(clipImageSlots(clip, resources).flatMap(slot => {
    const id = slot.role === 'character' && slot.key ? characterIdsByKey.get(slot.key) : undefined
    return id ? [[slot.index, id] as const] : []
  }))
  return Array.from(clip.videoPrompt.matchAll(/<Subject\s+(\d+)>\s*\(S\d+\)[^<>\r\n]*<d>[\s\S]*?<\/d>/gi))
    .flatMap(([, subject]) => {
      const id = characterIdsBySubject.get(Number(subject))
      return id ? [id] : []
    })
}

export async function buildSendFormData(
  clip: Clip,
  projectId: string,
  resources: ReferenceResources,
  isOptimized?: boolean
): Promise<FormData> {
  const slots = clipImageSlots(clip, resources)
  if (exceedsPromptImageLimit(clip.videoPrompt, slots.length)) throw new Error(PROMPT_IMAGE_LIMIT_MESSAGE)
  const { attached: audios } = clipAudioSlots(clip, resources)
  const keys = slots.flatMap(slot => slot.key ? [slot.key] : [])
  const current = await inspectImageWorkspace(projectId, keys)
  const body = new FormData()
  body.append('promptVersion', String(clip.promptVersion))
  if (isOptimized && clip.videoPrompt) body.append('optimizedPrompt', clip.videoPrompt)
  for (const slot of slots) {
    const ref = slot.key ? current.references[slot.key] : undefined
    if (ref?.status !== 'ready' || !supportedReferenceImage(ref.file.name, ref.file.size)) {
      throw new Error(`ตรวจไฟล์ Picture ${slot.index} · ${slot.name} ใน Bible & Ref ก่อนส่ง`)
    }
    if (!ref.refUpdated) throw new Error(`กดอัปเดต Ref สำหรับ Picture ${slot.index} · ${slot.name} ใน Bible & Ref ก่อนส่ง`)
    body.append(`picture-${slot.index}`, ref.file)
  }
  for (const audio of audios) {
    if (!audio.audioRef) throw new Error(`Audio ${audio.index} · ${audio.name} ยังไม่มีไฟล์เสียงตามพรอมป์ กรุณาแนบไฟล์หรือสร้างพรอมป์ใหม่`)
    const res = await fetch(`/api/characters/${audio.charId}/audio-reference`)
    if (!res.ok) throw new Error(`โหลดไฟล์เสียงของ ${audio.name} ไม่สำเร็จ`)
    const blob = await res.blob()
    const ext = audio.audioRef.split('.').pop() ?? 'mp3'
    body.append(`audio-${audio.charId}`, new File([blob], `${audio.charId}.${ext}`, { type: blob.type }))
  }
  return body
}
