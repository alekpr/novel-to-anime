type AccessMode = 'read' | 'readwrite'

type LocalHandle<T> = T & {
  queryPermission(options: { mode: AccessMode }): Promise<PermissionState>
  requestPermission(options: { mode: AccessMode }): Promise<PermissionState>
}

export type ImageWorkspace = {
  folder: LocalHandle<FileSystemDirectoryHandle>
  references: Record<string, LocalHandle<FileSystemFileHandle>>
  referenceSelections?: Record<string, string>
  updatedReferences?: Record<string, string>
  workspaceId?: string
  footageNames?: Record<string, string>
}

export type ImageResource = { name: string } & (
  { status: 'ready'; file: File; revision: string; refUpdated: boolean } | { status: 'missing' | 'permission' | 'unavailable' }
)

export type ImageWorkspaceStatus = {
  workspace: ImageWorkspace | undefined
  images: FileSystemDirectoryHandle | undefined
  folderStatus: 'none' | 'ready' | 'missing' | 'permission' | 'unavailable'
  footagesStatus: 'none' | 'ready' | 'missing' | 'permission' | 'unavailable'
  references: Record<string, ImageResource>
}

type LocalPickers = Window & {
  showDirectoryPicker?: (options: { mode: AccessMode; id: string }) => Promise<ImageWorkspace['folder']>
  showOpenFilePicker?: (options: {
    id: string
    startIn: FileSystemDirectoryHandle
    excludeAcceptAllOption: boolean
    types: { description: string; accept: Record<string, string[]> }[]
  }) => Promise<LocalHandle<FileSystemFileHandle>[]>
}

const storeName = 'workspaces'
let snapshotsRemoved = false
const pickers = window as LocalPickers
export const supportsImageFolders = !!(pickers.showDirectoryPicker && pickers.showOpenFilePicker)

function openStore() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('novel-image-resources', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    request.onsuccess = () => {
      const database = request.result
      if (snapshotsRemoved) {
        resolve(database)
        return
      }
      // Remove snapshots created by the previous version while keeping saved handles.
      const cleanup = database.transaction(storeName, 'readwrite')
      const cursor = cleanup.objectStore(storeName).openCursor()
      cursor.onsuccess = () => {
        const entry = cursor.result
        if (!entry) return
        const value = entry.value
        if (value && 'referenceSnapshots' in value) {
          delete value.referenceSnapshots
          entry.update(value)
        }
        entry.continue()
      }
      cleanup.oncomplete = () => { snapshotsRemoved = true; resolve(database) }
      cleanup.onabort = () => { database.close(); reject(cleanup.error) }
    }
    request.onerror = () => reject(request.error)
  })
}

async function withStore<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore, setResult: (result: T) => void) => void,
) {
  const database = await openStore()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(storeName, mode)
      let result: T
      transaction.oncomplete = () => resolve(result)
      transaction.onabort = () => reject(transaction.error)
      operation(transaction.objectStore(storeName), value => { result = value })
    })
  } finally {
    database.close()
  }
}

export function getWorkspace(projectId: string) {
  return withStore<ImageWorkspace | undefined>('readonly', (store, finish) => {
    const request = store.get(projectId)
    request.onsuccess = () => finish(request.result)
  })
}

export function updateWorkspace(projectId: string, change: (stored?: ImageWorkspace) => ImageWorkspace | undefined) {
  return withStore<void>('readwrite', store => {
    const request = store.get(projectId)
    request.onsuccess = () => {
      const workspace = change(request.result)
      if (workspace) store.put(workspace, projectId)
    }
  })
}

export function deleteImageWorkspace(projectId: string) {
  return withStore<void>('readwrite', store => { store.delete(projectId) })
}

