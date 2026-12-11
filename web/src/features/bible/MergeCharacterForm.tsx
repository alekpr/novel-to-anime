import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { charactersApi, type Character } from '../../lib/api'
import { copyImageReferenceLinks } from '../images/imageResourceStore'

export function MergeCharacterForm({ projectId, source, candidates, onMerged, onCancel }: {
  projectId: string
  source: Character
  candidates: Character[]
  onMerged: (name: string, imageLinksFailed: boolean) => Promise<unknown>
  onCancel: () => void
}) {
  const [targetId, setTargetId] = useState('')
  const target = candidates.find(character => character._id === targetId)
  const merge = useMutation({
    mutationFn: (id: string) => charactersApi.merge(projectId, source._id, id),
    onSuccess: async ({ imageMappings }, id) => {
      let imageLinksFailed = false
      try {
        await copyImageReferenceLinks(projectId, imageMappings)
      } catch {
        imageLinksFailed = true
      }
      await onMerged(candidates.find(character => character._id === id)?.name ?? '', imageLinksFailed)
    },
  })

  return <form aria-label="Merge ตัวละคร" className="space-y-3 rounded-lg border border-blue-300 bg-white p-4" onSubmit={event => {
    event.preventDefault()
    if (target && !merge.isPending) merge.mutate(target._id)
  }}>
    <h3 className="text-sm font-semibold">Merge ตัวละคร “{source.name}”</h3>
    <p className="text-sm text-gray-600">เลือกเฉพาะตัวละครที่เป็นคนเดียวกัน หากไม่มีรายการที่ตรงกัน ให้ยกเลิกและกด “ตรวจแล้ว”</p>
    <label className="block space-y-1 text-sm">
      <span>ตัวละครหลักที่จะเก็บ</span>
      <select autoFocus required value={targetId} onChange={event => setTargetId(event.target.value)}
        disabled={merge.isPending} className="w-full rounded border px-2 py-1.5">
        <option value="">เลือกตัวละครหลัก</option>
        {candidates.filter(character => character._id !== source._id).map(character =>
          <option key={character._id} value={character._id}>{character.name}{character.status === 'approved' ? ' · อนุมัติแล้ว' : ' · ร่าง'}</option>)}
      </select>
    </label>
    {target && <p role="status" className="text-xs text-amber-800">ยังไม่ได้บันทึก · กดยืนยัน Merge เพื่อบันทึกการรวม</p>}
    {target && <p className="text-sm text-gray-600">
      ระบบจะใช้ “{target.name}” เป็นรายการหลัก รวมชื่อเรียก ตอน และชุดแต่งกาย แล้วเปลี่ยนตัวละครที่อ้างถึงในคลิปและช็อต
      ตัวละครที่รวมแล้วจะมีภาพอ้างอิงหลักช่องเดียว คลิปที่เกี่ยวข้องจะต้องสร้างพรอมป์ใหม่ และภาพที่ย้ายมาจะต้องกดอัปเดต Ref
    </p>}
    {merge.isError && <p role="alert" className="text-sm text-red-700">{merge.error.message}</p>}
    <div className="flex gap-2">
      <button data-action="confirm" type="submit" disabled={!target || merge.isPending} className="rounded px-3 py-1.5 text-sm">
        {merge.isPending ? 'กำลัง Merge…' : 'ยืนยัน Merge'}
      </button>
      <button data-action="secondary" type="button" disabled={merge.isPending} onClick={onCancel} className="rounded px-3 py-1.5 text-sm">ยกเลิก</button>
    </div>
  </form>
}
