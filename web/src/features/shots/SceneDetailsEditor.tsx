import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { Icon } from '../../components/Icon'
import { MAX_REFERENCE_IMAGES } from '../../../../src/utils/videoClipInputs'
import { DRAMA_MAX_CLIP_SECONDS, DRAMA_MIN_CLIP_SECONDS, isDramaClipDuration, shotTimeline } from '../../../../src/utils/shortDrama'
import { wardrobeReferenceCharacterId } from '../../../../src/utils/sceneWardrobe'
import { outfitImageKeys } from '../../../../src/utils/imageReferenceKeys'
import { scenesApi, shotsApi, type Scene, type Shot } from '../../lib/api'
import { isAxiosError } from 'axios'
import { inspectImageWorkspace } from '../images/imageResourceStore'
import type { EpisodeImageResources } from '../images/useImageResources'
import { readySceneReference, sceneReferenceCatalog, toggleSceneReference } from './sceneReferenceSelection'
import { ShotDirectionSheet } from './ShotDirectionSheet'
import { SceneReferenceThumbnail } from './SceneReferenceThumbnail'

export async function referenceSheet(projectId: string, choices: { resourceKey: string; name: string }[]) {
  if (!choices.length) return
  const { references } = await inspectImageWorkspace(projectId, choices.map(choice => choice.resourceKey))
  const canvas = document.createElement('canvas')
  const columns = Math.min(3, Math.ceil(Math.sqrt(choices.length)))
  const tile = 500
  canvas.width = columns * tile
  canvas.height = Math.ceil(choices.length / columns) * tile
  const context = canvas.getContext('2d')
  if (!context) throw new Error('เตรียมภาพอ้างอิงไม่สำเร็จ')
  context.fillStyle = '#ededed'
  context.fillRect(0, 0, canvas.width, canvas.height)
  for (const [index, choice] of choices.entries()) {
    const ref = references[choice.resourceKey]
    if (!readySceneReference(ref)) {
      throw new Error('ตรวจไฟล์และกดอัปเดต Ref ของ ' + choice.name + ' ใน Bible & Ref ก่อนส่ง')
    }
    const image = await createImageBitmap(ref.file).catch(() => { throw new Error('เปิดภาพ ' + choice.name + ' ไม่สำเร็จ') })
    try {
      const x = (index % columns) * tile
      const y = Math.floor(index / columns) * tile
      const scale = Math.min((tile - 12) / image.width, (tile - 50) / image.height)
      const width = image.width * scale
      const height = image.height * scale
      context.drawImage(image, x + (tile - width) / 2, y + 44 + (tile - 50 - height) / 2, width, height)
      context.fillStyle = '#101010'
      context.font = 'bold 30px sans-serif'
      context.fillText(String(index + 1), x + 12, y + 34)
    } finally {
      image.close()
    }
  }
  const jpeg = canvas.toDataURL('image/jpeg', 0.82).split(',')[1]
  if (!jpeg || jpeg.length > 2_000_000) throw new Error('ชุดภาพมีขนาดใหญ่เกินไป กรุณาเลือกภาพให้น้อยลง')
  return { labels: choices.map(choice => choice.name), jpeg }
}

const referenceGroups = [
  { role: 'character', title: 'ตัวละคร', color: 'border-blue-500 text-blue-800' },
  { role: 'location', title: 'สถานที่', color: 'border-green-500 text-green-800' },
  { role: 'prop', title: 'พร็อพ', color: 'border-amber-500 text-amber-800' },
  { role: 'extra', title: 'ภาพอ้างอิงอื่น ๆ', color: 'border-violet-500 text-violet-800' },
] as const

const episodeLabel = (number: number) => `EP${String(number).padStart(2, '0')}`

