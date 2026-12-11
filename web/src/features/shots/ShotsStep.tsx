import { Icon } from '../../components/Icon'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AiLoadingBanner } from '../../components/AiLoadingBanner'
import { changeAiTab } from '../../lib/aiWork'
import { BadgeSource } from '../../components/BadgeSource'
import { JobProgressPanel } from '../../components/JobProgressPanel'
import { SourceTextPane } from '../../components/SourceTextPane'
import { useJobProgress } from '../../hooks/useJobProgress'
import { useEpisodeStatus } from '../../hooks/useEpisodeStatus'
import { episodesApi, scenesApi, shotApprovalKey, shotsApi } from '../../lib/api'
import { DRAMA_MIN_CLIP_SECONDS, fitsDramaScene, minimumDramaShotDuration, needsDramaVideoPromptRefresh, plannedActionOnlySeconds, shotTimeline } from '../../../../src/utils/shortDrama'
import { dramaSpeechSeconds, isSpokenLine } from '../../../../src/utils/dramaDialogue'
import { cameraSetupLabel, DRAMA_CAMERA_LABELS } from '../../../../src/utils/dramaCamera'
import type { Scene, Shot, ShotTimingPlan } from '../../lib/api'
import { ShotDetailsEditor } from './ShotDetailsEditor'
import { SceneDetailsEditor, referenceSheet } from './SceneDetailsEditor'
import { ShotDirectionSheet } from './ShotDirectionSheet'
import { ShotTimingSlider } from './ShotTimingSlider'
import { SceneWardrobePicker } from './SceneWardrobePicker'
import type { EpisodeImageResources } from '../images/useImageResources'
import { wardrobeFromReferenceEdits } from '../../../../src/utils/sceneWardrobe'
import { characterImageKey } from '../../../../src/utils/imageReferenceKeys'
import { editedOutfitReferenceIds, sceneReferenceCatalog, sceneReferenceSelection } from './sceneReferenceSelection'

interface Props {
  episodeId: string
  episodeNumber?: number
  selectedSceneId: string | null
  onSelectScene: (sceneId: string) => void
  imageResources: EpisodeImageResources
}

