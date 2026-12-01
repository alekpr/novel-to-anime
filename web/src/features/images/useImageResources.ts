import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { EpisodeStatusResult } from '../../hooks/useEpisodeStatus'
import { charactersApi, locationsApi, propsApi, referenceImagesApi } from '../../lib/api'
import { characterImageKey, locationImageKey, outfitImageKeys, propImageKey } from '../../../../src/utils/imageReferenceKeys'
export { characterImageKey, locationImageKey, outfitImageKeys, propImageKey }
import {
  chooseImageReference, chooseImageWorkspace, grantImageAccess, inspectImageWorkspace,
  supportsImageFolders, unlinkImageReference,
} from './imageResourceStore'

export function useImageResources(projectId: string, bible: EpisodeStatusResult['bible'] | undefined, enabled: boolean) {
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
    ...chars.flatMap(char => char.outfits?.length ? outfitImageKeys(char) : [characterImageKey(char._id)]),
    ...locs.map(loc => locationImageKey(loc._id)),
    ...props.map(p => propImageKey(p._id)),
  ].sort()
  const queryPrefix = ['image-workspace', projectId]
  const query = useQuery({
    queryKey: [...queryPrefix, keys],
    queryFn: async () => {
      const [local, server] = await Promise.all([
        supportsImageFolders ? inspectImageWorkspace(projectId, keys) : Promise.resolve({
          workspace: undefined, images: undefined, folderStatus: 'none' as const,
          footagesStatus: 'none' as const, references: {},
        }),
        referenceImagesApi.list(projectId),
      ])
      return {
        ...local,
        references: {
          ...local.references,
          ...Object.fromEntries(server.filter(asset => keys.includes(asset.key)).map(asset => [asset.key, {
            status: 'ready' as const, source: 'server' as const, name: asset.name,
            url: asset.url, assetId: asset.id,
          }])),
        },
      }
    },
    enabled,
    refetchInterval: query => query.state.data?.workspace ? 3000 : false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  })

  const data = query.data
  const workspace = data?.workspace
  const references = data?.references ?? {}
  const ready = keys.filter(key => references[key]?.status === 'ready').length
  const missing = keys.filter(key => references[key]?.status === 'missing').length
  const listsReady = !!allChars && !!allLocs && !!bible &&
    chars.length === bible.characterIds.length && locs.length === bible.locationIds.length
  const complete = listsReady && keys.length > 0 && ready === keys.length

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
          message: name === 'InvalidModificationError'
            ? 'โฟลเดอร์นี้ผูกกับโปรเจกต์อื่นแล้ว กรุณาเลือกหรือสร้างโฟลเดอร์งานของโปรเจกต์นี้'
            : name === 'NotAllowedError' || name === 'SecurityError'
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
    projectId, chars, locs, props, total: keys.length, ready, missing, complete, references,
    supported: supportsImageFolders,
    isLoading: enabled && ((!!bible && ((!allChars && !charsFailed) || (!allLocs && !locsFailed))) || query.isLoading),
    loadFailed: charsFailed || locsFailed || propsFailed || query.isError,
    folderName: workspace?.folder.name,
    workspaceId: workspace?.workspaceId,
    folderStatus: data?.folderStatus ?? 'none',
    footagesStatus: data?.footagesStatus ?? 'none',
    canAttach: !!data?.images,
    busy, error,
    selectFolder: (name?: string) => run('folder', () => chooseImageWorkspace(projectId, name)),
    reconnectFolder: () => workspace && run('folder', () => grantImageAccess(workspace.folder, 'read')),
    restoreImagesFolder: () => workspace && run('folder', async () => {
      await grantImageAccess(workspace.folder, 'readwrite')
      await workspace.folder.getDirectoryHandle('Images', { create: true })
      await workspace.folder.getDirectoryHandle('Footages', { create: true })
    }),
    enableFootages: () => workspace && run('footages', async () => {
      await grantImageAccess(workspace.folder, 'readwrite')
      await workspace.folder.getDirectoryHandle('Footages', { create: true })
    }),
    selectImage: (key: string) => data?.images && run(key, async () => {
      const file = await chooseImageReference(projectId, key, data.images!)
      if (file) await referenceImagesApi.upload(projectId, key, file)
    }),
    removeImage: (key: string) => run(key, async () => {
      const reference = references[key]
      if (reference?.status === 'ready' && reference.source === 'server') await referenceImagesApi.delete(projectId, reference.assetId)
      await unlinkImageReference(projectId, key)
    }),
    reconnectImage: (key: string) => workspace?.references[key] && run(key, () => grantImageAccess(workspace.references[key], 'read')),
  }
}

export type EpisodeImageResources = ReturnType<typeof useImageResources>
