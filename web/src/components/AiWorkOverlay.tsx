import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { confirmAiCancellation, useActiveAiWork, type AiWork } from '../lib/aiWork'
import { Icon } from './Icon'

const MinimizedWorkContext = createContext<{ count: number; restore: () => void }>({ count: 0, restore: () => {} })

function ProductionAnimation() {
  return (
    <div className="ai-production" aria-hidden="true">
      <div className="ai-production-viewfinder">
        <div className="ai-production-frames">
          <span /><span /><span />
        </div>
        <div className="ai-production-slate">
          <div className="ai-production-clapper" />
          <div className="ai-production-slate-face">
            <Icon name="play" className="size-8" />
          </div>
        </div>
      </div>
      <div className="ai-production-timeline">
        <span /><span /><span /><span /><span />
        <div className="ai-production-playhead" />
      </div>
    </div>
  )
}

function WorkList({ work }: { work: readonly AiWork[] }) {
  return (
    <ul className="max-h-[27dvh] space-y-2 overflow-y-auto md:max-h-[32dvh]">
      {work.map((item, index) => (
        <li key={index} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-100 px-3 py-2">
          <span className="min-w-0 break-words text-sm font-medium text-gray-700">{item.label}</span>
          <button type="button" onClick={() => void confirmAiCancellation([item])}
            className="action-button action-button-small" data-action="danger">
            <Icon name="close" className="size-3.5" /> {item.cancelLabel ?? 'ยกเลิกงาน AI'}
          </button>
        </li>
      ))}
    </ul>
  )
}

export function AiWorkMinimizedButton({ embedded = false }: { embedded?: boolean }) {
  const { count, restore } = useContext(MinimizedWorkContext)
  if (count === 0) return null
  return (
    <button type="button" onClick={restore}
      className={`action-button inline-flex max-w-[calc(100vw-1.5rem)] ${embedded ? 'mr-auto' : 'fixed right-3 bottom-3 z-50 shadow-lg sm:right-5 sm:bottom-5'}`}
      data-action="primary">
      <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-current motion-safe:animate-pulse" />
      เปิดหน้าต่าง AI ({count})
      <Icon name="chevronUp" className="size-3.5" />
    </button>
  )
}

export function AiWorkDisplay({ children }: { children: ReactNode }) {
  const active = useActiveAiWork()
  const [minimized, setMinimized] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const hasWork = active.length > 0
  const expanded = hasWork && !minimized

  useEffect(() => {
    if (!hasWork) setMinimized(false)
  }, [hasWork])

  useEffect(() => {
    const overlay = dialog.current
    if (expanded && overlay && !overlay.open) overlay.showModal()
    if (!expanded && overlay?.open) overlay.close()
  }, [expanded])

  function minimize() {
    setMinimized(true)
  }

  return (
    <MinimizedWorkContext.Provider value={{ count: minimized ? active.length : 0, restore: () => setMinimized(false) }}>
      {children}
      <AiWorkMinimizedButton />
      <dialog ref={dialog} aria-labelledby="ai-work-title"
        className="ai-production-overlay fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-y-auto overscroll-contain bg-transparent p-3 open:grid open:grid-cols-[minmax(0,1fr)] open:place-items-center sm:p-5"
        onCancel={event => { event.preventDefault(); minimize() }}>
        {expanded && (
          <section className="w-full max-w-xl space-y-4 rounded-2xl border border-divider bg-white p-3 text-ink shadow-2xl sm:space-y-5 sm:p-5">
            <header className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="ai-work-title" role="status" className="text-lg font-semibold tracking-tight sm:text-xl">AI กำลังทำงาน</h2>
              <button type="button" onClick={minimize} autoFocus
                className="action-button action-button-small" data-action="secondary" aria-label="ย่อหน้าต่าง AI">
                <Icon name="chevronDown" className="size-4" /> ย่อหน้าต่าง
              </button>
            </header>
            <ProductionAnimation />
            <WorkList work={active} />
          </section>
        )}
      </dialog>
    </MinimizedWorkContext.Provider>
  )
}
