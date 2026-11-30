import type { QueryClient } from '@tanstack/react-query'
import type { Clip, Scene } from '../../lib/api'

export function refreshClipPrompts(queryClient: QueryClient, scene: Scene) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ['scene-clips', scene._id] }),
    queryClient.invalidateQueries({ queryKey: ['scenes', scene.episodeId] }),
  ])
}

export async function applySavedClipPrompt(queryClient: QueryClient, scene: Scene, clipCode: string, baseVersion: number,
  saved: Pick<Clip, 'videoPrompt' | 'promptVersion' | 'promptRevision' | 'referenceSlots'>) {
  const clipKey = ['scene-clips', scene._id]
  const scenesKey = ['scenes', scene.episodeId]
  await Promise.all([
    queryClient.cancelQueries({ queryKey: clipKey }),
    queryClient.cancelQueries({ queryKey: scenesKey }),
  ])
  const updateClips = (clips: Clip[]) => clips.map(clip =>
    clip.clipCode === clipCode && (clip.promptVersion ?? 1) === baseVersion && !clip.stale
      ? { ...clip, ...saved } : clip,
  )
  queryClient.setQueryData<{ clips: Clip[] }>(clipKey, old => old && { ...old, clips: updateClips(old.clips) })
  queryClient.setQueryData<Scene[]>(scenesKey, old => old?.map(item =>
    item._id === scene._id && item.clips ? { ...item, clips: updateClips(item.clips) } : item,
  ))
  await refreshClipPrompts(queryClient, scene)
}
