import { Icon } from '../../components/Icon'
import { ReferenceUpdateFeedback, useImageReferenceUpdate } from './ImageResourceControls'
import { CopyPromptButton } from './PromptBlock'
import type { EpisodeImageResources } from './useImageResources'

export function ImageCardActions({ label, prompt, slotKey, resources }: {
  label: string
  prompt: string
  slotKey: string
  resources: EpisodeImageResources
}) {
  const reference = resources.references[slotKey]
  const ready = reference?.status === 'ready'
  const refUpdated = ready && reference.refUpdated
  const needsUpdate = ready && !refUpdated
  const needsPermission = reference?.status === 'permission'
  const { updateRef, updatingRef, updatingSlot } = useImageReferenceUpdate(slotKey, resources.projectId)
  const attaching = resources.busy === slotKey
  const action = needsUpdate ? 'อัปเดต Ref' : needsPermission ? 'อนุญาตเปิดภาพ' : refUpdated ? 'เปลี่ยนรูป' : 'เลือกรูป'
  const working = updatingSlot || attaching
  const actionIcon = working || needsUpdate ? 'refresh' : needsPermission ? 'lock' : refUpdated ? 'pencil' : 'upload'
  const canAct = needsUpdate || needsPermission || resources.canAttach

  async function handleImageAction() {
    if (needsUpdate) {
      updateRef.mutate()
    } else if (needsPermission) {
      await resources.reconnectImage(slotKey)
    } else if (await resources.selectImage(slotKey)) {
      updateRef.reset()
    }
  }

  return (
    <div className="mx-3 mt-auto mb-3 space-y-2 border-t border-divider/60 pt-2.5">
      <div className="flex flex-wrap gap-2">
        <CopyPromptButton key={`${label}\u0000${prompt}`} label={`Prompt ${label}`} text={prompt} imagePrompt card />
        <button type="button" aria-label={`${action} ${label}`} onClick={() => void handleImageAction()}
          disabled={resources.isLoading || resources.busy !== null || updatingSlot || (needsUpdate && updatingRef) || !canAct}
          title={!canAct ? 'เลือกโฟลเดอร์งานภาพก่อน' : action}
          className={`inline-flex min-h-9 flex-auto items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1.5 text-xs font-semibold disabled:opacity-40
            ${refUpdated ? 'bg-slate-100 text-gray-700 hover:bg-slate-200' : 'app-primary-action'}`}>
          <Icon name={actionIcon} className={`size-3.5 ${working ? 'motion-safe:animate-spin' : ''}`} />
          {updatingSlot ? 'กำลังอัปเดต…' : attaching ? 'กำลังเชื่อม…' : action}
        </button>
      </div>
      {resources.error?.target === slotKey && <p role="alert" className="text-xs text-red-700">{resources.error.message}</p>}
      <ReferenceUpdateFeedback updateRef={updateRef} refUpdated={refUpdated} />
    </div>
  )
}
