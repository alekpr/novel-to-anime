import type { ImageResource } from '../images/imageResourceStore'
import { SceneReferenceThumbnail } from './SceneReferenceThumbnail'
import { readySceneReference, sceneAttachedReferences } from './sceneReferenceSelection'

const roleLabels = { character: 'ตัวละคร', location: 'สถานที่', prop: 'สิ่งของ', extra: 'ภาพเพิ่มเติม' }

export function AttachedReferenceStatus({ reference }: { reference?: ImageResource }) {
  const pending = reference?.status === 'ready' && !reference.refUpdated
  if (readySceneReference(reference)) return null
  return <span className="text-xs font-medium text-amber-800" title="ตรวจ Ref ใน Bible &amp; Ref">
    {pending ? 'รออัปเดต Ref' : 'Ref ยังไม่พร้อม'}
  </span>
}

export function SceneAttachedReferences({ images }: { images: ReturnType<typeof sceneAttachedReferences>['images'] }) {
  return (
    <ul className="flex flex-wrap gap-1.5">
      {images.map(({ id, name, role, reference }) => (
        <li key={id} className="flex max-w-full min-w-0 items-center gap-2 rounded-lg bg-gray-50 py-1.5 pr-2.5 pl-1.5">
          <SceneReferenceThumbnail name={name} reference={reference?.status === 'ready' ? reference : undefined} compact />
          <div className="order-2 min-w-0 leading-tight">
            <p className="truncate text-xs font-medium text-ink" title={name}>{name}</p>
            <div className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5">
              {role && <span className="text-xs text-gray-500">{roleLabels[role]}</span>}
              <AttachedReferenceStatus reference={reference} />
            </div>
          </div>
        </li>
      ))}
    </ul>
  )
}
