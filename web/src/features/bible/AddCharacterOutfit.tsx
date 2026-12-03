import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import type { NewCharacterOutfit } from '../../lib/api'

export function AddCharacterOutfit({ characterName, onSave, onClose }: {
  characterName: string
  onSave: (outfit: NewCharacterOutfit) => Promise<unknown>
  onClose: () => void
}) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [outfitPrompt, setOutfitPrompt] = useState('')
  const save = useMutation({ mutationFn: onSave, onSuccess: onClose })
  const canSave = !!name.trim() && !!description.trim() && !save.isPending
  const inputClass = 'block w-full rounded border bg-white px-2 py-1.5 text-sm'

  return (
    <form aria-label={`เพิ่มชุดให้ ${characterName}`} className="space-y-2 rounded border border-purple-200 bg-white p-3"
      onSubmit={event => {
        event.preventDefault()
        if (canSave) save.mutate({
          name: name.trim(), description: description.trim(), outfitPrompt: outfitPrompt.trim() || undefined,
        })
      }}>
      <fieldset disabled={save.isPending} className="space-y-2">
        <label className="block space-y-1 text-sm">
          <span>ชื่อชุด</span>
          <input required autoFocus maxLength={160} value={name} className={inputClass}
            onChange={event => setName(event.target.value)} />
        </label>
        <label className="block space-y-1 text-sm">
          <span>รายละเอียดชุด</span>
          <textarea required rows={2} maxLength={2500} value={description} className={inputClass}
            onChange={event => setDescription(event.target.value)} />
        </label>
        <label className="block space-y-1 text-sm">
          <span>รายละเอียดภาพสำหรับพรอมป์ภาษาอังกฤษ (ไม่บังคับ)</span>
          <textarea rows={2} maxLength={2500} value={outfitPrompt} className={inputClass}
            onChange={event => setOutfitPrompt(event.target.value)} />
        </label>
      </fieldset>
      {save.error && <p role="alert" className="text-xs text-red-700">{save.error.message}</p>}
      <div className="flex gap-2">
        <button data-action="confirm" type="submit" disabled={!canSave} className="rounded px-3 py-1.5 text-sm disabled:opacity-40">
          {save.isPending ? 'กำลังบันทึก…' : 'บันทึกชุด'}
        </button>
        <button data-action="secondary" type="button" disabled={save.isPending} onClick={onClose} className="rounded px-3 py-1.5 text-sm">ยกเลิก</button>
      </div>
    </form>
  )
}
