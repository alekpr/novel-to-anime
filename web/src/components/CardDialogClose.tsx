import { Icon } from './Icon'

export function CardDialogClose({ onClick, onDark = false }: { onClick: () => void; onDark?: boolean }) {
  return (
    <button type="button" aria-label="ปิด" title="ปิด" autoFocus onClick={onClick}
      className={`grid size-9 shrink-0 place-items-center ${onDark
        ? 'bg-white/10 text-white hover:bg-white/20'
        : 'bg-slate-100 text-gray-700 hover:bg-slate-200'}`}>
      <Icon name="close" />
    </button>
  )
}
