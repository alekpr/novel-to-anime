import { useEffect, useId, useRef, useState } from 'react'
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query'
import { CardDialogClose } from '../../components/CardDialogClose'
import { Icon } from '../../components/Icon'
import type { EpisodeImageResources } from './useImageResources'
import { referenceUpdateKey, updateReferencePrompt } from './updateReferencePrompt'

const actionButton = 'px-3 py-1.5 text-xs font-medium'
const folderMessages: Partial<Record<EpisodeImageResources['folderStatus'], string>> = {
  permission: 'เบราว์เซอร์ขอสิทธิ์เข้าถึงโฟลเดอร์งานอีกครั้ง',
  missing: 'ไม่พบโฟลเดอร์งานหรือโฟลเดอร์ Images',
  unavailable: 'เปิดโฟลเดอร์งานไม่ได้ กรุณาตรวจตำแหน่งหรือเลือกโฟลเดอร์อีกครั้ง',
}

export function hasUnattachedImage(slotKeys: readonly string[], resources: EpisodeImageResources) {
  return !resources.isLoading && !resources.loadFailed && slotKeys.some(key => !resources.references[key])
}

function countRefStatuses(slotKeys: Iterable<string>, resources: EpisodeImageResources) {
  let ready = 0
  let pending = 0
  let missing = 0
  let unavailable = 0
  for (const key of slotKeys) {
    const reference = resources.references[key]
    if (!reference) {
      if (!resources.loadFailed) missing++
    }
    else if (reference.status !== 'ready') unavailable++
    else if (reference.refUpdated) ready++
    else pending++
  }
  return { ready, pending, missing, unavailable }
}

export function RefTabWarnings({ slotKeys, resources }: { slotKeys: string[]; resources: EpisodeImageResources }) {
  if (resources.isLoading) return null
  const { missing, pending } = countRefStatuses(new Set(slotKeys), resources)
  return (
    <>
      {missing > 0 && (
        <span className="inline-flex size-5 items-center justify-center rounded-full bg-orange-100 text-xs font-bold text-orange-800"
          title={`ยังไม่ได้แนบรูป ${missing} รายการ`}>
          <Icon name="warning" className="size-3.5" />
          <span className="sr-only">ยังไม่ได้แนบรูป {missing} รายการ</span>
        </span>
      )}
      {pending > 0 && (
        <span className="inline-flex size-5 items-center justify-center rounded-full bg-amber-100 text-xs font-bold text-amber-900"
          title={`รออัปเดต Ref ${pending} รายการ`}>
          <span aria-hidden="true">!</span>
          <span className="sr-only">รออัปเดต Ref {pending} รายการ</span>
        </span>
      )}
    </>
  )
}

export function RefStatusBadges({ slotKeys, resources, compact = false }: {
  slotKeys: string[]; resources: EpisodeImageResources; compact?: boolean
}) {
  if (resources.isLoading) return null
  const { ready, pending, missing, unavailable } = countRefStatuses(slotKeys, resources)
  const items = [
    { count: missing, icon: 'warning', text: 'ยังไม่ได้แนบรูป', short: 'ขาดรูป', color: 'border border-orange-400 bg-orange-100 text-orange-800 font-semibold' },
    { count: unavailable, icon: 'close', text: 'เปิดรูปไม่ได้', short: 'เปิดไม่ได้', color: 'bg-red-50 text-red-700 font-medium' },
    { count: pending, icon: 'clock', text: 'รออัปเดต Ref', short: 'รออัปเดต', color: 'bg-amber-100 text-amber-900 font-medium' },
    { count: ready, icon: 'check', text: 'อัปเดต Ref แล้ว', short: 'Ref พร้อม', color: 'bg-green-100 text-green-800 font-medium' },
  ] as const
  const statuses = items.filter(item => item.count > 0)
  if (compact) {
    const primary = statuses[0]
    return primary && (
      <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${primary.color}`}
        title={statuses.map(item => slotKeys.length > 1 ? `${item.text} ${item.count}` : item.text).join(' · ')}>
        {(primary.icon === 'clock' || primary.icon === 'check') && <Icon name={primary.icon} className="size-3" />}
        {primary.short}
      </span>
    )
  }
  return statuses.map(item => (
    <span key={item.text} className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs ${item.color}`}>
      <Icon name={item.icon} className="size-3.5" />{item.text}{slotKeys.length > 1 && ` ${item.count}`}
    </span>
  ))
}

