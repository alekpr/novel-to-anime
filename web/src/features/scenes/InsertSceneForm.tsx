import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { DRAMA_MAX_CLIP_SECONDS, DRAMA_MIN_CLIP_SECONDS, isDramaClipDuration } from '../../../../src/utils/shortDrama'
import { charactersApi, locationsApi, type Scene, type SceneInsertInput } from '../../lib/api'

export type SceneInsertPosition = { after?: Scene; before?: Scene; key: string }

export function InsertSceneForm({ projectId, positions, busy, error, onClose, onSave }: {
  projectId: string
  positions: SceneInsertPosition[]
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
    <form aria-label="แทรกซีน" className="space-y-3 rounded-lg border border-blue-300 p-4 text-sm" onSubmit={event => {
      event.preventDefault()
      if (!gap || !valid || busy) return
      onSave({
        afterSceneId: gap.after?._id, beforeSceneId: gap.before?._id, title: title.trim(), summary: summary.trim(), durationSec,
        timeOfDay: timeOfDay.trim() || undefined, locationId: locationId || undefined, characterIds: cast,
        dialogue: lines.map(({ speakerId, lineTh }) => ({ speakerId, lineTh: lineTh.trim() })),
      })
    }}>
      <fieldset disabled={busy} className="space-y-3 disabled:opacity-70">
        <label className="block space-y-1">
          <span>ตำแหน่งแทรก</span>
          <select value={position} required onChange={event => setPosition(event.target.value)} className="block w-full rounded border px-2 py-1.5">
            <option value="">เลือกตำแหน่งแทรก</option>
            {positions.map(({ after, before, key }) => <option key={key} value={key}>
              {after && before ? `${after.sceneCode} ${after.title} → ${before.sceneCode} ${before.title}`
                : before ? `ก่อนซีนแรก · ${before.sceneCode} ${before.title}`
                  : `หลังซีนสุดท้าย · ${after?.sceneCode} ${after?.title}`}
            </option>)}
          </select>
        </label>
        <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
          <label className="space-y-1">
            <span>ชื่อซีน</span>
            <input autoFocus required maxLength={150} value={title} onChange={event => setTitle(event.target.value)}
              className="block w-full rounded border px-2 py-1.5" />
          </label>
          <label className="space-y-1">
            <span>ความยาว (วินาที)</span>
            <input type="number" required min={DRAMA_MIN_CLIP_SECONDS} max={DRAMA_MAX_CLIP_SECONDS} step={1} value={seconds}
              onChange={event => setSeconds(event.target.value)} className="block w-full rounded border px-2 py-1.5" />
          </label>
        </div>
        <label className="block space-y-1">
          <span>เหตุการณ์ในซีน</span>
          <textarea required rows={3} maxLength={2400} value={summary} onChange={event => setSummary(event.target.value)}
            className="block w-full rounded border px-2 py-1.5" />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span>สถานที่จาก Bible</span>
            <select value={locationId} onChange={event => setLocationId(event.target.value)} className="block w-full rounded border px-2 py-1.5">
              <option value="">ไม่ระบุสถานที่</option>
              {approvedLocations.map(location => <option key={location._id} value={location._id}>{location.name}</option>)}
            </select>
          </label>
          <label className="space-y-1">
            <span>ช่วงเวลา</span>
            <input maxLength={80} value={timeOfDay} placeholder="เช่น กลางวัน" onChange={event => setTimeOfDay(event.target.value)}
              className="block w-full rounded border px-2 py-1.5" />
          </label>
        </div>
        {(characters.isPending || locations.isPending) && <p role="status">กำลังโหลด Bible…</p>}
        {(characters.isError || locations.isError) && <p role="alert" className="text-red-700">โหลดรายการ Bible ไม่สำเร็จ</p>}
        {!!approvedCast.length && (
          <fieldset className="rounded border px-3 py-2">
            <legend>ตัวละครในซีน</legend>
            <div className="flex max-h-32 flex-wrap gap-x-4 gap-y-1 overflow-auto">
              {approvedCast.map(character => (
                <label key={character._id} className="flex items-center gap-1.5">
                  <input type="checkbox" checked={cast.includes(character._id)} disabled={cast.length >= 30 && !cast.includes(character._id)}
                    onChange={event => {
                      const checked = event.target.checked
                      setCast(current => checked ? [...current, character._id] : current.filter(id => id !== character._id))
                      if (!checked) setLines(current => current.map(line => line.speakerId === character._id ? { ...line, speakerId: '' } : line))
                    }} />
                  {character.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <div className="space-y-2">
          {lines.map((line, index) => (
            <div key={line.id} className="flex flex-wrap gap-2 sm:flex-nowrap">
              <select aria-label={`ผู้พูดบรรทัด ${index + 1}`} value={line.speakerId} required
                onChange={event => {
                  const speakerId = event.target.value
                  setLines(current => current.map(item => item.id === line.id ? { ...item, speakerId } : item))
                }} className="rounded border px-2 py-1.5">
                <option value="">เลือกผู้พูด</option>
                {selectedCast.map(character => <option key={character._id} value={character._id}>{character.name}</option>)}
              </select>
              <input aria-label={`บทพูดบรรทัด ${index + 1}`} required maxLength={500} value={line.lineTh} onChange={event => {
                const lineTh = event.target.value
                setLines(current => current.map(item => item.id === line.id ? { ...item, lineTh } : item))
              }} className="min-w-40 flex-1 rounded border px-2 py-1.5" />
              <button type="button" onClick={() => setLines(current => current.filter(item => item.id !== line.id))}
                className="rounded border px-2 py-1">ลบบทพูด</button>
            </div>
          ))}
          <button type="button" disabled={!selectedCast.length || lines.length >= 20} title="เลือกตัวละครก่อนเพิ่มบทพูด"
            onClick={() => setLines(current => [...current, { id: crypto.randomUUID(), speakerId: selectedCast[0]._id, lineTh: '' }])}
            className="rounded border px-2 py-1.5 disabled:opacity-40">+ เพิ่มบทพูด</button>
        </div>
      </fieldset>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={!valid || busy} className="rounded bg-blue-700 px-3 py-2 text-white disabled:opacity-40">
          {busy ? 'กำลังบันทึก…' : 'บันทึกซีนใหม่'}
        </button>
        <button type="button" disabled={busy} onClick={onClose} className="rounded border px-3 py-2">ยกเลิก</button>
      </div>
    </form>
  )
}
