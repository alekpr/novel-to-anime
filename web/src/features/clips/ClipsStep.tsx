import { Icon } from '../../components/Icon'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { DRAMA_REPLAN_MESSAGE, hasInvalidDramaScenes } from '../../../../src/utils/shortDrama'
import { DRAMA_DIALOGUE_REQUIRED, isSilentInsertedScene } from '../../../../src/utils/dramaDialogue'
import { usesLatinVideoPrompt } from '../../../../src/utils/videoPromptLanguage'
import { hasMissingClipPrompts, hasPendingClipReferenceUpdate } from '../../../../src/utils/videoClipInputs'
import { useEpisodeStatus } from '../../hooks/useEpisodeStatus'
import { promptsApi, scenesApi, shotApprovalKey } from '../../lib/api'
import { AiLoadingBanner } from '../../components/AiLoadingBanner'
import { ReferenceSlots } from '../../components/ReferenceSlots'
import type { Clip, Scene } from '../../lib/api'
import type { EpisodeImageResources } from '../images/useImageResources'

interface Props {
  episodeId: string
  resources: EpisodeImageResources
  openPanels: ReadonlySet<string>
  entrySceneId: string | null
  onTogglePanel: (key: string) => void
}

function CopyButton({ text, label = 'Copy Prompt' }: { text: string; label?: string }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle')

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setStatus('copied')
      setTimeout(() => setStatus(current => current === 'copied' ? 'idle' : current), 1500)
    } catch {
      setStatus('error')
    }
  }

  return (
    <button type="button" onClick={() => void copy()} className="action-button shrink-0" data-action="copy" aria-label={label}>
      <Icon name={status === 'copied' ? 'check' : 'copy'} className="size-3.5" />
      <span aria-live="polite">{status === 'copied' ? 'คัดลอกแล้ว' : status === 'error' ? 'ลองคัดลอกอีกครั้ง' : label}</span>
    </button>
  )
}

function ClipCard({ clip, shortDrama, resources, open, onToggle }: {
  clip: Clip; shortDrama: boolean; resources: EpisodeImageResources; open: boolean; onToggle: () => void
}) {
  return (
    <div className="border-b border-divider/60 last:border-b-0">
      <button type="button" onClick={onToggle} aria-expanded={open}
        className="prompt-panel-toggle flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-slate-100 focus-visible:-outline-offset-2 sm:px-4">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-mono text-xs font-semibold text-ink">{clip.clipCode}</span>
          <span className="text-xs tabular-nums text-gray-600">{clip.durationSec}s</span>
          <span className="text-xs tabular-nums text-gray-500">@{clip.startOffsetSec}s</span>
          {clip.stale && <span className="rounded-full bg-yellow-100 px-2 py-0.5 text-xs font-medium text-yellow-800">ต้องอัปเดต</span>}
          {!clip.stale && clip.videoPrompt && <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800"><Icon name="check" className="size-3" /> พรอมป์พร้อม</span>}
        </span>
        <Icon name={open ? 'chevronUp' : 'chevronDown'} className="size-4 text-gray-600" />
      </button>
      {open && (
        <div className="space-y-3 border-t border-divider/60 p-3 sm:p-4">
          {clip.stale ? (
            <p className="text-sm text-yellow-700">ข้อมูลซีนหรือภาพอ้างอิงเปลี่ยนแล้ว กรุณาสร้างพรอมป์ใหม่</p>
          ) : clip.videoPrompt ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium tabular-nums text-gray-600">{shortDrama ? 'MiniMax H3 · 9:16' : 'DY Prompt'} · v{clip.promptVersion}</span>
                <CopyButton text={clip.videoPrompt} />
              </div>
              <ReferenceSlots clip={clip} resources={resources} />
              {!usesLatinVideoPrompt(clip.videoPrompt) && <p className="text-sm text-amber-800">
                พรอมป์นี้ยังมีข้อความนอกบทพูดที่เป็นภาษาอื่น กดสร้างใหม่ที่ซีนนี้เพื่อปรับเป็นภาษาอังกฤษ
              </p>}
              <pre className="max-h-96 overflow-auto rounded-xl bg-white p-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-ink">
                {clip.videoPrompt}
              </pre>
            </>
          ) : (
            <p className="text-sm text-gray-600">ยังไม่มีพรอมป์สำหรับคลิปนี้</p>
          )}
        </div>
      )}
    </div>
  )
}