export function ImageWorkspaceControls({ resources }: { resources: EpisodeImageResources }) {
  const [mode, setMode] = useState<'closed' | 'choose' | 'create'>('closed')
  const [name, setName] = useState('')
  const folderName = name.trim()
  const validName = !!folderName && folderName !== '.' && folderName !== '..' && !/[/\\]/.test(folderName)
  const busy = resources.busy !== null
  const editing = !resources.folderName || mode !== 'closed'
  const creating = mode === 'create'
  const folderMessage = folderMessages[resources.folderStatus]

  function closeEditor() {
    setName('')
    setMode('closed')
  }

  async function selectFolder(newName?: string) {
    if (await resources.selectFolder(newName)) closeEditor()
  }

  return (
    <section aria-label="โฟลเดอร์งานภาพ" className="space-y-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">โฟลเดอร์งานภาพ</h3>
        {resources.total > 0 && (
          <span className={`text-xs font-medium ${resources.complete ? 'text-green-700' : 'text-slate-600'}`}>
            ภาพอ้างอิงพร้อม {resources.ready}/{resources.total}
          </span>
        )}
      </div>
      {resources.folderName && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 break-words text-sm font-medium">
            {resources.folderStatus === 'ready' && <Icon name="check" className="mr-1.5 size-3.5 text-green-700" />}
            {resources.folderName} / Images
          </p>
          {resources.supported && (
            <button data-action="secondary" type="button" className={actionButton} disabled={busy} aria-expanded={editing}
              onClick={() => editing ? closeEditor() : setMode('choose')}>{editing ? 'ยกเลิก' : 'แก้ไข'}</button>
          )}
        </div>
      )}
      {resources.footagesStatus === 'ready' && <p className="text-xs text-slate-600">วิดีโอบันทึกใน {resources.folderName} / Footages</p>}
      {resources.pendingUpdates > 0 && (
        <p role="status" className="text-sm text-amber-800">แนบแล้ว {resources.pendingUpdates} รูปที่ยังรออัปเดต Ref</p>
      )}
      {resources.loadFailed && <p role="alert" className="text-sm text-red-700">โหลดข้อมูลภาพอ้างอิงไม่สำเร็จ</p>}
      {resources.isLoading && <p role="status" className="text-sm text-slate-600">กำลังตรวจภาพอ้างอิง…</p>}
      {!resources.supported ? (
        <p className="text-sm text-amber-800">เปิดแอปนี้ใน Chrome หรือ Edge เพื่อเลือกโฟลเดอร์และเชื่อมภาพอ้างอิง</p>
      ) : (
        <>
          {folderMessage && <p className="text-sm text-amber-800">{folderMessage}</p>}
          {resources.folderName && (
            <button data-action="secondary" type="button" className={actionButton} disabled={busy}
              onClick={() => void resources.reconnectFolder()}>เชื่อมโฟลเดอร์อีกครั้ง</button>
          )}
          {resources.folderStatus === 'missing' && (
            <button data-action="primary" type="button" className={actionButton} disabled={busy}
              onClick={() => void resources.restoreImagesFolder()}>สร้าง Images อีกครั้ง</button>
          )}
          {editing && (
            <div className="flex flex-wrap gap-2">
              <button data-action="secondary" type="button" className={actionButton} disabled={busy}
                onClick={() => void selectFolder()}>{resources.folderName ? 'เปลี่ยนโฟลเดอร์' : 'เลือกโฟลเดอร์'}</button>
              <button data-action="secondary" type="button" className={actionButton} disabled={busy} aria-expanded={creating}
                onClick={() => setMode(creating ? 'choose' : 'create')}>สร้างโฟลเดอร์ใหม่</button>
            </div>
          )}
          {creating && (
            <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
              event.preventDefault()
              if (validName) void selectFolder(folderName)
            }}>
              <label className="grid gap-1 text-xs font-medium">
                ชื่อโฟลเดอร์ใหม่
                <input value={name} required disabled={busy} onChange={event => setName(event.target.value)}
                  className="rounded-lg border px-3 py-1.5 text-sm font-normal" />
              </label>
              <button data-action="confirm" type="submit" className={actionButton} disabled={busy || !validName}>เลือกที่เก็บและสร้าง</button>
            </form>
          )}
        </>
      )}
      {resources.busy === 'folder' && <p role="status" className="text-xs text-slate-600">กำลังเชื่อมโฟลเดอร์…</p>}
      {resources.error?.target === 'folder' && <p role="alert" className="text-sm text-red-700">{resources.error.message}</p>}
      {resources.missing > 0 && (
        <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          หาไฟล์ภาพอ้างอิงไม่เจอ {resources.missing} รายการ ไฟล์อาจถูกย้ายหรือลบ เลือกภาพใหม่ที่ท้ายพรอมป์
        </p>
      )}
    </section>
  )
}

