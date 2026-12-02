import { useRef } from 'react'
import { DRAMA_MAX_CLIP_SECONDS, shotTimeline } from '../../../../src/utils/shortDrama'

const shotColors = ['blue', 'peach', 'mint', 'yellow', 'coral', 'periwinkle', 'aqua']
  .map(color => `var(--palette-${color})`)
const maxSeconds = DRAMA_MAX_CLIP_SECONDS
const round = (seconds: number) => Math.round(seconds * 10) / 10
const scale = (seconds: number) => `${seconds / maxSeconds * 100}%`

export function ShotTimingSlider({ durations, minimums, minClip, disabled, dirty, canSave, saving, message, onChange, onSave, onReset }: {
  durations: number[]
  minimums: number[]
  minClip: number
  disabled: boolean
  dirty: boolean
  canSave: boolean
  saving: boolean
  message?: string
  onChange: (durations: number[]) => void
  onSave: () => void
  onReset: () => void
}) {
  const track = useRef<HTMLDivElement>(null)
  const dragOffset = useRef(0)
  const ranges = shotTimeline(durations.map(durationSec => ({ durationSec })))
  const total = ranges.at(-1)?.end ?? 0

  return (
    <section aria-label="ปรับเวลาช็อต" className="min-w-0 space-y-4 rounded-2xl bg-white p-4 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3 className="text-base font-semibold text-ink">เวลาช็อต</h3>
        <p className="rounded-full bg-slate-100 px-2.5 py-1 text-xs tabular-nums text-gray-600">
          <strong className="text-base font-semibold text-ink">{total.toFixed(1)}</strong> / {maxSeconds} วินาที
        </p>
      </div>
      <div className="px-3">
        <div ref={track} className="relative h-7">
          <div className="pointer-events-none absolute inset-x-0 inset-y-1 overflow-hidden rounded-full bg-gray-100" aria-hidden="true">
            {ranges.map(({ start, end }, i) => (
              <span key={i} className="absolute inset-y-0"
                style={{ left: scale(start), width: scale(end - start), backgroundColor: shotColors[i % shotColors.length] }} />
            ))}
          </div>
          {ranges.map(({ start, end }, i) => {
            const tail = i === ranges.length - 1
            const following = round(total - end)
            const min = tail ? Math.max(minClip, Math.ceil(start + minimums[i] - 1e-8))
              : round(Math.max(start + minimums[i], minClip - following))
            const max = round(maxSeconds - following)
            const canMove = !disabled && min <= max && max > 0
            const step = tail ? 1 : 0.1
            const label = tail ? 'เวลารวมคลิป' : `รอยต่อช็อต ${i + 1} และ ${i + 2}`
            function setEnd(seconds: number) {
              if (!canMove) return
              const boundary = Math.min(max, Math.max(min, tail ? Math.round(seconds) : round(seconds)))
              if (boundary === end) return
              const adjusted = [...durations]
              adjusted[i] = round(boundary - start)
              onChange(adjusted)
            }
            return <button key={i} type="button" role="slider" aria-label={label} title={label}
              aria-valuemin={Math.min(min, end)} aria-valuemax={Math.max(max, end)} aria-valuenow={end}
              aria-valuetext={`${end.toFixed(1)} วินาที`} disabled={!canMove}
              style={{ left: scale(end) }}
              className={`group absolute top-1/2 z-10 grid h-9 w-6 -translate-x-1/2 -translate-y-1/2 touch-none place-items-center rounded-full focus:z-20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60 ${canMove ? 'cursor-ew-resize' : ''}`}
              onPointerDown={event => {
                if (event.button !== 0 || !track.current) return
                event.currentTarget.setPointerCapture(event.pointerId)
                const box = track.current.getBoundingClientRect()
                dragOffset.current = event.clientX - (box.left + end / maxSeconds * box.width)
              }}
              onPointerMove={event => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId) || !track.current) return
                const box = track.current.getBoundingClientRect()
                setEnd((event.clientX - box.left - dragOffset.current) / box.width * maxSeconds)
              }}
              onKeyDown={event => {
                const next = { ArrowLeft: end - step, ArrowDown: end - step, ArrowRight: end + step, ArrowUp: end + step, Home: min, End: max }[event.key]
                if (next === undefined) return
                event.preventDefault()
                setEnd(next)
              }}>
              <span aria-hidden="true" className={`flex h-7 w-4 items-center justify-center gap-0.5 rounded-full border shadow-sm transition-colors group-hover:border-blue-400 ${tail
                ? 'border-blue-400 bg-blue-600 text-white'
                : 'border-gray-300 bg-white text-gray-600'}`}>
                <span className="h-2.5 w-px rounded-full bg-current" />
                <span className="h-2.5 w-px rounded-full bg-current" />
              </span>
            </button>
          })}
        </div>
        <div className="mt-1.5 flex justify-between text-xs tabular-nums text-gray-500" aria-hidden="true">
          {[0, 5, 10, maxSeconds].map(n => <span key={n}>{n}</span>)}
        </div>
      </div>
      <ol className="flex flex-wrap gap-2 text-xs tabular-nums text-gray-600">
        {ranges.map(({ start, end }, i) => <li key={i} className="flex items-center gap-1.5 whitespace-nowrap rounded-full bg-slate-100 px-2.5 py-1">
          <span className="size-2 rounded-full" style={{ backgroundColor: shotColors[i % shotColors.length] }} aria-hidden="true" />
          ช็อต {i + 1} · <span className="font-medium text-ink">{round(end - start).toFixed(1)} วินาที</span>
        </li>)}
      </ol>
      <p className="text-xs text-gray-500">ลากปลายช็อตเพื่อปรับความยาว ช็อตถัดไปจะเลื่อนตามและคงความยาวเดิม</p>
      {message && <p role="alert" className="text-xs text-red-700">{message}</p>}
      {dirty && <div className="flex flex-wrap gap-2 border-t border-divider pt-3">
        <button type="button" disabled={disabled || !canSave} onClick={onSave}
          className="rounded-full app-primary-action px-4 py-1.5 text-xs font-medium disabled:opacity-50">{saving ? 'กำลังบันทึก…' : 'บันทึกเวลา'}</button>
        <button type="button" disabled={saving} onClick={onReset}
          className="rounded-full px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-100 disabled:opacity-50">คืนเวลาเดิม</button>
      </div>}
    </section>
  )
}
