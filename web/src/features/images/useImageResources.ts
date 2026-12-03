import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { EpisodeStatusResult } from '../../hooks/useEpisodeStatus'
import { charactersApi, locationsApi, propsApi } from '../../lib/api'
import { characterImageKey, characterReferenceKeys, locationImageKey, outfitImageKeys, previousCharacterReferenceKeys, propImageKey } from '../../../../src/utils/imageReferenceKeys'
export { characterImageKey, locationImageKey, outfitImageKeys, propImageKey }
import {
  chooseImageReference, chooseImageWorkspace, copyImageReferenceLinks, grantImageAccess, inspectImageWorkspace, reconnectImageWorkspace,
  supportsImageFolders, unlinkImageReference,
} from './imageResourceStore'

export function useImageResources(projectId: string, bible: EpisodeStatusResult['bible'] | undefined, enabled: boolean, includeBibleCatalog = false) {
  const qc = useQueryClient()
  const operation = useRef(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ target: string; message: string } | null>(null)
  const { data: allChars, isError: charsFailed } = useQuery({
    queryKey: ['characters', projectId],
    queryFn: () => charactersApi.list(projectId),
    enabled: enabled && !!bible,
  })
  const { data: allLocs, isError: locsFailed } = useQuery({
    queryKey: ['locations', projectId],
    queryFn: () => locationsApi.list(projectId),
    enabled: enabled && !!bible,
  })
  const { data: allProps, isError: propsFailed } = useQuery({
    queryKey: ['props', projectId],
    queryFn: () => propsApi.list(projectId),
    enabled: enabled && !!bible,
  })

  const chars = (allChars ?? []).filter(char => bible?.characterIds.includes(char._id))
  const locs = (allLocs ?? []).filter(loc => bible?.locationIds.includes(loc._id))
  const props = allProps ?? []
  const keys = [
    ...chars.flatMap(characterReferenceKeys),
    ...locs.map(loc => locationImageKey(loc._id)),
    ...props.filter(p => !p.referenceOnly).map(p => propImageKey(p._id)),
  ].sort()
  const workspaceKeys = [...new Set([
    ...keys, ...props.filter(p => p.referenceOnly).map(p => propImageKey(p._id)),
    ...(includeBibleCatalog ? (allChars ?? []).flatMap(characterReferenceKeys) : []),
    ...(includeBibleCatalog ? (allChars ?? []) : chars).flatMap(previousCharacterReferenceKeys),
    ...(includeBibleCatalog ? (allLocs ?? []).map(loc => locationImageKey(loc._id)) : []),
  ])].sort()
  const queryPrefix = ['image-workspace', projectId]
  const query = useQuery({
    queryKey: [...queryPrefix, workspaceKeys],
    queryFn: async () => {
      const state = await inspectImageWorkspace(projectId, workspaceKeys)
      const fallbacks = (includeBibleCatalog ? allChars ?? [] : chars).flatMap(char => {
        if (!char.singleImageReference) return []
        const [to] = characterReferenceKeys(char)
        if (state.workspace?.references[to] || state.workspace?.referenceSelections?.[to]) return []
        const from = previousCharacterReferenceKeys(char).find(key => state.references[key]?.status === 'ready')
        return from ? [{ from, to }] : []
      })
      if (!fallbacks.length) return state
      await copyImageReferenceLinks(projectId, fallbacks)
      return inspectImageWorkspace(projectId, workspaceKeys)
    },
    enabled: enabled && supportsImageFolders,
    refetchInterval: query => query.state.data?.workspace ? 3000 : false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  })

  const data = query.data
  const workspace = data?.workspace
  const references = data?.references ?? {}
  const attached = keys.filter(key => references[key]?.status === 'ready')
  const ready = attached.filter(key => {
    const reference = references[key]
    return reference?.status === 'ready' && reference.refUpdated
  }).length
  const pendingUpdates = attached.length - ready
  const missing = keys.filter(key => references[key]?.status === 'missing').length
  const listsReady = !!allChars && !!allLocs && !!bible &&
    chars.length === bible.characterIds.length && locs.length === bible.locationIds.length
  const complete = listsReady && keys.length > 0 && ready === keys.length && data?.folderStatus === 'ready'

  async function run(target: string, action: () => Promise<void>) {
    if (operation.current) return false
    operation.current = true
    setBusy(target)
    setError(null)
    try {
      await action()
      return true
    } catch (error) {
      const name = error instanceof DOMException ? error.name : ''
      if (name !== 'AbortError') {
        setError({
          target,
          message: name === 'NotAllowedError' || name === 'SecurityError'
            ? 'เปิดไฟล์หรือโฟลเดอร์ไม่ได้ กรุณาอนุญาตให้เบราว์เซอร์เข้าถึง หรือลองเลือกใหม่'
            : 'บันทึกการเชื่อมโยงไม่สำเร็จ กรุณาตรวจไฟล์หรือโฟลเดอร์แล้วลองอีกครั้ง',
        })
      }
      return false
    } finally {
      await qc.invalidateQueries({ queryKey: queryPrefix })
      operation.current = false
      setBusy(null)
    }
  }

  return {
    projectId, chars, locs, props, catalogChars: allChars ?? [], catalogLocs: allLocs ?? [],
    total: keys.length, ready, pendingUpdates, missing, complete, references,
    supported: supportsImageFolders,
    isLoading: enabled && ((!!bible && ((!allChars && !charsFailed) || (!allLocs && !locsFailed) || (!allProps && !propsFailed))) || query.isLoading),
    loadFailed: charsFailed || locsFailed || propsFailed || query.isError,
    folderName: workspace?.folder.name,
    workspaceId: workspace?.workspaceId,
    folderStatus: data?.folderStatus ?? 'none',
    needsReconnect: !!workspace && (data?.folderStatus === 'permission' || Object.values(references).some(ref => ref.status === 'permission')),
    footagesStatus: data?.footagesStatus ?? 'none',
    canAttach: !!data?.images,
    busy, error,
    selectFolder: (name?: string) => run('folder', () => chooseImageWorkspace(projectId, name)),
    reconnectFolder: () => workspace && run('folder', () => reconnectImageWorkspace(projectId, workspace)),
    restoreImagesFolder: () => workspace && run('folder', async () => {
      await grantImageAccess(workspace.folder, 'readwrite')
      await workspace.folder.getDirectoryHandle('Images', { create: true })
      await workspace.folder.getDirectoryHandle('Footages', { create: true })
    }),
    enableFootages: () => workspace && run('footages', async () => {
      await grantImageAccess(workspace.folder, 'readwrite')
      await workspace.folder.getDirectoryHandle('Footages', { create: true })
    }),
    selectImage: (key: string) => data?.images && run(key, () => chooseImageReference(projectId, key, data.images!)),
    removeImage: (key: string) => run(key, () => unlinkImageReference(projectId, key)),
    reconnectImage: (key: string) => workspace?.references[key] && run(key, () => grantImageAccess(workspace.references[key], 'read')),
  }
}

export type EpisodeImageResources = ReturnType<typeof useImageResources>
