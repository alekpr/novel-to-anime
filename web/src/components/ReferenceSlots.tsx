import type { Clip } from '../lib/api'
import { exceedsPromptImageLimit, MAX_REFERENCE_AUDIOS, MAX_REFERENCE_IMAGES, PROMPT_IMAGE_LIMIT_MESSAGE, supportedReferenceImage } from '../../../src/utils/videoClipInputs'
import type { EpisodeImageResources } from '../features/images/useImageResources'
import { SceneReferenceThumbnail } from '../features/shots/SceneReferenceThumbnail'
import { clipAudioSlots, clipImageSlots } from '../features/video/clipReferences'

const roleLabel = { character: 'ตัวละคร', location: 'สถานที่', prop: 'พร็อพ', extra: 'ภาพอ้างอิงอื่น ๆ' }

export function ReferenceSlots({ clip, resources, showImagePreviews }: {
  clip: Clip; resources: EpisodeImageResources; showImagePreviews?: boolean
}) {
  const images = clipImageSlots(clip, resources)
  const tooManyImages = exceedsPromptImageLimit(clip.videoPrompt, images.length)
  const { attached, missing, overLimit, unassigned } = clipAudioSlots(clip, resources)
  if (!images.length && !attached.length && !missing.length && !unassigned.length && !tooManyImages) return null
  return (
    <div className="space-y-2 rounded border bg-gray-50 p-3 text-xs text-gray-700">
      <p className="font-medium">ไฟล์อ้างอิงที่ต้องแนบตามลำดับ</p>
      {images.length > 0 && <p>ภาพอ้างอิง {images.length}/{MAX_REFERENCE_IMAGES} รูป</p>}
      {tooManyImages && <p role="alert" className="text-red-700">{PROMPT_IMAGE_LIMIT_MESSAGE}</p>}
      {images.length > 0 && (
        <ol className="space-y-1" aria-label="ภาพอ้างอิง">
          {images.map(({ index, name, role, key }) => {
            const ref = key ? resources.references[key] : undefined
            const status = resources.isLoading ? 'กำลังตรวจไฟล์' : ref?.status !== 'ready'
              ? 'ยังไม่ได้แนบ' : !supportedReferenceImage(ref.file.name, ref.file.size) ? 'ไฟล์ภาพไม่รองรับ'
                : ref.refUpdated ? 'พร้อมแนบ' : 'รออัปเดต Ref'
            return (
              <li key={index} className={showImagePreviews ? 'flex items-center gap-2' : undefined}>
                {showImagePreviews && ref?.status === 'ready' && (
                  <span className="flex shrink-0">
                    <SceneReferenceThumbnail name={`Picture ${index} · ${name}`} reference={ref} compact />
                  </span>
                )}
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 wrap-anywhere">
                  <span className="font-mono">Picture {index}</span>
                  <span>{name} ({roleLabel[role]})</span>
                  <span className={status === 'พร้อมแนบ' ? 'text-green-700' : status === 'รออัปเดต Ref' ? 'text-amber-800' : 'text-slate-600'}>{status}</span>
                </div>
              </li>
            )
          })}
        </ol>
      )}
      {attached.length > 0 && (
        <ol className="space-y-1" aria-label="เสียงอ้างอิง">
          {attached.map(({ index, charId, name, audioRef }) => (
            <li key={charId} className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-mono">Audio {index}</span>
              {audioRef ? <a className="underline" href={`/api/characters/${charId}/audio-reference`} download>{name}</a>
                : <span className="text-red-700">{name} · ไฟล์เสียงไม่พร้อม</span>}
            </li>
          ))}
        </ol>
      )}
      {missing.length > 0 && <p className="text-slate-600">ยังไม่มีเสียงอ้างอิงสำหรับ {missing.map(char => char.name).join(', ')}</p>}
      {unassigned.length > 0 && <p className="text-amber-800">สร้างพรอมป์ใหม่เพื่อใช้เสียงของ {unassigned.map(char => char.name).join(', ')}</p>}
      {overLimit.length > 0 && (
        <p className="text-amber-800">แนบเสียงได้ {MAX_REFERENCE_AUDIOS} ไฟล์ต่อคลิป จึงข้าม {overLimit.map(char => char.name).join(', ')}</p>
      )}
    </div>
  )
}