export type CardCoverAction = { label: string; onClick: () => void; allowEmpty?: boolean }

function ReferenceImagePreview({ file, cover = false, staticCover = false, extraImages = 0, action }: {
  file: File
  cover?: boolean
  staticCover?: boolean
  extraImages?: number
  action?: CardCoverAction
}) {
  const titleId = useId()
  const preview = useRef<HTMLImageElement>(null)
  const enlarged = useRef<HTMLImageElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const url = URL.createObjectURL(file)
    if (preview.current) preview.current.src = url
    if (dialog.current?.open && enlarged.current) enlarged.current.src = url
    return () => URL.revokeObjectURL(url)
  }, [file, staticCover])

  function showPreview() {
    const src = preview.current?.getAttribute('src')
    if (!src || !enlarged.current || !dialog.current || dialog.current.open) return
    enlarged.current.src = src
    dialog.current.showModal()
  }

  if (staticCover) return (
    <img ref={preview} alt={file.name}
      className="block aspect-square w-36 shrink-0 rounded-lg bg-slate-50 object-cover object-top sm:w-48" />
  )

  return (
    <>
      <button type="button" aria-label={action?.label ?? `ดูภาพขนาดใหญ่ ${file.name}`} aria-haspopup="dialog"
        onClick={action?.onClick ?? showPreview}
        className={`${action ? '' : 'cursor-zoom-in'} overflow-hidden bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 ${cover
          ? 'resource-card-cover relative block w-full rounded-xl hover:bg-slate-100 focus-visible:-outline-offset-2'
          : 'w-36 shrink-0 rounded-lg border border-slate-300 hover:border-blue-500 focus-visible:outline-offset-2 sm:w-48'}`}>
        <img ref={preview} alt="" loading={cover ? 'lazy' : undefined}
          className={`block w-full ${cover ? 'aspect-square object-cover object-top' : 'h-auto max-h-64 object-contain'}`} />
        {cover ? extraImages > 0 && (
          <span className="absolute bottom-2.5 right-2.5 rounded-full border border-divider bg-white px-2.5 py-1 text-xs font-medium text-slate-700">
            อีก {extraImages} รูป
          </span>
        ) : <span className="block border-t border-slate-200 px-2 py-1.5 text-xs font-medium text-blue-700">ดูภาพใหญ่</span>}
      </button>
      {!action && <dialog ref={dialog} aria-labelledby={titleId}
        onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close() }}
        onClose={() => { if (!dialog.current?.open) enlarged.current?.removeAttribute('src') }}
        className="m-auto w-[94vw] max-w-7xl overflow-hidden rounded-xl border border-slate-700 bg-slate-950 text-white shadow-2xl backdrop:bg-black/80">
        <div>
          <div className="flex items-center justify-between gap-3 border-b border-slate-700 px-3 py-2 sm:px-4">
            <h3 id={titleId} title={file.name} className="min-w-0 truncate text-sm font-medium">{file.name}</h3>
            <CardDialogClose onClick={() => dialog.current?.close()} />
          </div>
          <img ref={enlarged} alt={file.name} className="block h-[min(75dvh,960px)] w-full object-contain p-2 sm:p-4" />
        </div>
      </dialog>}
    </>
  )
}

