import { useEffect, useRef } from 'react'

export function BibleAnalysisDialog({ episodeNumber, onConfirm, onCancel }: {
  episodeNumber: number
  onConfirm: () => void
  onCancel: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  return <dialog ref={ref} role="alertdialog" aria-labelledby="bible-analysis-title" aria-describedby="bible-analysis-description"
    onCancel={event => { event.preventDefault(); onCancel() }}
    className="m-auto w-11/12 max-w-lg rounded-xl border bg-white p-5 text-gray-900 shadow-xl backdrop:bg-black/50">
    <div className="space-y-4">
      <h3 id="bible-analysis-title" className="text-lg font-semibold">
        วิเคราะห์ {episodeNumber ? `EP${String(episodeNumber).padStart(2, '0')}` : 'EP นี้'} อีกครั้ง?
      </h3>
      <div id="bible-analysis-description" className="space-y-2 text-sm text-gray-700">
        <p>EP นี้เคยสั่งให้ AI วิเคราะห์แล้ว หากทำต่อ ระบบจะส่งบทของตอนนี้ไปให้ AI อ่านอีกครั้งและบันทึกผลลง Story Bible อัตโนมัติ</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>AI อาจเพิ่มตัวละคร ชุด สถานที่ กลุ่ม หรือสิ่งของใหม่ เชื่อมรายการเดิมกับตอนนี้ และปรับรายละเอียดของรายการร่าง</li>
          <li>ตัวละครที่อนุมัติแล้วอาจขึ้นให้ตรวจอีกครั้ง หาก AI พบชุดใหม่หรือชื่อที่อาจซ้ำ</li>
        </ul>
        <p>กด “ยกเลิก” เพื่อปิดหน้าต่างโดยยังไม่เริ่มงานรอบใหม่</p>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <button data-action="secondary" type="button" autoFocus onClick={onCancel} className="rounded px-3 py-2 text-sm">ยกเลิก</button>
        <button data-action="primary" type="button" onClick={onConfirm} className="rounded px-3 py-2 text-sm font-medium">วิเคราะห์อีกครั้ง</button>
      </div>
    </div>
  </dialog>
}
