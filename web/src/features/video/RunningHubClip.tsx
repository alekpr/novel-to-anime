import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Icon } from '../../components/Icon'
import type { Clip, Scene } from '../../lib/api'
import { exceedsPromptImageLimit, PROMPT_IMAGE_LIMIT_MESSAGE, supportedReferenceImage, validPictureSlots, videoDuration, videoRatio } from '../../../../src/utils/videoClipInputs'
import { isDramaClipDuration } from '../../../../src/utils/shortDrama'
import { usesLatinVideoPrompt } from '../../../../src/utils/videoPromptLanguage'
import { referenceUpdateKey } from '../images/updateReferencePrompt'
import type { EpisodeImageResources } from '../images/useImageResources'
import { runningHubApi, runningHubCountsKey, runningHubMessage } from './runningHubApi'
import type { RunningHubSettings, VideoHistoryEntry } from './runningHubApi'
import { RunningHubFootage } from './RunningHubFootage'
import { buildSendFormData, clipImageSlots } from './clipReferences'

function statusDot(status: VideoHistoryEntry['status']) {
  if (status === 'succeeded') return <span className="inline-block h-2 w-2 rounded-full bg-green-500" />
  if (status === 'failed') return <span className="inline-block h-2 w-2 rounded-full bg-red-400" />
  if (status === 'queued' || status === 'running') return <span className="inline-block h-2 w-2 rounded-full bg-blue-400 animate-pulse" />
  return <span className="inline-block h-2 w-2 rounded-full bg-slate-300" />
}

function VideoHistoryTabs({ history, active, onSelect }: {
  history: VideoHistoryEntry[]; active?: string; onSelect: (id: string) => void
}) {
  if (!history.length) return null
  return (
    <div className="space-y-2 border-t border-divider/60 pt-3">
      <p className="text-xs font-medium text-slate-500">ประวัติวิดีโอ ({history.length} เวอร์ชัน)</p>
      <div className="flex flex-wrap gap-1.5">
        {history.map(h => (
          <button key={h.id} type="button"
            onClick={() => onSelect(h.id)} aria-pressed={h.id === active}
            className="action-button action-button-small" data-action="select">
            {statusDot(h.status)}
            #{h.submitIndex}
            <span className="opacity-75">v{h.promptVersion}</span>
            {h.videoCount > 1 && <span className="opacity-75">·{h.videoCount}</span>}
          </button>
        ))}
      </div>
    </div>
  )
}