export async function chooseResourceDeletionParent(projectId: string, workspace: ImageWorkspace) {
  if (!pickers.showDirectoryPicker) throw new Error('เบราว์เซอร์นี้ไม่รองรับการเลือกโฟลเดอร์')
  const parent = await pickers.showDirectoryPicker({ id: 'project-resource-delete-parent', mode: 'readwrite' })
  let candidate: FileSystemDirectoryHandle
  try { candidate = await parent.getDirectoryHandle(workspace.folder.name) }
  catch { throw new Error(`ไม่พบโฟลเดอร์ ${workspace.folder.name} ในโฟลเดอร์ที่เลือก`) }
  if (!await candidate.isSameEntry(workspace.folder)) throw new Error('โฟลเดอร์ที่เลือกไม่ใช่ตำแหน่งของ Resources โปรเจกต์นี้')
  const workspaces = await withStore<{ keys: IDBValidKey[]; values: ImageWorkspace[] }>('readonly', (store, finish) => {
    const keys = store.getAllKeys()
    const values = store.getAll()
    values.onsuccess = () => finish({ keys: keys.result, values: values.result })
  })
  for (let i = 0; i < workspaces.values.length; i++) {
    if (workspaces.keys[i] !== projectId && workspaces.values[i]?.folder && await candidate.isSameEntry(workspaces.values[i].folder)) {
      throw new Error('โฟลเดอร์นี้เชื่อมกับโปรเจกต์อื่นด้วย จึงไม่สามารถลบจากหน้านี้ได้')
    }
  }
  return parent
}

export async function removeResourceFolder(parent: FileSystemDirectoryHandle, workspace: ImageWorkspace) {
  const current = await parent.getDirectoryHandle(workspace.folder.name)
  if (!await current.isSameEntry(workspace.folder)) throw new Error('โฟลเดอร์เปลี่ยนไป จึงไม่ได้ลบ')
  await parent.removeEntry(workspace.folder.name, { recursive: true })
}

function referenceStamp(workspace: ImageWorkspace, key: string, file: File) {
  return JSON.stringify([workspace.referenceSelections?.[key], file.name, file.size, file.lastModified])
}

export function setImageRefUpdated(projectId: string, key: string, workspace: ImageWorkspace, file: File, updated: boolean) {
  return updateWorkspace(projectId, stored => {
    if (!stored?.references[key] || stored.workspaceId !== workspace.workspaceId ||
        stored.referenceSelections?.[key] !== workspace.referenceSelections?.[key]) return
    const updatedReferences = { ...stored.updatedReferences }
    if (updated) updatedReferences[key] = referenceStamp(workspace, key, file)
    else delete updatedReferences[key]
    return { ...stored, updatedReferences }
  })
}

function accessStatus(error: unknown): 'missing' | 'permission' | 'unavailable' {
  if (error instanceof DOMException) {
    if (error.name === 'NotFoundError' || error.name === 'TypeMismatchError') return 'missing'
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') return 'permission'
  }
  return 'unavailable'
}

async function inspectFolder(folder: ImageWorkspace['folder']): Promise<Pick<ImageWorkspaceStatus, 'folderStatus' | 'images'>> {
  try {
    if (await folder.queryPermission({ mode: 'read' }) !== 'granted') return { folderStatus: 'permission', images: undefined }
    return { folderStatus: 'ready', images: await folder.getDirectoryHandle('Images') }
  } catch (error) {
    return { folderStatus: accessStatus(error), images: undefined }
  }
}

export async function inspectImageWorkspace(projectId: string, keys: readonly string[]): Promise<ImageWorkspaceStatus> {
  const workspace = await getWorkspace(projectId)
  if (!workspace) return { workspace, images: undefined, folderStatus: 'none', footagesStatus: 'none', references: {} }

  const [folder, footagesStatus, references] = await Promise.all([
    inspectFolder(workspace.folder),
    inspectFootages(workspace.folder),
    Promise.all(keys.flatMap(key => {
      const handle = workspace.references[key]
      if (!handle) return []
      return (async (): Promise<[string, ImageResource]> => {
        try {
          const file = await handle.getFile()
          const revision = referenceStamp(workspace, key, file)
          return [key, { status: 'ready', name: handle.name, file, revision,
            refUpdated: workspace.updatedReferences?.[key] === revision }]
        } catch (error) {
          return [key, { status: accessStatus(error), name: handle.name }]
        }
      })()
    })),
  ])
  return { workspace, ...folder, footagesStatus, references: Object.fromEntries(references) }
}

async function inspectFootages(folder: ImageWorkspace['folder']): Promise<ImageWorkspaceStatus['footagesStatus']> {
  try {
    if (await folder.queryPermission({ mode: 'readwrite' }) !== 'granted') return 'permission'
    await folder.getDirectoryHandle('Footages', { create: true })
    return 'ready'
  } catch (error) {
    return accessStatus(error)
  }
}

