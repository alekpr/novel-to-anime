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

function syncVideoWork(job: VideoJob, clipCode: string) {
  if (job.status === 'queued' || job.status === 'running') {
    if (job.taskId && !activeVideoJobs.has(job.id)) {
      activeVideoJobs.set(job.id, trackAiWork({ label: `RunningHub กำลังสร้าง ${clipCode}`, cancel: () => cancelVideo(job.id) }))
    }
  } else {
    activeVideoJobs.get(job.id)?.()
    activeVideoJobs.delete(job.id)
  }
}

function cancelVideo(jobId: string) {
  const existing = videoCancellations.get(jobId)
  if (existing) return existing
  const cancel = api.post<{ job: VideoJob }>(`/runninghub/jobs/${jobId}/cancel`)
    .then(({ data }) => syncVideoWork(data.job, ''))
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
    if (data.job) syncVideoWork(data.job, clipCode)
    return data
  }),
  getHistory: (sceneId: string, clipCode: string) =>
    api.get<{ history: VideoHistoryEntry[] }>(`${clipUrl(sceneId, clipCode)}/history`).then(response => response.data.history),
  send: (sceneId: string, clipCode: string, body: FormData) => {
    const request = api.post<{ job: VideoJob }>(clipUrl(sceneId, clipCode), body).then(({ data }) => {
      syncVideoWork(data.job, clipCode)
      return data
    })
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