function SceneClipsPanel({ scene, batchPending, dialoguePending, onPendingChange, resources, openPanels, onTogglePanel, scrollOnEntry }: {
  scene: Scene; batchPending: boolean; dialoguePending: boolean; scrollOnEntry: boolean
  onPendingChange: (sceneId: string, pending: boolean) => void
  resources: EpisodeImageResources
  openPanels: ReadonlySet<string>
  onTogglePanel: (key: string) => void
}) {
  const qc = useQueryClient()
  const scenePanelKey = `scene:${scene._id}`
  const open = openPanels.has(scenePanelKey)
  const heading = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (scrollOnEntry) heading.current?.scrollIntoView({ block: 'start', inline: 'nearest' })
  }, [scrollOnEntry])

  const { data: sceneDetail, refetch } = useQuery({
    queryKey: ['scene-clips', scene._id],
    queryFn: () => promptsApi.getClips(scene._id),
    enabled: open,
    staleTime: 0,
  })

  const genPrompt = useMutation({
    mutationFn: () => promptsApi.generateScene(scene._id),
    onMutate: () => onPendingChange(scene._id, true),
    onSettled: async () => {
      await Promise.all([
        refetch(),
        qc.invalidateQueries({ queryKey: ['scenes', scene.episodeId] }),
        qc.invalidateQueries({ queryKey: ['episode-status', scene.episodeId] }),
      ])
      onPendingChange(scene._id, false)
    },
  })

  const clips: Clip[] = sceneDetail?.clips ?? scene.clips ?? []
  const readyCount = clips.filter(clip => !clip.stale && clip.videoPrompt?.trim()).length
  const hasStalePrompt = clips.some(clip => clip.stale && clip.videoPrompt?.trim())
  const promptStatus = readyCount > 0
    ? readyCount === clips.length
      ? { label: 'พรอมป์พร้อม', icon: 'check', color: 'bg-green-100 text-green-800' } as const
      : { label: `พรอมป์พร้อม ${readyCount}/${clips.length}`, icon: 'info', color: 'bg-amber-100 text-amber-800' } as const
    : hasStalePrompt
      ? { label: 'ต้องอัปเดตพรอมป์', icon: 'refresh', color: 'bg-amber-100 text-amber-800' } as const
      : { label: 'ยังไม่มีพรอมป์', icon: 'circle', color: 'bg-slate-100 text-gray-600' } as const
  const needsReplan = hasInvalidDramaScenes([scene])
  const referenceUpdatePending = clips.some(clip => hasPendingClipReferenceUpdate(clip, scene.shotReferenceKeys))
  const allPrompts = clips.filter(c => !c.stale).map(c => c.videoPrompt).filter(Boolean).join('\n\n---\n\n')

  return (
    <section className="overflow-hidden rounded-2xl bg-white">
      <div className="flex flex-wrap items-center gap-2 px-4 py-2 sm:flex-nowrap sm:px-5">
      <button ref={heading} type="button" onClick={() => onTogglePanel(scenePanelKey)} aria-expanded={open}
        className="prompt-panel-toggle flex min-w-0 flex-1 scroll-mt-3 items-center justify-between gap-3 py-2 text-left hover:bg-gray-50 focus-visible:-outline-offset-2">
        <span className="grid min-w-0 gap-1.5 sm:flex sm:flex-wrap sm:items-center sm:gap-3">
          <span className="w-fit rounded-full bg-blue-50 px-2.5 py-0.5 font-mono text-xs font-semibold text-blue-700">{scene.sceneCode}</span>
          <span className="min-w-0 break-words text-sm font-semibold text-ink">{scene.title}</span>
          <span className={`inline-flex w-fit max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${promptStatus.color}`}>
            <Icon name={promptStatus.icon} className="size-3" /> {promptStatus.label}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <span className="text-right text-xs tabular-nums text-gray-600">
            {scene.estDurationSec} วินาที
            {clips.length > 0 && <span className="block text-gray-500">{clips.length} คลิป</span>}
          </span>
          <Icon name={open ? 'chevronUp' : 'chevronDown'} className="size-4 text-gray-600" />
        </span>
      </button>
      <button type="button" onClick={() => genPrompt.mutate()}
        disabled={genPrompt.isPending || batchPending || needsReplan || (!!scene.dramaBeat && (!scene.shotsApproved || dialoguePending))}
        className="action-button shrink-0" data-action="primary"
        aria-label={`${referenceUpdatePending ? 'อัปเดตพรอมป์จาก Ref' : clips.length > 0 ? 'สร้างพรอมป์ใหม่' : 'สร้าง Prompt'} ${scene.sceneCode}`}>
        <Icon name={genPrompt.isPending || clips.length > 0 ? 'refresh' : 'plus'}
          className={`size-3.5 ${genPrompt.isPending ? 'motion-safe:animate-spin' : ''}`} />
        {genPrompt.isPending ? 'กำลังสร้าง…' : referenceUpdatePending ? 'อัปเดตพรอมป์จาก Ref' : clips.length > 0 ? 'สร้างใหม่' : 'สร้าง Prompt'}
      </button>
      </div>
      {genPrompt.isError && (
        <div role="alert" className="mx-4 mb-3 text-xs text-red-600 bg-red-50 rounded p-2">
          {String((genPrompt.error as any)?.response?.data?.error ?? (genPrompt.error as any)?.response?.data?.message ?? genPrompt.error)}
        </div>
      )}
      {open && (
        <div className="space-y-3 border-t border-divider/60 px-4 py-3 sm:px-5">
          {scene.dramaBeat && !scene.shotsApproved && !needsReplan && <p className="text-sm text-orange-700">กดอนุมัติ All ของซีนในหน้า Shots ก่อน</p>}
          {referenceUpdatePending && <p className="text-sm text-amber-800">บันทึก Ref ชุดใหม่แล้ว กดอัปเดตพรอมป์เพื่อให้คลิปใช้ภาพที่เลือกไว้</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-gray-600">
              {scene.dramaBeat && !needsReplan
                ? `1 คลิป · ${scene.estDurationSec} วินาที`
                : clips.length > 0
                  ? `${clips.length} คลิป · รวม ${clips.reduce((sum, clip) => sum + clip.durationSec, 0)} วินาที`
                  : 'ยังไม่มีแผนคลิป'}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {clips.length > 1 && allPrompts && (
                <CopyButton text={allPrompts} label="Copy ทั้งหมด" />
              )}
            </div>
          </div>
          {genPrompt.isSuccess && (
            <div className="text-xs text-green-700 bg-green-50 rounded p-2">
              สร้างแล้ว {clips.length} clips
            </div>
          )}
          {clips.length > 0 && (
            <div className="overflow-hidden rounded-xl bg-gray-50">
              {clips.map(clip => {
                const panelKey = `clip:${scene._id}:${clip.clipCode}`
                return <ClipCard key={clip.clipCode} clip={clip} shortDrama={!!scene.dramaBeat} resources={resources}
                  open={openPanels.has(panelKey)} onToggle={() => onTogglePanel(panelKey)} />
              })}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

export function ClipsStep({ episodeId, resources, openPanels, entrySceneId, onTogglePanel }: Props) {
  const qc = useQueryClient()
  const approvalPending = useIsMutating({ mutationKey: shotApprovalKey(episodeId) }) > 0
  const { data: episodeStatus } = useEpisodeStatus(episodeId)
  const { data: scenes = [], isLoading } = useQuery({
    queryKey: ['scenes', episodeId],
    queryFn: () => scenesApi.list(episodeId),
  })

  const [pendingScenes, setPendingScenes] = useState<string[]>([])
  function onPendingChange(sceneId: string, pending: boolean) {
    setPendingScenes(ids => pending ? [...ids, sceneId] : ids.filter(id => id !== sceneId))
  }

  const genAll = useMutation({
    mutationFn: (missingOnly: boolean) => promptsApi.generateAll(episodeId, missingOnly),
    onSettled: () => Promise.all([
      qc.invalidateQueries({ queryKey: ['scene-clips'] }),
      qc.invalidateQueries({ queryKey: ['scenes', episodeId] }),
      qc.invalidateQueries({ queryKey: ['episode-status', episodeId] }),
    ]),
  })

  const readyClips = scenes.flatMap(scene => scene.clips ?? []).filter(clip => !clip.stale && clip.videoPrompt)
  const shortDrama = scenes.some(scene => scene.dramaBeat)
  const dialoguePending = shortDrama && episodeStatus?.counts.dialogueApproved === false
  const needsReplan = hasInvalidDramaScenes(scenes)
  const plannedCount = !needsReplan && scenes.every(scene => scene.dramaBeat) ? scenes.length : 0
  const hasUnapprovedScenes = scenes.some(scene => scene.dramaBeat && !scene.shotsApproved)
  const missingScenes = scenes.filter(hasMissingClipPrompts)
  const showRemaining = scenes.some(scene => scene.clips?.some(clip => clip.videoPrompt?.trim())) && missingScenes.length > 0
  const batchBusy = genAll.isPending || approvalPending || pendingScenes.length > 0
  const remainingReady = missingScenes.some(scene => !scene.dramaBeat || (scene.shotsApproved && !hasInvalidDramaScenes([scene])))
  const failures = genAll.data?.results.filter(result => result.clipCount === 0 || result.errors.length) ?? []

  return (
    <div className="workspace-page mx-auto max-w-5xl space-y-4">
      <header className="space-y-3 rounded-2xl bg-white p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold tracking-tight text-ink sm:text-xl">ขั้น 5 – Data Prompt</h2>
            <p className="mt-1 text-sm text-gray-500">
              {shortDrama ? 'MiniMax H3 แนวตั้ง 9:16 · 1 ซีนต่อคลิป' : 'สร้างพรอมป์รายซีนหรือทั้งตอน'}
            </p>
          </div>
          {scenes.length > 0 && (
            <p className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-xs font-medium tabular-nums text-gray-700">
              {readyClips.length > 0 && <Icon name="check" className="size-3.5 text-green-700" />}
              พร้อมใช้ {readyClips.length}{plannedCount ? `/${plannedCount}` : ''} คลิป · {readyClips.reduce((sum, clip) => sum + clip.durationSec, 0)} วินาที
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-divider/60 pt-3">
          {showRemaining && <button type="button" onClick={() => genAll.mutate(true)}
            disabled={batchBusy || !remainingReady || (dialoguePending && missingScenes.some(scene => scene.dramaBeat && !isSilentInsertedScene(scene)))}
            className="action-button" data-action="primary">
            <Icon name={genAll.isPending && genAll.variables ? 'refresh' : 'plus'}
              className={`size-3.5 ${genAll.isPending && genAll.variables ? 'motion-safe:animate-spin' : ''}`} />
            {genAll.isPending && genAll.variables ? 'กำลังสร้างพรอมป์ที่เหลือ…' : 'สร้าง Prompt ที่เหลือ'}
          </button>}
          <button
            type="button" onClick={() => genAll.mutate(false)}
            disabled={batchBusy || scenes.length === 0 || hasUnapprovedScenes || needsReplan || dialoguePending}
            className="action-button" data-action="primary"
          >
            <Icon name={genAll.isPending && !genAll.variables ? 'refresh' : 'play'}
              className={`size-3.5 ${genAll.isPending && !genAll.variables ? 'motion-safe:animate-spin' : ''}`} />
            {genAll.isPending && !genAll.variables ? 'กำลังสร้างทั้งหมด…' : 'สร้างทั้งหมด'}
          </button>
        </div>
      </header>

      <AiLoadingBanner job={null} pending={genAll.isPending} label={genAll.variables ? 'AI กำลังสร้างพรอมป์ที่เหลือ' : 'AI กำลังสร้างพรอมป์ทั้งตอน'} />
      {needsReplan && <p className="text-sm text-orange-700">{DRAMA_REPLAN_MESSAGE}</p>}
      {dialoguePending && !needsReplan && <p className="text-sm text-orange-700">{DRAMA_DIALOGUE_REQUIRED}</p>}
      {!needsReplan && hasUnapprovedScenes && <p className="text-sm text-orange-700">อนุมัติ All ให้ครบทุกซีนก่อนสร้างพรอมป์ทั้งตอน</p>}
      {genAll.isError && <p role="alert" className="text-sm text-red-700">{genAll.error.message}</p>}
      {failures.map(result => (
        <p key={result.sceneCode} role="alert" className="text-sm text-red-700">
          {result.sceneCode} · {result.errors.join(' · ')}
        </p>
      ))}
      {isLoading && <div className="text-gray-400">กำลังโหลด…</div>}
      {!isLoading && scenes.length === 0 && (
        <p className="rounded-2xl bg-white p-4 text-sm text-gray-600">ยังไม่มีซีน ให้แบ่งคลิปในขั้น 3 ก่อน</p>
      )}

      <div className="space-y-3">
        {scenes.map(sc => <SceneClipsPanel key={sc._id} scene={sc} scrollOnEntry={sc._id === entrySceneId}
          batchPending={genAll.isPending || approvalPending} dialoguePending={dialoguePending && !isSilentInsertedScene(sc)} onPendingChange={onPendingChange}
          resources={resources} openPanels={openPanels} onTogglePanel={onTogglePanel} />)}
      </div>
    </div>
  )
}
