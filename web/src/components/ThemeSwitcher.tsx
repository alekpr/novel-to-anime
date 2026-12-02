import { setAppearance, useDarkAppearance } from '../lib/appearance'
import { Icon } from './Icon'

export function ThemeSwitcher() {
  const dark = useDarkAppearance()
  return (
    <button type="button" role="switch" aria-label="โหมดมืด" aria-checked={dark}
      title={dark ? 'สลับเป็นโหมดสว่าง' : 'สลับเป็นโหมดมืด'}
      onClick={() => setAppearance(dark ? 'light' : 'dark')}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full p-1 text-xs font-medium text-slate-700 hover:bg-slate-100">
      <span className="hidden sm:inline">โหมดมืด</span>
      <span aria-hidden="true" className={`relative h-6 w-11 rounded-full border ${dark ? 'app-primary-action' : 'border-slate-400 bg-slate-200'}`}>
        <span className={`absolute top-0.5 flex h-[18px] w-[18px] items-center justify-center rounded-full text-xs leading-none ${dark
          ? 'right-0.5 bg-slate-950 text-white' : 'left-0.5 bg-white text-slate-700'}`}>
          <Icon name={dark ? 'moon' : 'sun'} className="size-3" />
        </span>
      </span>
    </button>
  )
}
