import { useState } from 'react'
import { CardTextField } from '../../components/CardTextField'
import { Icon } from '../../components/Icon'
import type { Character } from '../../lib/api'
import { characterReferenceSheet } from '../../../../src/templates/referenceSheet'
import { characterImageKey, outfitImageKeys } from '../../../../src/utils/imageReferenceKeys'
import { ImageResourceSlot } from './ImageResourceControls'
import type { EpisodeImageResources } from './useImageResources'

export function characterPromptAppearance(char: Character) {
  return char.appearanceBlock ??
    [char.appearance?.hair, char.appearance?.skin, char.appearance?.eyes, char.appearance?.build].filter(Boolean).join(', ')
}

export function CharacterImagePrompt({ char, resources, outfitIndex }: {
  char: Character
  resources: EpisodeImageResources
  outfitIndex?: number
}) {
  const outfit = outfitIndex === undefined ? undefined : char.outfits?.[outfitIndex]
  const slotKey = outfit && outfitIndex !== undefined ? outfitImageKeys(char)[outfitIndex] : characterImageKey(char._id)
  return <PromptBlock label={char.singleImageReference ? 'ภาพอ้างอิงหลักของตัวละคร' : 'Character Reference 2×2'}
    text={characterImagePromptText(char, outfitIndex)}
    reference={{ slotKey, resources }} />
}

export function characterImagePromptText(char: Character, outfitIndex?: number) {
  const outfit = outfitIndex === undefined ? undefined : char.outfits?.[outfitIndex]
  const mainOutfit = char.outfits?.[0]
  const wardrobe = outfit ? outfit.outfitPrompt || outfit.description || char.visualWardrobe : char.referenceWardrobe ||
    (char.singleImageReference ? mainOutfit?.outfitPrompt || mainOutfit?.description : char.appearance?.defaultOutfit) || char.visualWardrobe
  return characterReferenceSheet(char.name, outfit?.referenceAppearance || characterPromptAppearance(char), wardrobe || '', char.visualPersonality)
}

export function CopyPromptButton({ label, text, card = false }: {
  label: string; text: string; card?: boolean
}) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle')

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setStatus('copied')
    } catch {
      setStatus('error')
    }
  }

  return (
    <>
      <button data-action="copy" type="button" aria-label={`Copy ${label}`} disabled={!text.trim()} onClick={() => void copy()}
        className={`inline-flex items-center justify-center gap-1 font-semibold
          ${card ? 'min-h-9 flex-auto whitespace-nowrap px-2.5 py-1.5 text-[0.8125rem]' : 'h-7 w-[4.75rem] text-xs'}`}>
        <Icon name={status === 'copied' ? 'check' : 'copy'} className="size-3.5 shrink-0" />
        {status === 'copied' ? 'Copied' : status === 'error' ? 'ลองใหม่' : card ? 'Copy Prompt' : 'Copy'}
      </button>
      <span role="status" className="sr-only">
        {status === 'copied' ? 'คัดลอกพรอมป์แล้ว' : status === 'error' ? 'คัดลอกไม่สำเร็จ' : ''}
      </span>
    </>
  )
}

export function PromptBlock({ label, text, highlight, reference, onSave }: {
  label: string; text: string; highlight?: boolean
  reference?: { slotKey: string; resources: EpisodeImageResources }
  onSave?: (value: string) => Promise<unknown>
}) {
  if (!text && !onSave) return reference ? <ImageResourceSlot {...reference} staticCover /> : null
  const preview = text ? (
    <pre className={`max-h-56 overflow-auto rounded-lg p-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap
      ${highlight ? 'bg-purple-50' : 'bg-gray-50'}`}>
      {text}
    </pre>
  ) : undefined
  return (
    <div className="min-w-0 space-y-2">
      <div className="relative">
        <details className={`group/prompt rounded-xl ${reference ? 'bg-yellow-50' : 'bg-white'}`}>
          <summary className={`flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold [&::-webkit-details-marker]:hidden
            ${text ? 'pr-24' : ''} ${reference
              ? 'text-yellow-800 hover:bg-yellow-100'
              : `hover:bg-slate-50 ${highlight ? 'text-purple-700' : 'text-gray-700'}`}`}>
            <Icon name="chevronDown" className="size-3.5 group-open/prompt:rotate-180" />
            <span>{label}</span>
          </summary>
          <div className="px-2 pb-2">
            {onSave ? (
              <CardTextField label={label} value={text} onSave={onSave}>{preview}</CardTextField>
            ) : preview}
          </div>
        </details>
        {text && <div className="absolute top-1.5 right-2">
          <CopyPromptButton key={text} label={label} text={text} />
        </div>}
      </div>
      {reference && <ImageResourceSlot {...reference} staticCover />}
    </div>
  )
}