export function ReferenceCardCover({ slotKeys, resources, action }: {
  slotKeys: readonly string[]
  resources: EpisodeImageResources
  action?: CardCoverAction
}) {
  const references = [...new Set(slotKeys)].map(key => resources.references[key])
  const files = references.flatMap(reference => reference?.status === 'ready' ? [reference.file] : [])
  const placeholderClass = 'grid aspect-square w-full place-content-center justify-items-center gap-2 rounded-xl border border-dashed border-divider bg-slate-50 px-3 text-center text-gray-500'
  const placeholder = (
    <>
      <svg aria-hidden="true" className="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="4" width="18" height="16" rx="3" />
        <path d="m4 16 5-5 4 4 2-2 5 5" />
        <circle cx="15.5" cy="8.5" r="1" />
      </svg>
      <span className="text-xs">
        {resources.isLoading && slotKeys.length ? 'กำลังโหลดรูป…'
          : references.some(Boolean) || (resources.loadFailed && slotKeys.length) ? 'เปิดรูปอ้างอิงไม่ได้' : 'ยังไม่ได้แนบรูป'}
      </span>
    </>
  )
  return (
    <div className="mx-3 mt-3">
      {files.length ? <ReferenceImagePreview file={files[0]} cover extraImages={files.length - 1} action={action} />
        : action?.allowEmpty ? (
          <button type="button" className={`resource-card-cover ${placeholderClass} hover:bg-slate-100`}
            aria-label={action.label} aria-haspopup="dialog" onClick={action.onClick}>{placeholder}</button>
        ) : <div className={placeholderClass}>{placeholder}</div>}
    </div>
  )
}

export function useImageReferenceUpdate(slotKey: string, projectId: string) {
  const qc = useQueryClient()
  const mutationKey = referenceUpdateKey(projectId)
  const slotMutationKey = [...mutationKey, slotKey]
  const updatingRef = useIsMutating({ mutationKey }) > 0
  const updatingSlot = useIsMutating({ mutationKey: slotMutationKey, exact: true }) > 0
  const updateRef = useMutation({
    mutationKey: slotMutationKey,
    mutationFn: () => updateReferencePrompt(projectId, slotKey),
    onSuccess: ({ promptUpdates }) => {
      const episodeIds = new Set(promptUpdates.map(update => update.episodeId))
      return Promise.all([
        qc.invalidateQueries({ queryKey: ['characters', projectId] }),
        qc.invalidateQueries({ queryKey: ['locations', projectId] }),
        qc.invalidateQueries({ queryKey: ['props', projectId] }),
        ...promptUpdates.map(update => qc.invalidateQueries({ queryKey: ['scene-clips', update.sceneId] })),
        ...[...episodeIds].flatMap(id => [
          qc.invalidateQueries({ queryKey: ['scenes', id] }),
          qc.invalidateQueries({ queryKey: ['episode-status', id] }),
        ]),
        ...(episodeIds.size > 0 ? [qc.invalidateQueries({ queryKey: ['episodes', projectId] })] : []),
      ])
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['image-workspace', projectId] }),
  })
  return { updateRef, updatingRef, updatingSlot }
}

