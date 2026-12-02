import { Icon } from '../../components/Icon'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { useEffect, useRef, useState } from 'react'
import {
  DRAMA_EP_SECONDS, DRAMA_MAX_CLIP_SECONDS, DRAMA_EP_DURATION_TOLERANCE_SECONDS, DRAMA_MIN_CLIP_SECONDS, DRAMA_REPLAN_MESSAGE,
  hasInvalidDramaScenes, isDramaClipDuration, minimumDramaSceneCount,
} from '../../../../src/utils/shortDrama'
import { AiLoadingBanner } from '../../components/AiLoadingBanner'
import { JobProgressPanel } from '../../components/JobProgressPanel'
import { SourceTextPane } from '../../components/SourceTextPane'
import { useJobProgress } from '../../hooks/useJobProgress'
import { episodesApi, scenesApi } from '../../lib/api'
import type { Scene, SceneInsertInput } from '../../lib/api'
import type { EpisodeImageResources } from '../images/useImageResources'
import { runningHubCountsKey } from '../video/runningHubApi'
import { InsertSceneForm, type SceneInsertPosition } from './InsertSceneForm'

interface Props {
  projectId: string
  episodeId: string
  visible: boolean
  showProgress: boolean
  imageResources: EpisodeImageResources
  savedTargetDurationSec?: number | null
  onSelectScene: (sceneId: string) => void
  onSceneDeleted: (sceneId: string) => void
  onDone: () => void
  onImages: () => void
}

function SceneCard({ scene, onClick, onDelete, deleteDisabled, selected }: {
  scene: Scene
  onClick: () => void
  onDelete: () => void
  deleteDisabled: boolean
  selected?: boolean
}) {
  const validDuration = isDramaClipDuration(scene.estDurationSec)
  return (
    <div
      onClick={onClick}
      className={`border rounded-lg p-4 bg-white cursor-pointer transition-colors space-y-2
        ${selected ? 'border-blue-500 ring-1 ring-blue-300' : 'hover:border-blue-400'}`}
    >
      <div className="flex justify-between items-start">
        <div>
          <span className="text-xs text-gray-400 font-mono">{scene.sceneCode}</span>
          <h3 className="font-medium">{scene.title}</h3>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className={`text-xs ${scene.dramaBeat && !validDuration ? 'text-orange-700' : 'text-gray-500'}`}>
            {scene.dramaBeat && !validDuration ? 'ต้องแบ่งคลิปใหม่' : `${scene.estDurationSec} วินาที`}
          </span>
          <button type="button" aria-label={`ลบซีน ${scene.sceneCode}`} disabled={deleteDisabled}
            onClick={event => { event.stopPropagation(); onDelete() }}
            className="rounded border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-40">
            ลบซีน
          </button>
        </div>
      </div>
      <p className="text-sm text-gray-600 line-clamp-2">{scene.summary}</p>
      {!!scene.dramaBeat?.dialogueBudgetSec && (
        <p className="text-xs text-gray-500">เวลาพูดประมาณ {scene.dramaBeat.dialogueBudgetSec} วินาที</p>
      )}
      {scene.dramaBeat?.adaptationNote && (
        <details className="text-sm text-gray-700" onClick={event => event.stopPropagation()}>
          <summary className="cursor-pointer">รายละเอียดที่ AI ปรับ</summary>
          <p className="mt-1">{scene.dramaBeat.adaptationNote}</p>
          {!!scene.dramaBeat.addedDialogue?.length && (
            <ul className="mt-1 list-disc pl-5">
              {scene.dramaBeat.addedDialogue.map((line, index) => (
                <li key={index}>{line.speakerName} “{line.lineTh}”</li>
              ))}
            </ul>
          )}
        </details>
      )}
      <div className="flex gap-2 text-xs text-gray-400">
        <span>{scene.characterIds.length} ตัวละคร</span>
        {scene.shotCount && <span>{scene.shotCount} shots</span>}
      </div>
    </div>
  )
}

