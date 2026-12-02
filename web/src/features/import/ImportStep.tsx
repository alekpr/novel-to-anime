import { useRef, useState } from 'react'
import { Icon } from '../../components/Icon'
import { episodesApi } from '../../lib/api'
import type { Episode } from '../../lib/api'

interface Props {
  projectId: string
  initialEpisode?: Episode
  onDone: (episodeId: string) => void
}

export function ImportStep({ projectId, initialEpisode, onDone }: Props) {
  const initialText = initialEpisode?.paragraphs.map(paragraph => paragraph.text).join('\n\n') ?? ''
  const [number, setNumber] = useState(initialEpisode?.number ?? 1)
  const [title, setTitle] = useState(initialEpisode?.title ?? '')
  const [text, setText] = useState(initialText)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [fileName, setFileName] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)

  const wordCount = text.trim().split(/\s+/).filter(Boolean).length
  const paraCount = text.trim().split(/\n\s*\n/).filter(Boolean).length

  async function handleSubmit() {
    if (!text.trim()) return
    if (initialEpisode && text === initialText && title === initialEpisode.title) {
      onDone(initialEpisode._id)
      return
    }
    setLoading(true)
    setError('')
    try {
      const ep = await episodesApi.create(projectId, { number, title: title || `ตอนที่ ${number}`, text })
      onDone(ep._id)
    } catch (e: any) {
      setError(e.response?.data?.message ?? e.message)
    } finally {
      setLoading(false)
    }
  }

  function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result !== 'string') return
      setText(reader.result)
      setFileName(file.name)
    }
    reader.onerror = () => setError('อ่านไฟล์ไม่สำเร็จ กรุณาลองอีกครั้ง')
    setError('')
    reader.readAsText(file, 'utf-8')
    e.target.value = ''
  }

  return (
    <div className="workspace-page mx-auto max-w-6xl space-y-5 sm:space-y-6">
      <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">
        {initialEpisode ? `ตรวจเนื้อหา EP ${initialEpisode.number}` : 'ขั้น 1 – นำเข้านิยาย'}
      </h2>

      <div className="grid items-start gap-4 lg:grid-cols-[16rem_minmax(0,1fr)] xl:grid-cols-[17rem_minmax(0,1fr)] xl:gap-5">
        <section aria-labelledby="import-episode-details" className="grid gap-4 rounded-2xl bg-white p-4 sm:p-5">
          <h3 id="import-episode-details" className="text-base font-semibold">รายละเอียดตอน</h3>
          <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-3 lg:grid-cols-1">
            <label className="grid gap-1.5 text-sm font-medium text-gray-700">
              หมายเลขตอน
              <input type="number" min={1} value={number} disabled={!!initialEpisode}
                onChange={e => setNumber(+e.target.value)}
                className="w-full rounded-lg border px-3 py-2 tabular-nums disabled:opacity-65 lg:w-24" />
            </label>
            <label className="grid min-w-0 gap-1.5 text-sm font-medium text-gray-700">
              ชื่อตอน
              <input type="text" value={title} placeholder={`ตอนที่ ${number}`}
                onChange={e => setTitle(e.target.value)} className="w-full rounded-lg border px-3 py-2" />
            </label>
          </div>
          <div className="min-w-0 space-y-2 border-t border-divider pt-4">
            <input ref={fileInput} type="file" accept=".txt" onChange={handleFile} hidden />
            <button type="button" onClick={() => fileInput.current?.click()}
              className="inline-flex items-center gap-2 bg-slate-100 px-3.5 py-2 text-sm font-medium hover:bg-slate-200">
              <Icon name="upload" />
              อัปโหลดไฟล์ .txt
            </button>
            {fileName && <p role="status" className="break-words text-xs text-gray-500">{fileName}</p>}
          </div>
        </section>

        <section aria-labelledby="import-script-heading" className="min-w-0 space-y-3 rounded-2xl bg-white p-4 sm:p-5">
          <h3 id="import-script-heading" className="text-base font-semibold">เนื้อหานิยาย</h3>
          <textarea aria-labelledby="import-script-heading" value={text} onChange={e => setText(e.target.value)}
            placeholder="วางข้อความนิยายที่นี่"
            className="block min-h-[clamp(18rem,45dvh,34rem)] w-full resize-y rounded-xl bg-[var(--color-field,var(--color-slate-50))] px-4 py-3 text-base leading-loose sm:px-5" />
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            {text.trim() && <p className="text-sm tabular-nums text-gray-500">
              ประมาณ {wordCount.toLocaleString()} คำ <span aria-hidden="true">·</span> {paraCount} ย่อหน้า
            </p>}
            <button type="button" onClick={handleSubmit} disabled={!text.trim() || loading}
              className="app-primary-action ml-auto inline-flex min-h-10 items-center gap-2 px-4 py-2 text-sm font-semibold disabled:opacity-40">
              {loading ? 'กำลังบันทึก…' : <>บันทึกและไปขั้น Bible <Icon name="arrowRight" /></>}
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
