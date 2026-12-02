import { CAMERA_HEIGHT_LABELS, CAMERA_TILT_LABELS, cameraSetupLabel, DRAMA_CAMERA_LABELS, PORTRAIT_LAYOUT_LABELS } from '../../../../src/utils/dramaCamera'
import type { Shot } from '../../lib/api'
import { cameraMovementLabels } from './cameraMovementOptions'

type DirectionSheetShot = Pick<Shot, 'action' | 'narrativePurpose' | 'shotType' | 'camera' | 'cameraAngle' |
  'cameraSetup' | 'cameraMovement' | 'cameraMovementType' | 'portraitFraming' | 'direction' | 'emotion' | 'sfx'>

export function ShotDirectionSheet({ shot, section }: { shot: DirectionSheetShot; section: 'picture' | 'soundAndEdit' }) {
  const rows: [label: string, value: string | undefined, emphasized?: boolean][] = section === 'picture' ? [
    ['จุดประสงค์ของช็อต', shot.narrativePurpose],
    ['ขนาดภาพ', shot.cameraSetup ? cameraSetupLabel(shot.cameraSetup) : shot.shotType],
    ['มุมกล้อง', shot.camera || (shot.cameraAngle && DRAMA_CAMERA_LABELS[shot.cameraAngle])],
    ['ระดับกล้อง', shot.cameraSetup?.height && CAMERA_HEIGHT_LABELS[shot.cameraSetup.height]],
    ['ความเอียงของกล้อง', shot.cameraSetup?.tilt && CAMERA_TILT_LABELS[shot.cameraSetup.tilt]],
    ['การเคลื่อนกล้อง', shot.cameraMovementType && shot.cameraMovementType !== 'custom'
      ? [cameraMovementLabels[shot.cameraMovementType], shot.cameraMovement].filter(Boolean).join('\n')
      : shot.cameraMovement],
    ['ระยะชัด (DOF)', shot.cameraSetup?.depthOfField],
    ['องค์ประกอบภาพ', shot.portraitFraming?.placement],
    ['รูปแบบเฟรมแนวตั้ง', shot.portraitFraming?.layout && PORTRAIT_LAYOUT_LABELS[shot.portraitFraming.layout]],
    ['จุดสนใจ', shot.portraitFraming?.focusCharacterNames
      .filter(name => !shot.portraitFraming?.placement?.includes(name)).join(' · ')],
    ['ตำแหน่งและทิศทาง', shot.direction?.blocking],
    ['การเคลื่อนไหวที่รับต่อ', shot.direction?.carryIn],
    ['การแสดงทั้งช็อต', shot.direction?.performance || (!shot.direction ? shot.action : undefined), true],
    ['อารมณ์ช็อต', shot.emotion],
  ] : [
    ['การออกแบบเสียง', shot.sfx],
    ['การเคลื่อนไหวฉากหลัง', shot.direction?.backgroundActivity],
    ['จังหวะตัด', shot.direction?.cut],
    ['สภาพในเฟรมสุดท้าย', shot.direction?.endBlocking],
  ]
  const populated = rows.filter(([, value]) => value?.trim())
  if (!populated.length) return null
  return (
    <dl className="grid gap-x-4 gap-y-1.5 rounded-xl bg-gray-50 p-3 text-xs text-gray-600 @sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)]">
      {populated.map(([label, value, emphasized]) => <div key={label} className="contents">
        <dt className={emphasized ? 'font-semibold text-amber-900' : 'font-medium'}>{label}</dt>
        <dd className={`min-w-0 whitespace-pre-wrap break-words ${emphasized ? 'font-medium text-amber-900' : ''}`}>{value}</dd>
      </div>)}
    </dl>
  )
}
