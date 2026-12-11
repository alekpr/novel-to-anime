import { useMutation } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState } from 'react'
import { outfitImageKeys } from '../../../../src/utils/imageReferenceKeys'
import { sceneOutfit, sceneVisualCastIds, wardrobeReferenceCharacterId, type SceneWardrobe } from '../../../../src/utils/sceneWardrobe'
import { scenesApi, type Scene, type Shot } from '../../lib/api'
import type { EpisodeImageResources } from '../images/useImageResources'
import { AttachedReferenceStatus, SceneAttachedReferences } from './SceneAttachedReferences'
import { SceneReferenceThumbnail } from './SceneReferenceThumbnail'
import { sceneAttachedReferences } from './sceneReferenceSelection'

export function SceneWardrobePicker({ scene, shots, resources, loadingShots, referenceKeys, referenceWardrobe, mutationKey, disabled, onSaved, onTransitionDirty }: {
  scene: Scene
  shots: Shot[]
  resources: EpisodeImageResources
  loadingShots: boolean
  referenceKeys: readonly string[]
  referenceWardrobe?: readonly SceneWardrobe[]
  mutationKey: string[]
  disabled: boolean
  onSaved: () => Promise<unknown>
  onTransitionDirty: (dirty: boolean) => void
}) {
  const castIds = new Set([...scene.characterIds, ...sceneVisualCastIds(scene.characterIds, shots)]
    .map(id => typeof id === 'string' ? id : id._id).concat(referenceKeys.flatMap(key => wardrobeReferenceCharacterId(key) ?? [])))
  const cast = scene.dramaBeat ? resources.catalogChars.filter(character =>
    castIds.has(character._id) && character.status === 'approved' && character.outfits?.length) : []
  const wardrobe = new Map((scene.dramaBeat?.wardrobe ?? []).map(choice => [choice.characterId, choice]))
  const previewWardrobe = referenceWardrobe && new Map(referenceWardrobe.map(choice => [String(choice.characterId), choice]))
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [outfitChanges, setOutfitChanges] = useState(() => scene.dramaBeat?.outfitChanges ?? [])
  const formId = useId()
  const selectedKey = (characterId: string) => wardrobe.get(characterId)?.source === 'auto' ? '' : wardrobe.get(characterId)?.outfitKey ?? ''
  const changes = Object.entries(draft).flatMap(([characterId, key]) => key !== selectedKey(characterId)
    ? [{ characterId, outfitKey: key || null }] : [])
  const save = useMutation({
    mutationKey,
    mutationFn: () => scenesApi.saveWardrobe(scene._id, changes),
    onSuccess: async () => { if (changes.some(change => !change.outfitKey)) attempted.current = false; await onSaved(); setDraft({}) },
  })
  const attempted = useRef(false)
  const analyze = useMutation({ mutationKey, mutationFn: () => scenesApi.analyzeWardrobe(scene._id), onSuccess: onSaved })
  const changedTransitions = JSON.stringify(outfitChanges) !== JSON.stringify(scene.dramaBeat?.outfitChanges ?? [])
  useEffect(() => { onTransitionDirty(changedTransitions); return () => onTransitionDirty(false) }, [changedTransitions, onTransitionDirty])
  const validTransitions = outfitChanges.every(change => !!change.fromKey && !!change.toKey && change.fromKey !== change.toKey)
  const saveTransitions = useMutation({ mutationKey, mutationFn: () => scenesApi.saveOutfitChanges(scene._id, outfitChanges), onSuccess: onSaved })
  const missing = cast.some(character => !wardrobe.get(character._id)?.outfitKey)
  useEffect(() => {
    if (missing && !attempted.current && !resources.isLoading && !loadingShots && !disabled) {
      attempted.current = true
      analyze.mutate()
    }
  }, [missing, resources.isLoading, loadingShots, disabled])
  const { automatic, images } = sceneAttachedReferences(scene, shots, {
    ...resources, chars: resources.catalogChars, locs: resources.catalogLocs,
  })
  const loading = resources.isLoading || (automatic && loadingShots)
  const attachedByKey = new Map(images.map(image => [image.id, image]))
  const rows = cast.map(character => {
    const choice = wardrobe.get(character._id)
    const automaticOutfit = sceneOutfit(character, choice?.source === 'auto' ? choice : undefined)
    const preview = previewWardrobe?.get(character._id)
    const outfitKey = preview?.outfit === '' ? '' : preview?.outfitKey ?? draft[character._id] ?? selectedKey(character._id)
    const { outfit, pictureKey } = outfitKey ? sceneOutfit(character, { characterId: character._id, outfit: '', outfitKey }) : automaticOutfit
    const reference = pictureKey ? resources.references[pictureKey] : undefined
    const name = outfit?.name && !character.singleImageReference && !outfit.usesBaseReference
      ? `${character.name} · ${outfit.name}` : character.name
    return { character, automaticOutfit, outfitKey, pictureKey, reference, name, reason: choice?.source === 'auto' ? choice.reason : undefined }
  })
  const shownKeys = new Set(rows.map(row => row.pictureKey))
  const otherImages = images.filter(image => !shownKeys.has(image.id))

  return (
    <section aria-label="ชุดและรูปอ้างอิงของคลิป" className="space-y-2.5 rounded-2xl bg-white p-3 text-sm sm:px-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-ink">{rows.length ? 'ชุดและรูปอ้างอิงของคลิป' : 'รูปอ้างอิงของคลิป'}</h3>
        <div className="flex flex-wrap items-center gap-2">
          {!loading && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-gray-600">{resources.loadFailed && !images.length ? 'โหลดรูปอ้างอิงไม่สำเร็จ'
            : `${images.length} รูป${automatic && images.length ? ' · เลือกอัตโนมัติ' : ''}`}</span>}
          {rows.length > 0 && <button type="button" data-action="secondary" disabled={disabled || analyze.isPending || save.isPending || !!changes.length}
            onClick={() => analyze.mutate()} className="action-button action-button-small">{analyze.isPending ? 'กำลังวิเคราะห์ชุด…' : 'วิเคราะห์ชุดอัตโนมัติ'}</button>}
          {rows.length > 0 && (
            <button type="submit" form={formId} disabled={!changes.length || disabled || save.isPending}
              className="action-button action-button-small" data-action="confirm">
              {save.isPending ? 'กำลังบันทึก…' : 'บันทึกชุดของซีน'}
            </button>
          )}
        </div>
      </div>
      {rows.length > 0 && <form id={formId} className="space-y-2" onSubmit={event => {
        event.preventDefault()
        if (changes.length && !disabled && !save.isPending) save.mutate()
      }}>
        <div className="flex flex-wrap gap-1.5">
          {rows.map(({ character, automaticOutfit, outfitKey, pictureKey, reference, name, reason }) => {
            const keys = outfitImageKeys(character)
            const attached = pictureKey ? attachedByKey.get(pictureKey) : undefined
            return (
              <div key={character._id} className="flex w-64 max-w-full min-w-0 items-center gap-2 rounded-lg bg-gray-50 p-1.5">
                <SceneReferenceThumbnail key={pictureKey} name={name} reference={reference?.status === 'ready' ? reference : undefined} compact />
                <div className="order-2 min-w-0 flex-1">
                  <label className="grid min-w-0 gap-0.5">
                    <span className="flex flex-wrap items-baseline gap-x-1.5 leading-tight">
                      <span className="text-xs font-medium text-ink">{character.name}</span>
                      {attached ? <AttachedReferenceStatus reference={attached.reference} />
                        : reference?.status === 'ready' && <span className="text-xs text-gray-500">ตัวอย่างชุด</span>}
                    </span>
                    <select value={outfitKey} disabled={disabled || save.isPending || outfitChanges.some(change => change.characterId === character._id)}
                      aria-label={`ชุดของ ${character.name}`}
                      className="block w-full min-w-0 truncate rounded-lg border bg-white py-1 pl-2 text-xs"
                      onChange={event => {
                        const value = event.target.value
                        save.reset()
                        setDraft(current => ({ ...current, [character._id]: value }))
                      }}>
                      <option value="">อัตโนมัติ{automaticOutfit.outfit?.name ? ` · ${automaticOutfit.outfit.name}` : ''}</option>
                      {character.outfits?.map((outfit, index) => <option key={keys[index]} value={keys[index]}>
                        {outfit.name}{character.outfits?.some((other, i) => i < index && other.name === outfit.name) ? ` (#${index + 1})` : ''}
                      </option>)}
                    </select>
                  </label>
                  {!outfitKey && reason && <p className="mt-1 text-xs text-gray-500">{reason}</p>}
                </div>
              </div>
            )
          })}
        </div>
        {!!changes.length && !save.isPending && <p className="text-xs text-amber-700" role="status">ยังไม่ได้บันทึกชุด</p>}
        {save.isSuccess && !changes.length && <p className="text-xs text-green-700" role="status">บันทึกแล้ว · ใช้ชุดนี้เมื่ออัปเดตพรอมป์</p>}
        {save.error && <p className="text-xs text-red-700" role="alert">{save.error.message}</p>}
      </form>}
      {rows.some(row => (row.character.outfits?.length ?? 0) > 1) && <div className="space-y-2 border-t border-divider/60 pt-3">
        <h4 className="text-sm font-semibold">เปลี่ยนชุดในคลิป</h4>
        {rows.filter(row => (row.character.outfits?.length ?? 0) > 1).map(({ character }) => {
          const keys = outfitImageKeys(character)
          const change = outfitChanges.find(item => item.characterId === character._id)
          const names = character.outfits ?? []
          const setChange = (value: { fromKey: string; toKey: string } | null) => setOutfitChanges(current => [
            ...current.filter(item => item.characterId !== character._id), ...(value ? [{ characterId: character._id, ...value }] : []),
          ])
          const initial = sceneOutfit(character, wardrobe.get(character._id)).key ?? keys[0]
          return <div key={character._id} className="space-y-2 rounded-xl bg-gray-50 p-3">
            <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={!!change} disabled={disabled || saveTransitions.isPending}
              onChange={event => setChange(event.target.checked ? { fromKey: initial, toKey: '' } : null)} />
              Change Outfit · {character.name}</label>
            {change && <div className="flex flex-wrap items-center gap-2">
              <label className="grid min-w-32 flex-1 gap-1 text-xs">ชุดเริ่มต้น
                <select aria-label={`ชุดเริ่มต้นของ ${character.name}`} value={change.fromKey} disabled={disabled || saveTransitions.isPending}
                  onChange={event => setChange({ ...change, fromKey: event.target.value })} className="rounded-lg border bg-white px-2 py-1.5">
                  {names.map((outfit, i) => <option key={keys[i]} value={keys[i]}>{outfit.name}</option>)}
                </select></label>
              <span aria-hidden="true" className="pt-4 text-lg font-semibold text-blue-700">→</span>
              <label className="grid min-w-32 flex-1 gap-1 text-xs">ชุดหลังเปลี่ยน
                <select aria-label={`ชุดหลังเปลี่ยนของ ${character.name}`} value={change.toKey} disabled={disabled || saveTransitions.isPending}
                  onChange={event => setChange({ ...change, toKey: event.target.value })} className="rounded-lg border bg-white px-2 py-1.5">
                  <option value="">เลือกชุด</option>{names.map((outfit, i) => <option key={keys[i]} value={keys[i]} disabled={keys[i] === change.fromKey}>{outfit.name}</option>)}
                </select></label>
            </div>}
          </div>
        })}
        <p className="text-xs text-gray-500">เลือกได้หลายตัวละคร · บันทึกแล้วต้องสร้างช็อตและ Prompt ใหม่เพื่อให้ตรงกับการเปลี่ยนชุด</p>
        <button type="button" data-action="confirm" className="action-button action-button-small" disabled={disabled || !changedTransitions || !validTransitions || saveTransitions.isPending}
          onClick={() => saveTransitions.mutate()}>{saveTransitions.isPending ? 'กำลังบันทึก…' : 'บันทึกการเปลี่ยนชุด'}</button>
        {saveTransitions.isError && <p role="alert" className="text-xs text-red-700">บันทึกไม่สำเร็จ กรุณาตรวจชุดและจำนวน Ref อีกครั้ง</p>}
      </div>}
      {loading && <p className="text-xs text-gray-500">กำลังโหลดรูปอ้างอิง…</p>}
      {analyze.isError && <p role="alert" className="text-xs text-red-700">วิเคราะห์ชุดไม่สำเร็จ กรุณากดวิเคราะห์อีกครั้ง</p>}
      {!loading && otherImages.length > 0 && <>
        {rows.length > 0 && <h4 className="border-t border-divider/60 pt-2 text-xs font-medium text-gray-600">รูปอ้างอิงอื่นของคลิป</h4>}
        <SceneAttachedReferences images={otherImages} />
      </>}
    </section>
  )
}
