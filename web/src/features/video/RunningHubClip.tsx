import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useState } from 'react'
import { promptsApi } from '../../lib/api'
import type { Clip, Scene } from '../../lib/api'
import { exceedsPromptImageLimit, PROMPT_IMAGE_LIMIT_MESSAGE, supportedReferenceImage, validPictureSlots, videoDuration, videoRatio } from '../../../../src/utils/videoClipInputs'
import { isDramaClipDuration } from '../../../../src/utils/shortDrama'
import { usesLatinVideoPrompt, videoPromptShots } from '../../../../src/utils/videoPromptLanguage'
import { inspectImageWorkspace } from '../images/imageResourceStore'
import { referenceUpdateKey } from '../images/updateReferencePrompt'
import type { EpisodeImageResources } from '../images/useImageResources'
import { runningHubApi, runningHubCountsKey, runningHubMessage } from './runningHubApi'
import type { RunningHubSettings, VideoHistoryEntry } from './runningHubApi'
import { RunningHubFootage } from './RunningHubFootage'
import { buildSendFormData, clipImageSlots } from './clipReferences'
import { applySavedClipPrompt, refreshClipPrompts } from './clipPromptCache'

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
    <div className="space-y-2 border-t border-slate-100 pt-3">
      <p className="text-xs font-medium text-slate-500">ประวัติวิดีโอ ({history.length} เวอร์ชัน)</p>
      <div className="flex flex-wrap gap-1.5">
        {history.map(h => (
          <button key={h.id} type="button"
            onClick={() => onSelect(h.id)} aria-pressed={h.id === active}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors ${
              h.id === active
                ? 'border-blue-500 bg-blue-50 text-blue-700'
                : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
            }`}>
            {statusDot(h.status)}
            #{h.submitIndex}
            <span className="text-slate-400">v{h.promptVersion}</span>
            {h.videoCount > 1 && <span className="text-slate-400">·{h.videoCount}</span>}
          </button>
        ))}
      </div>
    </div>
  )
}

export function RunningHubClip(
{ projectId, episodeNumber, scene, clip, settings, resources, visible, onSetup, onImages, projectRatio, isOptimized }: {
  projectId: string; episodeNumber: number; scene: Scene; clip: Clip; settings?: RunningHubSettings; resources: EpisodeImageResources
  visible: boolean; projectRatio?: string; isOptimized?: boolean
  onSetup: () => void; onImages: () => void
}) {
  const qc = useQueryClient()
  const commentId = useId()
  const [comment, setComment] = useState('')
  const [selectedId, setSelectedId] = useState<string>()
  const [output, setOutput] = useState<{ jobId: string; index: number }>()
  const shots = videoPromptShots(clip.videoPrompt)
  const promptVersion = clip.promptVersion ?? 1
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
  const revise = useMutation({
    mutationKey: ['video-prompt-revision', scene.episodeId],
    mutationFn: async (sourceJobId: string | undefined) => {
      const { references } = await inspectImageWorkspace(projectId, Object.keys(resources.references))
      const readyReferenceKeys = Object.entries(references).flatMap(([key, ref]) =>
        ref.status === 'ready' && ref.refUpdated && supportedReferenceImage(ref.file.name, ref.file.size) ? [key] : [],
      )
      return promptsApi.reviseClip(scene._id, clip.clipCode, {
        comment: comment.trim(), promptVersion, sourceJobId, readyReferenceKeys,
      })
    },
    onSuccess: async updated => {
      await applySavedClipPrompt(qc, scene, clip.clipCode, promptVersion, updated)
      setComment('')
    },
    onError: () => { void refreshClipPrompts(qc, scene) },
  })
  const disabled = !configured || !validSlots || !validClip || !validLanguage || resources.isLoading ||
    needed.length > 0 || unsupported.length > 0 || pendingUpdates.length > 0 || pending || send.isPending || jobQuery.isLoading || updatingPrompt || revise.isPending
  const canRevise = shots.length > 0 && !!comment.trim() && !resources.isLoading && !jobQuery.isLoading && !pending && !send.isPending && !updatingPrompt && !revise.isPending

  return (
    <section aria-label={`RunningHub ${clip.clipCode}`} className="space-y-3 rounded-lg border bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">RunningHub</span>
        <button type="button" disabled={disabled} onClick={() => send.mutate()}
          className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-40">
          {send.isPending ? 'กำลังส่งพรอมป์และไฟล์อ้างอิง…' : 'Create Video'}
        </button>
      </div>
      <p className="text-xs text-slate-600">
        {ratio ?? 'ยังไม่พบสัดส่วนภาพ'} · {duration} วินาที · ภาพพร้อม {slots.length - needed.length - unsupported.length - pendingUpdates.length}/{slots.length}
      </p>
      {settings && !configured && <button type="button" onClick={onSetup} className="text-sm text-blue-700 underline">ตั้งค่า API Key และ Workflow ก่อนส่ง</button>}
      {tooManyImages && <p role="alert" className="text-sm text-red-700">{PROMPT_IMAGE_LIMIT_MESSAGE}</p>}
      {!tooManyImages && (!validSlots || !validClip) && <p className="text-sm text-amber-800">ตรวจสัดส่วน เวลา และลำดับ Picture ในพรอมป์ด้านบน</p>}
      {pendingUpdates.length > 0 && !resources.isLoading && (
        <p className="text-sm text-amber-800">
          รออัปเดต Ref {pendingUpdates.map(slot => `Picture ${slot.index} · ${slot.name}`).join(', ')}{' '}
          <button type="button" onClick={onImages} className="font-medium underline">เปิดขั้น 5</button>
        </p>
      )}
      {!validLanguage && <p className="text-sm text-amber-800">
        ใช้ภาษาอังกฤษสำหรับคำกำกับในพรอมป์ และเก็บบทพูดไว้ในแท็ก <code>&lt;d&gt;…&lt;/d&gt;</code>
      </p>}
      {needed.length > 0 && !resources.isLoading && (
        <p className="text-sm text-amber-800">
          รอภาพ {needed.map(slot => `Picture ${slot.index} · ${slot.name}`).join(', ')}{' '}
          <button type="button" onClick={onImages} className="font-medium underline">เปิดขั้น 5</button>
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
      <VideoHistoryTabs history={history} active={playback?.id ?? videoJobId} onSelect={id => {
        setSelectedId(id)
        setOutput(undefined)
      }} />
      {playback?.status === 'failed' && <p className="text-sm text-red-600">เวอร์ชันนี้สร้างไม่สำเร็จ</p>}
      {playback?.status === 'cancelled' && <p className="text-sm text-slate-600">ยกเลิกการสร้างเวอร์ชันนี้แล้ว</p>}
      {(playback?.status === 'queued' || playback?.status === 'running') && (
        <p className="text-sm text-blue-600">{playback.status === 'queued' ? 'รอคิว' : 'กำลังสร้าง'}…</p>
      )}
      {activeVideo && activeVideo.count > 1 && (
        <label className="flex items-center gap-2 text-xs">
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
      {clip.videoPrompt && (
        <form className="space-y-2 border-t pt-3" onSubmit={event => {
          event.preventDefault()
          if (canRevise) revise.mutate(fallback?.id)
        }}>
          <label htmlFor={commentId} className="block text-sm font-medium">คอมเมนต์เพื่อปรับพรอมป์</label>
          <textarea id={commentId} value={comment} maxLength={2000} rows={3} disabled={revise.isPending}
            onChange={event => setComment(event.target.value)}
            placeholder="เช่น ให้ตัวละครพูดเบาลง แล้วตัดเข้าภาพใกล้ตอนอีกคนชะงัก"
            className="w-full resize-y rounded-lg border px-3 py-2 text-sm disabled:opacity-50" />
          <button type="submit" disabled={!canRevise}
            className="rounded-lg bg-violet-700 px-3 py-2 text-sm font-medium text-white hover:bg-violet-800 disabled:opacity-40">
            {revise.isPending ? 'กำลังปรับพรอมป์…' : 'ส่งให้ AI ปรับพรอมป์'}
          </button>
          {revise.isPending && <p role="status" className="text-sm text-violet-800">AI กำลังปรับ Video Prompt จากคอมเมนต์…</p>}
          {revise.isSuccess && <p role="status" className="text-sm text-green-700">บันทึกพรอมป์ v{revise.data.promptVersion} แล้ว ดูบรรทัดที่เปลี่ยนในพรอมป์ด้านบน</p>}
          {revise.isError && <p role="alert" className="text-sm text-red-700">{runningHubMessage(revise.error, 'ปรับพรอมป์จากคอมเมนต์ไม่สำเร็จ')}</p>}
        </form>
      )}
    </section>
  )
}