export async function chooseImageWorkspace(projectId: string, newFolderName?: string) {
  const parent = await pickers.showDirectoryPicker!({ id: 'project-image-workspace', mode: 'readwrite' })
  const folder = newFolderName
    ? await parent.getDirectoryHandle(newFolderName, { create: true }) as ImageWorkspace['folder']
    : parent
  await folder.getDirectoryHandle('Images', { create: true })
  await folder.getDirectoryHandle('Footages', { create: true })
  const saved = await getWorkspace(projectId)
  const sameFolder = saved ? await saved.folder.isSameEntry(folder) : false
  await updateWorkspace(projectId, stored => ({
    folder, references: stored?.references ?? {}, workspaceId: sameFolder && stored?.workspaceId ? stored.workspaceId : crypto.randomUUID(),
    referenceSelections: stored?.referenceSelections,
    ...(sameFolder && { footageNames: stored?.footageNames, updatedReferences: stored?.updatedReferences }),
  }))
}

export async function chooseImageReference(projectId: string, key: string, images: FileSystemDirectoryHandle) {
  const [handle] = await pickers.showOpenFilePicker!({
    id: 'project-reference-image',
    startIn: images,
    excludeAcceptAllOption: true,
    types: [{ description: 'ไฟล์ภาพ', accept: {
      'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'], 'image/webp': ['.webp'],
      'image/avif': ['.avif'], 'image/gif': ['.gif'], 'image/bmp': ['.bmp'],
    } }],
  })
  if (!handle) return
  await handle.getFile()
  await updateWorkspace(projectId, stored => stored && ({
    ...stored, references: { ...stored.references, [key]: handle },
    referenceSelections: { ...stored.referenceSelections, [key]: crypto.randomUUID() },
  }))
}

export function unlinkImageReference(projectId: string, key: string) {
  return updateWorkspace(projectId, stored => {
    if (!stored) return
    const references = { ...stored.references }
    const referenceSelections = { ...stored.referenceSelections }
    const updatedReferences = { ...stored.updatedReferences }
    delete references[key]
    // Retain a selection marker so a previously merged image is not linked again after unlinking it.
    referenceSelections[key] = crypto.randomUUID()
    delete updatedReferences[key]
    return { ...stored, references, referenceSelections, updatedReferences }
  })
}

export function copyImageReferenceLinks(projectId: string, mappings: readonly { from: string; to: string }[]) {
  return updateWorkspace(projectId, stored => {
    if (!stored) return
    const references = { ...stored.references }
    const referenceSelections = { ...stored.referenceSelections }
    for (const { from, to } of mappings) {
      if (!references[from] || references[to] || referenceSelections[to]) continue
      references[to] = references[from]
      referenceSelections[to] = crypto.randomUUID()
    }
    return { ...stored, references, referenceSelections }
  })
}

export async function grantImageAccess(handle: ImageWorkspace['folder'] | ImageWorkspace['references'][string], mode: AccessMode) {
  if (await handle.requestPermission({ mode }) !== 'granted') {
    throw new DOMException('File access declined', 'NotAllowedError')
  }
}

// Recover handles through the authorized directory without duplicating the files.
export async function reconnectImageWorkspace(projectId: string, workspace: ImageWorkspace) {
  await grantImageAccess(workspace.folder, 'readwrite')
  const replacements: Record<string, ImageWorkspace['references'][string]> = {}
  await Promise.all(Object.entries(workspace.references).map(async ([key, original]) => {
    try {
      const path = await workspace.folder.resolve(original)
      if (!path?.length) return
      let directory: FileSystemDirectoryHandle = workspace.folder
      for (const segment of path.slice(0, -1)) directory = await directory.getDirectoryHandle(segment)
      const recovered = await directory.getFileHandle(path[path.length - 1]) as ImageWorkspace['references'][string]
      if (await recovered.isSameEntry(original)) {
        await recovered.getFile()
        replacements[key] = recovered
      }
    } catch {
      // Files outside the folder, moved files and denied files remain individually relinkable.
    }
  }))
  await updateWorkspace(projectId, stored => {
    if (!stored || stored.workspaceId !== workspace.workspaceId) return stored
    const references = { ...stored.references }
    for (const [key, handle] of Object.entries(replacements)) {
      if (stored.referenceSelections?.[key] === workspace.referenceSelections?.[key]) references[key] = handle
    }
    return { ...stored, references }
  })
}