function ClipMood({ scene, disabled, mutationKey, onSaved }: {
  scene: Scene; disabled: boolean; mutationKey: string[]; onSaved: () => Promise<unknown>
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const save = useMutation({
    mutationKey,
    mutationFn: (mood: string) => scenesApi.update(scene._id, { mood }),
    onSuccess: async () => { await onSaved(); setDraft(null) },
  })
  return draft === null ? (
    <div className="flex flex-wrap items-center gap-2 text-sm text-gray-600">
      <span><strong className="font-medium text-ink">อารมณ์ของคลิป</strong>{scene.mood && ` · ${scene.mood}`}</span>
      <button data-action="secondary" type="button" disabled={disabled} onClick={() => setDraft(scene.mood ?? '')}
        className="inline-flex min-h-8 items-center gap-1.5 px-2.5 py-1 text-xs font-medium disabled:opacity-40">
        <Icon name="pencil" className="size-3" /> {scene.mood ? 'แก้อารมณ์' : 'กำหนดอารมณ์'}
      </button>
    </div>
  ) : (
    <form className="flex flex-wrap items-center gap-2" onSubmit={event => { event.preventDefault(); save.mutate(draft.trim()) }}>
      <label className="flex flex-wrap items-center gap-2 text-sm">
        อารมณ์ของคลิป
        <input autoFocus maxLength={400} value={draft} onChange={event => setDraft(event.target.value)}
          className="rounded border px-2 py-1" />
      </label>
      <button data-action="confirm" type="submit" disabled={disabled || save.isPending}
        className="rounded px-2 py-1 text-xs disabled:opacity-40">บันทึก</button>
      <button data-action="secondary" type="button" disabled={save.isPending} onClick={() => { save.reset(); setDraft(null) }}
        className="rounded px-2 py-1 text-xs">ยกเลิก</button>
      {save.isError && <p role="alert" className="text-xs text-red-700">บันทึกอารมณ์ไม่สำเร็จ</p>}
    </form>
  )
}

function DialogueLine({ shotId, idx, line, hasVoiceRef, disabled, onUpdated }: {
  shotId: string; idx: number; line: Shot['dialogue'][number]; hasVoiceRef: boolean; disabled: boolean; onUpdated: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState({
    lineTh: line.lineTh, tone: line.tone ?? '', actionDuringSpeech: line.actionDuringSpeech ?? '',
  })
  const update = useMutation({
    mutationFn: (data: { reviewed?: boolean; lineTh?: string; tone?: string; actionDuringSpeech?: string }) => shotsApi.updateDialogue(shotId, idx, data),
    onSuccess: () => { onUpdated(); setEditing(false) },
  })
  const remove = useMutation({
    mutationFn: () => shotsApi.removeGeneratedDialogue(shotId, idx, line.lineTh),
    onSuccess: onUpdated,
  })
  const busy = disabled || update.isPending || remove.isPending
  return (
    <div className={`space-y-1 rounded-xl p-3 ${line.source === 'generated' && !line.reviewed ? 'bg-amber-50' : 'bg-gray-50'}`}>
      <div className="flex flex-wrap items-start gap-2">
        <BadgeSource label="" type={line.source === 'generated' ? 'generated' : 'original'} />
        <div className="flex-1 min-w-0">
          {typeof line.speakerId === 'object' && line.speakerId && <p className="text-xs font-medium text-gray-600">{line.speakerId.name}</p>}
          {line.audioSource && <p className="text-xs text-gray-600">{line.audioSource === 'phone' ? 'เสียงผ่านโทรศัพท์' : 'เสียงนอกเฟรม'}</p>}
          {hasVoiceRef && <p className="text-xs text-blue-700">มีเสียง Ref ใน Bible</p>}
          {editing
            ? <div className="space-y-2">
                <textarea aria-label="บทพูด" value={draft.lineTh} onChange={e => setDraft({ ...draft, lineTh: e.target.value })} rows={2} autoFocus
                  className="w-full text-sm border rounded px-2 py-1 resize-none" />
                <label className="block text-xs">น้ำเสียงและจังหวะพูด
                  <textarea value={draft.tone} onChange={e => setDraft({ ...draft, tone: e.target.value })} rows={2}
                    className="block w-full border rounded px-2 py-1" />
                </label>
                <label className="block text-xs">ท่าทางหรือปฏิกิริยาระหว่างพูด
                  <textarea value={draft.actionDuringSpeech} onChange={e => setDraft({ ...draft, actionDuringSpeech: e.target.value })} rows={2}
                    className="block w-full border rounded px-2 py-1" />
                </label>
              </div>
            : <>
                <p className="text-sm">{line.lineTh}</p>
                {line.tone && <p className="text-xs text-gray-600">น้ำเสียง · {line.tone}</p>}
                {line.actionDuringSpeech && <p className="text-xs text-gray-600">ระหว่างพูด · {line.actionDuringSpeech}</p>}
              </>
          }
        </div>
        <div className="flex shrink-0 flex-wrap gap-1.5">
          {editing ? (
            <>
              <button data-action="confirm" onClick={() => update.mutate({
                ...(draft.lineTh !== line.lineTh && { lineTh: draft.lineTh }),
                tone: draft.tone, actionDuringSpeech: draft.actionDuringSpeech,
              })} disabled={busy || !draft.lineTh.trim()}
                className="text-xs px-2 py-1 rounded disabled:opacity-40">บันทึก</button>
              <button data-action="secondary" onClick={() => setEditing(false)}
                className="text-xs px-2 py-1 rounded">ยกเลิก</button>
            </>
          ) : (
            <>
              {line.source === 'generated' && !line.reviewed && (
                <button data-action="confirm" onClick={() => update.mutate({ reviewed: true })} disabled={busy}
                  className="text-xs px-2 py-1 rounded disabled:opacity-40">ตรวจแล้ว</button>
              )}
              {line.source === 'generated' && line.reviewed && <span className="text-xs text-green-600"><Icon name="check" className="size-3.5" /></span>}
              <button data-action="secondary" onClick={() => {
                setDraft({ lineTh: line.lineTh, tone: line.tone ?? '', actionDuringSpeech: line.actionDuringSpeech ?? '' })
                setEditing(true)
              }} disabled={busy}
                className="text-xs px-2 py-1 rounded disabled:opacity-40">แก้</button>
              {line.source === 'generated' && (
                <button data-action="danger" type="button" disabled={busy} onClick={() => {
                  if (window.confirm('ลบบทเสริมท่อนนี้ออกจากช็อต?')) remove.mutate()
                }} className="text-xs px-2 py-1 rounded disabled:opacity-40">ลบบทเสริม</button>
              )}
            </>
          )}
        </div>
      </div>
      {remove.isError && <p role="alert" className="text-xs text-red-700">{remove.error.message}</p>}
      {update.isError && <p role="alert" className="text-xs text-red-700">{update.error.message}</p>}
    </div>
  )
}

function ShotRow({ shot, onUpdated, range, voiceRefIds, disabled, mutationKey }: {
  shot: Shot; onUpdated: () => Promise<unknown>; range?: { start: number; end: number };
  voiceRefIds: ReadonlySet<string>; disabled: boolean; mutationKey: string[]
}) {
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [saved, setSaved] = useState(false)
  const hasDialogue = shot.dialogue.some(line => isSpokenLine(line.lineTh))
  const unreviewed = shot.dialogue.filter(d => d.source === 'generated' && !d.reviewed).length
  const reviewAll = useMutation({ mutationFn: () => shotsApi.reviewAll(shot._id), onSuccess: onUpdated })
  const genDialogue = useMutation({
    mutationKey,
    mutationFn: (performanceOnly: boolean) => performanceOnly ? shotsApi.directDialogue(shot._id) : shotsApi.generateDialogue(shot._id),
    onSuccess: async () => { await onUpdated(); setSaved(true) },
  })
  return (
    <div className="border-b border-divider/70 last:border-b-0">
      <button onClick={() => setOpen(o => !o)} disabled={editing} aria-expanded={open}
        className="shot-list-row grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 px-3 py-3 text-left hover:bg-gray-50 focus-visible:-outline-offset-2 sm:px-4">
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="mr-1 font-mono text-xs font-semibold text-gray-600">{shot.shotCode}</span>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-gray-700" title={shot.cameraSetup ? 'ระยะเลนส์เทียบเท่าฟูลเฟรม' : undefined}>
            {shot.cameraSetup ? cameraSetupLabel(shot.cameraSetup) : shot.shotType}
          </span>
          {shot.cameraAngle && <span className="rounded-full bg-blue-50 px-2 py-0.5 text-xs text-blue-700">{DRAMA_CAMERA_LABELS[shot.cameraAngle]}</span>}
        </span>
        <span className="flex items-center justify-end gap-2">
          {hasDialogue && (
            <span title="มีบทพูด" className="grid size-6 shrink-0 place-items-center rounded-full bg-yellow-400 text-yellow-950">
              <Icon name="dialogue" className="size-4" />
              <span className="sr-only">มีบทพูด</span>
            </span>
          )}
          <span className="whitespace-nowrap text-xs font-semibold tabular-nums text-gray-600">
            {range ? `${range.start.toFixed(1)}–${range.end.toFixed(1)}s` : `${shot.durationSec}s`}
            {range && <span className="hidden font-normal text-gray-500 @xl:inline"> · {(range.end - range.start).toFixed(1)} วินาที</span>}
          </span>
          <Icon name={open ? 'chevronUp' : 'chevronDown'} className="size-4 text-gray-500" />
        </span>
        <span className="col-span-2 flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
          <span className="min-w-0 flex-1 text-sm text-ink">{shot.action}</span>
          {unreviewed > 0 && (
            <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs text-orange-700">{unreviewed} ยังไม่ตรวจ</span>
          )}
        </span>
      </button>
      {open && (
        <div className="space-y-3 border-t border-divider/60 px-3 py-3 sm:px-4">
          {editing ? (
            <ShotDetailsEditor shot={shot} mutationKey={mutationKey} disabled={disabled} refreshShot={onUpdated}
              onCancel={() => setEditing(false)}
              onSaved={async () => {
                await onUpdated()
                setEditing(false)
                setSaved(true)
              }} />
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button data-action="secondary" type="button" disabled={disabled || genDialogue.isPending || reviewAll.isPending}
                  onClick={() => { setSaved(false); setEditing(true) }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium disabled:opacity-40">
                  <Icon name="pencil" className="size-3.5" /> แก้ไขรายละเอียดช็อต
                </button>
                {saved && <p role="status" className="text-xs text-green-700">บันทึกแล้ว อนุมัติซีนเพื่อใช้รายละเอียดนี้ในขั้นถัดไป</p>}
              </div>
              <ShotDirectionSheet shot={shot} section="picture" />
            </>
          )}
          {shot.dialogue.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-gray-500">บทสนทนา</span>
                <div className="flex items-center gap-2">
                  {unreviewed > 0 && (
                    <button data-action="confirm" onClick={() => reviewAll.mutate()} disabled={reviewAll.isPending || disabled || editing}
                      className="text-xs px-2 py-1 rounded disabled:opacity-40">ตรวจทั้งหมด</button>
                  )}
                  <button data-action="primary" type="button" disabled={disabled || editing || genDialogue.isPending || reviewAll.isPending}
                    onClick={() => { setSaved(false); genDialogue.mutate(true) }}
                    className="rounded px-2 py-1 text-xs disabled:opacity-40">
                    {genDialogue.isPending ? 'AI กำลังปรับการแสดง…' : 'ให้ AI ปรับการแสดง'}
                  </button>
                </div>
              </div>
              {shot.dialogue.map((d, i) => {
                const speakerId = typeof d.speakerId === 'string' ? d.speakerId : d.speakerId?._id
                return <DialogueLine key={i} shotId={shot._id} idx={i} line={d} hasVoiceRef={!!speakerId && voiceRefIds.has(speakerId)}
                  disabled={disabled || editing} onUpdated={onUpdated} />
              })}
            </div>
          )}
          {shot.dialogue.length === 0 && (
            <div className="flex items-center justify-between">
              <span className="text-xs text-gray-400">ไม่มีบทสนทนา</span>
              {!!shot.characterIds?.length && <button data-action="primary"
                onClick={() => { setSaved(false); genDialogue.mutate(false) }}
                disabled={genDialogue.isPending || disabled || editing}
                className="text-xs px-2 py-1 rounded disabled:opacity-40 flex items-center gap-1"
              >
                {genDialogue.isPending
                  ? <><svg className="animate-spin h-3 w-3" viewBox="0 0 24 24" fill="none"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"/></svg> กำลังสร้าง…</>
                  : 'สร้างบทพูด'
                }
              </button>}
            </div>
          )}
          {!editing && <ShotDirectionSheet shot={shot} section="soundAndEdit" />}
          {genDialogue.isError && (
            <p role="alert" className="text-xs text-red-700">
              {(isAxiosError<{ error?: string }>(genDialogue.error) && genDialogue.error.response?.data?.error) ||
                (genDialogue.variables ? 'ปรับการแสดงไม่สำเร็จ กรุณาลองอีกครั้ง' : 'สร้างบทพูดไม่สำเร็จ กรุณาลองอีกครั้ง')}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

export function ShotsStep({ episodeId, episodeNumber, selectedSceneId, onSelectScene, imageResources }: Props) {
  const qc = useQueryClient()
  const { data: episodeStatus } = useEpisodeStatus(episodeId)
  const sceneList = useRef<HTMLUListElement>(null)
  const activeSceneButton = useRef<HTMLButtonElement>(null)
  const [jobId, setJobId] = useState<string | null>(null)
  const jobIdRef = useRef<string | null>(null)
  const [filterUnreviewed, setFilterUnreviewed] = useState(false)
  const [showSource, setShowSource] = useState(false)
  const [sceneEditorId, setSceneEditorId] = useState<string | null>(null)
  const [referenceOverrides, setReferenceOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const [transitionDirty, setTransitionDirty] = useState(false)
  const [timingDrafts, setTimingDrafts] = useState<Record<string, ShotTimingPlan>>({})
  const streamJob = useJobProgress(jobId)
  const detailsMutationKey = ['save-shot-details', episodeId]
  const processingDetails = useIsMutating({ mutationKey: detailsMutationKey }) > 0

  const { data: scenes = [] } = useQuery({
    queryKey: ['scenes', episodeId],
    queryFn: () => scenesApi.list(episodeId),
  })
  const { data: shots = [], isLoading: loadingShots } = useQuery({
    queryKey: ['shots', selectedSceneId],
    queryFn: () => shotsApi.list(selectedSceneId!),
    enabled: !!selectedSceneId,
  })
  const runS3 = useMutation({
    mutationFn: async (regenerateAll: boolean) => {
      for (const scene of scenes) {
        if (!scene.dramaBeat) continue
        const ids = new Set(scene.characterIds.map(character => typeof character === 'string' ? character : character._id))
        const needsAnalysis = imageResources.catalogChars.some(character => ids.has(character._id) && character.status === 'approved' &&
          character.outfits?.length && !scene.dramaBeat?.wardrobe?.some(choice => choice.characterId === character._id && choice.outfitKey))
        if (needsAnalysis) await scenesApi.analyzeWardrobe(scene._id)
      }
      return episodesApi.runStage(episodeId, 'S3', { regenerateAll })
    },
    onSuccess: (id) => { jobIdRef.current = id; setJobId(id) },
  })
  const genScene = useMutation({
    mutationFn: async (sceneId: string) => {
      const scene = scenes.find(item => item._id === sceneId)
      if (!scene) throw new Error('ไม่พบคลิป')
      const keys = sceneReferenceSelection(scene, shots, { ...imageResources, chars: imageResources.catalogChars, locs: imageResources.catalogLocs }, new Map())
      for (const change of scene.dramaBeat?.outfitChanges ?? []) {
        const character = imageResources.catalogChars.find(item => item._id === change.characterId)
        const required = character?.singleImageReference ? [characterImageKey(character._id)] : [change.fromKey, change.toKey]
        if (required.some(key => !keys.includes(key))) throw new Error('ต้องเชื่อมและอัปเดต Ref ชุดก่อนและหลังเปลี่ยนให้พร้อมก่อนสร้างช็อต')
      }
      if (scene.shotReferenceKeys && (keys.length !== scene.shotReferenceKeys.length || scene.shotReferenceKeys.some(key => !keys.includes(key))))
        throw new Error('Ref ที่บันทึกไว้บางรายการยังไม่พร้อม กรุณาเชื่อมโฟลเดอร์หรือตรวจ Ref อีกครั้ง')
      const catalog = sceneReferenceCatalog(episodeNumber, scene, shots, imageResources)
      const choices = keys.map(key => catalog.find(item => item.resourceKey === key))
      if (choices.some(choice => !choice)) throw new Error('ไม่พบ Ref ที่เลือก กรุณาตรวจและบันทึกใหม่')
      const references = await referenceSheet(imageResources.projectId, choices.filter(choice => choice !== undefined))
      if (scene.shotReferenceKeys === undefined) await shotsApi.saveReferences(sceneId, keys, [])
      return shotsApi.generateForScene(sceneId, keys, references)
    },
    onSettled: (result, _, sceneId) => refreshScene(sceneId, !!result?.durationAdjustment),
  })
  const durationAdjustment = genScene.variables === selectedSceneId ? genScene.data?.durationAdjustment : undefined
  const approveAll = useMutation({
    mutationKey: shotApprovalKey(episodeId),
    mutationFn: (sceneId: string) => shotsApi.approveScene(sceneId, needsDramaVideoPromptRefresh(scenes.find(scene => scene._id === sceneId) ?? {})),
    onSettled: (_, __, sceneId) => refreshScene(sceneId),
  })
  const saveTiming = useMutation({
    mutationFn: ({ sceneId, plan }: { sceneId: string; plan: ShotTimingPlan }) => shotsApi.saveTiming(sceneId, plan),
    onSuccess: async (_, { sceneId }) => {
      await refreshScene(sceneId, true)
      resetTiming(sceneId)
    },
    onError: (_, { sceneId }) => refreshScene(sceneId),
  })

  function resetTiming(sceneId: string) {
    setTimingDrafts(current => {
      const next = { ...current }
      delete next[sceneId]
      return next
    })
    saveTiming.reset()
  }

  useEffect(() => {
    if ((streamJob?.status === 'succeeded' || streamJob?.status === 'failed' || streamJob?.status === 'cancelled' || streamJob?.status === 'interrupted') && jobIdRef.current) {
      qc.invalidateQueries({ queryKey: ['shots'] })
      qc.invalidateQueries({ queryKey: ['scenes', episodeId] })
      qc.invalidateQueries({ queryKey: ['scene-clips'] })
      qc.invalidateQueries({ queryKey: ['episode-status', episodeId] })
      const finishedJobId = jobIdRef.current
      jobIdRef.current = null
      if (streamJob.status === 'succeeded') setTimeout(() => setJobId(current => current === finishedJobId ? null : current), 1500)
    }
  }, [streamJob?.status, qc])

  function refreshScene(sceneId: string | null, refreshAllClips = false) {
    return Promise.all([
      qc.invalidateQueries({ queryKey: ['shots', sceneId] }),
      qc.invalidateQueries({ queryKey: ['scenes', episodeId] }),
      qc.invalidateQueries({ queryKey: refreshAllClips ? ['scene-clips'] : ['scene-clips', sceneId] }),
      qc.invalidateQueries({ queryKey: ['episode-status', episodeId] }),
    ])
  }

  const isGenerating = runS3.isPending || genScene.isPending || streamJob?.status === 'queued' || streamJob?.status === 'running'
  const batchRunning = isGenerating && !genScene.isPending
  const isDrama = scenes.some(scene => scene.dramaBeat)
  const busy = isGenerating || approveAll.isPending || processingDetails || saveTiming.isPending

  const selectedScene = scenes.find((s: Scene) => s._id === selectedSceneId)
  const activeSceneId = selectedScene?._id
  useLayoutEffect(() => {
    const list = sceneList.current
    const button = activeSceneButton.current
    if (!list || !button) return
    const viewport = list.getBoundingClientRect()
    const item = button.getBoundingClientRect()
    if (item.top < viewport.top) list.scrollTop += item.top - viewport.top
    else if (item.bottom > viewport.bottom) list.scrollTop += item.bottom - viewport.bottom
    if (item.left < viewport.left) list.scrollLeft += item.left - viewport.left
    else if (item.right > viewport.right) list.scrollLeft += item.right - viewport.right
  }, [activeSceneId])

  const timingDraft = selectedSceneId ? timingDrafts[selectedSceneId] : undefined
  const timingConflict = !!timingDraft && (timingDraft.baseClipDurationSec !== selectedScene?.estDurationSec ||
    timingDraft.shots.length !== shots.length || timingDraft.shots.some((shot, i) =>
      shot.id !== shots[i]?._id || shot.updatedAt !== shots[i]?.updatedAt))
  const preview = timingDraft && !timingConflict ? timingDraft.shots : shots
  const ranges = shotTimeline(preview)
  const totalPreview = ranges.at(-1)?.end ?? 0
  const minimums = useMemo(() => shots.map(shot => minimumDramaShotDuration([shot])), [shots])
  const speechSec = useMemo(() => dramaSpeechSeconds(shots.flatMap(shot => shot.dialogue)), [shots])
  const minClip = Math.max(DRAMA_MIN_CLIP_SECONDS, Math.ceil(speechSec +
    plannedActionOnlySeconds(selectedScene?.dramaBeat?.actionOnlyBeats) - 1e-8))
  const canSaveTiming = !timingConflict && totalPreview >= minClip &&
    fitsDramaScene(preview.map((shot, i) => ({ order: i + 1, durationSec: shot.durationSec })), totalPreview) &&
    preview.every((shot, i) => shot.durationSec >= minimums[i])
  const timingError = saveTiming.variables?.sceneId === selectedSceneId && isAxiosError<{ error?: string }>(saveTiming.error)
    ? saveTiming.error.response?.data?.error ?? saveTiming.error.message : undefined
  const timingMismatch = !!selectedScene?.dramaBeat && shots.length > 0 && !fitsDramaScene(shots, selectedScene.estDurationSec)
  const needsPromptRefresh = !!selectedScene && needsDramaVideoPromptRefresh(selectedScene)
  const approvalResult = approveAll.variables === selectedSceneId ? approveAll.data : undefined
  const approvingScene = scenes.find(scene => scene._id === approveAll.variables)
  const unreviewedTotal = shots.reduce((count, sh) => count + sh.dialogue.filter(d => !d.reviewed).length, 0)
  const displayedShots = filterUnreviewed
    ? shots.filter(sh => sh.dialogue.some(d => !d.reviewed))
    : shots
  const voiceRefIds = new Set(imageResources.chars.filter(char => char.voice?.audioReference).map(char => char._id))
  const sceneEditorOpen = !!selectedSceneId && sceneEditorId === selectedSceneId
  const checkedReferences = selectedScene && (sceneEditorOpen || referenceOverrides.size)
    ? sceneReferenceSelection(selectedScene, shots, { ...imageResources, chars: imageResources.catalogChars, locs: imageResources.catalogLocs }, referenceOverrides)
    : selectedScene?.shotReferenceKeys ?? []
  const editedOutfitIds = editedOutfitReferenceIds(selectedScene?.dramaBeat ? imageResources.catalogChars : [], referenceOverrides)
  const unresolvedWardrobe = !!selectedScene?.dramaBeat && imageResources.catalogChars.some(character =>
    character.status === 'approved' && !!character.outfits?.length &&
    selectedScene.characterIds.some(item => (typeof item === 'string' ? item : item._id) === character._id) &&
    !selectedScene.dramaBeat?.wardrobe?.some(choice => choice.characterId === character._id && choice.outfitKey))
  const referenceWardrobe = selectedScene?.dramaBeat && editedOutfitIds.size
    ? wardrobeFromReferenceEdits(imageResources.catalogChars, selectedScene.dramaBeat.wardrobe ?? [], checkedReferences, editedOutfitIds)
    : undefined

  return (
    <div className="relative flex h-full min-h-0 flex-col md:flex-row">
      {/* Scene sidebar */}
      <aside className="flex min-w-0 shrink-0 flex-col border-b border-divider/70 bg-white md:w-56 md:border-r md:border-b-0 xl:w-60">
        <h3 className="flex items-center gap-2 px-4 pt-3 pb-2 text-sm font-semibold text-ink md:px-5 md:pt-5 md:pb-3">
          คลิปทั้งหมด <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs tabular-nums text-gray-600">{scenes.length}</span>
        </h3>
        <ul ref={sceneList} className="flex min-h-0 gap-2 overflow-x-auto overscroll-contain px-3 pt-1 pb-3 md:block md:overflow-y-auto">
          {scenes.map((sc: Scene) => {
            const selected = selectedSceneId === sc._id
            return (
              <li key={sc._id} className="w-44 shrink-0 md:w-auto md:border-b md:border-divider/60 md:py-1 md:last:border-b-0">
                <button ref={selected ? activeSceneButton : undefined} type="button" aria-current={selected ? true : undefined}
                  onClick={() => { if (!selected) changeAiTab(() => {
                    onSelectScene(sc._id)
                    setReferenceOverrides(new Map())
                  }) }}
                  className={`shot-clip-row relative h-full w-full rounded-xl px-3 py-2.5 text-left transition-colors focus-visible:-outline-offset-2 ${selected
                    ? 'bg-blue-50 before:absolute before:inset-y-3 before:left-0 before:w-0.5 before:rounded-full before:bg-blue-400'
                    : 'bg-gray-50 hover:bg-gray-100 md:bg-transparent'}`}>
                  <span className="flex flex-wrap items-center justify-between gap-1">
                    <span className={`font-mono text-xs ${selected ? 'font-semibold text-blue-700' : 'text-gray-500'}`}>{sc.sceneCode}</span>
                    <span className="text-xs tabular-nums text-gray-500">{sc.estDurationSec}s</span>
                  </span>
                  <span className="mt-0.5 line-clamp-2 text-sm font-medium text-ink">{sc.title}</span>
                  {sc.shotsApproved && (
                    <span className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800">
                      <Icon name="check" className="size-3" /> อนุมัติแล้ว
                    </span>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      </aside>

      {/* Shot list */}
      <div className="workspace-page @container relative min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto overscroll-y-contain">
        <header className="space-y-3 rounded-2xl bg-white p-4 sm:p-5">
          <div className="space-y-2">
            <h2 className="text-lg font-semibold tracking-tight text-ink sm:text-xl">ขั้น 4 – Shots & บทสนทนา</h2>
            {selectedScene && (
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                <span className="rounded-full bg-blue-50 px-2.5 py-1 font-mono text-xs font-semibold text-blue-700">{selectedScene.sceneCode}</span>
                <span className="font-medium text-ink">{selectedScene.title}</span>
                <span className="text-xs tabular-nums text-gray-500">{shots.length} ช็อต</span>
              </p>
            )}
            {selectedScene?.dramaBeat && (
              <p className="text-xs text-gray-600">
                เวลาคลิป{timingDraft && !timingConflict ? 'ที่กำลังปรับ' : 'จากขั้น 3'} · {timingDraft && !timingConflict ? totalPreview : selectedScene.estDurationSec} วินาที
                {!!shots.length && ` · เวลาช็อตรวม ${ranges.at(-1)?.end ?? 0} วินาที`}
              </p>
            )}
            {selectedScene?.dramaBeat && (selectedScene.dramaBeat.dialoguePurpose || !!selectedScene.dramaBeat.dialogueBudgetSec) && (
              <p className="text-xs text-gray-600">
                {selectedScene.dramaBeat.dialoguePurpose && `บทพูด · ${selectedScene.dramaBeat.dialoguePurpose} · `}
                {!!selectedScene.dramaBeat.dialogueBudgetSec && `เวลาพูดประมาณ ${selectedScene.dramaBeat.dialogueBudgetSec} วินาที`}
              </p>
            )}
            {selectedScene && <ClipMood key={selectedScene._id} scene={selectedScene} disabled={busy}
              mutationKey={detailsMutationKey} onSaved={() => refreshScene(selectedSceneId)} />}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-divider/60 pt-3">
            {selectedScene && (
              <button type="button" onClick={() => setShowSource(s => !s)} aria-expanded={showSource}
                className="action-button" data-action="select">
                <Icon name="file" className="size-3.5" />
                ต้นฉบับ
              </button>
            )}
            {isDrama && <button type="button" onClick={() => runS3.mutate(false)} disabled={busy || referenceOverrides.size > 0 || transitionDirty}
              className="action-button" data-action="primary">
              <Icon name="plus" className="size-3.5" />
              {batchRunning && !runS3.variables ? 'กำลังสร้างช็อตที่ขาด…' : 'สร้างช็อตที่ยังขาด'}
            </button>}
            <button type="button" disabled={busy || !scenes.length || referenceOverrides.size > 0 || transitionDirty}
              onClick={() => {
                if (window.confirm('สร้าง Shot ใหม่ทุกคลิปในตอนนี้? ช็อตเดิมจะถูกแทนที่เมื่อคลิปนั้นสร้างสำเร็จ และต้องอนุมัติช็อตอีกครั้ง')) {
                  runS3.mutate(true)
                }
              }}
              className="action-button" data-action="danger">
              <Icon name="refresh" className="size-3.5" />
              {batchRunning && runS3.variables ? 'กำลังสร้าง Shot ใหม่ทั้งหมด…' : 'สร้าง Shot ใหม่ทั้งหมด'}
            </button>
            {selectedSceneId && (
              <button
                type="button" onClick={() => genScene.mutate(selectedSceneId)}
                disabled={busy || referenceOverrides.size > 0 || transitionDirty || imageResources.isLoading || unresolvedWardrobe}
                className="action-button" data-action="primary"
              >
                {genScene.isPending
                  ? <><svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"/></svg> กำลังสร้าง…</>
                  : <><Icon name="play" className="size-3.5" /> สร้าง Shots คลิปนี้</>
                }
              </button>
            )}
          </div>
        </header>

        <AiLoadingBanner job={streamJob} pending={runS3.isPending} label="AI กำลังสร้าง Shots" />
        {episodeStatus?.counts.dialogueMissing && (
          <p role="status" className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            ตอนนี้ยังไม่มีบทพูด ถ้าต้นฉบับมีบท ให้กด “สร้างช็อตที่ยังขาด” เพื่อดึงบทเดิมมาใช้ หากต้องการเพิ่มบทใหม่ ให้เปิดช็อตแล้วกด “สร้างบทพูด”
          </p>
        )}
        {runS3.isError && <p role="alert" className="text-sm text-red-700">เริ่มงานไม่สำเร็จ กรุณาลองอีกครั้ง</p>}
        {referenceOverrides.size > 0 && <p role="status" className="text-sm text-amber-700">บันทึก Ref ที่เลือกก่อนสร้างช็อต</p>}
        {transitionDirty && <p role="status" className="text-sm text-amber-700">บันทึกการเปลี่ยนชุดก่อนสร้างช็อต</p>}
        {unresolvedWardrobe && <p role="status" className="text-sm text-amber-700">รอวิเคราะห์ชุดอัตโนมัติ หรือเลือกและบันทึกชุดด้วยตัวเองก่อนสร้างช็อต</p>}
        <p className="text-xs text-gray-500">หากต้องการให้ AI ดูภาพ Ref ที่เลือก ใช้ปุ่ม “สร้าง Shots คลิปนี้” หลังบันทึก Ref</p>

        {genScene.isPending && <AiLoadingBanner job={null} pending label="AI กำลังสร้างช็อตของคลิปนี้" />}
        {durationAdjustment && (
          <p role="status" className="text-sm text-green-700">
            ขยายเวลาคลิปจาก {durationAdjustment.fromSec} เป็น {durationAdjustment.toSec} วินาที และอัปเดตแผนในขั้น Clips แล้ว
          </p>
        )}
        {!!approvalResult?.timingAdjustments?.length && (
          <p role="status" className="text-sm text-green-700">
            จัดเวลาช็อตใหม่โดยคงความยาวคลิปเดิม · {approvalResult.timingAdjustments.map(({ order, fromSec, toSec }) =>
              `ช็อต ${order} จาก ${fromSec} เป็น ${toSec} วินาที`).join(' · ')}
          </p>
        )}
        {approveAll.isPending && approvingScene && needsDramaVideoPromptRefresh(approvingScene) && (
          <AiLoadingBanner job={null} pending label={`กำลังอัปเดต Video Prompt ของ ${approvingScene.sceneCode}`} />
        )}
        {(genScene.isError || approveAll.isError) && (
          <p role="alert" className="text-sm text-red-700">
            {((genScene.error ?? approveAll.error) as { response?: { data?: { error?: string } }; message?: string } | null)?.response?.data?.error ?? (genScene.error ?? approveAll.error)?.message}
          </p>
        )}
        {!selectedSceneId && (
          <div className="rounded-2xl bg-white p-4 text-sm text-gray-500">เลือกคลิปจากรายการ</div>
        )}
        {selectedSceneId && loadingShots && <div className="text-gray-400">กำลังโหลด…</div>}
        {approvalResult?.promptStatus === 'updated' && selectedScene?.shotsApproved && !needsPromptRefresh && (
          <p role="status" className="text-sm text-green-700">อัปเดต Video Prompt ของซีนนี้ในขั้น Video Prompt แล้ว</p>
        )}
        {approvalResult?.promptStatus === 'failed' && (
          <p role="alert" className="text-sm text-red-700">{approvalResult.promptError}</p>
        )}
        {timingMismatch && <p role="alert" className="text-sm text-red-700">
          เวลาช็อตรวมต้องตรงกับ {selectedScene.estDurationSec} วินาทีจากขั้น Clips ก่อนอนุมัติ
        </p>}
        {selectedScene?.scriptNeedsShots && <p role="status" className="text-sm text-amber-700">บทซีนเปลี่ยนแล้ว ช็อตที่แสดงเป็นแผนเดิม กรุณาสร้าง Shots คลิปนี้ใหม่ก่อนอนุมัติ</p>}
        {selectedScene?.outfitsNeedShots && <p role="status" className="text-sm text-amber-700">การเปลี่ยนชุดเปลี่ยนแล้ว กรุณาสร้าง Shots คลิปนี้ใหม่ก่อนอนุมัติ</p>}

        {selectedScene && (
          <div className="flex flex-wrap items-center gap-3">
            {shots.length > 0 && <button data-action="confirm" onClick={() => selectedSceneId && approveAll.mutate(selectedSceneId)}
              disabled={busy || !!timingDraft || timingMismatch || !selectedSceneId || !!selectedScene?.scriptNeedsShots || !!selectedScene?.outfitsNeedShots || (!!selectedScene?.shotsApproved && !needsPromptRefresh)}
              className="inline-flex min-h-9 items-center gap-1.5 px-3 py-1.5 text-sm font-semibold disabled:opacity-50">
              <Icon name="check" className="size-4" />
              {approveAll.isPending && approveAll.variables === selectedSceneId ? 'กำลังบันทึก…'
                : selectedScene?.shotsApproved ? (needsPromptRefresh ? 'อัปเดต Video Prompt อีกครั้ง' : 'อนุมัติซีนแล้ว')
                  : 'อนุมัติ All ของซีน'}
            </button>}
            <button data-action="secondary" type="button" disabled={busy} aria-expanded={sceneEditorOpen}
              onClick={() => {
                if (sceneEditorOpen) setReferenceOverrides(new Map())
                setSceneEditorId(sceneEditorOpen ? null : selectedSceneId)
              }}
              className="inline-flex min-h-9 items-center gap-1.5 px-3 py-1.5 text-sm font-medium disabled:opacity-40">
              <Icon name="pencil" className="size-3.5" />
              {sceneEditorOpen ? 'ปิดแก้ไขซีน' : 'แก้ไขซีน / เลือก Ref'}
            </button>
          </div>
        )}

        {selectedScene && (
          <SceneWardrobePicker key={`wardrobe-${selectedScene._id}`} scene={selectedScene} shots={shots} resources={imageResources}
            loadingShots={loadingShots} referenceKeys={checkedReferences} referenceWardrobe={referenceWardrobe}
            mutationKey={detailsMutationKey} disabled={busy || loadingShots || referenceOverrides.size > 0}
            onTransitionDirty={setTransitionDirty}
            onSaved={() => refreshScene(selectedSceneId)} />
        )}
        {selectedScene?.dramaBeat && shots.length > 0 && (
          <ShotTimingSlider key={`timing-${selectedScene._id}`} durations={preview.map(shot => shot.durationSec)} minimums={minimums} minClip={minClip}
            disabled={busy || timingConflict} dirty={!!timingDraft} canSave={canSaveTiming} saving={saveTiming.isPending}
            message={timingError ?? (timingConflict ? 'ข้อมูลช็อตเปลี่ยนแล้ว กดคืนเวลาเดิมเพื่อโหลดค่าล่าสุด' :
              timingDraft && !Number.isInteger(totalPreview) ? 'ลากปลายช็อตที่ต้องการปรับอีกเล็กน้อยให้เวลารวมเป็นวินาทีเต็มก่อนบันทึก' :
              timingDraft && !canSaveTiming ? 'เพิ่มเวลาให้ช็อตที่มีบทพูดสั้นเกินไปก่อนบันทึก' : undefined)}
            onChange={durations => {
              if (durations.every((duration, i) => duration === shots[i].durationSec)) return resetTiming(selectedScene._id)
              setTimingDrafts(current => ({ ...current, [selectedScene._id]: {
                baseClipDurationSec: selectedScene.estDurationSec,
                shots: shots.map((shot, i) => ({ id: shot._id, updatedAt: shot.updatedAt, durationSec: durations[i] })),
              } }))
            }}
            onSave={() => timingDraft && saveTiming.mutate({ sceneId: selectedScene._id, plan: timingDraft })}
            onReset={() => resetTiming(selectedScene._id)} />
        )}

        {shots.length > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            {unreviewedTotal > 0 && (
              <span className="text-sm text-orange-600">{unreviewedTotal} บทพูดยังไม่ตรวจ</span>
            )}
            <label className="flex items-center gap-1.5 text-sm text-gray-600 cursor-pointer ml-auto">
              <input type="checkbox" checked={filterUnreviewed} onChange={e => setFilterUnreviewed(e.target.checked)} />
              แสดงเฉพาะที่ยังไม่ตรวจ
            </label>
          </div>
        )}

        {selectedScene && (
          <SceneDetailsEditor key={`scene-details-${selectedScene._id}`} scene={selectedScene} shots={shots} episodeNumber={episodeNumber}
            resources={imageResources} mutationKey={detailsMutationKey}
            checked={checkedReferences} overrides={referenceOverrides} onReferencesChanged={setReferenceOverrides} editedOutfitIds={editedOutfitIds}
            open={sceneEditorOpen} onClose={() => setSceneEditorId(current => current === selectedScene._id ? null : current)}
            disabled={busy} onUpdated={async () => {
              await refreshScene(selectedSceneId, true)
              setReferenceOverrides(new Map())
            }} />
        )}

        {displayedShots.length > 0 && (
          <section aria-label="รายการช็อต" className="overflow-hidden rounded-2xl bg-white">
            {displayedShots.map(sh => <ShotRow key={sh._id} shot={sh} disabled={busy} mutationKey={detailsMutationKey}
              voiceRefIds={voiceRefIds} range={selectedScene?.dramaBeat ? ranges[sh.order - 1] : undefined}
              onUpdated={() => refreshScene(selectedSceneId)} />)}
          </section>
        )}
      </div>

      {/* Source text pane */}
      {showSource && selectedScene && (
        <aside aria-label="ต้นฉบับ" className="absolute inset-y-0 right-0 z-20 flex w-[min(20rem,100%)] shrink-0 flex-col border-l border-divider bg-white shadow-xl xl:static xl:w-72 xl:shadow-none">
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-divider/60 px-4 py-3">
            <h3 className="text-sm font-semibold text-ink">ต้นฉบับ</h3>
            <button data-action="secondary" type="button" aria-label="ปิดต้นฉบับ" onClick={() => setShowSource(false)}
              className="grid size-8 place-items-center"><Icon name="close" /></button>
          </div>
          {selectedScene.scriptOverride && <div className="space-y-1 border-b border-divider/60 p-3 text-sm">
            <h4 className="font-semibold">บทที่ใช้ในคลิป</h4>
            <p className="whitespace-pre-wrap">{selectedScene.scriptOverride.action}</p>
            {selectedScene.scriptOverride.dialogue.map((line, index) => <p key={index}><strong>{line.speakerName}</strong> {line.lineTh}</p>)}
            <p className="text-xs text-gray-500">ต้นฉบับเดิมแสดงด้านล่าง</p>
          </div>}
          {selectedScene.dramaBeat?.manualInsert ? (
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-y-contain p-3 text-sm">
              <p className="whitespace-pre-wrap">{selectedScene.summary}</p>
              {selectedScene.dramaBeat.addedDialogue?.map((line, index) => (
                <p key={index}><strong>{line.speakerName}</strong> {line.lineTh}</p>
              ))}
            </div>
          ) : <SourceTextPane episodeId={episodeId} highlightRange={selectedScene.sourceRange} />}
        </aside>
      )}

      <JobProgressPanel job={streamJob} onDismiss={() => setJobId(null)} />
    </div>
  )
}
