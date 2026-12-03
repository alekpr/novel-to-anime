import { Icon } from './Icon'

export function CardDialogClose({ onClick }: { onClick: () => void }) {
  return (
    <button data-action="secondary" type="button" aria-label="ปิด" title="ปิด" autoFocus onClick={onClick}
      className="grid size-9 shrink-0 place-items-center">
      <Icon name="close" />
    </button>
  )
}
