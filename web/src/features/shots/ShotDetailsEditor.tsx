import { useMutation } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { useState } from 'react'
import {
  CAMERA_FRAMINGS, CAMERA_HEIGHTS, CAMERA_HEIGHT_LABELS, CAMERA_TILTS, CAMERA_TILT_LABELS,
  DRAMA_CAMERA_ANGLES, DRAMA_CAMERA_GUIDANCE, DRAMA_CAMERA_LABELS, PORTRAIT_LAYOUTS, PORTRAIT_LAYOUT_LABELS,
} from '../../../../src/utils/dramaCamera'
import { shotsApi, type Shot, type ShotDetailsDraft } from '../../lib/api'
import { cameraMovementGroups, cameraMovementLabels } from './cameraMovementOptions'

const descriptionFields = [
  ['narrativePurpose', 'จุดประสงค์ของช็อต'],
  ['action', 'การกระทำ'],
  ['camera', 'ฝั่งและระดับกล้อง'],
  ['cameraMovement', 'รายละเอียดการเคลื่อนกล้อง'],
  ['emotion', 'อารมณ์ช็อต'],
  ['sfx', 'การออกแบบเสียง'],
] as const

const directionFields = [
  ['blocking', 'ตำแหน่งและทิศมอง'],
  ['carryIn', 'การเคลื่อนไหวที่รับต่อ'],
  ['performance', 'การแสดงทั้งช็อต'],
  ['cut', 'จังหวะตัด'],
  ['backgroundActivity', 'การเคลื่อนไหวฉากหลัง'],
  ['endBlocking', 'ตำแหน่งตัวละครและพร็อพในเฟรมสุดท้าย'],
] as const

const inputClass = 'block min-w-0 w-full rounded-xl border border-divider bg-gray-50 px-3 py-2 text-sm text-ink'

const focalLengthPresets: ReadonlyArray<readonly [number, string]> = [
  [18, 'กว้างมาก เหมาะกับพื้นที่แคบหรือภาพเปิดที่เน้นสถานที่'],
  [24, 'ภาพเปิดซีน เห็นสถานที่และตำแหน่งตัวละคร'],
  [28, 'ตามตัวละครเคลื่อนที่ โดยยังเห็นพื้นที่รอบข้าง'],
  [35, 'ภาพคู่หรือช็อตที่ต้องเห็นทั้งท่าทางและฉาก'],
  [40, 'ภาพกลางที่ยังเก็บมือ ท่าทาง และบริบทได้'],
  [50, 'ภาพกลางหรือภาพใกล้ปานกลางสำหรับบทสนทนา'],
  [65, 'ภาพอกขึ้นไป ให้ผู้พูดเด่นและยังเห็นภาษากาย'],
  [75, 'ภาพใกล้เน้นสีหน้าหรือจังหวะรับอารมณ์'],
  [85, 'ภาพใกล้ใบหน้า แยกตัวละครออกจากฉากหลัง'],
  [100, 'ภาพแทรกเน้นมือ สิ่งของ หรือรายละเอียดเฉพาะจุด'],
  [135, 'ภาพแคบจากระยะไกล เช่น มองตัวละครจากอีกฝั่งถนน'],
]

function shotDetailsDraft(shot: Shot) {
  return {
    action: shot.action ?? '',
    camera: shot.camera ?? '',
    cameraMovement: shot.cameraMovement ?? '',
    cameraMovementType: shot.cameraMovementType ?? 'custom',
    narrativePurpose: shot.narrativePurpose ?? '',
    sfx: shot.sfx ?? '',
    emotion: shot.emotion ?? '',
    cameraAngle: shot.cameraAngle,
    focalLength: String(shot.cameraSetup?.focalLengthMm ?? ''),
    framing: shot.cameraSetup?.framing,
    depthOfField: shot.cameraSetup?.depthOfField ?? '',
    height: shot.cameraSetup?.height,
    tilt: shot.cameraSetup?.tilt,
    layout: shot.portraitFraming?.layout,
    placement: shot.portraitFraming?.placement ?? '',
    focus: shot.portraitFraming?.focusCharacterNames.join(', ') ?? '',
    blocking: shot.direction?.blocking ?? '',
    carryIn: shot.direction?.carryIn ?? '',
    performance: shot.direction?.performance ?? '',
    cut: shot.direction?.cut ?? '',
    backgroundActivity: shot.direction?.backgroundActivity ?? '',
    endBlocking: shot.direction?.endBlocking ?? '',
  }
}