export function ReferenceUpdateFeedback({ updateRef, refUpdated }: {
  updateRef: ReturnType<typeof useImageReferenceUpdate>['updateRef']
  refUpdated: boolean
}) {
  const promptUpdates = updateRef.data?.promptUpdates ?? []
  const failed = promptUpdates.filter(update => update.error)
  const deferred = promptUpdates.filter(update => update.needsRefresh)
  const updated = promptUpdates.length - failed.length - deferred.length
  return (
    <>
      {updateRef.isPending && (
        <p role="status" className="flex items-center gap-2 text-xs text-blue-700">
          <span aria-hidden="true" className="size-3 animate-spin rounded-full border-2 border-current border-r-transparent" />
          กำลังอ่านภาพและตรวจ Video Prompt ที่ใช้ภาพนี้…
        </p>
      )}
      {updateRef.isError && <p role="alert" className="text-xs text-red-700">{updateRef.error.message}</p>}
      {updateRef.isSuccess && refUpdated && (
        <p role="status" className="text-xs text-green-700">
          อัปเดต Ref แล้ว
          {updated > 0 && ` · Video Prompt ใหม่ ${updated} ซีน ดูได้ในขั้น Video Prompt`}
          {promptUpdates.length === 0 && ' · ยังไม่มี Video Prompt ที่ใช้ภาพนี้'}
        </p>
      )}
      {deferred.length > 0 && <p role="status" className="text-xs text-amber-800">
        ใช้ภาพหลักแล้ว · สร้างพรอมป์ใหม่ในขั้น Data Prompt สำหรับ {deferred.map(update => update.sceneCode).join(', ')}
      </p>}
      {failed.length > 0 && (
        <ul role="alert" className="space-y-0.5 text-xs text-amber-800">
          {failed.map(update => (
            <li key={update.sceneId}>{update.sceneCode} · {update.error}</li>
          ))}
        </ul>
      )}
    </>
  )
}

export function ImageResourceSlot({ slotKey, resources, staticCover }: {
  slotKey: string
  resources: EpisodeImageResources
  staticCover?: boolean
}) {
  const reference = resources.references[slotKey]
  const file = reference?.status === 'ready' ? reference.file : undefined
  const { updateRef, updatingRef, updatingSlot } = useImageReferenceUpdate(slotKey, resources.projectId)
  const busy = resources.busy !== null || updatingSlot
  return (
    <div className="mt-2 flex flex-wrap items-start gap-3 rounded-lg border bg-white p-3">
      {file && <ReferenceImagePreview file={file} staticCover={staticCover} />}
      <div className="min-w-0 flex-1 basis-40 space-y-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs font-medium">ภาพอ้างอิง</p>
            <RefStatusBadges slotKeys={[slotKey]} resources={resources} />
          </div>
          {reference && <p className={`mt-0.5 break-words text-xs ${reference.status === 'ready' ? 'text-slate-700' : 'text-amber-800'}`}>
            {reference.status === 'ready' ? reference.name
              : reference?.status === 'missing' ? `หาไฟล์ไม่เจอ · ${reference.name}`
              : reference?.status === 'permission' ? `รอสิทธิ์เปิดไฟล์ · ${reference.name}`
              : `เปิดไฟล์ไม่ได้ · ${reference.name}`}
          </p>}
        </div>
        {resources.error?.target === slotKey && <p role="alert" className="text-xs text-red-700">{resources.error.message}</p>}
        <div className="flex flex-wrap items-center gap-2">
          {reference?.status === 'permission' && (
            <button data-action="secondary" type="button" className={actionButton} disabled={busy}
              onClick={() => void resources.reconnectImage(slotKey)}>อนุญาตเปิดภาพ</button>
          )}
          <button data-action="secondary" type="button" className={actionButton} disabled={busy || !resources.canAttach}
            onClick={async () => { if (await resources.selectImage(slotKey)) updateRef.reset() }}>
            {resources.busy === slotKey ? 'กำลังเชื่อม…' : reference ? 'เปลี่ยนภาพ' : 'เลือกภาพ'}
          </button>
          {file && (
            <button data-action="confirm" type="button" className="rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-40"
              title="วิเคราะห์และบันทึกภาพอ้างอิง พร้อมตรวจพรอมป์ที่ใช้ภาพนี้" disabled={busy || updatingRef} onClick={() => updateRef.mutate()}>
              อัปเดต Ref
            </button>
          )}
          {reference && (
            <button data-action="danger" type="button" className="px-3 py-1.5 text-xs" disabled={busy}
              onClick={async () => { if (await resources.removeImage(slotKey)) updateRef.reset() }}>เลิกเชื่อมภาพ</button>
          )}
        </div>
        <ReferenceUpdateFeedback updateRef={updateRef} refUpdated={reference?.status === 'ready' && reference.refUpdated} />
      </div>
    </div>
  )
}
