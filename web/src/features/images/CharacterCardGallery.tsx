import { useState, type ReactNode } from 'react'
import { characterReferenceKeys } from '../../../../src/utils/imageReferenceKeys'
import type { Character } from '../../lib/api'
import { ReferenceCardCover, type CardCoverAction } from './ImageResourceControls'
import type { EpisodeImageResources } from './useImageResources'

export function CharacterCardGallery({ char, resources, action, children, renderActions }: {
  char: Character
  resources: EpisodeImageResources
  action?: CardCoverAction
  children: ReactNode | ((slotKey: string) => ReactNode)
  renderActions?: (slotKey: string, outfitIndex?: number) => ReactNode
}) {
  const [selected, setSelected] = useState<number>()
  const outfits = char.outfits ?? []
  const photoKeys = characterReferenceKeys(char)
  const canChoose = outfits.length > 1
  const firstWithImage = photoKeys.findIndex(key => resources.references[key]?.status === 'ready')
  const index = selected !== undefined && selected < outfits.length ? selected : Math.max(0, firstWithImage)
  const coverKeys = canChoose && !char.singleImageReference ? [photoKeys[index]] : photoKeys
  const usesSharedImage = char.singleImageReference || outfits[index]?.usesBaseReference

  return (
    <>
      <ReferenceCardCover slotKeys={coverKeys} resources={resources} action={action} />
      {typeof children === 'function' ? children(coverKeys[0]) : children}
      {canChoose && (
        <div className="mx-3 mb-3 space-y-1.5">
          <label className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-2 rounded-xl bg-slate-50 py-1 pl-2.5 text-xs">
            <span className="font-medium text-gray-600">ชุด ({outfits.length})</span>
            <select aria-label={`ชุดของ ${char.name}`} value={index}
              onChange={event => setSelected(Number(event.target.value))}
              className="block w-full min-w-0 cursor-pointer truncate rounded-lg bg-transparent py-1.5 pl-1.5 font-medium text-ink">
              {outfits.map((outfit, i) => <option key={i} value={i}>{outfit.name || `ชุดที่ ${i + 1}`}</option>)}
            </select>
          </label>
          {usesSharedImage && <p className="px-1 text-xs text-gray-500">
            {char.singleImageReference ? 'ใช้รูปอ้างอิงร่วมกันทุกชุด' : 'ชุดนี้ใช้รูปอ้างอิงหลัก'}
          </p>}
        </div>
      )}
      {renderActions?.(coverKeys[0], outfits.length ? index : undefined)}
    </>
  )
}