function ScriptRevisionEditor({ scene, mutationKey, disabled, onUpdated }: {
  scene: Scene; mutationKey: string[]; disabled: boolean; onUpdated: () => Promise<unknown>
}) {
  const [comment, setComment] = useState('')
  const suggest = useMutation({ mutationKey, mutationFn: () => scenesApi.suggestScript(scene._id, comment.trim()) })
  const apply = useMutation({ mutationKey, mutationFn: (proposalId: string) => scenesApi.applyScript(scene._id, proposalId),
    onSuccess: async () => { await onUpdated(); suggest.reset(); setComment('') } })
  const busy = disabled || suggest.isPending || apply.isPending
  const proposal = suggest.data
  const errorMessage = (error: unknown) => isAxiosError<{ error?: string }>(error) ? error.response?.data?.error || error.message : 'เกิดข้อผิดพลาด กรุณาลองอีกครั้ง'
  return <details className="rounded-xl bg-gray-50 p-4">
    <summary className="cursor-pointer text-sm font-semibold text-ink">แก้บททั้งซีนด้วยคอมเมนต์</summary>
    <div className="mt-3 space-y-3">
      <p className="text-xs text-gray-500">บอกแนวทางที่ต้องการ AI จะเสนอเหตุการณ์และบทพูด พร้อมตรวจรอยต่อและเวลาให้ก่อนบันทึก</p>
      <label className="grid gap-2 text-sm">คอมเมนต์แก้บท
        <textarea rows={3} maxLength={2400} value={comment} disabled={busy} onChange={event => { setComment(event.target.value); suggest.reset() }}
          placeholder="เช่น ให้ต้นอาสานอนพื้น แล้วดาวเสนอให้นอนคนละฝั่ง" className="w-full rounded-xl border bg-white px-3 py-2" />
      </label>
      <button type="button" data-action="primary" disabled={busy || !comment.trim()} onClick={() => { apply.reset(); suggest.mutate() }} className="action-button">
        {suggest.isPending ? 'กำลังวิเคราะห์บท…' : 'ให้ AI เสนอแก้บท'}
      </button>
      {suggest.isError && <p role="alert" className="text-sm text-red-700">{errorMessage(suggest.error)}</p>}
      {proposal && <section aria-label="เปรียบเทียบบทเดิมและบทใหม่" className="space-y-3 border-t border-divider pt-3">
        <div className="grid gap-3 lg:grid-cols-2">
          {([['บทเดิม', proposal.original], ['บทที่ AI เสนอ', proposal.proposal]] as const).map(([title, script]) =>
            <div key={title} className="rounded-xl bg-white p-3 text-sm">
              <h4 className="mb-2 font-semibold">{title}</h4>
              <p className="whitespace-pre-wrap">{script.action || 'ไม่มีคำอธิบายเหตุการณ์'}</p>
              <div className="mt-2 space-y-1">{script.dialogue.map((line, index) => <p key={index}><strong>{line.speakerName}</strong> {line.lineTh}</p>)}</div>
            </div>)}
        </div>
        <p className="text-sm"><strong>ความต่อเนื่อง:</strong> {proposal.proposal.continuity}</p>
        <p role="status" className={`text-sm ${proposal.fits ? 'text-green-700' : 'text-amber-700'}`}>
          เวลาประมาณอย่างน้อย {proposal.proposal.minimumSeconds} วินาที (พูด {proposal.proposal.speechSeconds} + การกระทำ {proposal.proposal.actionSeconds}) · คลิปมี {proposal.durationSec ?? '—'} วินาที
          {!proposal.fits && ' · เกินเวลาคลิป กรุณาให้ AI ย่อบทหรือปรับเวลาคลิปก่อน'}
        </p>
        <p className="text-xs text-gray-500">ยืนยันแล้วต้องสร้างช็อตใหม่และตรวจ Prompt อีกครั้ง ต้นฉบับยังเก็บไว้</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" data-action="confirm" className="action-button" disabled={busy || !proposal.fits}
            onClick={() => apply.mutate(proposal.proposalId)}>{apply.isPending ? 'กำลังบันทึก…' : 'ยืนยันใช้บทใหม่นี้'}</button>
          <button type="button" data-action="secondary" className="action-button" disabled={busy} onClick={() => suggest.reset()}>ยกเลิกข้อเสนอ</button>
        </div>
        {apply.isError && <p role="alert" className="text-sm text-red-700">{errorMessage(apply.error)}</p>}
      </section>}
      {apply.isSuccess && <p role="status" className="text-sm text-green-700">บันทึกบทใหม่แล้ว กรุณาสร้างช็อตใหม่</p>}
    </div>
  </details>
}