export function ShotDetailsEditor({ shot, mutationKey, disabled, refreshShot, onSaved, onCancel }: {
  shot: Shot
  mutationKey: string[]
  disabled: boolean
  refreshShot: () => Promise<unknown>
  onSaved: () => Promise<unknown>
  onCancel: () => void
}) {
  const [original] = useState(() => shot)
  const [draft, setDraft] = useState(() => shotDetailsDraft(shot))
  const [feedback, setFeedback] = useState('')
  const [suggestionNote, setSuggestionNote] = useState('')
  const focalLengthOptions = new Map(focalLengthPresets)
  const savedFocalLength = original.cameraSetup?.focalLengthMm
  const currentFocalLength = Number(draft.focalLength)
  if (savedFocalLength && !focalLengthOptions.has(savedFocalLength)) {
    focalLengthOptions.set(savedFocalLength, 'ค่าเดิมของช็อต')
  }
  if (currentFocalLength > 0 && !focalLengthOptions.has(currentFocalLength)) {
    focalLengthOptions.set(currentFocalLength, 'ค่าที่ AI เสนอ')
  }
  const suggest = useMutation({
    mutationKey,
    mutationFn: (changes: ShotDetailsDraft) => shotsApi.suggestDetails(original._id, {
      feedback: feedback.trim(), draft: changes, updatedAt: original.updatedAt,
    }),
    onSuccess: ({ details, note }) => {
      setDraft(current => ({
        ...shotDetailsDraft({ ...original, ...details }),
        cameraMovement: details.cameraMovement ?? current.cameraMovement,
        narrativePurpose: details.narrativePurpose ?? current.narrativePurpose,
        sfx: details.sfx ?? current.sfx,
        carryIn: details.direction?.carryIn ?? current.carryIn,
      }))
      setSuggestionNote(note)
    },
  })
  const save = useMutation({
    mutationKey,
    mutationFn: (changes: Partial<Shot>) => shotsApi.update(original._id, changes, original.updatedAt),
    onSuccess: onSaved,
    onError: error => {
      if (isAxiosError(error) && error.response?.status === 412) return refreshShot()
    },
  })

  const changes: ShotDetailsDraft = {}
  for (const [field] of descriptionFields) {
    if (draft[field].trim() !== (original[field] ?? '').trim()) changes[field] = draft[field].trim()
  }
  if (draft.cameraAngle !== original.cameraAngle) changes.cameraAngle = draft.cameraAngle
  if (draft.cameraMovementType !== (original.cameraMovementType ?? 'custom')) changes.cameraMovementType = draft.cameraMovementType
  if (original.cameraSetup && draft.framing) {
    const focalLengthMm = currentFocalLength
    const depthOfField = draft.depthOfField.trim() || undefined
    if (focalLengthMm !== original.cameraSetup.focalLengthMm || draft.framing !== original.cameraSetup.framing ||
        depthOfField !== original.cameraSetup.depthOfField || draft.height !== original.cameraSetup.height ||
        draft.tilt !== original.cameraSetup.tilt) {
      changes.cameraSetup = { focalLengthMm, framing: draft.framing, depthOfField, height: draft.height, tilt: draft.tilt }
    }
  }
  if (original.portraitFraming && draft.layout) {
    const focusCharacterNames = [...new Set(draft.focus.split(',').map(name => name.trim()).filter(Boolean))]
    if (draft.layout !== original.portraitFraming.layout ||
        draft.placement.trim() !== (original.portraitFraming.placement ?? '').trim() ||
        focusCharacterNames.join(', ') !== original.portraitFraming.focusCharacterNames.join(', ')) {
      changes.portraitFraming = { layout: draft.layout, placement: draft.placement.trim(), focusCharacterNames }
    }
  }
  if (directionFields.some(([field]) => draft[field].trim() !== (original.direction?.[field] ?? '').trim())) {
    changes.direction = {
      carryIn: draft.carryIn.trim(),
      blocking: draft.blocking.trim(), endBlocking: draft.endBlocking.trim(),
      performance: draft.performance.trim(), cut: draft.cut.trim(), backgroundActivity: draft.backgroundActivity.trim(),
    }
  }

  const textField = ([field, label]: readonly [typeof descriptionFields[number][0] | typeof directionFields[number][0] | 'placement', string]) => (
    <label className="block space-y-1" key={field}>
      <span className="text-xs font-medium">{label}</span>
      <textarea className={inputClass} rows={2} value={draft[field]}
        onChange={event => setDraft({ ...draft, [field]: event.target.value })} />
    </label>
  )

  return (
    <form onSubmit={event => {
      event.preventDefault()
      if (!disabled && !save.isPending && !suggest.isPending && Object.keys(changes).length) save.mutate(changes)
    }}>
      <fieldset disabled={disabled || save.isPending || suggest.isPending} className="space-y-3">
        <div className="space-y-2 rounded-xl bg-slate-100 p-3">
          <label className="block space-y-1">
            <span className="text-sm font-medium">อยากให้ช็อตนี้ออกมาอย่างไร</span>
            <textarea className={inputClass} rows={3} autoFocus value={feedback} maxLength={2400}
              placeholder="เช่น ให้เห็นหน้าวินชัดขึ้น ขณะพูดยังประคองไหล่พ่ออยู่"
              onChange={event => setFeedback(event.target.value)} />
          </label>
          <button type="button" disabled={!feedback.trim() || suggest.isPending}
            onClick={() => {
              setSuggestionNote('')
              suggest.mutate(changes)
            }}
            className="app-primary-action px-3 py-1.5 text-sm font-medium disabled:opacity-40">
            {suggest.isPending ? 'AI กำลังพิจารณา…' : 'ให้ AI เสนอรายละเอียด'}
          </button>
          {suggestionNote && (
            <div role="status" className="space-y-1 text-sm">
              <p className="whitespace-pre-wrap">{suggestionNote}</p>
              <p>AI ใส่ข้อเสนอในช่องด้านล่างแล้ว ตรวจหรือแก้เพิ่มก่อนกดบันทึก</p>
            </div>
          )}
          {suggest.isError && <p role="alert" className="text-sm text-red-700">{suggest.error.message}</p>}
        </div>
        {descriptionFields.filter(([field]) => field !== 'cameraMovement').map(textField)}
        <label className="block min-w-0 space-y-1">
          <span className="text-xs font-medium">การเคลื่อนกล้อง</span>
          <select className={inputClass} value={draft.cameraMovementType}
            onChange={event => setDraft({ ...draft, cameraMovementType: event.target.value as typeof draft.cameraMovementType })}>
            <option value="custom">{cameraMovementLabels.custom}</option>
            {cameraMovementGroups.map(group => <optgroup key={group.label} label={group.label}>
              {group.options.map(movement => <option key={movement} value={movement}>{cameraMovementLabels[movement]}</option>)}
            </optgroup>)}
          </select>
        </label>
        {textField(['cameraMovement', 'รายละเอียดการเคลื่อนกล้อง'])}
        <div className="grid gap-3 @md:grid-cols-2">
          {original.cameraAngle && (
            <label className="block min-w-0 space-y-1">
              <span className="text-xs font-medium">มุมกล้องสำหรับรอยตัด</span>
              <select className={inputClass} value={draft.cameraAngle}
                onChange={event => setDraft({ ...draft, cameraAngle: event.target.value as Shot['cameraAngle'] })}>
                {DRAMA_CAMERA_ANGLES.map(angle => <option key={angle} value={angle}>{DRAMA_CAMERA_LABELS[angle]} · {DRAMA_CAMERA_GUIDANCE[angle]}</option>)}
              </select>
            </label>
          )}
          {original.cameraSetup && (
            <>
              <label className="block min-w-0 space-y-1">
                <span className="text-xs font-medium">ระดับกล้องเทียบกับตัวแบบ</span>
                <select className={inputClass} value={draft.height ?? ''}
                  onChange={event => setDraft({ ...draft, height: (event.target.value || undefined) as typeof draft.height })}>
                  <option value="">ตามคำอธิบายของช็อต</option>
                  {CAMERA_HEIGHTS.map(height => <option key={height} value={height}>{CAMERA_HEIGHT_LABELS[height]}</option>)}
                </select>
              </label>
              <label className="block min-w-0 space-y-1">
                <span className="text-xs font-medium">ความเอียงของกล้อง</span>
                <select className={inputClass} value={draft.tilt ?? ''}
                  onChange={event => setDraft({ ...draft, tilt: (event.target.value || undefined) as typeof draft.tilt })}>
                  <option value="">ตามคำอธิบายของช็อต</option>
                  {CAMERA_TILTS.map(tilt => <option key={tilt} value={tilt}>{CAMERA_TILT_LABELS[tilt]}</option>)}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium">ขนาดภาพ</span>
                <select className={inputClass} value={draft.framing}
                  onChange={event => setDraft({ ...draft, framing: event.target.value as typeof draft.framing })}>
                  {CAMERA_FRAMINGS.map(framing => <option key={framing}>{framing}</option>)}
                </select>
              </label>
              <label className="block min-w-0 space-y-1">
                <span className="text-xs font-medium">ระยะเลนส์ (มม. เทียบเท่าฟูลเฟรม)</span>
                <select className={inputClass} required value={draft.focalLength}
                  onChange={event => setDraft({ ...draft, focalLength: event.target.value })}>
                  {[...focalLengthOptions].sort(([a], [b]) => a - b).map(([mm, description]) => (
                    <option key={mm} value={mm}>{mm} mm · {description}</option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium">ระยะชัด (DOF)</span>
                <textarea className={inputClass} rows={2} maxLength={400} value={draft.depthOfField}
                  placeholder="หน้าผู้พูดชัด ฉากหลังนุ่มแต่ยังเห็นแนวรั้ว"
                  onChange={event => setDraft({ ...draft, depthOfField: event.target.value })} />
              </label>
            </>
          )}
        </div>
        {original.portraitFraming && (
          <>
            <label className="block min-w-0 space-y-1">
              <span className="text-xs font-medium">รูปแบบเฟรมแนวตั้ง</span>
              <select className={inputClass} value={draft.layout}
                onChange={event => setDraft({ ...draft, layout: event.target.value as typeof draft.layout })}>
                {PORTRAIT_LAYOUTS.map(layout => <option key={layout} value={layout}>{PORTRAIT_LAYOUT_LABELS[layout]}</option>)}
              </select>
            </label>
            {textField(['placement', 'การจัดองค์ประกอบภาพ'])}
            <label className="block space-y-1">
              <span className="text-xs font-medium">ตัวละครที่เป็นจุดสนใจ (คั่นชื่อด้วยจุลภาค)</span>
              <input className={inputClass} value={draft.focus}
                onChange={event => setDraft({ ...draft, focus: event.target.value })} />
            </label>
          </>
        )}
        {directionFields.map(textField)}
        <div className="flex flex-wrap items-center gap-2 border-t border-divider/60 pt-3">
          <button type="submit" disabled={!Object.keys(changes).length}
            className="rounded app-primary-action px-3 py-1.5 text-sm disabled:opacity-40">
            {save.isPending ? 'กำลังบันทึก…' : 'บันทึกรายละเอียด'}
          </button>
          <button type="button" onClick={onCancel} className="bg-slate-100 px-3 py-1.5 text-sm text-gray-700 hover:bg-slate-200">ยกเลิก</button>
        </div>
      </fieldset>
      {save.isError && <p role="alert" className="mt-2 text-sm text-red-700">{save.error.message}</p>}
    </form>
  )
}
