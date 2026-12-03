import { useId, useRef, useState, type ReactNode, type Ref } from 'react'
import { CardDialogClose } from './CardDialogClose'
import { Icon } from './Icon'

export function useResourceCardTrigger(name: string) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const coverAction = { label: `เปิดรายละเอียด ${name}`, onClick: () => triggerRef.current?.click() }
  return { triggerRef, coverAction }
}

export function ResourceCardTitle({ name, status }: { name: string; status?: ReactNode }) {
  return (
    <div className="flex w-full min-w-0 items-center justify-between gap-2">
      <span className="min-w-0 truncate font-bold" title={name}>{name}</span>
      {status && <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap">{status}</span>}
    </div>
  )
}

export function ResourceCardDetails({ name, actions, children, triggerRef, divided, hideTrigger }: {
  name: string
  actions?: ReactNode
  children: ReactNode
  triggerRef?: Ref<HTMLButtonElement>
  divided?: boolean
  hideTrigger?: boolean
}) {
  const titleId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)

  return (
    <>
      <div className={hideTrigger && !actions ? 'hidden' : 'px-3 pb-3'}>
        <div className={`flex flex-wrap items-center gap-2 ${divided ? 'border-t border-divider/60 pt-2.5' : ''}`}>
          {actions}
          <button data-action="secondary" ref={triggerRef} type="button" hidden={hideTrigger} aria-label={`แก้ไข ${name}`} aria-haspopup="dialog"
            onClick={() => {
              dialog.current?.showModal()
              setOpen(true)
            }}
            className={hideTrigger ? 'hidden' : 'ml-auto inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 px-3 py-1.5 text-sm font-semibold'}>
            <Icon name="pencil" className="size-3.5" />
            แก้ไข
          </button>
        </div>
      </div>
      <dialog ref={dialog} aria-labelledby={titleId}
        onClose={() => { if (!dialog.current?.open) setOpen(false) }}
        className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-2xl border bg-white text-gray-900 shadow-xl backdrop:bg-black/55">
        <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b bg-white px-4 py-3 sm:px-5">
          <h3 id={titleId} className="min-w-0 break-words text-base font-semibold">{name}</h3>
          <CardDialogClose onClick={() => dialog.current?.close()} />
        </header>
        {open && <div className="bg-gray-50 p-4 sm:p-5">{children}</div>}
      </dialog>
    </>
  )
}