export function SceneDetailsEditor({ scene, shots, episodeNumber, resources, mutationKey, disabled, open, checked,
  overrides, editedOutfitIds, onReferencesChanged, onClose, onUpdated }: {
  scene: Scene
  shots: Shot[]
  episodeNumber?: number
  resources: EpisodeImageResources
  mutationKey: string[]
  disabled: boolean
  open: boolean
  checked: string[]
  overrides: ReadonlyMap<string, boolean>
  editedOutfitIds: ReadonlySet<string>
  onReferencesChanged: (overrides: ReadonlyMap<string, boolean>) => void
  onClose: () => void
  onUpdated: () => Promise<unknown>
}) {
  const [feedback, setFeedback] = useState('')
  const [durationDraft, setDurationDraft] = useState('')
  const [showAllReferences, setShowAllReferences] = useState(false)
  const references = sceneReferenceCatalog(episodeNumber, scene, shots, resources)
  const lockedWardrobe = new Set((scene.dramaBeat?.wardrobe ?? []).filter(choice => choice.outfitKey).map(choice => choice.characterId))
  const shownReferences = showAllReferences ? references : references.filter(ref => ref.current)
  const hiddenSelected = showAllReferences ? 0 : references.filter(ref => !ref.current && checked.includes(ref.resourceKey)).length
  const suggest = useMutation({
    mutationKey,
    mutationFn: async ({ keys, text, durationSec }: { keys: string[]; text: string; durationSec?: number }) => {
      const selected = keys.map(key => references.find(choice => choice.resourceKey === key))
      if (selected.some(choice => !choice)) throw new Error('รายการภาพอ้างอิงเปลี่ยนไป กรุณาเลือกภาพอีกครั้ง')
      const sheet = await referenceSheet(resources.projectId, selected.filter(choice => choice !== undefined))
      return shotsApi.suggestSceneDetails(scene._id, text, keys, sheet, durationSec, [...editedOutfitIds])
    },
    onSuccess: onClose,
  })
  const save = useMutation({
    mutationKey,
    mutationFn: (revisionId: string) => shotsApi.applySceneDetails(scene._id, revisionId),
    onSuccess: async () => { setDurationDraft(''); await onUpdated() },
  })
  const saveReferences = useMutation({
    mutationKey,
    mutationFn: () => shotsApi.saveReferences(scene._id, checked, [...editedOutfitIds]),
    onSuccess: onUpdated,
  })
  const proposal = suggest.data
  const durationSec = durationDraft === '' ? undefined : Number(durationDraft)
  const validDuration = durationSec === undefined || isDramaClipDuration(durationSec)
  const busy = disabled || suggest.isPending || save.isPending || saveReferences.isPending
  if (!open && !proposal) return null

  return (
    <>
      {open && (
        <section aria-label="แก้ไขทั้งซีน" className="space-y-5 rounded-2xl bg-white p-4 sm:p-5">
          <ScriptRevisionEditor scene={scene} mutationKey={mutationKey} disabled={disabled} onUpdated={onUpdated} />
          {shots.length > 0 && <label className="grid gap-2.5">
            <span className="text-sm font-medium">อยากให้ทั้งซีนออกมาอย่างไร</span>
            <textarea className="block w-full rounded-xl border border-divider bg-gray-50 px-3 py-2 text-sm text-ink" rows={3} maxLength={2400}
              value={feedback} disabled={busy} onChange={event => setFeedback(event.target.value)}
              placeholder={'เช่น Shot1 เปิดที่หน้าประตู\nShot2 ตัดใกล้ที่มือ\nShot3 ให้ตัวละครพูดว่า “ไปกันเถอะ”'} autoFocus />
          </label>}
          {shots.length > 0 && !!scene.dramaBeat && (
            <label className="flex flex-wrap items-center gap-2 text-sm">
              <span>เวลารวมที่ต้องการ (วินาที)</span>
              <input type="number" value={durationDraft} onChange={event => setDurationDraft(event.target.value)}
                disabled={busy} min={DRAMA_MIN_CLIP_SECONDS} max={DRAMA_MAX_CLIP_SECONDS} step={1}
                placeholder="อัตโนมัติ" className="w-24 rounded border px-2 py-1" />
              <span className="text-gray-500">เว้นว่างให้ AI จัดเวลาตามคำขอ · เดิม {scene.estDurationSec} วิ</span>
            </label>
          )}
          <fieldset disabled={busy} className="min-w-0 space-y-3">
            <legend className="mb-3 text-sm font-semibold text-ink">ภาพอ้างอิงสำหรับ AI ({checked.length}/{MAX_REFERENCE_IMAGES})</legend>
            <button data-action="secondary" type="button" role="switch" aria-checked={showAllReferences} aria-label="แสดงภาพอ้างอิงทุก EP"
              onClick={() => setShowAllReferences(current => !current)}
              className="inline-flex items-center gap-1 rounded-lg p-1 text-xs font-medium">
              <span className={`rounded-md px-3 py-1.5 ${showAllReferences ? 'text-gray-500' : 'bg-(--palette-blue) text-[#17151f]'}`}>
                เฉพาะ {episodeNumber === undefined ? 'EP นี้' : episodeLabel(episodeNumber)}
              </span>
              <span className={`rounded-md px-3 py-1.5 ${showAllReferences ? 'bg-(--palette-blue) text-[#17151f]' : 'text-gray-500'}`}>ทั้งหมด</span>
            </button>
            {hiddenSelected > 0 && <p className="text-xs text-gray-600" role="status">ยังเลือกภาพจาก EP อื่นอยู่ {hiddenSelected} รูป กด “ทั้งหมด” เพื่อดูหรือยกเลิก</p>}
            {resources.isLoading && <p className="text-sm text-gray-500">กำลังโหลดภาพอ้างอิง…</p>}
            {resources.loadFailed && <p role="alert" className="text-sm text-red-700">โหลดรายชื่อหรือไฟล์ภาพอ้างอิงไม่ครบ</p>}
            {!resources.isLoading && !shownReferences.length && <p className="text-sm text-gray-500">
              {showAllReferences ? 'เพิ่มภาพอ้างอิงได้ใน Bible & Ref' : 'ยังไม่มีรายการใน EP นี้ กด “ทั้งหมด” เพื่อดูภาพจาก EP อื่น'}
            </p>}
            <div className="max-h-80 space-y-3 overflow-y-auto pr-1">
              {referenceGroups.map(group => {
                const entries = shownReferences.filter(choice => choice.role === group.role)
                if (!entries.length) return null
                return <section key={group.role} aria-label={group.title} className="overflow-hidden rounded-xl bg-gray-50">
                  <h4 className={`border-l-2 px-3 py-2.5 text-sm font-semibold ${group.color}`}>{group.title} ({entries.length})</h4>
                  <div className="grid gap-1.5 p-2 @md:grid-cols-2 @2xl:grid-cols-3 @4xl:grid-cols-4">
                    {entries.map(choice => {
                      const ref = resources.references[choice.resourceKey]
                      const ready = readySceneReference(ref)
                      const selected = checked.includes(choice.resourceKey)
                      const characterId = wardrobeReferenceCharacterId(choice.resourceKey)
                      const transition = scene.dramaBeat?.outfitChanges?.find(item => item.characterId === characterId)
                      const character = resources.catalogChars.find(item => item._id === characterId)
                      const outfitKeys = scene.dramaBeat && character && !character.singleImageReference ? outfitImageKeys(character) : []
                      const sharedWardrobe = character?.singleImageReference && lockedWardrobe.has(character._id)
                      const replacingOutfit = outfitKeys.some(key => checked.includes(key))
                      return (
                        <div key={choice.resourceKey} className={`flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${selected ? 'bg-blue-50' : ''}`}>
                          <label className="contents">
                            <input type="checkbox" className="size-3.5 shrink-0" checked={selected}
                              disabled={!!transition || (!selected && (!ready || (checked.length >= MAX_REFERENCE_IMAGES && !replacingOutfit)))}
                              onChange={event => {
                                const next = event.target.checked
                                onReferencesChanged(toggleSceneReference(overrides, outfitKeys, choice.resourceKey, next))
                              }} />
                            <span className="order-2 min-w-0 leading-tight">
                              <span className="block break-words font-medium">{choice.name}</span>
                              <span className="mt-0.5 flex flex-wrap gap-x-1.5 gap-y-0.5 text-xs text-gray-500">
                                <span>{choice.episodes.length ? choice.episodes.map(episodeLabel).join(' · ') : 'ทุก EP'}</span>
                                {sharedWardrobe && <span title="ใช้ภาพหลักร่วมกับชุดที่บันทึกในซีน">ใช้ภาพหลักร่วมกัน</span>}
                                {!ready && <span title="ตรวจหรืออัปเดต Ref ใน Bible &amp; Ref" className="text-amber-800">Ref ยังไม่พร้อม</span>}
                              </span>
                            </span>
                          </label>
                          <SceneReferenceThumbnail name={choice.name} reference={ref?.status === 'ready' ? ref : undefined} compact />
                        </div>
                      )
                    })}
                  </div>
                </section>
              })}
            </div>
          </fieldset>
          {overrides.size > 0 && <p className="text-xs text-gray-600" role="status">ชุดของซีนจะอัปเดตตาม Ref ที่เลือกเมื่อบันทึก</p>}
          <div className="flex flex-wrap items-center gap-3">
            <button data-action="confirm" type="button" onClick={() => saveReferences.mutate()}
              disabled={busy || resources.isLoading || (scene.shotReferenceKeys !== undefined && overrides.size === 0)}
              className="px-3 py-1.5 text-sm font-medium disabled:opacity-40">
              {saveReferences.isPending ? 'กำลังบันทึก Ref…' : 'บันทึก Ref ของคลิป'}
            </button>
            {shots.length > 0 && <button type="button" disabled={busy || resources.isLoading || !feedback.trim() || !validDuration} onClick={() => {
              save.reset()
              suggest.mutate({ keys: checked, text: feedback.trim(), durationSec })
            }}
              className="action-button" data-action="primary">
              {suggest.isPending ? 'AI กำลังพิจารณาทั้งซีน…' : 'ให้ AI เสนอรายละเอียดทั้งซีน'}
            </button>}
          </div>
          {saveReferences.isError && <p role="alert" className="text-sm text-red-700">{saveReferences.error.message}</p>}
          {saveReferences.isSuccess && overrides.size === 0 && <p role="status" className="text-sm text-green-700">
            บันทึก Ref ของคลิปแล้ว สร้างหรืออัปเดตพรอมป์ในขั้น Data Prompt เพื่อใช้ Ref ที่เลือก
          </p>}
          {suggest.isError && <p role="alert" className="text-sm text-red-700">{suggest.error.message}</p>}
        </section>
      )}
      {proposal && !save.isSuccess && (
        <section aria-label="ข้อเสนอแผนช็อตจาก AI" className="space-y-3 rounded-2xl bg-white p-4 sm:px-5">
          <h3 className="text-sm font-semibold">ข้อเสนอแผนช็อตจาก AI</h3>
          {proposal.note && <p role="status" className="whitespace-pre-wrap text-sm">{proposal.note}</p>}
          <p className="text-sm font-medium">แผนปัจจุบัน {shots.length} ช็อต · ข้อเสนอ {proposal.shots.length} ช็อต
            {' · '}{shotTimeline(proposal.shots).at(-1)?.end} วินาที</p>
          {proposal.shots.map(shot => (
            <details key={shot.order} className="rounded-xl bg-gray-50 p-3">
              <summary className="cursor-pointer text-sm font-medium">ช็อต {shot.order} · {shot.durationSec} วินาที · {shot.action}</summary>
              <div className="mt-2 space-y-2">
                {shot.phoneCallerLocation && <p className="text-xs">สถานที่ฝั่งคนโทร · {shot.phoneCallerLocation}</p>}
                <ShotDirectionSheet shot={shot} section="picture" />
                {!!shot.dialogue.length && <div className="space-y-1.5 text-sm">
                  <h4 className="text-xs font-medium">บทสนทนา</h4>
                  {shot.dialogue.map((line, index) => <div key={index} className="rounded bg-gray-50 p-2">
                    <p>{line.speakerName} · {line.lineTh}{line.source === 'generated' && <span className="ml-2 text-xs text-gray-600">บทเสริม</span>}</p>
                    {line.tone && <p className="text-xs text-gray-600">น้ำเสียง · {line.tone}</p>}
                    {line.actionDuringSpeech && <p className="text-xs text-gray-600">ระหว่างพูด · {line.actionDuringSpeech}</p>}
                  </div>)}
                </div>}
                <ShotDirectionSheet shot={shot} section="soundAndEdit" />
              </div>
            </details>
          ))}
          <button type="button" disabled={busy} onClick={() => save.mutate(proposal.revisionId)}
            className="action-button" data-action="confirm">
            <Icon name="check" className="size-4" />
            {save.isPending ? 'กำลังบันทึก…' : 'บันทึกแผนช็อตทั้งซีน'}
          </button>
          {save.isError && <p role="alert" className="text-sm text-red-700">{save.error.message}</p>}
        </section>
      )}
      {save.isSuccess && <p role="status" className="text-sm text-green-700">บันทึกแล้ว อนุมัติซีนเพื่อส่งรายละเอียดไปขั้นถัดไป</p>}
    </>
  )
}
