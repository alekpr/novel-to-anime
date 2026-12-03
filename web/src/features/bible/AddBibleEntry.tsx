import { useMutation } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { useState } from 'react'
import { createBibleEntry, factionsApi, type NewBibleEntry, type PropObject } from '../../lib/api'

const labels = { character: 'ตัวละคร', location: 'สถานที่', prop: 'สิ่งของ', extra: 'ภาพอ้างอิงอื่น ๆ', faction: 'กลุ่ม/ชุด' }
const categories: Record<PropObject['category'], string> = {
  vehicle: 'ยานพาหนะ', clothing: 'เครื่องแต่งกาย', document: 'เอกสาร', container: 'ของบรรจุ', tool: 'เครื่องมือ',
  food: 'อาหาร', artifact: 'วัตถุสำคัญ', weapon: 'อาวุธ', other: 'อื่น ๆ',
}
const inputStyle = 'w-full rounded-lg border px-3 py-2 text-sm'

export function AddBibleEntry({ episodeId, projectId, kind, onSaved, onCancel }: {
  episodeId: string
  projectId: string
  kind: NewBibleEntry['kind'] | 'faction'
  onSaved: () => Promise<unknown>
  onCancel: () => void
}) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [costumeDescription, setCostumeDescription] = useState('')
  const [visualPrompt, setVisualPrompt] = useState('')
  const [latinName, setLatinName] = useState('')
  const [locationType, setLocationType] = useState<'interior' | 'exterior'>('interior')
  const [category, setCategory] = useState<PropObject['category']>('other')
  const save = useMutation({
    mutationFn: async () => {
      const common = { name: name.trim(), description: description.trim(), visualPrompt: visualPrompt.trim() }
      if (kind === 'faction') {
        await factionsApi.create(projectId, { name: common.name, description: common.description, costumeDescription, costumePrompt: common.visualPrompt })
        return
      }
      const input = kind === 'character' ? { ...common, kind, latinName } : kind === 'location' ? { ...common, kind, locationType }
        : kind === 'prop' ? { ...common, kind, category } : { ...common, kind }
      await createBibleEntry(episodeId, input)
    },
    onSuccess: onSaved,
  })
  const error = isAxiosError<{ error?: string }>(save.error) ? save.error.response?.data?.error : undefined
  const dirty = !!(name || description || costumeDescription || visualPrompt || latinName || locationType !== 'interior' || category !== 'other')

  return (
    <form aria-label={`เพิ่ม${labels[kind]}`} className="space-y-3 rounded-xl border bg-white p-4" onSubmit={event => {
      event.preventDefault()
      if (!name.trim() || save.isPending) return
      save.mutate()
    }}>
      <h3 className="text-sm font-semibold">เพิ่ม{labels[kind]}</h3>
      <fieldset disabled={save.isPending} className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span>ชื่อ</span>
          <input autoFocus required maxLength={160} className={inputStyle} value={name} onChange={e => setName(e.target.value)} />
        </label>
        {kind === 'character' && <label className="space-y-1 text-sm">
          <span>ชื่อภาษาอังกฤษ</span>
          <input maxLength={100} className={inputStyle} value={latinName} onChange={e => setLatinName(e.target.value)} />
        </label>}
        {kind === 'location' && <label className="space-y-1 text-sm">
          <span>ประเภทสถานที่</span>
          <select className={inputStyle} value={locationType} onChange={e => setLocationType(e.target.value as typeof locationType)}>
            <option value="interior">ภายใน</option><option value="exterior">ภายนอก</option>
          </select>
        </label>}
        {kind === 'prop' && <label className="space-y-1 text-sm">
          <span>ประเภทสิ่งของ</span>
          <select className={inputStyle} value={category} onChange={e => setCategory(e.target.value as typeof category)}>
            {Object.entries(categories).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>}
        <label className="space-y-1 text-sm sm:col-span-2">
          <span>{kind === 'extra' ? 'จะใช้ภาพนี้อ้างอิงอะไร' : kind === 'character' ? 'บุคลิกและบทบาท' : kind === 'faction' ? 'บทบาทของกลุ่ม' : 'คำอธิบาย'}</span>
          <textarea rows={2} maxLength={2500} className={inputStyle} value={description} onChange={e => setDescription(e.target.value)}
            placeholder={kind === 'extra' ? 'เช่น ตำแหน่งคนขับและพวงมาลัยเมื่อมองจากเบาะผู้โดยสาร' : undefined} />
        </label>
        {kind === 'faction' && <label className="space-y-1 text-sm sm:col-span-2">
          <span>รายละเอียดชุด</span>
          <textarea rows={2} maxLength={2500} className={inputStyle} value={costumeDescription} onChange={e => setCostumeDescription(e.target.value)} />
        </label>}
        <label className="space-y-1 text-sm sm:col-span-2">
          <span>รายละเอียดภาพสำหรับพรอมป์ (ภาษาอังกฤษ)</span>
          <textarea rows={2} maxLength={2500} className={inputStyle} value={visualPrompt} onChange={e => setVisualPrompt(e.target.value)} />
        </label>
      </fieldset>
      {dirty && !save.isPending && <p role="status" className="text-xs text-amber-800">ยังไม่ได้บันทึก · กดบันทึกรายการเพื่อเก็บการเปลี่ยนแปลง</p>}
      {save.isError && <p role="alert" className="text-sm text-red-700">{error ?? 'บันทึกรายการไม่สำเร็จ กรุณาลองอีกครั้ง'}</p>}
      <div className="flex gap-2">
        <button data-action="confirm" type="submit" className="rounded-lg px-3 py-2 text-sm font-medium disabled:opacity-50"
          disabled={!name.trim() || save.isPending}>{save.isPending ? 'กำลังบันทึก…' : 'บันทึกรายการ'}</button>
        <button data-action="secondary" type="button" onClick={onCancel} disabled={save.isPending} className="rounded-lg px-3 py-2 text-sm">ยกเลิก</button>
      </div>
    </form>
  )
}
