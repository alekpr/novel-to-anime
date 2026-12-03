import { isAxiosError } from 'axios'
import api from '../../lib/api'
import { trackAiWork } from '../../lib/aiWork'
export type RunningHubSettings = {
  keySet: boolean
  workflowId: string
  connection: 'untested' | 'connected' | 'failed'
  connectionMessage?: string
}
export type VideoJob = {
  id: string
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  taskId?: string
  error?: string
  notice?: string
  videos: string[]
}

const clipUrl = (sceneId: string, clipCode: string) =>
  `/scenes/${sceneId}/clips/${encodeURIComponent(clipCode)}/runninghub`

const activeVideoJobs = new Map<string, () => void>()
const videoCancellations = new Map<string, Promise<void>>()
const queueClips = new Map<string, { activeJob?: VideoJob }>()

function clearVideoWork(jobId: string) {
  activeVideoJobs.get(jobId)?.()
  activeVideoJobs.delete(jobId)
}

function syncVideoWork(job: VideoJob, sceneId: string, clipCode: string) {
  const owner = queueClips.get(clipUrl(sceneId, clipCode))
  const pending = job.status === 'queued' || job.status === 'running'
  if (owner) {
    if (pending) owner.activeJob = job
    else if (owner.activeJob?.id === job.id) owner.activeJob = undefined
    clearVideoWork(job.id)
  } else if (pending) {
    if (job.taskId && !activeVideoJobs.has(job.id)) {
      activeVideoJobs.set(job.id, trackAiWork({ label: `RunningHub กำลังสร้าง ${clipCode}`, cancel: () => cancelVideo(job.id) }))
    }
  } else {
    clearVideoWork(job.id)
  }
}

function trackQueuedClip(sceneId: string, clipCode: string) {
  const key = clipUrl(sceneId, clipCode)
  const owner: { activeJob?: VideoJob } = {}
  queueClips.set(key, owner)
  return () => {
    if (queueClips.get(key) !== owner) return
    queueClips.delete(key)
    // If polling stops before RunningHub finishes, the clip remains independently cancellable.
    if (owner.activeJob) syncVideoWork(owner.activeJob, sceneId, clipCode)
  }
}

function cancelVideo(jobId: string) {
  const existing = videoCancellations.get(jobId)
  if (existing) return existing
  const cancel = api.post<{ job: VideoJob }>(`/runninghub/jobs/${jobId}/cancel`)
    .then(({ data }) => {
      if (data.job.status === 'queued' || data.job.status === 'running') return
      for (const owner of queueClips.values()) {
        if (owner.activeJob?.id === data.job.id) owner.activeJob = undefined
      }
      clearVideoWork(data.job.id)
    })
    .finally(() => videoCancellations.delete(jobId))
  videoCancellations.set(jobId, cancel)
  return cancel
}

export const runningHubSettingsKey = ['runninghub-settings']
export const runningHubCountsKey = (episodeId: string) => ['runninghub-counts', episodeId]

export type VideoHistoryEntry = {
  id: string
  promptVersion: number
  submitIndex: number
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  videoCount: number
  createdAt: string
}

export const runningHubApi = {
  settings: () => api.get<RunningHubSettings>('/runninghub/settings').then(response => response.data),
  saveSettings: (input: { apiKey?: string; workflowId: string }) =>
    api.put<RunningHubSettings>('/runninghub/settings', input).then(response => response.data),
  test: () => api.post<RunningHubSettings>('/runninghub/test').then(response => response.data),
  getCounts: (episodeId: string) => api.get<{ counts: Record<string, number> }>(`/episodes/${episodeId}/runninghub/counts`).then(response => response.data.counts),
  getJob: (sceneId: string, clipCode: string) => api.get<{ job: VideoJob | null }>(clipUrl(sceneId, clipCode)).then(({ data }) => {
    if (data.job) syncVideoWork(data.job, sceneId, clipCode)
    return data
  }),
  getHistory: (sceneId: string, clipCode: string) =>
    api.get<{ history: VideoHistoryEntry[] }>(`${clipUrl(sceneId, clipCode)}/history`).then(response => response.data.history),
  trackQueuedClip,
  send: (sceneId: string, clipCode: string, body: FormData) => {
    const url = clipUrl(sceneId, clipCode)
    const request = api.post<{ job: VideoJob }>(url, body).then(({ data }) => {
      syncVideoWork(data.job, sceneId, clipCode)
      return data
    })
    if (queueClips.has(url)) return request
    const done = trackAiWork({ label: `กำลังส่ง ${clipCode} ไป RunningHub`, cancel: async () => {
      const response = await request.catch(() => undefined)
      if (response) await cancelVideo(response.job.id)
    } })
    return request.finally(done)
  },
  cancelVideo,
}

export function runningHubMessage(error: unknown, fallback: string) {
  return isAxiosError<{ error?: string }>(error) ? error.response?.data?.error || fallback
    : error instanceof Error ? error.message : fallback
}
