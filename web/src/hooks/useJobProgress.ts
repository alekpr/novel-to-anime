import { useQuery } from '@tanstack/react-query'
import { finishAiJob, isActiveJob, jobsApi } from '../lib/api'
import type { Job } from '../lib/api'

export function useJobProgress(jobId: string | null): Job | null {
  const status = useQuery({
    queryKey: ['job', jobId],
    queryFn: async () => {
      const job = await jobsApi.get(jobId!)
      if (!isActiveJob(job)) finishAiJob(job._id)
      return job
    },
    enabled: !!jobId,
    refetchInterval: ({ state }) =>
      state.data && !isActiveJob(state.data) ? false : 1000,
  })

  if (!jobId) return null
  return status.data ?? {
    _id: jobId, stage: '', projectId: '', createdAt: '', progress: 0,
    status: status.isError ? 'failed' : 'queued',
    error: status.isError ? 'โหลดสถานะงานไม่ได้' : undefined,
  }
}
