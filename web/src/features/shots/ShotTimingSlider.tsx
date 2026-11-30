import { useRef } from 'react'
import { DRAMA_MAX_CLIP_SECONDS, shotTimeline } from '../../../../src/utils/shortDrama'

const colors = ['#38bdf8', '#c084fc', '#34d399', '#fbbf24', '#fb7185', '#818cf8', '#2dd4bf']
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
    <section aria-label="ปรับเวลาช็อต" className="min-w-0 space-y-3 rounded-xl border bg-white px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold">เวลาช็อต</h3>
        <span className="text-sm font-semibold tabular-nums">{total.toFixed(1)} / {maxSeconds} วินาที</span>
      </div>
      <p className="text-xs text-gray-600">ลากรอยต่อเพื่อแบ่งเวลา หรือลากปลายแท่งเพื่อปรับเวลารวมของคลิป</p>
      <div className="px-2.5">
        <div ref={track} className="relative h-9 rounded-lg bg-gray-200">
          <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-lg" aria-hidden="true">
            {ranges.map(({ start, end }, i) => (
              <span key={i} className="absolute inset-y-0 border-r border-black/15"
                style={{ left: scale(start), width: scale(end - start), backgroundColor: colors[i % colors.length] }} />
            ))}
          </div>
          {ranges.map(({ start, end }, i) => {
            const tail = i === ranges.length - 1
            const min = tail ? Math.max(minClip, Math.ceil(start + minimums[i] - 1e-8)) : round(start + minimums[i])
            const max = tail ? maxSeconds : round(ranges[i + 1].end - minimums[i + 1])
            const canMove = !disabled && min <= max && max > 0
            const step = tail ? 1 : 0.1
            const label = tail ? 'เวลารวมคลิป' : `รอยต่อช็อต ${i + 1} และ ${i + 2}`
            function setEnd(seconds: number) {
              if (!canMove) return
              const boundary = Math.min(max, Math.max(min, tail ? Math.round(seconds) : round(seconds)))
              if (boundary === end) return
              const adjusted = [...durations]
              adjusted[i] = round(boundary - start)
              if (!tail) adjusted[i + 1] = round(ranges[i + 1].end - boundary)
              onChange(adjusted)
            }
            return <button key={i} type="button" role="slider" aria-label={label} title={label}
              aria-valuemin={Math.min(min, end)} aria-valuemax={Math.max(max, end)} aria-valuenow={end}
              aria-valuetext={`${end.toFixed(1)} วินาที`} disabled={!canMove}
              style={{ left: scale(end) }}
              className={`absolute top-1/2 z-10 grid h-8 w-4 -translate-x-1/2 -translate-y-1/2 touch-none place-items-center rounded border border-slate-500 bg-slate-50 text-slate-700 shadow-sm focus:z-20 focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-50 ${canMove ? 'cursor-ew-resize' : ''} ${tail ? 'w-5' : ''}`}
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
              <span aria-hidden="true" className="h-3.5 w-1.5 border-x border-slate-500" />
            </button>
          })}
        </div>
        <div className="mt-1.5 flex justify-between text-[11px] tabular-nums text-gray-500" aria-hidden="true">
          {[0, 5, 10, maxSeconds].map(n => <span key={n}>{n}</span>)}
        </div>
      </div>
      <ol className="flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
        {ranges.map(({ start, end }, i) => <li key={i} className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: colors[i % colors.length] }} aria-hidden="true" />
          ช็อต {i + 1} · {round(end - start).toFixed(1)} วินาที
        </li>)}
      </ol>
      {message && <p role="alert" className="text-xs text-red-700">{message}</p>}
      {dirty && <div className="flex gap-2">
        <button type="button" disabled={disabled || !canSave} onClick={onSave}
          className="rounded bg-blue-700 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">{saving ? 'กำลังบันทึก…' : 'บันทึกเวลา'}</button>
        <button type="button" disabled={saving} onClick={onReset}
          className="rounded border px-3 py-1.5 text-sm font-medium disabled:opacity-50">คืนเวลาเดิม</button>
      </div>}
    </section>
  )
}