export function RunningHubClip(
{ projectId, episodeNumber, scene, clip, settings, resources, visible, onSetup, onImages, projectRatio, isOptimized, children }: {
  projectId: string; episodeNumber: number; scene: Scene; clip: Clip; settings?: RunningHubSettings; resources: EpisodeImageResources
  visible: boolean; projectRatio?: string; isOptimized?: boolean
  onSetup: () => void; onImages: () => void; children: ReactNode
}) {
  const qc = useQueryClient()
  const [selectedId, setSelectedId] = useState<string>()
  const [output, setOutput] = useState<{ jobId: string; index: number }>()
  const jobKey = ['runninghub-job', scene._id, clip.clipCode, clip.promptVersion]
  const historyKey = ['runninghub-history', scene._id, clip.clipCode]
  const jobQuery = useQuery({
    queryKey: jobKey,
    queryFn: () => runningHubApi.getJob(scene._id, clip.clipCode),
    refetchOnMount: 'always',
    refetchInterval: query => {
      const status = query.state.data?.job?.status
      return status === 'queued' || status === 'running' ? 4000 : false
    },
  })
  const job = jobQuery.data?.job
  const pending = job?.status === 'queued' || job?.status === 'running'
  const { data: history = [] } = useQuery({
    queryKey: historyKey,
    queryFn: () => runningHubApi.getHistory(scene._id, clip.clipCode),
    staleTime: 30_000,
  })
  const currentJobId = job?.id
  const currentStatus = job?.status
  const knownStatus = history.find(entry => entry.id === currentJobId)?.status
  useEffect(() => {
    if (currentJobId && currentStatus !== knownStatus) {
      void qc.invalidateQueries({ queryKey: ['runninghub-history', scene._id, clip.clipCode] })
    }
  }, [qc, scene._id, clip.clipCode, currentJobId, currentStatus, knownStatus])

  const currentVideo = job?.status === 'succeeded' && job.videos.length ? job : undefined
  const previousVideo = clip.promptRevision?.sourceJobId ? clip.promptRevision : undefined
  const fallback = currentVideo ? { id: currentVideo.id, count: currentVideo.videos.length }
    : previousVideo?.sourceJobId ? { id: previousVideo.sourceJobId, count: previousVideo.sourceVideoCount } : undefined
  const playback = history.find(entry => entry.id === selectedId)
    ?? history.find(entry => entry.status === 'succeeded' && entry.videoCount > 0)
    ?? (fallback ? undefined : history[0])
  const activeVideo = playback
    ? playback.status === 'succeeded' && playback.videoCount > 0 ? { id: playback.id, count: playback.videoCount } : undefined
    : fallback
  const videoJobId = activeVideo?.id
  const outputIndex = output && videoJobId === output.jobId ? Math.min(output.index, activeVideo?.count ?? 1) : 1
  // Keep saving new results while an older version is selected.
  const footageJobs = activeVideo ? [activeVideo] : []
  if (fallback && fallback.id !== videoJobId) footageJobs.push(fallback)
  const slots = clipImageSlots(clip, resources)
  const updatingKeys = useMutationState({
    filters: { mutationKey: referenceUpdateKey(projectId), status: 'pending' },
    select: mutation => mutation.options.mutationKey?.[2],
  })
  const updatingPrompt = slots.some(slot => slot.key && updatingKeys.includes(slot.key))
  const needed = slots.filter(slot => !slot.key || resources.references[slot.key]?.status !== 'ready')
  const unsupported = slots.filter(slot => {
    const ref = slot.key ? resources.references[slot.key] : undefined
    return ref?.status === 'ready' && !supportedReferenceImage(ref.file.name, ref.file.size)
  })
  const pendingUpdates = slots.filter(slot => {
    const ref = slot.key ? resources.references[slot.key] : undefined
    return ref?.status === 'ready' && supportedReferenceImage(ref.file.name, ref.file.size) && !ref.refUpdated
  })
  const ratio = projectRatio ?? videoRatio(clip.videoPrompt) ?? (scene.dramaBeat ? '9:16' : undefined)
  const tooManyImages = exceedsPromptImageLimit(clip.videoPrompt, slots.length)
  const validSlots = !tooManyImages && (isOptimized || validPictureSlots(clip.videoPrompt, slots))
  const duration = videoDuration(clip.videoPrompt) ?? clip.durationSec
  const validDuration = isOptimized || (duration === clip.durationSec &&
    (scene.dramaBeat ? isDramaClipDuration(duration) : Number.isFinite(duration) && duration > 0))
  const validClip = !!ratio && (isOptimized || validDuration) && !!clip.videoPrompt.trim()
  const validLanguage = usesLatinVideoPrompt(clip.videoPrompt)
  const configured = !!settings?.keySet && !!settings.workflowId

  const send = useMutation({
    mutationFn: async () => {
      const body = await buildSendFormData(clip, projectId, resources, isOptimized)
      return runningHubApi.send(scene._id, clip.clipCode, body)
    },
    onSuccess: async result => {
      await qc.cancelQueries({ queryKey: jobKey })
      qc.setQueryData(jobKey, result)
      setSelectedId(undefined)
      setOutput(undefined)
      void qc.invalidateQueries({ queryKey: historyKey })
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['image-workspace', projectId] })
      void qc.invalidateQueries({ queryKey: runningHubCountsKey(scene.episodeId) })
    },
    onError: () => { void qc.invalidateQueries({ queryKey: jobKey }) },
  })
  const disabled = !configured || !validSlots || !validClip || !validLanguage || resources.isLoading ||
    needed.length > 0 || unsupported.length > 0 || pendingUpdates.length > 0 || pending || send.isPending || jobQuery.isLoading || updatingPrompt

  return (
    <div className="grid min-w-0 items-start gap-3 border-t border-divider/60 pt-3 @4xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] @4xl:gap-5">
      <section aria-label={`ข้อมูลและพรอมป์ ${clip.clipCode}`} className="min-w-0 space-y-3">
        <h3 className="text-sm font-semibold text-ink">ข้อมูลและพรอมป์</h3>
        {children}
      </section>

      <section aria-label={`RunningHub ${clip.clipCode}`} className="min-w-0 space-y-3 rounded-xl bg-white p-3 wrap-anywhere sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink">ผลลัพธ์วิดีโอ</h3>
          <button type="button" disabled={disabled} onClick={() => send.mutate()}
            className="action-button" data-action="primary">
            <Icon name={send.isPending ? 'refresh' : 'play'} className={`size-4 ${send.isPending ? 'motion-safe:animate-spin' : ''}`} />
            {send.isPending ? 'กำลังส่งพรอมป์และไฟล์อ้างอิง…' : 'Create Video'}
          </button>
        </div>
        <p className="text-xs text-slate-600">
          RunningHub · {ratio ?? 'ยังไม่พบสัดส่วนภาพ'} · {duration} วินาที · ภาพพร้อม {slots.length - needed.length - unsupported.length - pendingUpdates.length}/{slots.length}
        </p>
        {settings && !configured && <button data-action="secondary" type="button" onClick={onSetup} className="text-sm action-inline">ตั้งค่า API Key และ Workflow ก่อนส่ง</button>}
        {tooManyImages && <p role="alert" className="text-sm text-red-700">{PROMPT_IMAGE_LIMIT_MESSAGE}</p>}
        {!tooManyImages && (!validSlots || !validClip) && <p className="text-sm text-amber-800">ตรวจสัดส่วน เวลา และลำดับ Picture ในพรอมป์ของคลิป</p>}
        {pendingUpdates.length > 0 && !resources.isLoading && (
          <p className="text-sm text-amber-800">
            รออัปเดต Ref {pendingUpdates.map(slot => `Picture ${slot.index} · ${slot.name}`).join(', ')}{' '}
            <button data-action="secondary" type="button" onClick={onImages} className="font-medium action-inline">เปิด Bible & Ref</button>
          </p>
        )}
        {!validLanguage && <p className="text-sm text-amber-800">
          ใช้ภาษาอังกฤษสำหรับคำกำกับในพรอมป์ และเก็บบทพูดไว้ในแท็ก <code>&lt;d&gt;…&lt;/d&gt;</code>
        </p>}
        {needed.length > 0 && !resources.isLoading && (
          <p className="text-sm text-amber-800">
            รอภาพ {needed.map(slot => `Picture ${slot.index} · ${slot.name}`).join(', ')}{' '}
            <button data-action="secondary" type="button" onClick={onImages} className="font-medium action-inline">เปิด Bible & Ref</button>
          </p>
        )}
        {unsupported.length > 0 && <p className="text-sm text-amber-800">
          Picture {unsupported.map(slot => slot.index).join(', ')} ต้องเป็น PNG, JPG หรือ WebP ขนาดไม่เกิน 10 MB ต่อภาพ
        </p>}
        {jobQuery.isError && <p role="alert" className="text-sm text-red-700">{runningHubMessage(jobQuery.error, 'โหลดสถานะวิดีโอไม่สำเร็จ')}</p>}
        {send.isError && <p role="alert" className="text-sm text-red-700">{runningHubMessage(send.error, 'ส่งวิดีโอไม่สำเร็จ')}</p>}
        {pending && <p role="status" className="text-sm text-blue-700">
          {job.status === 'queued' ? 'รอคิว RunningHub' : 'RunningHub กำลังสร้างวิดีโอ'}{job.taskId && ` · ${job.taskId}`}
        </p>}
        {job?.status === 'cancelled' && <p role="status" className="text-sm text-slate-600">ยกเลิกการสร้างวิดีโอแล้ว</p>}
        {job?.notice && <p className="text-sm text-amber-800">{job.notice}</p>}
        {job?.error && !send.isError && <p role="alert" className="text-sm text-red-700">{job.error}{job.taskId && ` · ${job.taskId}`}</p>}
        {playback?.status === 'failed' && <p className="text-sm text-red-600">เวอร์ชันนี้สร้างไม่สำเร็จ</p>}
        {playback?.status === 'cancelled' && <p className="text-sm text-slate-600">ยกเลิกการสร้างเวอร์ชันนี้แล้ว</p>}
        {(playback?.status === 'queued' || playback?.status === 'running') && (
          <p className="text-sm text-blue-600">{playback.status === 'queued' ? 'รอคิว' : 'กำลังสร้าง'}…</p>
        )}
        {!activeVideo && !pending && !send.isPending && !jobQuery.isLoading && !jobQuery.isError && !job && !playback && (
          <div className="grid min-h-32 place-content-center justify-items-center gap-2 rounded-xl bg-gray-50 p-4 text-center text-sm text-slate-500">
            <Icon name="play" className="size-5" />
            <p>วิดีโอจะแสดงที่นี่เมื่อสร้างเสร็จ</p>
          </div>
        )}
        {activeVideo && activeVideo.count > 1 && (
          <label className="flex flex-wrap items-center gap-2 text-xs">
            ผลลัพธ์
            <select className="rounded border px-2 py-1" value={outputIndex}
              onChange={event => setOutput({ jobId: activeVideo.id, index: Number(event.target.value) })}>
              {Array.from({ length: activeVideo.count }, (_, i) => <option key={i + 1} value={i + 1}>วิดีโอ {i + 1}</option>)}
            </select>
          </label>
        )}
        {footageJobs.flatMap(({ id, count }) => Array.from({ length: count }, (_, i) => (
          <RunningHubFootage key={`${id}:${i + 1}`} projectId={projectId} episodeNumber={episodeNumber} sceneCode={scene.sceneCode}
            clipCode={clip.clipCode} jobId={id} index={i + 1} resources={resources}
            visible={visible && id === videoJobId && i + 1 === outputIndex} onImages={onImages} />
        )))}
        <VideoHistoryTabs history={history} active={playback?.id ?? videoJobId} onSelect={id => {
          setSelectedId(id)
          setOutput(undefined)
        }} />
      </section>
    </div>
  )
}
