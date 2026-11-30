import { confirmAiCancellation, useActiveAiWork } from '../lib/aiWork'

export function AiWorkControls() {
  const work = useActiveAiWork()
  if (!work.length) return null
  return (
    <aside aria-label="งาน AI ที่กำลังทำ" className="fixed bottom-4 left-4 z-40 max-w-[calc(100vw-2rem)] rounded-lg border border-blue-200 bg-white p-3 shadow-lg">
      {work.map((item, index) => (
        <div key={index} className="flex items-center justify-between gap-4 py-1 text-sm" role="status">
          <span>{item.label}</span>
          <button type="button" onClick={() => void confirmAiCancellation([item])}
            className="rounded border border-red-200 px-3 py-1 font-medium text-red-700 hover:bg-red-50">
            ยกเลิกงาน AI
          </button>
        </div>
      ))}
    </aside>
  )
}
