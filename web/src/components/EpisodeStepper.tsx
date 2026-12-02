import { Icon, type IconName } from './Icon'

interface Props {
  steps: { label: string; status: 'locked' | 'ready' | 'running' | 'needs_review' | 'approved' | 'stale' | 'failed' }[]
  current: number
  onSelect: (i: number) => void
}

const icons: Record<Props['steps'][number]['status'], IconName> = {
  locked: 'lock', ready: 'circle', running: 'clock', needs_review: 'info', approved: 'check', stale: 'warning', failed: 'close',
}
const statusLabels: Record<Props['steps'][number]['status'], string> = {
  locked: 'ยังไม่เปิด', ready: 'พร้อม', running: 'กำลังทำงาน', needs_review: 'รอตรวจ', approved: 'อนุมัติแล้ว', stale: 'ต้องอัปเดต', failed: 'ไม่สำเร็จ',
}

export function EpisodeStepper({ steps, current, onSelect }: Props) {
  return (
    <nav aria-label="ขั้นตอนของตอน" className="app-shell-bar flex shrink-0 items-center gap-2.5 overflow-x-auto border-b px-4 py-3 sm:gap-3 sm:px-6">
      {steps.map((s, i) => (
        <button
          key={s.label}
          type="button"
          onClick={() => s.status !== 'locked' && onSelect(i)}
          disabled={s.status === 'locked'}
          aria-current={i === current ? 'step' : undefined}
          title={statusLabels[s.status]}
          className="episode-step-button"
        >
          <span className="episode-step-icon" data-status={s.status}>
            <Icon name={icons[s.status]} className="size-[18px] [stroke-width:2.2]" />
          </span>
          <span>
            {i + 1}.{s.label}
          </span>
        </button>
      ))}
    </nav>
  )
}
