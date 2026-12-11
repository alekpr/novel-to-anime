import { CharacterCardGallery } from '../images/CharacterCardGallery'
import { Icon } from '../../components/Icon'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { isAxiosError } from 'axios'
import { AiLoadingBanner } from '../../components/AiLoadingBanner'
import { changeAiTab } from '../../lib/aiWork'
import { CardTextField } from '../../components/CardTextField'
import { ResourceCardDetails, ResourceCardTitle, useResourceCardTrigger } from '../../components/ResourceCardDetails'
import { BadgeSource } from '../../components/BadgeSource'
import { JobProgressPanel } from '../../components/JobProgressPanel'
import { useJobProgress } from '../../hooks/useJobProgress'
import { charactersApi, createBibleEntry, episodesApi, factionsApi, isActiveJob, locationsApi, propsApi } from '../../lib/api'
import type { Character, Faction, Location, NewBibleEntry, NewCharacterOutfit, PropObject } from '../../lib/api'
import type { EpisodeStatusResult } from '../../hooks/useEpisodeStatus'
import { ImageResourceSlot, ImageWorkspaceControls, ReferenceCardCover, RefStatusBadges, RefTabWarnings } from '../images/ImageResourceControls'
import { CharacterImagePrompt, characterImagePromptText, characterPromptAppearance, PromptBlock } from '../images/PromptBlock'
import { ImageCardActions } from '../images/ImageCardActions'
import { CharacterAudioDetails } from '../images/CharacterAudioDetails'
import { EpisodeScopeToggle } from '../../components/EpisodeScopeToggle'
import { locationImageKey, propImageKey, type EpisodeImageResources } from '../images/useImageResources'
import { locationReferenceSheet, propReferenceSheet } from '../../../../src/templates/referenceSheet'
import { characterReferenceKeys } from '../../../../src/utils/imageReferenceKeys'
import { MAX_REFERENCE_IMAGES } from '../../../../src/utils/videoClipInputs'
import { AddBibleEntry } from './AddBibleEntry'
import { AddCharacterOutfit } from './AddCharacterOutfit'
import { MergeCharacterForm } from './MergeCharacterForm'
import { BibleAnalysisDialog } from './BibleAnalysisDialog'

interface Props {
  projectId: string
  episodeId: string
  statusData?: EpisodeStatusResult
  statusLoadFailed: boolean
  resources: EpisodeImageResources
  onDone: () => void
}

const PERSONALITY_OPTIONS = ['เป็นกันเอง', 'อบอุ่น', 'ขี้เล่น', 'สุภาพ', 'มั่นใจ', 'สุขุม', 'ตรงไปตรงมา', 'ขี้อาย', 'อ่อนไหว', 'ใจร้อน', 'รอบคอบ', 'ดื้อรั้น'] as const
const SPEECH_PACE_OPTIONS = ['ช้าและเว้นจังหวะ', 'ปานกลาง', 'พูดเร็ว', 'กระชับ', 'มีจังหวะหนักเบา', 'เร็วขึ้นเมื่อประหม่า'] as const
const VOICE_TONE_OPTIONS = ['นุ่มนวล', 'อบอุ่น', 'สดใส', 'สุขุม', 'มั่นใจ', 'จริงจัง', 'ขี้เล่น', 'หนักแน่น', 'ประหม่า', 'ประชดประชัน'] as const

