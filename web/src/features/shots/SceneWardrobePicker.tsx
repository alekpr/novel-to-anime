import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { outfitImageKeys } from '../../../../src/utils/imageReferenceKeys'
import { sceneOutfit, sceneVisualCastIds, wardrobeReferenceCharacterId, type SceneWardrobe } from '../../../../src/utils/sceneWardrobe'
import { scenesApi, type Character, type Scene, type Shot } from '../../lib/api'
import type { EpisodeImageResources } from '../images/useImageResources'
import { SceneReferenceThumbnail } from './SceneReferenceThumbnail'

export function SceneWardrobePicker({ scene, shots, characters, references, referenceKeys, referenceWardrobe, mutationKey, disabled, onSaved }: {
  scene: Scene
  shots: Shot[]
  characters: Character[]
  references: EpisodeImageResources['references']
  referenceKeys: readonly string[]
  referenceWardrobe?: readonly SceneWardrobe[]
  mutationKey: string[]
  disabled: boolean
  onSaved: () => Promise<unknown>
}) {
  const castIds = new Set(sceneVisualCastIds(scene.characterIds, shots)
    .map(id => typeof id === 'string' ? id : id._id).concat(referenceKeys.flatMap(key => wardrobeReferenceCharacterId(key) ?? [])))
  const cast = characters.filter(character => castIds.has(character._id) && character.status === 'approved' && character.outfits?.length)
  const wardrobe = new Map((scene.dramaBeat?.wardrobe ?? []).map(choice => [choice.characterId, choice]))
  const previewWardrobe = referenceWardrobe && new Map(referenceWardrobe.map(choice => [String(choice.characterId), choice]))
  const [draft, setDraft] = useState<Record<string, string>>({})
  const selectedKey = (characterId: string) => wardrobe.get(characterId)?.outfitKey ?? ''
  const changes = Object.entries(draft).flatMap(([characterId, key]) => key !== selectedKey(characterId)
    ? [{ characterId, outfitKey: key || null }] : [])
  const save = useMutation({
    mutationKey,
    mutationFn: () => scenesApi.saveWardrobe(scene._id, changes),
    onSuccess: async () => { await onSaved(); setDraft({}) },
  })
  if (!cast.length) return null

  return (
    <form className="space-y-3 rounded-lg border p-3 text-sm" onSubmit={event => {
      event.preventDefault()
      if (changes.length && !disabled && !save.isPending) save.mutate()
    }}>
      <fieldset className="space-y-2">
        <legend className="mb-1 font-medium">ชุดตัวละครในซีน</legend>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {cast.map(character => {
            const keys = outfitImageKeys(character)
            const automatic = sceneOutfit(character)
            const preview = previewWardrobe?.get(character._id)
            const outfitKey = preview?.outfit === '' ? '' : preview?.outfitKey ?? draft[character._id] ?? selectedKey(character._id)
            const { outfit, pictureKey } = outfitKey ? sceneOutfit(character, { characterId: character._id, outfit: '', outfitKey }) : automatic
            const reference = pictureKey ? references[pictureKey] : undefined
            const previewName = outfit?.name && !character.singleImageReference && !outfit.usesBaseReference
              ? `${character.name} · ${outfit.name}` : character.name
            return (
              <div key={character._id} className="flex min-w-0 items-center gap-2">
                <SceneReferenceThumbnail key={pictureKey} name={previewName} reference={reference?.status === 'ready' ? reference : undefined} />
                <label className="order-2 min-w-0 flex-1 space-y-1">
                  <span>{character.name}</span>
                  <select value={outfitKey} disabled={disabled || save.isPending}
                    className="block w-full rounded border px-2 py-1.5"
                    onChange={event => {
                      const value = event.target.value
                      save.reset()
                      setDraft(current => ({ ...current, [character._id]: value }))
                    }}>
                    <option value="">อัตโนมัติ{automatic.outfit?.name ? ` · ${automatic.outfit.name}` : ''}</option>
                    {character.outfits?.map((outfit, index) => <option key={keys[index]} value={keys[index]}>
                      {outfit.name}{character.outfits?.some((other, i) => i < index && other.name === outfit.name) ? ` (#${index + 1})` : ''}
                    </option>)}
                  </select>
                  {character.singleImageReference && <span className="block text-xs text-gray-500">ใช้ภาพหลักของตัวละคร</span>}
                </label>
              </div>
            )
          })}
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={!changes.length || disabled || save.isPending}
          className="rounded bg-blue-700 px-3 py-1.5 text-white disabled:opacity-40">
          {save.isPending ? 'กำลังบันทึก…' : 'บันทึกชุดของซีน'}
        </button>
        {!!changes.length && !save.isPending && <span className="text-xs text-amber-700" role="status">ยังไม่ได้บันทึกชุด</span>}
        {save.isSuccess && !changes.length && <span className="text-xs text-green-700" role="status">บันทึกแล้ว · ใช้ชุดนี้เมื่ออัปเดตพรอมป์</span>}
      </div>
      {save.error && <p className="text-xs text-red-700" role="alert">{save.error.message}</p>}
    </form>
  )
}