function DeleteSceneDialog({ scene, pending, error, onCancel, onConfirm }: {
  scene: Scene
  pending: boolean
  error?: string
  onCancel: () => void
  onConfirm: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  return (
    <dialog ref={ref} role="alertdialog" aria-labelledby="delete-scene-title" aria-describedby="delete-scene-description"
      onCancel={event => { event.preventDefault(); if (!pending) onCancel() }}
      className="m-auto w-11/12 max-w-md rounded-xl border bg-white p-5 text-gray-900 shadow-xl backdrop:bg-black/50">
      <div className="space-y-4" aria-busy={pending}>
        <h3 id="delete-scene-title" className="text-lg font-semibold">ลบซีน {scene.sceneCode} ถาวร?</h3>
        <div id="delete-scene-description" className="space-y-2 break-words text-sm text-gray-700">
          {scene.title && <p className="font-medium">{scene.title}</p>}
          <p>ช็อตและพรอมป์ของซีนนี้จะถูกลบ ประวัติวิดีโอจะหายจากหน้าซีน ส่วนไฟล์ที่บันทึกไว้ใน Footages ยังเปิดได้จากโฟลเดอร์</p>
          <p>เวลารวมของตอนจะลดลง และซีนอื่นจะใช้รหัสเดิม การลบนี้ย้อนคืนไม่ได้</p>
        </div>
        {error && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-red-800">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" autoFocus disabled={pending} onClick={onCancel} className="rounded border px-3 py-2 text-sm disabled:opacity-40">ยกเลิก</button>
          <button type="button" disabled={pending} onClick={onConfirm}
            className="rounded bg-red-700 px-3 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-40">
            {pending ? 'กำลังลบซีน…' : 'ยืนยันลบซีน'}
          </button>
        </div>
      </div>
    </dialog>
  )
}

export function ScenesStep({ projectId, episodeId, visible, showProgress, imageResources, savedTargetDurationSec, onSelectScene, onSceneDeleted, onDone, onImages }: Props) {
  const qc = useQueryClient()
  const [jobId, setJobId] = useState<string | null>(null)
  const jobIdRef = useRef<string | null>(null)
  const [selectedSceneId, setSelectedSceneId] = useState<string | null>(null)
  const [showInsert, setShowInsert] = useState(false)
  const [sceneToDelete, setSceneToDelete] = useState<Scene | null>(null)
  const [deletedSceneCode, setDeletedSceneCode] = useState<string | null>(null)
  const [targetDuration, setTargetDuration] = useState<{ minutes: string; seconds: string } | null>(null)
  const savedSeconds = Math.max(1, Math.round(savedTargetDurationSec ?? DRAMA_EP_SECONDS))
  const duration = targetDuration ?? {
    minutes: String(Math.floor(savedSeconds / 60)),
    seconds: String(savedSeconds % 60),
  }
  const minutes = Number(duration.minutes)
  const seconds = Number(duration.seconds)
  const targetDurationSec = minutes * 60 + seconds
  const validDuration = duration.minutes !== '' && duration.seconds !== '' &&
    Number.isSafeInteger(minutes) && minutes >= 0 &&
    Number.isInteger(seconds) && seconds >= 0 && seconds < 60 &&
    Number.isSafeInteger(targetDurationSec) && targetDurationSec >= DRAMA_MIN_CLIP_SECONDS
  const streamJob = useJobProgress(jobId)

  const { data: scenes = [], isLoading } = useQuery({
    queryKey: ['scenes', episodeId],
    queryFn: () => scenesApi.list(episodeId),
  })
  const selectedScene = scenes.find(scene => scene._id === selectedSceneId)
  const deleteScene = useMutation({
    mutationFn: (scene: Scene) => scenesApi.remove(episodeId, scene._id),
    onSuccess: async (_, scene) => {
      await qc.cancelQueries({ queryKey: ['scenes', episodeId] })
      qc.setQueryData<Scene[]>(['scenes', episodeId], current => current?.filter(item => item._id !== scene._id))
      qc.removeQueries({ queryKey: ['shots', scene._id] })
      qc.removeQueries({ queryKey: ['scene-clips', scene._id] })
      setSelectedSceneId(current => current === scene._id ? null : current)
      onSceneDeleted(scene._id)
      setDeletedSceneCode(scene.sceneCode)
      setSceneToDelete(null)
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['scenes', episodeId] }),
        qc.invalidateQueries({ queryKey: ['episode-status', episodeId] }),
        qc.invalidateQueries({ queryKey: ['scene-clips'] }),
        qc.invalidateQueries({ queryKey: runningHubCountsKey(episodeId) }),
        qc.invalidateQueries({ queryKey: ['qa', episodeId] }),
      ])
    },
  })
  const insertScene = useMutation({
    mutationFn: (input: SceneInsertInput) => scenesApi.insert(episodeId, input),
    onSuccess: async ({ id }) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['scenes', episodeId] }),
        qc.invalidateQueries({ queryKey: ['episode-status', episodeId] }),
        qc.invalidateQueries({ queryKey: ['scene-clips'] }),
      ])
      setShowInsert(false)
      setSelectedSceneId(id)
    },
    onError: () => qc.invalidateQueries({ queryKey: ['scenes', episodeId] }),
  })
  const insertError = isAxiosError<{ error?: string }>(insertScene.error)
    ? insertScene.error.response?.data?.error ?? insertScene.error.message
    : insertScene.error?.message

  const runS2 = useMutation({
    mutationFn: (targetDurationSec: number) => episodesApi.runStage(episodeId, 'S2', { targetDurationSec }),
    onSuccess: (id) => {
      jobIdRef.current = id
      setJobId(id)
      qc.invalidateQueries({ queryKey: ['episode', episodeId] })
    },
  })

  useEffect(() => {
    if (streamJob?.status === 'succeeded' && jobIdRef.current) {
      qc.invalidateQueries({ queryKey: ['scenes', episodeId] })
      qc.invalidateQueries({ queryKey: ['episode-status', episodeId] })
      jobIdRef.current = null
      setTimeout(() => setJobId(null), 1500)
    }
  }, [streamJob?.status, episodeId, qc])

  const totalDur = Math.round(scenes.reduce((sum, scene) => sum + scene.estDurationSec, 0))
  const usesStoryTiming = scenes.length > 0 && scenes.every(scene => scene.dramaBeat)
  const hasAdaptedClips = scenes.some(scene => scene.dramaBeat?.adaptedTiming)
  const isAnalyzing = runS2.isPending || streamJob?.status === 'queued' || streamJob?.status === 'running'
  const needsReplan = hasInvalidDramaScenes(scenes)
  const insertPositions = Array.from({ length: scenes.length + 1 }, (_, index): SceneInsertPosition | undefined => {
    const after = scenes[index - 1]
    const before = scenes[index]
    if (!(after || before) || (after && !after.dramaBeat) || (before && !before.dramaBeat)) return
    return { after, before, key: `${after?._id ?? 'start'}:${before?._id ?? 'end'}` }
  }).filter(position => position !== undefined)

  return <>
    {visible && <div className="relative flex h-full min-h-0">
      {/* Scene list */}
      <div className="workspace-page relative min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto overscroll-y-contain">
        <div className="flex flex-wrap justify-between items-center gap-3">
          <div>
            <h2 className="text-xl font-semibold">ขั้น 3 – Clips</h2>
            <p className="text-sm text-gray-600">คำนวณเวลาจากบทและแบ่งคลิปละไม่เกิน {DRAMA_MAX_CLIP_SECONDS} วินาที</p>
            {validDuration && (
              <p className="text-sm text-gray-600">
                {usesStoryTiming && `ช่วงเวลาที่ยอมรับได้ ${Math.max(DRAMA_MIN_CLIP_SECONDS, targetDurationSec - DRAMA_EP_DURATION_TOLERANCE_SECONDS)}–${targetDurationSec + DRAMA_EP_DURATION_TOLERANCE_SECONDS} วินาที `}
                ถ้าใช้เวลาเต็มตามเป้าหมาย จะใช้คลิปอย่างน้อย {minimumDramaSceneCount(targetDurationSec)} คลิป
              </p>
            )}
          </div>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={e => {
              e.preventDefault()
              if (validDuration && !isAnalyzing && !showInsert && !deleteScene.isPending) runS2.mutate(targetDurationSec)
            }}
          >
            <fieldset className="flex items-center gap-2" disabled={isAnalyzing}>
              <legend className="mb-1 text-xs font-medium text-gray-600">เวลารวมเป้าหมาย</legend>
              <label className="flex items-center gap-1 text-sm text-gray-600">
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={1}
                  required
                  value={duration.minutes}
                  onChange={e => setTargetDuration({ ...duration, minutes: e.target.value })}
                  className="w-16 rounded border bg-white px-2 py-1.5 text-center text-gray-900"
                />
                นาที
              </label>
              <label className="flex items-center gap-1 text-sm text-gray-600">
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={59}
                  step={1}
                  required
                  value={duration.seconds}
                  onChange={e => setTargetDuration({ ...duration, seconds: e.target.value })}
                  className="w-16 rounded border bg-white px-2 py-1.5 text-center text-gray-900"
                />
                วินาที
              </label>
            </fieldset>
            <button
              type="submit"
              disabled={isAnalyzing || !validDuration || showInsert || deleteScene.isPending}
              className="px-4 py-2 app-primary-action rounded disabled:opacity-40"
            >
              {isAnalyzing ? 'กำลังแบ่งคลิป…' : 'แบ่งคลิปอัตโนมัติ'}
            </button>
            {scenes.length > 0 && !needsReplan && (
              <button type="button" onClick={onDone} className="px-6 py-2 bg-green-600 text-white rounded hover:bg-green-700">
                ไปขั้น 4 – แบ่งช็อต <Icon name="arrowRight" className="ml-1 size-3.5" />
              </button>
            )}
          </form>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={onImages} className="text-sm font-medium text-blue-700 underline">
            เตรียมภาพอ้างอิง
          </button>
          {insertPositions.length > 0 && (
            <button type="button" disabled={isAnalyzing || insertScene.isPending || deleteScene.isPending} aria-expanded={showInsert}
              onClick={() => { insertScene.reset(); setShowInsert(open => !open) }}
              className="rounded border border-blue-600 px-3 py-2 text-sm font-medium text-blue-700 disabled:opacity-50">
              {showInsert ? 'ปิดแทรกซีน' : '+ แทรกซีน'}
            </button>
          )}
        </div>
        {showInsert && (
          <InsertSceneForm projectId={projectId} positions={insertPositions} references={imageResources.references} busy={insertScene.isPending}
            error={insertError} onSave={input => insertScene.mutate(input)} onClose={() => setShowInsert(false)} />
        )}
        {insertScene.isSuccess && !showInsert && (
          <p role="status" className="text-sm text-green-700">แทรก {insertScene.data.sceneCode} แล้ว เปิดซีนเพื่อสร้างช็อตในขั้น 4 ได้</p>
        )}
        {deletedSceneCode && <p role="status" className="text-sm text-green-700">ลบ {deletedSceneCode} แล้ว</p>}

        {!validDuration && (
          <p role="status" className="text-sm text-red-700">กรอกนาทีเป็นจำนวนเต็มและวินาที 0–59 โดยเวลารวมต้องอย่างน้อย {DRAMA_MIN_CLIP_SECONDS} วินาที</p>
        )}
        <AiLoadingBanner job={streamJob} pending={runS2.isPending} label="AI กำลังแบ่งคลิป" />
        {runS2.isError && <p role="alert" className="text-sm text-red-700">เริ่มงานไม่สำเร็จ กรุณาลองอีกครั้ง</p>}
        {needsReplan && (
          <p role="status" className="rounded border border-orange-200 bg-orange-50 p-3 text-sm text-orange-800">
            {DRAMA_REPLAN_MESSAGE}
          </p>
        )}

        {scenes.length === 0 && !jobId && (
          <div className="text-gray-500 text-sm bg-gray-50 rounded p-4">
            กรอกเวลารวมของตอน แล้วกดแบ่งคลิปอัตโนมัติ
          </div>
        )}

        {isLoading && <div className="text-gray-400">กำลังโหลด…</div>}

        {scenes.length > 0 && (
          <p className="text-sm text-gray-600">
            <span className="font-medium">แผนคลิปที่บันทึกไว้</span>
            {' · '}{scenes.length} คลิป · รวม {Math.floor(totalDur / 60)} นาที {totalDur % 60} วินาที
          </p>
        )}
        {usesStoryTiming && savedTargetDurationSec != null && totalDur !== Math.round(savedTargetDurationSec) && (
          <p role="status" className="text-sm text-gray-600">
            แผน{hasAdaptedClips ? 'ที่ AI ปรับ' : 'จากบทเดิม'}ใช้ {totalDur} วินาที จากเป้าหมาย {Math.round(savedTargetDurationSec)} วินาที
          </p>
        )}

        <div className="grid gap-3">
          {scenes.map(sc => (
            <SceneCard
              key={sc._id}
              scene={sc}
              onClick={() => setSelectedSceneId(sc._id)}
              onDelete={() => { deleteScene.reset(); setDeletedSceneCode(null); setSceneToDelete(sc) }}
              deleteDisabled={isAnalyzing || showInsert || insertScene.isPending || deleteScene.isPending}
              selected={selectedScene?._id === sc._id}
            />
          ))}
        </div>

      </div>


      {/* Source text pane */}
      {selectedScene && (
        <aside aria-label="ต้นฉบับ" className="absolute inset-y-0 right-0 z-20 flex w-[min(20rem,100%)] shrink-0 flex-col border-l bg-gray-50 shadow-xl lg:static lg:w-80 lg:shadow-none">
          <div className="flex shrink-0 items-center justify-between gap-2 border-b bg-white px-4 py-2">
            <span className="text-xs font-medium text-gray-600">{selectedScene.sceneCode}</span>
            <div className="flex gap-2">
              <button
                onClick={() => onSelectScene(selectedScene._id)}
                disabled={needsReplan}
                className="text-xs px-2 py-1 app-primary-action rounded disabled:opacity-40"
              >
                ดู Shots <Icon name="arrowRight" className="ml-1 size-3.5" />
              </button>
              <button aria-label="ปิด" onClick={() => setSelectedSceneId(null)} className="text-gray-400 hover:text-gray-600 text-xs"><Icon name="close" /></button>
            </div>
          </div>
          {selectedScene.dramaBeat?.manualInsert ? (
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-y-contain p-4 text-sm">
              <p className="whitespace-pre-wrap">{selectedScene.summary}</p>
              {selectedScene.dramaBeat.addedDialogue?.map((line, index) => (
                <p key={index}><strong>{line.speakerName}</strong> {line.lineTh}</p>
              ))}
            </div>
          ) : <SourceTextPane episodeId={episodeId} highlightRange={selectedScene.sourceRange} />}
        </aside>
      )}
      {sceneToDelete && (
        <DeleteSceneDialog scene={sceneToDelete} pending={deleteScene.isPending} error={deleteScene.error?.message}
          onCancel={() => setSceneToDelete(null)} onConfirm={() => deleteScene.mutate(sceneToDelete)} />
      )}
    </div>}
    {showProgress && <JobProgressPanel job={streamJob} onDismiss={() => setJobId(null)} />}
  </>
}
