import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { DRAMA_MAX_CLIP_SECONDS, DRAMA_MIN_CLIP_SECONDS, isDramaClipDuration } from '../../../../src/utils/shortDrama'
import { characterReferenceKeys } from '../../../../src/utils/imageReferenceKeys'
import { Icon } from '../../components/Icon'
import { charactersApi, locationsApi, type Scene, type SceneInsertInput } from '../../lib/api'
import type { EpisodeImageResources } from '../images/useImageResources'
import { SceneReferenceThumbnail } from '../shots/SceneReferenceThumbnail'

export type SceneInsertPosition = { after?: Scene; before?: Scene; key: string }

const fieldClass = 'block min-h-9 w-full min-w-0 rounded-xl border border-divider bg-gray-50 px-3 py-1.5 font-normal text-ink'
const labelClass = 'grid min-w-0 gap-1.5 font-medium text-gray-700'

export function InsertSceneForm({ projectId, positions, references, busy, error, onClose, onSave }: {
  projectId: string
  positions: SceneInsertPosition[]
  references: EpisodeImageResources['references']
  busy: boolean
  error?: string
  onClose: () => void
  onSave: (input: SceneInsertInput) => void
}) {
  const [position, setPosition] = useState('')
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [seconds, setSeconds] = useState('6')
  const [timeOfDay, setTimeOfDay] = useState('')
  const [locationId, setLocationId] = useState('')
  const [cast, setCast] = useState<string[]>([])
  const [lines, setLines] = useState<{ id: string; speakerId: string; lineTh: string }[]>([])
  const characters = useQuery({ queryKey: ['characters', projectId], queryFn: () => charactersApi.list(projectId) })
  const locations = useQuery({ queryKey: ['locations', projectId], queryFn: () => locationsApi.list(projectId) })
  const approvedCast = (characters.data ?? []).filter(character => character.status === 'approved')
  const approvedLocations = (locations.data ?? []).filter(location => location.status === 'approved')
  const selectedCast = approvedCast.filter(character => cast.includes(character._id))
  const gap = positions.find(item => item.key === position)
  const durationSec = Number(seconds)
  const valid = !!gap && !!title.trim() && !!summary.trim() && isDramaClipDuration(durationSec) &&
    lines.every(line => line.lineTh.trim() && selectedCast.some(character => character._id === line.speakerId))

  return (
    <form aria-label="แทรกซีน" className="@container grid max-w-5xl gap-3 rounded-2xl bg-white p-4 text-sm" onSubmit={event => {
      event.preventDefault()
      if (!gap || !valid || busy) return
      onSave({
        afterSceneId: gap.after?._id, beforeSceneId: gap.before?._id, title: title.trim(), summary: summary.trim(), durationSec,
        timeOfDay: timeOfDay.trim() || undefined, locationId: locationId || undefined, characterIds: cast,
        dialogue: lines.map(({ speakerId, lineTh }) => ({ speakerId, lineTh: lineTh.trim() })),
      })
    }}>
      <h3 className="text-base font-semibold text-ink">แทรกซีน</h3>
      <fieldset disabled={busy} className="grid min-w-0 gap-3 disabled:opacity-70">
        <div className="grid items-start gap-3 @sm:grid-cols-[minmax(0,1fr)_8rem] @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_8rem]">
          <label className={`${labelClass} @sm:col-span-2 @2xl:col-span-1`}>
            <span>ตำแหน่งแทรก</span>
            <select value={position} required onChange={event => setPosition(event.target.value)} className={`${fieldClass} truncate`}>
              <option value="">เลือกตำแหน่งแทรก</option>
              {positions.map(({ after, before, key }) => <option key={key} value={key}>
                {after && before ? `${after.sceneCode} ${after.title} → ${before.sceneCode} ${before.title}`
                  : before ? `ก่อนซีนแรก · ${before.sceneCode} ${before.title}`
                    : `หลังซีนสุดท้าย · ${after?.sceneCode} ${after?.title}`}
              </option>)}
            </select>
          </label>
          <label className={labelClass}>
            <span>ชื่อซีน</span>
            <input autoFocus required maxLength={150} value={title} onChange={event => setTitle(event.target.value)}
              className={fieldClass} />
          </label>
          <label className={labelClass}>
            <span>ความยาว (วินาที)</span>
            <input type="number" required min={DRAMA_MIN_CLIP_SECONDS} max={DRAMA_MAX_CLIP_SECONDS} step={1} value={seconds}
              onChange={event => setSeconds(event.target.value)} className={`${fieldClass} max-w-32 tabular-nums`} />
          </label>
        </div>
        <div className="grid gap-3 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,17rem)]">
          <label className={`${labelClass} grid-rows-[auto_1fr]`}>
            <span>เหตุการณ์ในซีน</span>
            <textarea required rows={3} maxLength={2400} value={summary} onChange={event => setSummary(event.target.value)}
              className={`${fieldClass} resize-y`} />
          </label>
          <div className="grid content-start gap-3 @sm:grid-cols-2 @2xl:grid-cols-1">
            <label className={labelClass}>
              <span>สถานที่จาก Bible</span>
              <select value={locationId} onChange={event => setLocationId(event.target.value)} className={`${fieldClass} truncate`}>
                <option value="">ไม่ระบุสถานที่</option>
                {approvedLocations.map(location => <option key={location._id} value={location._id}>{location.name}</option>)}
              </select>
            </label>
            <label className={labelClass}>
              <span>ช่วงเวลา</span>
              <input maxLength={80} value={timeOfDay} placeholder="เช่น กลางวัน" onChange={event => setTimeOfDay(event.target.value)}
                className={fieldClass} />
            </label>
          </div>
        </div>
        {(characters.isPending || locations.isPending) && <p role="status">กำลังโหลด Bible…</p>}
        {(characters.isError || locations.isError) && <p role="alert" className="text-red-700">โหลดรายการ Bible ไม่สำเร็จ</p>}
        {!!approvedCast.length && (
          <fieldset className="min-w-0">
            <legend className="mb-2 font-medium text-gray-700">ตัวละครในซีน</legend>
            <div className="flex max-h-36 flex-wrap gap-2 overflow-auto p-0.5">
              {approvedCast.map(character => {
                const reference = characterReferenceKeys(character).map(key => references[key]).find(ref => ref?.status === 'ready')
                return (
                  <div key={character._id} className="flex max-w-full items-center rounded-xl bg-slate-100 py-1 pl-1 text-gray-700 has-checked:bg-blue-100 has-checked:text-blue-700">
                    <SceneReferenceThumbnail name={character.name} reference={reference} compact />
                    <label className="order-2 flex min-w-0 cursor-pointer items-center gap-2 px-2.5 py-1 has-disabled:cursor-not-allowed has-disabled:opacity-50">
                      <input type="checkbox" checked={cast.includes(character._id)} disabled={cast.length >= 30 && !cast.includes(character._id)}
                        className="size-4 shrink-0"
                        onChange={event => {
                          const checked = event.target.checked
                          setCast(current => checked ? [...current, character._id] : current.filter(id => id !== character._id))
                          if (!checked) setLines(current => current.map(line => line.speakerId === character._id ? { ...line, speakerId: '' } : line))
                        }} />
                      <span className="min-w-0 break-words">{character.name}</span>
                    </label>
                  </div>
                )
              })}
            </div>
          </fieldset>
        )}
        <div className="grid gap-2">
          {lines.map((line, index) => (
            <div key={line.id} className="grid items-center gap-2 @xl:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto]">
              <select aria-label={`ผู้พูดบรรทัด ${index + 1}`} value={line.speakerId} required
                onChange={event => {
                  const speakerId = event.target.value
                  setLines(current => current.map(item => item.id === line.id ? { ...item, speakerId } : item))
                }} className={`${fieldClass} truncate`}>
                <option value="">เลือกผู้พูด</option>
                {selectedCast.map(character => <option key={character._id} value={character._id}>{character.name}</option>)}
              </select>
              <input aria-label={`บทพูดบรรทัด ${index + 1}`} required maxLength={500} value={line.lineTh} onChange={event => {
                const lineTh = event.target.value
                setLines(current => current.map(item => item.id === line.id ? { ...item, lineTh } : item))
              }} className={fieldClass} />
              <button type="button" onClick={() => setLines(current => current.filter(item => item.id !== line.id))}
                className="min-h-9 justify-self-end bg-red-50 px-3 py-1.5 text-red-700 hover:bg-red-100">ลบบทพูด</button>
            </div>
          ))}
          <button type="button" disabled={!selectedCast.length || lines.length >= 20} title="เลือกตัวละครก่อนเพิ่มบทพูด"
            onClick={() => setLines(current => [...current, { id: crypto.randomUUID(), speakerId: selectedCast[0]._id, lineTh: '' }])}
            className="min-h-9 justify-self-start bg-slate-100 px-3 py-1.5 font-medium text-gray-700 hover:bg-slate-200 disabled:opacity-40">+ เพิ่มบทพูด</button>
        </div>
      </fieldset>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-divider pt-3">
        <button type="button" disabled={busy} onClick={onClose} className="min-h-10 bg-slate-100 px-4 py-2 font-medium text-gray-700 hover:bg-slate-200">ยกเลิก</button>
        <button type="submit" disabled={!valid || busy} className="app-primary-action inline-flex min-h-10 items-center gap-1.5 px-4 py-2 font-semibold disabled:opacity-40">
          <Icon name="check" className="size-4" /> {busy ? 'กำลังบันทึก…' : 'บันทึกซีนใหม่'}
        </button>
      </div>
    </form>
  )
}
