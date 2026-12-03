import { setAppearance, useDarkAppearance } from '../lib/appearance'
import { Icon } from './Icon'

export function ThemeSwitcher() {
  const dark = useDarkAppearance()
  return (
    <button type="button" role="switch" aria-label="โหมดมืด" aria-checked={dark}
      title={dark ? 'สลับเป็นโหมดสว่าง' : 'สลับเป็นโหมดมืด'}
      onClick={() => setAppearance(dark ? 'light' : 'dark')}
      className="theme-switch relative inline-flex h-8 w-14 shrink-0 items-center rounded-full border p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400">
      <span aria-hidden="true" className={`theme-switch-thumb grid size-6 place-items-center rounded-full shadow-sm motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-in-out ${dark ? 'translate-x-6' : 'translate-x-0'}`}>
        <Icon name={dark ? 'moon' : 'sun'} className="size-3.5" />
      </span>
    </button>
  )
}