function BibleCardStatus({ status, needsReview }: { status: Character['status']; needsReview?: boolean }) {
  const approved = status === 'approved'
  const color = needsReview ? 'bg-orange-100 text-orange-700'
    : approved ? 'bg-green-50 text-green-700' : 'bg-gray-100 text-gray-600'
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${color}`}>
      {needsReview ? 'ต้องตรวจ' : approved ? 'อนุมัติแล้ว' : 'ร่าง'}
    </span>
  )
}

function CharCard({ char, onApprove, onUpdate, onAddOutfit, onDelete, onMerge, onRegenerate, onReset, onFixUnknown, onRefresh, currentEp, inCurrentEp, showAll, resources }: {
  char: Character
  onApprove: () => void
  onUpdate: (data: Partial<Character>) => Promise<unknown>
  onAddOutfit: (outfit: NewCharacterOutfit) => Promise<unknown>
  onDelete: () => void
  onMerge?: () => void
  onRegenerate: () => Promise<unknown>
  onReset: () => Promise<unknown>
  onFixUnknown: () => Promise<unknown>
  onRefresh: () => Promise<unknown>
  currentEp: number
  inCurrentEp: boolean
  showAll?: boolean
  resources: EpisodeImageResources
}) {
  const { triggerRef, coverAction } = useResourceCardTrigger(char.name)
  const [regenLoading, setRegenLoading] = useState(false)
  const [regenError, setRegenError] = useState('')
  const [addingOutfit, setAddingOutfit] = useState(false)
  const [savedOutfit, setSavedOutfit] = useState('')
  const inferred = char.appearance?.inferredFields ?? []
  const outfits = char.outfits ?? []
  const appearanceEpisodes = [...new Set([...(char.episodes ?? []), ...(inCurrentEp && currentEp ? [currentEp] : [])])]
  const hasUnknown = char.appearance && Object.entries(char.appearance)
    .some(([k, v]) => k !== 'inferredFields' && String(v).toLowerCase() === 'unknown')
  const missingPrompts = outfits.filter(outfit => !outfit.outfitPrompt || !outfit.outfitSheetPrompt).length
  const generateOutfits = useMutation({ mutationFn: () => charactersApi.generateOutfitPrompts(char._id), onSuccess: onRefresh })
  const analyzePerformance = useMutation({ mutationFn: () => charactersApi.analyzePerformance(char._id), onSuccess: onRefresh })
  const analyzeVisual = useMutation({ mutationFn: () => charactersApi.analyzeVisualPersonality(char._id, currentEp || undefined), onSuccess: onRefresh })

  async function runAppearanceAction(action: () => Promise<unknown>) {
    setRegenError('')
    setRegenLoading(true)
    try {
      await action()
    } catch (error) {
      setRegenError(isAxiosError<{ error?: string }>(error) && error.response?.data?.error || 'อัปเดตรูปลักษณ์ไม่สำเร็จ กรุณาลองอีกครั้ง')
    } finally {
      setRegenLoading(false)
    }
  }

  return (
    <div className="resource-card">
      <CharacterCardGallery char={char} resources={resources}
        action={{ ...coverAction, allowEmpty: true }}
        renderActions={(slotKey, outfitIndex) => {
          const label = outfitIndex === undefined ? char.name
            : `${char.name} · ${outfits[outfitIndex]?.name || `ชุดที่ ${outfitIndex + 1}`}`
          return <ImageCardActions key={slotKey} label={label} prompt={characterImagePromptText(char, outfitIndex)}
            slotKey={slotKey} resources={resources} />
        }}>
        {slotKey => (
          <div className="resource-card-header">
            <div className="resource-card-heading">
              <ResourceCardTitle name={char.name} status={<BibleCardStatus status={char.status} needsReview={char.needsReview} />} />
              <RefStatusBadges slotKeys={[slotKey]} resources={resources} compact />
              {char.aliases.length > 0 && <span className="text-xs text-gray-400">({char.aliases.join(', ')})</span>}
              <span className={`text-xs px-1.5 py-0.5 rounded ${char.role === 'main' ? 'bg-blue-100 text-blue-700' : 'bg-gray-100 text-gray-600'}`}>
                {char.role}
              </span>
              {showAll && appearanceEpisodes.length > 0 && (
                <span className="text-xs bg-gray-100 text-gray-500 px-1.5 py-0.5 rounded">
                  EP {appearanceEpisodes.sort((a, b) => a - b).join(', ')}
                </span>
              )}
              {outfits.length === 1 && <span className="text-xs bg-purple-100 text-purple-700 px-1.5 py-0.5 rounded">1 ชุด</span>}
              {missingPrompts > 0 && <span className="text-xs text-orange-700">{missingPrompts} ชุดไม่มี Prompt</span>}
            </div>
          </div>
        )}
      </CharacterCardGallery>
      <ResourceCardDetails name={char.name} triggerRef={triggerRef} hideTrigger actions={char.status !== 'approved' && (
        <div className="flex gap-1 shrink-0">
          <button data-action="confirm" onClick={onApprove} className="text-sm px-3 py-1 rounded">อนุมัติ</button>
          <button data-action="danger" aria-label="ลบ" onClick={() => { if (confirm(`ลบ "${char.name}" ออกจาก Bible?`)) onDelete() }}
            className="text-sm px-2 py-1 rounded"><Icon name="close" /></button>
        </div>
      )}>
        <div className="space-y-3">
          {(char.singleImageReference || !outfits.length) && <CharacterImagePrompt char={char} resources={resources} />}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-semibold">บุคลิกและการแสดง</h4>
              <button data-action="primary" type="button" disabled={analyzePerformance.isPending}
                onClick={() => analyzePerformance.mutate()} className="px-3 py-1.5 text-xs font-medium">
                <Icon name="refresh" className={`mr-1 size-3.5 ${analyzePerformance.isPending ? 'motion-safe:animate-spin' : ''}`} />
                {analyzePerformance.isPending ? 'กำลังวิเคราะห์…' : 'AI วิเคราะห์จากบท'}
              </button>
            </div>
            <p className="text-xs text-gray-500">ใส่นิสัยเท่าที่รู้ หรือให้ AI วิเคราะห์จากบทได้ ระบบจะอนุมานการแสดงและน้ำเสียงตามซีนให้เอง</p>
            {analyzePerformance.isSuccess && <p role="status" className="text-xs text-green-700">{analyzePerformance.data.updated.length ? `เติมข้อมูลแล้ว ${analyzePerformance.data.updated.length} ช่อง` : 'ไม่มีช่องว่างที่ AI เติมได้'}</p>}
            {analyzePerformance.isError && <p role="alert" className="text-xs text-red-700">{isAxiosError<{ error?: string }>(analyzePerformance.error) ? analyzePerformance.error.response?.data?.error || 'วิเคราะห์ไม่สำเร็จ กรุณาลองอีกครั้ง' : 'วิเคราะห์ไม่สำเร็จ กรุณาลองอีกครั้ง'}</p>}
            <CardTextField label="นิสัยและแรงจูงใจ" value={char.personality ?? ''} suggestions={PERSONALITY_OPTIONS} onSave={personality => onUpdate({ personality })} />
            <div className="flex flex-wrap items-center gap-2">
              <button data-action="primary" type="button" disabled={!char.personality?.trim() || analyzeVisual.isPending}
                onClick={() => analyzeVisual.mutate()} className="px-3 py-1.5 text-xs font-medium">
                <Icon name="refresh" className={`mr-1 size-3.5 ${analyzeVisual.isPending ? 'motion-safe:animate-spin' : ''}`} />
                {analyzeVisual.isPending ? 'กำลังออกแบบ…' : 'AI ออกแบบภาพจากบุคลิก'}
              </button>
              <span className="text-xs text-gray-500">ใช้บุคลิกและบริบทของเรื่อง · เก็บข้อมูลและชุดที่กำหนดไว้</span>
            </div>
            {analyzeVisual.isSuccess && <p role="status" className="text-xs text-green-700">ออกแบบจากบุคลิกแล้ว · คัดลอก Prompt รูปด้านบนได้เลย</p>}
            {analyzeVisual.isError && <p role="alert" className="text-xs text-red-700">{isAxiosError<{ error?: string }>(analyzeVisual.error) ? analyzeVisual.error.response?.data?.error || 'ออกแบบไม่สำเร็จ กรุณาลองอีกครั้ง' : 'ออกแบบไม่สำเร็จ กรุณาลองอีกครั้ง'}</p>}
            {char.visualPersonality && <CardTextField label="บุคลิกในภาพ" value={char.visualPersonality} onSave={visualPersonality => onUpdate({ visualPersonality })} />}
            {char.visualWardrobe && <CardTextField label="แนวทางการแต่งกายจากเรื่อง" value={char.visualWardrobe} onSave={visualWardrobe => onUpdate({ visualWardrobe })} />}
            <details className="space-y-2">
              <summary className="cursor-pointer py-1 text-xs font-medium text-blue-700">รายละเอียดการแสดงและเสียงเพิ่มเติม (ไม่บังคับ)</summary>
              <p className="text-xs text-gray-500">ปล่อยว่างได้ · AI วิเคราะห์จากบทเติมเฉพาะช่องว่างและเก็บข้อมูลเดิมไว้</p>
            <CardTextField label="การแสดงออก" value={char.performanceStyle ?? ''} onSave={performanceStyle => onUpdate({ performanceStyle })} />
            <CardTextField label="จังหวะการพูด" value={char.voice?.pace ?? ''} suggestions={SPEECH_PACE_OPTIONS} onSave={pace => onUpdate({ voice: { ...char.voice, pace } })} />
            <CardTextField label="น้ำเสียงพื้นฐาน" value={char.voice?.defaultEmotion ?? ''} suggestions={VOICE_TONE_OPTIONS} onSave={defaultEmotion => onUpdate({ voice: { ...char.voice, defaultEmotion } })} />
            <CardTextField label="ลักษณะการพูด" value={char.voice?.speechHabits?.join('\n') ?? ''}
              onSave={value => onUpdate({ voice: { ...char.voice, speechHabits: value.split('\n').map(item => item.trim()).filter(Boolean) } })} />
            </details>
          </div>
          {/* Appearance fields */}
          <div className="space-y-2">
            {char.appearance && Object.entries(char.appearance)
              .filter(([k]) => k !== 'inferredFields')
              .map(([k, v]) => (
                <CardTextField key={k}
                  label={k}
                  value={String(v ?? '')}
                  actions={inferred.includes(k) && <BadgeSource label="" type="inferred" />}
                  onSave={(val) => onUpdate({ appearance: { ...char.appearance, [k]: val, inferredFields: inferred.filter(field => field !== k) } })}
                />
              ))
            }
          </div>

          {/* Regenerate buttons */}
          <div className="flex gap-2 pt-1 flex-wrap">
            {onMerge && <form method="dialog" onSubmit={onMerge}>
              <button data-action="secondary" type="submit" className="text-xs px-2 py-1 rounded">Merge ตัวละคร</button>
            </form>}
            {hasUnknown && (
              <button data-action="secondary"
                onClick={() => void runAppearanceAction(onFixUnknown)}
                disabled={regenLoading}
                className="text-xs px-2 py-1 rounded disabled:opacity-40"
              >
                ล้าง unknown
              </button>
            )}
            <button data-action="secondary"
              onClick={() => void runAppearanceAction(onReset)}
              disabled={regenLoading}
              className="text-xs px-2 py-1 rounded disabled:opacity-40"
              title="สร้าง appearanceBlock ใหม่จากข้อมูล appearance ที่มีอยู่ (ยึดนิยายต้นฉบับ)"
            >
              Reset จากต้นฉบับ
            </button>
            <button data-action="primary"
              onClick={() => void runAppearanceAction(onRegenerate)}
              disabled={regenLoading}
              className="text-xs px-2 py-1 rounded disabled:opacity-40"
              title="ให้ AI สร้าง appearance ใหม่ให้แตกต่างจากตัวละครอื่น"
            >
              Regenerate (AI)
            </button>
            {regenLoading && <span className="text-xs text-gray-400 self-center">กำลังสร้าง…</span>}
          </div>
          {regenError && <p role="alert" className="text-xs text-red-700">{regenError}</p>}
          <PromptBlock label="Appearance Block (ไม่รวมชุด)" text={characterPromptAppearance(char)}
            onSave={appearanceBlock => onUpdate({ appearanceBlock })} />

          {/* Outfits */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-gray-500">ชุดแต่งกาย</span>
              {missingPrompts > 0 && <button data-action="primary" type="button" disabled={generateOutfits.isPending} onClick={() => generateOutfits.mutate()}
                className="rounded px-3 py-1.5 text-xs font-medium disabled:opacity-40">
                {generateOutfits.isPending ? 'กำลังสร้าง…' : 'สร้าง Outfit Prompts'}
              </button>}
              <button data-action="secondary" type="button" aria-expanded={addingOutfit} disabled={addingOutfit}
                className="rounded px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                onClick={() => { setSavedOutfit(''); setAddingOutfit(true) }}>+ เพิ่มชุด</button>
            </div>
            {generateOutfits.isError && <p role="alert" className="text-xs text-red-700">สร้าง Outfit Prompts ไม่สำเร็จ</p>}
            {addingOutfit && <AddCharacterOutfit characterName={char.name} onClose={() => setAddingOutfit(false)}
              onSave={async outfit => {
                await onAddOutfit(outfit)
                setSavedOutfit(outfit.name)
              }} />}
            {savedOutfit && <p role="status" className="text-xs text-green-700">บันทึกชุด “{savedOutfit}” แล้ว</p>}
            {outfits.map((o, i) => {
              const isNew = !o.usesBaseReference && (!o.usedInScenes || o.usedInScenes.length === 0)
              return (
                <div key={i} className={`text-sm rounded p-2 border ${isNew ? 'bg-purple-50 border-purple-200' : 'bg-white border-gray-100'}`}>
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{o.name}</span>
                    {isNew && <span className="text-xs bg-purple-100 text-purple-700 px-1.5 py-0.5 rounded">ใหม่ EP{currentEp}</span>}
                  </div>
                  {!char.singleImageReference && <CharacterImagePrompt char={char} resources={resources} outfitIndex={i} />}
                  <div className="text-gray-500 text-xs mt-0.5">{o.description}</div>
                  <PromptBlock label="Outfit Prompt (video/scene)"
                    text={[!char.singleImageReference && o.referenceAppearance, o.outfitPrompt].filter(Boolean).join('\n')} highlight={isNew} />
                </div>
              )
            })}
          </div>

          <CharacterAudioDetails char={char} onRefresh={onRefresh} />
        </div>
      </ResourceCardDetails>
    </div>
  )
}

function PropCard({ prop, onApprove, onUpdate, onDelete, resources }: {
  prop: PropObject
  onApprove: () => void
  onUpdate: (data: Partial<PropObject>) => Promise<unknown>
  onDelete: () => void
  resources: EpisodeImageResources
}) {
  const { triggerRef, coverAction } = useResourceCardTrigger(prop.name)
  const slotKey = propImageKey(prop._id)
  const prompt = prop.referenceOnly ? prop.visualPrompt ?? '' : propReferenceSheet(prop.name, prop.visualPrompt)
  const categoryColors: Record<string, string> = {
    weapon: 'bg-red-100 text-red-700',
    artifact: 'bg-purple-100 text-purple-700',
    clothing: 'bg-pink-100 text-pink-700',
    document: 'bg-yellow-100 text-yellow-700',
    container: 'bg-orange-100 text-orange-700',
    tool: 'bg-blue-100 text-blue-700',
    food: 'bg-green-100 text-green-700',
    vehicle: 'bg-cyan-100 text-cyan-700',
    other: 'bg-gray-100 text-gray-600',
  }
  return (
    <div className="resource-card">
      <ReferenceCardCover slotKeys={[slotKey]} resources={resources} action={{ ...coverAction, allowEmpty: true }} />
      <div className="resource-card-header">
        <div className="resource-card-heading">
          <ResourceCardTitle name={prop.name} status={<BibleCardStatus status={prop.status} />} />
          <RefStatusBadges slotKeys={[slotKey]} resources={resources} compact />
          {prop.aliases.length > 0 && <span className="text-xs text-gray-400">({prop.aliases.join(', ')})</span>}
          {!prop.referenceOnly && <span className={`text-xs px-1.5 py-0.5 rounded ${categoryColors[prop.category] ?? categoryColors.other}`}>{prop.category}</span>}
          {prop.episodes?.length > 0 && <span className="text-xs text-gray-400">EP {[...prop.episodes].sort((a, b) => a - b).join(', ')}</span>}
        </div>
      </div>
      <ImageCardActions label={prop.name} prompt={prompt} slotKey={slotKey} resources={resources} />
      <ResourceCardDetails name={prop.name} triggerRef={triggerRef} hideTrigger actions={prop.status !== 'approved' && (
        <div className="flex shrink-0 gap-1">
          <button data-action="confirm" onClick={onApprove} className="text-sm px-3 py-1 rounded">อนุมัติ</button>
          <button data-action="danger" aria-label="ลบ" onClick={() => { if (confirm(`ลบ "${prop.name}"?`)) onDelete() }}
            className="text-sm px-2 py-1 rounded"><Icon name="close" /></button>
        </div>
      )}>
        <div className="space-y-2">
          {!prop.referenceOnly && <PromptBlock label="Prop Reference 2×2" text={prompt} reference={{ slotKey, resources }} />}
          <CardTextField label={prop.referenceOnly ? 'ใช้ภาพอ้างอิง' : 'คำอธิบาย'} value={prop.description} onSave={v => onUpdate({ description: v })} />
          <CardTextField label="รายละเอียดภาพ" value={prop.visualPrompt} onSave={v => onUpdate({ visualPrompt: v })} />
          {!prop.referenceOnly && <CardTextField label="บทบาทในเรื่อง" value={prop.significance} onSave={v => onUpdate({ significance: v })} />}
          {prop.referenceOnly && <ImageResourceSlot slotKey={slotKey} resources={resources} staticCover />}
        </div>
      </ResourceCardDetails>
    </div>
  )
}

function LocCard({ loc, onApprove, onUpdate, resources, onRefresh }: {
  loc: Location
  onApprove: () => void
  onUpdate: (data: Partial<Location>) => Promise<unknown>
  resources: EpisodeImageResources
  onRefresh: () => Promise<unknown>
}) {
  const { triggerRef, coverAction } = useResourceCardTrigger(loc.name)
  const slotKey = locationImageKey(loc._id)
  const prompt = locationReferenceSheet(loc.name, loc.locationBlock || loc.description || loc.masterPrompt || '')
  const regenPrompts = useMutation({ mutationFn: () => locationsApi.regeneratePrompts(loc._id), onSuccess: onRefresh })
  const resetPrompts = useMutation({ mutationFn: () => locationsApi.resetPrompts(loc._id), onSuccess: onRefresh })
  return (
    <div className="resource-card">
      <ReferenceCardCover slotKeys={[slotKey]} resources={resources} action={{ ...coverAction, allowEmpty: true }} />
      <div className="resource-card-header">
        <div className="resource-card-heading">
          <ResourceCardTitle name={loc.name} status={<BibleCardStatus status={loc.status} />} />
          <RefStatusBadges slotKeys={[slotKey]} resources={resources} compact />
          <span className="text-xs text-gray-400">{loc.type}</span>
        </div>
      </div>
      <ImageCardActions label={loc.name} prompt={prompt} slotKey={slotKey} resources={resources} />
      <ResourceCardDetails name={loc.name} triggerRef={triggerRef} hideTrigger actions={loc.status !== 'approved' && (
        <button data-action="confirm" onClick={onApprove} className="text-sm px-3 py-1 rounded shrink-0">อนุมัติ</button>
      )}>
        <div className="space-y-2">
          <PromptBlock label="Location Reference 2×2" text={prompt} reference={{ slotKey, resources }} />
          <CardTextField label="คำอธิบายสถานที่" value={loc.description ?? ''} onSave={v => onUpdate({ description: v })} />
          <PromptBlock label="Location Block (ใส่ใน Video Prompt)" text={loc.locationBlock ?? ''}
            onSave={locationBlock => onUpdate({ locationBlock })} />
          <div className="flex flex-wrap gap-2">
            <button data-action="secondary" type="button" disabled={resetPrompts.isPending || regenPrompts.isPending} onClick={() => resetPrompts.mutate()}
              className="rounded px-2 py-1 text-xs disabled:opacity-40">{resetPrompts.isPending ? 'กำลังรีเซ็ต…' : 'Reset จากต้นฉบับ'}</button>
            <button data-action="primary" type="button" disabled={resetPrompts.isPending || regenPrompts.isPending} onClick={() => regenPrompts.mutate()}
              className="rounded px-2 py-1 text-xs disabled:opacity-40">{regenPrompts.isPending ? 'กำลังสร้าง…' : 'Regen Prompts'}</button>
          </div>
          {(resetPrompts.isError || regenPrompts.isError) && <p role="alert" className="text-xs text-red-700">อัปเดต Prompt สถานที่ไม่สำเร็จ</p>}
        </div>
      </ResourceCardDetails>
    </div>
  )
}

function FactionCard({ faction, onUpdate, onDelete, episodeId, projectId, resources, reference, onApproveReference,
  onUpdateReference, onDeleteReference }: {
  faction: Faction
  onUpdate: (data: Partial<Faction>) => Promise<unknown>
  onDelete: () => void
  episodeId: string
  projectId: string
  resources: EpisodeImageResources
  reference?: PropObject
  onApproveReference: (id: string) => void
  onUpdateReference: (id: string, data: Partial<PropObject>) => Promise<unknown>
  onDeleteReference: (id: string) => void
}) {
  const { triggerRef, coverAction } = useResourceCardTrigger(faction.name)
  const qc = useQueryClient()
  const slotKey = reference ? propImageKey(reference._id) : undefined
  const createReference = useMutation({
    mutationFn: () => createBibleEntry(episodeId, { kind: 'extra', factionName: faction.name, name: faction.name,
      description: faction.costumeDescription || faction.description, visualPrompt: faction.costumePrompt }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['props', projectId] }),
  })
  return (
    <div className="resource-card">
      <ReferenceCardCover slotKeys={slotKey ? [slotKey] : []} resources={resources} action={{ ...coverAction, allowEmpty: true }} />
      <div className="resource-card-header">
        <ResourceCardTitle name={faction.name} status={slotKey
          ? <RefStatusBadges slotKeys={[slotKey]} resources={resources} compact />
          : <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">ขาดรูป</span>} />
      </div>
      {reference && slotKey && <ImageCardActions label={faction.name} prompt={reference.visualPrompt || faction.costumePrompt || ''}
        slotKey={slotKey} resources={resources} />}
      <ResourceCardDetails name={faction.name} triggerRef={triggerRef} hideTrigger
        actions={!reference && <button data-action="secondary" type="button" onClick={() => createReference.mutate()} disabled={createReference.isPending}
          className="rounded px-3 py-1 text-sm disabled:opacity-50">+ เพิ่มช่องแนบภาพอ้างอิง</button>}>
        <div className="space-y-3">
          <CardTextField label="บทบาทของกลุ่ม" value={faction.description} onSave={v => onUpdate({ description: v })} />
          <CardTextField label="รายละเอียดชุด" value={faction.costumeDescription} onSave={v => onUpdate({ costumeDescription: v })} />
          <CardTextField label="พรอมป์ชุด" value={faction.costumePrompt} onSave={v => onUpdate({ costumePrompt: v })} />
          {reference && slotKey && <div className="space-y-2">
            <ImageResourceSlot slotKey={slotKey} resources={resources} staticCover />
            <CardTextField label="ใช้ภาพอ้างอิง" value={reference.description} onSave={description => onUpdateReference(reference._id, { description })} />
            <CardTextField label="รายละเอียดภาพ" value={reference.visualPrompt} onSave={visualPrompt => onUpdateReference(reference._id, { visualPrompt })} />
            {reference.status !== 'approved' && <div className="flex flex-wrap gap-2">
              <button data-action="confirm" type="button" onClick={() => onApproveReference(reference._id)}
                className="rounded px-3 py-1 text-sm">อนุมัติภาพอ้างอิง</button>
              <button data-action="danger" type="button" onClick={() => { if (confirm(`ลบภาพอ้างอิง "${reference.name}"?`)) onDeleteReference(reference._id) }}
                className="rounded px-3 py-1 text-sm">ลบภาพอ้างอิง</button>
            </div>}
          </div>}
          <button data-action="danger"
            onClick={() => { if (confirm(`ลบ faction "${faction.name}"?`)) onDelete() }}
            className="text-xs px-2 py-1 rounded"
          >ลบ</button>
        </div>
      </ResourceCardDetails>
      {createReference.isError && <p role="alert" className="px-3 pb-3 text-sm text-red-700">เพิ่มช่องแนบภาพไม่สำเร็จ กรุณาลองอีกครั้ง</p>}
    </div>
  )
}

const manualTabs = { chars: 'character', locs: 'location', props: 'prop', extras: 'extra', factions: 'faction' } as const

export function BibleStep({ projectId, episodeId, statusData, statusLoadFailed, resources, onDone }: Props) {
  const qc = useQueryClient()
  const [tab, setTab] = useState<keyof typeof manualTabs>('chars')
  const [entryToAdd, setEntryToAdd] = useState<NewBibleEntry['kind'] | 'faction'>()
  const [savedEntry, setSavedEntry] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [mergeSource, setMergeSource] = useState<Character>()
  const [mergeResult, setMergeResult] = useState<{ name: string; imageLinksFailed: boolean }>()
  const [jobId, setJobId] = useState<string | null>(null)
  const [confirmAnalysis, setConfirmAnalysis] = useState(false)
  const jobIdRef = useRef<string | null>(null)
  const streamJob = useJobProgress(jobId)

  const { data: episode } = useQuery({
    queryKey: ['episode', episodeId],
    queryFn: () => episodesApi.get(episodeId),
  })
  const currentEp = episode?.number ?? 0

  const { data: allChars = [], isLoading: loadingChars } = useQuery({
    queryKey: ['characters', projectId],
    queryFn: () => charactersApi.list(projectId),
  })
  const { data: allLocs = [], isLoading: loadingLocs } = useQuery({
    queryKey: ['locations', projectId],
    queryFn: () => locationsApi.list(projectId),
  })
  const { data: factions = [] } = useQuery({
    queryKey: ['factions', projectId],
    queryFn: () => factionsApi.list(projectId),
  })
  const { data: catalog = [] } = useQuery({
    queryKey: ['props', projectId],
    queryFn: () => propsApi.list(projectId),
  })
  const factionReferences = new Map(factions.map(faction => [
    faction.name, catalog.find(item => item.referenceOnly && item.factionName === faction.name),
  ]))
  const managedReferenceIds = new Set([...factionReferences.values()].map(reference => reference?._id))
  const visibleProps = showAll ? catalog : catalog.filter(item => !item.episodes?.length || item.episodes.includes(currentEp))
  const props = visibleProps.filter(item => !item.referenceOnly)
  const extras = visibleProps.filter(item => item.referenceOnly && !managedReferenceIds.has(item._id))
  const shownProps = tab === 'extras' ? extras : props
  const entryKind = manualTabs[tab]
  const addLabel = { chars: 'ตัวละคร', locs: 'สถานที่', props: 'สิ่งของ', extras: 'ภาพอ้างอิงอื่น ๆ', factions: 'กลุ่ม/ชุด' }[tab]

  const characterIds = new Set(statusData?.bible?.characterIds)
  const locationIds = new Set(statusData?.bible?.locationIds)
  const chars = showAll ? allChars : allChars.filter(c => characterIds.has(c._id))
  const locs = showAll ? allLocs : allLocs.filter(l => locationIds.has(l._id))
  const tabSlots = {
    chars: chars.flatMap(characterReferenceKeys),
    locs: locs.map(loc => locationImageKey(loc._id)),
    factions: [...factionReferences.values()].flatMap(ref => ref ? [propImageKey(ref._id)] : []),
    props: props.map(prop => propImageKey(prop._id)),
    extras: extras.map(extra => propImageKey(extra._id)),
  }

  const runS1 = useMutation({
    mutationFn: (confirmBibleRerun: boolean) => episodesApi.runStage(episodeId, 'S1', { confirmBibleRerun }),
    onSuccess: (id) => { jobIdRef.current = id; setJobId(id) },
    onError: error => {
      if (isAxiosError<{ code?: string }>(error) && error.response?.data?.code === 'BIBLE_RERUN_CONFIRMATION') {
        setConfirmAnalysis(true)
      }
      return qc.invalidateQueries({ queryKey: ['episode-status', episodeId] })
    },
  })
  const analysisActive = Boolean(statusData?.bibleAnalysis?.inProgress || (streamJob && isActiveJob(streamJob)))

  useEffect(() => {
    if (streamJob?.status === 'succeeded' && jobIdRef.current) {
      jobIdRef.current = null
      qc.invalidateQueries({ queryKey: ['characters', projectId] })
      qc.invalidateQueries({ queryKey: ['locations', projectId] })
      qc.invalidateQueries({ queryKey: ['factions', projectId] })
      qc.invalidateQueries({ queryKey: ['props', projectId] })
      qc.invalidateQueries({ queryKey: ['episode-status', episodeId] })
      setTimeout(() => setJobId(null), 1500)
    } else if (streamJob && !isActiveJob(streamJob) && jobIdRef.current) {
      jobIdRef.current = null
      void qc.invalidateQueries({ queryKey: ['episode-status', episodeId] })
    }
  }, [streamJob, projectId, episodeId, qc])

  function refreshBible(key: 'characters' | 'locations') {
    return Promise.all([
      qc.invalidateQueries({ queryKey: [key, projectId] }),
      qc.invalidateQueries({ queryKey: ['episode-status', episodeId] }),
    ])
  }

  const approveChar = useMutation({
    mutationFn: (id: string) => charactersApi.approve(id),
    onSuccess: () => refreshBible('characters'),
  })
  const approveLoc = useMutation({
    mutationFn: (id: string) => locationsApi.approve(id),
    onSuccess: () => refreshBible('locations'),
  })
  const updateChar = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<Character> }) => charactersApi.update(id, data),
    onSuccess: () => refreshBible('characters'),
  })
  const updateLoc = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<Location> }) => locationsApi.update(id, data),
    onSuccess: () => refreshBible('locations'),
  })
  const deleteChar = useMutation({
    mutationFn: (id: string) => charactersApi.delete(id),
    onSuccess: () => refreshBible('characters'),
  })
  const regenerateChar = useMutation({
    mutationFn: (id: string) => charactersApi.regenerateAppearance(id, currentEp || undefined),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['characters', projectId] }),
  })
  const resetChar = useMutation({
    mutationFn: (id: string) => charactersApi.resetAppearance(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['characters', projectId] }),
  })
  const fixUnknownChar = useMutation({
    mutationFn: (id: string) => charactersApi.fixUnknown(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['characters', projectId] }),
  })
  const updateFaction = useMutation({
    mutationFn: ({ name, data }: { name: string; data: Partial<Faction> }) => factionsApi.update(projectId, name, data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['factions', projectId] }),
  })
  const deleteFaction = useMutation({
    mutationFn: (name: string) => factionsApi.delete(projectId, name),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['factions', projectId] }),
  })
  const approveProp = useMutation({
    mutationFn: (id: string) => propsApi.approve(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['props', projectId] }),
  })
  const updateProp = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<PropObject> }) => propsApi.update(id, data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['props', projectId] }),
  })
  const deleteProp = useMutation({
    mutationFn: (id: string) => propsApi.delete(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['props', projectId] }),
  })

  const needsReviewChars = chars.filter(c => c.needsReview)
  function openMerge(character: Character) {
    setMergeResult(undefined)
    setMergeSource(character)
  }
  const bibleApproved = statusData?.steps.some(step => step.key === 'bible' && step.status === 'approved') ?? false
  const pendingChars = statusData?.counts ? statusData.counts.chars - statusData.counts.charsApproved : 0
  const pendingLocs = statusData?.counts ? statusData.counts.locs - statusData.counts.locsApproved : 0
  const pendingItems = [
    pendingChars > 0 ? `ตัวละคร ${pendingChars} คน` : '',
    pendingLocs > 0 ? `สถานที่ ${pendingLocs} แห่ง` : '',
  ].filter(Boolean).join(' และ ')

  return (
    <div className="workspace-page mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-xl font-semibold">ขั้น 2 – Bible &amp; Ref</h2>
          <EpisodeScopeToggle episodeNumber={currentEp} showAll={showAll} onToggle={() => setShowAll(value => !value)} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button data-action="primary"
            type="button"
            onClick={() => {
              if (statusData?.bibleAnalysis?.hasRun) {
                runS1.reset()
                setConfirmAnalysis(true)
              } else runS1.mutate(false)
            }}
            disabled={runS1.isPending || analysisActive}
            className="px-4 py-2 rounded disabled:opacity-40"
          >
            {(runS1.isPending || analysisActive) ? 'กำลังวิเคราะห์…' : 'ให้ AI วิเคราะห์'}
          </button>
          <button data-action="primary"
            type="button"
            onClick={onDone}
            disabled={!bibleApproved}
            className="px-6 py-2 rounded disabled:opacity-40"
          >
            ไปขั้น 3 – Clips <Icon name="arrowRight" className="ml-1 size-3.5" />
          </button>
        </div>
      </div>
      {confirmAnalysis && <BibleAnalysisDialog episodeNumber={currentEp} onCancel={() => { setConfirmAnalysis(false); runS1.reset() }}
        onConfirm={() => { setConfirmAnalysis(false); runS1.mutate(true) }} />}

      {/* needsReview queue */}
      {needsReviewChars.length > 0 && (
        <div className="bg-orange-50 border border-orange-200 rounded-lg p-4 space-y-2">
          <div className="text-sm font-medium text-orange-800">ต้องตัดสินใจ ({needsReviewChars.length} รายการ)</div>
          {needsReviewChars.map(c => (
            <div key={c._id} className="flex items-center gap-3 text-sm">
              <span className="font-medium">{c.name}</span>
              <span className="text-gray-500">ตรวจข้อมูลตัวละครหรือชุดที่เพิ่มมา หากเป็นคนเดียวกับตัวละครอื่นสามารถรวมรายการได้</span>
              <div className="ml-auto flex items-center gap-2">
                <button data-action="secondary" type="button" disabled={allChars.length < 2} onClick={() => openMerge(c)}
                  className="rounded px-2 py-1 text-xs">Merge</button>
                <button data-action="confirm" type="button" onClick={() => approveChar.mutate(c._id)}
                  className="rounded px-2 py-1 text-xs">ตรวจแล้ว</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {mergeSource && <MergeCharacterForm key={mergeSource._id} projectId={projectId} source={mergeSource} candidates={allChars}
        onCancel={() => setMergeSource(undefined)} onMerged={async (name, imageLinksFailed) => {
          await Promise.all([
            qc.invalidateQueries({ queryKey: ['characters', projectId] }),
            qc.invalidateQueries({ queryKey: ['locations', projectId] }),
            qc.invalidateQueries({ queryKey: ['props', projectId] }),
            qc.invalidateQueries({ queryKey: ['image-workspace', projectId] }),
            ...['episode-status', 'scenes', 'shots', 'scene-clips', 'projects'].map(key => qc.invalidateQueries({ queryKey: [key] })),
          ])
          setMergeSource(undefined)
          setMergeResult({ name, imageLinksFailed })
        }} />}
      {mergeResult && <p role="status" className="text-sm text-green-700">
        Merge แล้ว โดยใช้ “{mergeResult.name}” เป็นตัวละครหลัก
        {mergeResult.imageLinksFailed && ' · เชื่อมภาพบนเบราว์เซอร์ไม่สำเร็จ กรุณาตรวจภาพอ้างอิงของรายการหลัก'}
      </p>}

      <AiLoadingBanner job={streamJob} pending={runS1.isPending} label="AI กำลังอ่านนิยายและสร้าง Story Bible" />
      {runS1.isError && !confirmAnalysis && <p role="alert" className="text-sm text-red-700">{runS1.error.message}</p>}

      {statusData && !loadingChars && !loadingLocs && chars.length === 0 && locs.length === 0 && !jobId && (
        <div className="text-gray-500 text-sm bg-gray-50 rounded p-4">
          {showAll ? 'ยังไม่มีข้อมูลใน Bible ของโปรเจกต์นี้' : 'ยังไม่มีข้อมูลใน Bible ของตอนนี้'}
        </div>
      )}

      <>
          <ImageWorkspaceControls resources={resources} />
          {(chars.length > 0 || locs.length > 0 || visibleProps.length > 0) && (
            <p className="text-sm text-gray-500">หลังเลือกรูป ให้กด “อัปเดต Ref” · พรอมป์วิดีโอใช้ได้สูงสุด {MAX_REFERENCE_IMAGES} รูปต่อคลิป</p>
          )}
          <div className="app-tabs" role="group" aria-label="หมวด Bible และภาพอ้างอิง">
            {(['chars', 'locs', 'factions', 'props', 'extras'] as const).map(t => (
              <button data-action="select" key={t} type="button" aria-pressed={tab === t} className="app-tab"
                onClick={() => { if (tab !== t) changeAiTab(() => setTab(t), ['images', 'scenes']) }}>
                {t === 'chars' ? `ตัวละคร (${chars.length}${showAll ? '' : `/${allChars.length}`})` : t === 'locs' ? `สถานที่ (${locs.length}${showAll ? '' : `/${allLocs.length}`})` : t === 'factions' ? `กลุ่ม/ชุด (${factions.length})` : t === 'extras' ? `ภาพอ้างอิงอื่น ๆ (${extras.length})` : `สิ่งของ (${props.length})`}
                <RefTabWarnings slotKeys={tabSlots[t]} resources={resources} />
              </button>
            ))}
          </div>

          {savedEntry && <p role="status" className="text-sm text-green-700">บันทึก{savedEntry}แล้ว</p>}
          {entryToAdd === entryKind ? <AddBibleEntry key={entryKind} episodeId={episodeId} projectId={projectId} kind={entryKind}
            onCancel={() => setEntryToAdd(undefined)} onSaved={async () => {
              const key = { character: 'characters', location: 'locations', prop: 'props', extra: 'props', faction: 'factions' }[entryKind]
              await Promise.all([
                qc.invalidateQueries({ queryKey: [key, projectId] }),
                qc.invalidateQueries({ queryKey: ['episode-status', episodeId] }),
              ])
              setEntryToAdd(undefined)
              setSavedEntry(addLabel)
            }} /> : <button data-action="secondary" type="button" onClick={() => { setSavedEntry(''); setEntryToAdd(entryKind) }}
              className="rounded-lg px-3 py-1.5 text-sm font-medium">+ เพิ่ม{addLabel}</button>}

          <div className="resource-card-grid">
            {tab === 'chars' && (loadingChars
              ? <div className="text-gray-400">กำลังโหลด…</div>
              : chars.map(c => (
                <CharCard key={c._id} char={c} resources={resources}
                  currentEp={currentEp}
                  inCurrentEp={characterIds.has(c._id)}
                  showAll={showAll}
                  onApprove={() => approveChar.mutate(c._id)}
                  onDelete={() => deleteChar.mutate(c._id)}
                  onMerge={allChars.length > 1 ? () => openMerge(c) : undefined}
                  onUpdate={(data) => updateChar.mutateAsync({ id: c._id, data })}
                  onAddOutfit={async outfit => {
                    const saved = await charactersApi.addOutfit(c._id, outfit)
                    qc.setQueryData<Character[]>(['characters', projectId], current =>
                      current?.map(character => character._id === saved._id ? saved : character))
                    await refreshBible('characters')
                  }}
                  onRegenerate={() => regenerateChar.mutateAsync(c._id)}
                  onReset={() => resetChar.mutateAsync(c._id)}
                  onFixUnknown={() => fixUnknownChar.mutateAsync(c._id)}
                  onRefresh={() => qc.invalidateQueries({ queryKey: ['characters', projectId] })}
                />
              ))
            )}
            {tab === 'locs' && (loadingLocs
              ? <div className="text-gray-400">กำลังโหลด…</div>
              : locs.map(l => (
                <LocCard key={l._id} loc={l} resources={resources}
                  onRefresh={() => refreshBible('locations')}
                  onApprove={() => approveLoc.mutate(l._id)}
                  onUpdate={(data) => updateLoc.mutateAsync({ id: l._id, data })}
                />
              ))
            )}
            {tab === 'factions' && (factions.length === 0
              ? <div className="text-gray-400 text-sm">ยังไม่มีกลุ่ม/ชุด</div>
              : factions.map(f => (
                <FactionCard key={f.name} faction={f}
                  episodeId={episodeId} projectId={projectId} resources={resources}
                  reference={factionReferences.get(f.name)}
                  onApproveReference={id => approveProp.mutate(id)}
                  onUpdateReference={(id, data) => updateProp.mutateAsync({ id, data })}
                  onDeleteReference={id => deleteProp.mutate(id)}
                  onUpdate={(data) => updateFaction.mutateAsync({ name: f.name, data })}
                  onDelete={() => deleteFaction.mutate(f.name)}
                />
              ))
            )}
            {(tab === 'props' || tab === 'extras') && (
              shownProps.length === 0
                ? <div className="text-gray-400 text-sm">ยังไม่มี{addLabel}</div>
                : shownProps.map(p => (
                  <PropCard key={p._id} prop={p} resources={resources}
                    onApprove={() => approveProp.mutate(p._id)}
                    onUpdate={(data) => updateProp.mutateAsync({ id: p._id, data })}
                    onDelete={() => deleteProp.mutate(p._id)}
                  />
                ))
            )}
          </div>
        </>

      {statusLoadFailed && !statusData && <p role="alert" className="text-sm text-red-700">โหลดสถานะ Bible ของตอนนี้ไม่สำเร็จ</p>}
      {pendingItems && (
        <p role="status" className="rounded bg-orange-50 p-3 text-sm text-orange-700">
          ตอนนี้รออนุมัติ {pendingItems}
        </p>
      )}
      {statusData?.counts?.chars === 0 && !jobId && (
        <p className="text-sm text-gray-600">กด “ให้ AI วิเคราะห์” เพื่อหาตัวละครที่ใช้ในตอนนี้</p>
      )}
      <JobProgressPanel job={streamJob} onDismiss={() => setJobId(null)} />
    </div>
  )
}
