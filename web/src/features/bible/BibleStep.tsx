import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { isAxiosError } from 'axios'
import { AiLoadingBanner } from '../../components/AiLoadingBanner'
import { changeAiTab } from '../../lib/aiWork'
import { BadgeSource } from '../../components/BadgeSource'
import { JobProgressPanel } from '../../components/JobProgressPanel'
import { useJobProgress } from '../../hooks/useJobProgress'
import { charactersApi, createBibleEntry, episodesApi, factionsApi, isActiveJob, locationsApi, propsApi } from '../../lib/api'
import type { Character, Faction, Location, NewBibleEntry, NewCharacterOutfit, PropObject } from '../../lib/api'
import type { EpisodeStatusResult } from '../../hooks/useEpisodeStatus'
import { ImageResourceSlot, ImageWorkspaceControls } from '../images/ImageResourceControls'
import { EpisodeScopeToggle } from '../../components/EpisodeScopeToggle'
import { characterImageKey, locationImageKey, outfitImageKeys, propImageKey, type EpisodeImageResources } from '../images/useImageResources'
import { characterReferenceKeys } from '../../../../src/utils/imageReferenceKeys'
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

function EditableField({ label, value, onSave }: { label: string; value: string; onSave: (v: string) => Promise<unknown> }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const dirty = draft !== value

  async function save() {
    setError('')
    setSaving(true)
    try {
      await onSave(draft)
      setEditing(false)
      setSaved(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'บันทึกไม่สำเร็จ กรุณาลองอีกครั้ง')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex w-full min-w-0 gap-2 items-start">
      <span className="text-gray-400 w-24 shrink-0 text-sm">{label}</span>
      {editing ? (
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap gap-1">
            <input aria-label={label} value={draft} disabled={saving} onChange={e => setDraft(e.target.value)}
              className="min-w-0 flex-1 text-sm border rounded px-2 py-0.5" autoFocus />
            <button type="button" onClick={() => void save()} disabled={!dirty || saving}
              className="text-xs px-2 py-1 bg-blue-600 text-white rounded">{saving ? 'กำลังบันทึก…' : 'บันทึก'}</button>
            <button type="button" disabled={saving} onClick={() => { setDraft(value); setEditing(false) }}
              className="text-xs px-2 py-1 border rounded">ยกเลิก</button>
          </div>
          {dirty && !saving && <p role="status" className="text-xs text-amber-800">ยังไม่ได้บันทึก</p>}
          {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
        </div>
      ) : (
        <div className="flex-1 flex gap-1 items-center group">
          <span className="text-sm">{value || <span className="text-gray-300">—</span>}</span>
          {saved && <span role="status" className="shrink-0 text-xs text-green-700">บันทึกแล้ว</span>}
          <button type="button" aria-label={`แก้ ${label}`} onClick={() => { setDraft(value); setSaved(false); setError(''); setEditing(true) }}
            className="text-xs text-gray-300 hover:text-gray-500 opacity-0 group-hover:opacity-100 ml-1">แก้</button>
        </div>
      )}
    </div>
  )
}

function AudioRefButton({ char, onDone }: { char: Character; onDone: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const qc = useQueryClient()
  const hasAudio = !!char.voice?.audioReference

  async function handleFile(file: File) {
    setUploading(true); setError(null)
    try {
      await charactersApi.uploadAudio(char._id, file)
      await qc.invalidateQueries({ queryKey: ['characters'] })
      onDone()
    } catch (e: any) {
      setError(e?.response?.data?.error ?? 'อัปโหลดไม่สำเร็จ')
    } finally { setUploading(false) }
  }

  async function handleDelete() {
    if (!confirm(`ลบไฟล์เสียงอ้างอิงของ "${char.name}"?`)) return
    setUploading(true); setError(null)
    try {
      await charactersApi.deleteAudio(char._id)
      await qc.invalidateQueries({ queryKey: ['characters'] })
    } catch (e: any) {
      setError(e?.response?.data?.error ?? 'ลบไม่สำเร็จ')
    } finally { setUploading(false) }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <input ref={inputRef} type="file" accept=".mp3,.wav,.m4a,.aac,.ogg,.flac" className="hidden"
        onChange={e => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = '' }} />
      {hasAudio ? (
        <>
          <span className="flex items-center gap-1 text-xs text-green-700 bg-green-50 border border-green-200 rounded px-2 py-1">
            🎙 Audio ref พร้อม
          </span>
          <button type="button" onClick={() => inputRef.current?.click()} disabled={uploading}
            className="text-xs px-2 py-1 border rounded hover:bg-gray-50 disabled:opacity-40">
            {uploading ? 'กำลังอัปโหลด…' : '↑ เปลี่ยนไฟล์'}
          </button>
          <button type="button" onClick={handleDelete} disabled={uploading}
            className="text-xs px-2 py-1 text-red-500 border border-red-200 rounded hover:bg-red-50 disabled:opacity-40">✕</button>
        </>
      ) : (
        <button type="button" onClick={() => inputRef.current?.click()} disabled={uploading}
          className="text-xs px-2 py-1 border border-dashed border-gray-300 rounded hover:bg-gray-50 disabled:opacity-40 text-gray-500">
          {uploading ? 'กำลังอัปโหลด…' : '🎙 Upload Audio Ref'}
        </button>
      )}
      {error && <span className="text-xs text-red-600">{error}</span>}
    </div>
  )
}

function CharCard({ char, onApprove, onUpdate, onAddOutfit, onDelete, onMerge, onRegenerate, onReset, onFixUnknown, onAudioDone, currentEp, inCurrentEp, showAll, resources }: {
  char: Character
  onApprove: () => void
  onUpdate: (data: Partial<Character>) => Promise<unknown>
  onAddOutfit: (outfit: NewCharacterOutfit) => Promise<unknown>
  onDelete: () => void
  onMerge?: () => void
  onRegenerate: () => void
  onReset: () => void
  onFixUnknown: () => void
  onAudioDone: () => void
  currentEp: number
  inCurrentEp: boolean
  showAll?: boolean
  resources: EpisodeImageResources
}) {
  const [open, setOpen] = useState(char.status !== 'approved')
  const [regenLoading, setRegenLoading] = useState(false)
  const [addingOutfit, setAddingOutfit] = useState(false)
  const [savedOutfit, setSavedOutfit] = useState('')
  const inferred = char.appearance?.inferredFields ?? []
  const outfits = char.outfits ?? []
  const appearanceEpisodes = [...new Set([...(char.episodes ?? []), ...(inCurrentEp && currentEp ? [currentEp] : [])])]
  const hasUnknown = char.appearance && Object.entries(char.appearance)
    .some(([k, v]) => k !== 'inferredFields' && String(v).toLowerCase() === 'unknown')
  // outfit ที่เพิ่งเข้ามาใน EP นี้ = usedInScenes ว่าง (ยังไม่ได้ assign) หรือดูจาก episodes


  return (
    <div className={`border rounded-lg overflow-hidden ${char.status === 'approved' ? 'border-green-300' : char.needsReview ? 'border-orange-400' : ''}`}>
      <div className="flex justify-between items-center px-4 py-3 bg-white">
        <button onClick={() => setOpen(o => !o)} className="flex items-center gap-2 flex-1 text-left">
          <span className="font-semibold">{char.name}</span>
          {char.aliases.length > 0 && <span className="text-xs text-gray-400">({char.aliases.join(', ')})</span>}
          <span className={`text-xs px-1.5 py-0.5 rounded ${char.role === 'main' ? 'bg-blue-100 text-blue-700' : 'bg-gray-100 text-gray-600'}`}>
            {char.role}
          </span>
          {char.needsReview && <span className="text-xs bg-orange-100 text-orange-700 px-1.5 py-0.5 rounded">⚠ ต้องตรวจ</span>}
          {showAll && appearanceEpisodes.length > 0 && (
            <span className="text-xs bg-gray-100 text-gray-500 px-1.5 py-0.5 rounded">
              EP {appearanceEpisodes.sort((a, b) => a - b).join(', ')}
            </span>
          )}
          {outfits.length > 0 && <span className="text-xs bg-purple-100 text-purple-700 px-1.5 py-0.5 rounded">{outfits.length} ชุด</span>}
          <span className="text-gray-300 text-xs ml-1">{open ? '▲' : '▼'}</span>
        </button>
        {char.status === 'approved'
          ? <span className="text-green-600 text-sm shrink-0">✔ อนุมัติแล้ว</span>
          : <div className="flex gap-1 shrink-0">
              <button onClick={onApprove} className="text-sm px-3 py-1 bg-green-600 text-white rounded hover:bg-green-700">อนุมัติ</button>
              <button onClick={() => { if (confirm(`ลบ "${char.name}" ออกจาก Bible?`)) onDelete() }}
                className="text-sm px-2 py-1 text-red-500 border border-red-200 rounded hover:bg-red-50">✕</button>
            </div>
        }
        {onMerge && <button type="button" onClick={onMerge} aria-label={`Merge ${char.name}`}
          className="ml-2 shrink-0 rounded border border-blue-300 px-2 py-1 text-xs text-blue-700">Merge</button>}
      </div>

      {open && (
        <div className="px-4 pb-4 pt-2 border-t bg-gray-50 space-y-3">
          {/* Appearance fields */}
          <div className="space-y-2">
            {char.appearance && Object.entries(char.appearance)
              .filter(([k]) => k !== 'inferredFields')
              .map(([k, v]) => (
                <div key={k} className="flex gap-2 items-center">
                  <EditableField
                    label={k}
                    value={String(v ?? '')}
                    onSave={(val) => onUpdate({ appearance: { ...char.appearance, [k]: val } as any })}
                  />
                  {inferred.includes(k) && <BadgeSource label="" type="inferred" />}
                </div>
              ))
            }
          </div>

          {/* Regenerate buttons */}
          <div className="flex gap-2 pt-1 flex-wrap">
            {hasUnknown && (
              <button
                onClick={async () => { setRegenLoading(true); await onFixUnknown(); setRegenLoading(false) }}
                disabled={regenLoading}
                className="text-xs px-2 py-1 border border-orange-300 text-orange-600 rounded hover:bg-orange-50 disabled:opacity-40"
              >
                🧹 ล้าง unknown
              </button>
            )}
            <button
              onClick={async () => { setRegenLoading(true); await onReset(); setRegenLoading(false) }}
              disabled={regenLoading}
              className="text-xs px-2 py-1 border rounded hover:bg-gray-100 disabled:opacity-40"
              title="สร้าง appearanceBlock ใหม่จากข้อมูล appearance ที่มีอยู่ (ยึดนิยายต้นฉบับ)"
            >
              🔄 Reset จากต้นฉบับ
            </button>
            <button
              onClick={async () => { setRegenLoading(true); await onRegenerate(); setRegenLoading(false) }}
              disabled={regenLoading}
              className="text-xs px-2 py-1 border rounded hover:bg-gray-100 disabled:opacity-40"
              title="ให้ AI สร้าง appearance ใหม่ให้แตกต่างจากตัวละครอื่น"
            >
              ✨ Regenerate (AI)
            </button>
            {regenLoading && <span className="text-xs text-gray-400 self-center">กำลังสร้าง…</span>}
          </div>

          {/* Outfits */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-gray-500">ชุดแต่งกาย</span>
              <button type="button" aria-expanded={addingOutfit} disabled={addingOutfit}
                className="rounded bg-purple-700 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                onClick={() => { setSavedOutfit(''); setAddingOutfit(true) }}>+ เพิ่มชุด</button>
            </div>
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
                  <div className="text-gray-500 text-xs mt-0.5">{o.description}</div>
                </div>
              )
            })}
          </div>

          {/* Voice Prompt */}
          {char.voice?.voicePrompt && (
            <div className="text-xs text-gray-500 bg-white border rounded p-2">
              <span className="font-medium text-gray-400 block mb-1">Voice Prompt</span>
              {char.voice.voicePrompt}
            </div>
          )}

          {/* Audio Reference */}
          <AudioRefButton char={char} onDone={onAudioDone} />
          <details>
            <summary className="cursor-pointer text-sm font-medium">ภาพอ้างอิงตัวละคร</summary>
            {char.singleImageReference ? <ImageResourceSlot slotKey={characterReferenceKeys(char)[0]} resources={resources} />
              : outfits.length ? outfitImageKeys(char).map((key, i) => <div key={key} className="mt-2">
              <span className="text-xs">{outfits[i].name}</span><ImageResourceSlot slotKey={key} resources={resources} />
            </div>) : <ImageResourceSlot slotKey={characterImageKey(char._id)} resources={resources} />}
          </details>
        </div>
      )}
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
  const [open, setOpen] = useState(prop.status !== 'approved')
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
    <div className={`border rounded-lg overflow-hidden ${prop.status === 'approved' ? 'border-green-300' : ''}`}>
      <div className="flex justify-between items-center px-4 py-3 bg-white">
        <button onClick={() => setOpen(o => !o)} className="flex items-center gap-2 flex-1 text-left">
          <span className="font-semibold">{prop.name}</span>
          {prop.aliases.length > 0 && <span className="text-xs text-gray-400">({prop.aliases.join(', ')})</span>}
          {!prop.referenceOnly && <span className={`text-xs px-1.5 py-0.5 rounded ${categoryColors[prop.category] ?? categoryColors.other}`}>{prop.category}</span>}
          {prop.episodes.length > 0 && <span className="text-xs text-gray-400">EP {prop.episodes.sort((a,b)=>a-b).join(', ')}</span>}
          <span className="text-gray-300 text-xs ml-1">{open ? '▲' : '▼'}</span>
        </button>
        {prop.status === 'approved'
          ? <span className="text-green-600 text-sm shrink-0">✔ อนุมัติแล้ว</span>
          : <div className="flex gap-1 shrink-0">
              <button onClick={onApprove} className="text-sm px-3 py-1 bg-green-600 text-white rounded hover:bg-green-700">อนุมัติ</button>
              <button onClick={() => { if (confirm(`ลบ "${prop.name}"?`)) onDelete() }}
                className="text-sm px-2 py-1 text-red-500 border border-red-200 rounded hover:bg-red-50">✕</button>
            </div>
        }
      </div>
      {open && (
        <div className="px-4 pb-4 pt-2 border-t bg-gray-50 space-y-2">
          <EditableField label={prop.referenceOnly ? 'ใช้ภาพอ้างอิง' : 'คำอธิบาย'} value={prop.description} onSave={v => onUpdate({ description: v })} />
          <EditableField label="รายละเอียดภาพ" value={prop.visualPrompt} onSave={v => onUpdate({ visualPrompt: v })} />
          {!prop.referenceOnly && <EditableField label="บทบาทในเรื่อง" value={prop.significance} onSave={v => onUpdate({ significance: v })} />}
          <ImageResourceSlot slotKey={propImageKey(prop._id)} resources={resources} />
        </div>
      )}
    </div>
  )
}

function LocCard({ loc, onApprove, onUpdate, resources }: {
  loc: Location
  onApprove: () => void
  onUpdate: (data: Partial<Location>) => Promise<unknown>
  resources: EpisodeImageResources
}) {
  const [open, setOpen] = useState(loc.status !== 'approved')
  return (
    <div className={`border rounded-lg overflow-hidden ${loc.status === 'approved' ? 'border-green-300' : ''}`}>
      <div className="flex justify-between items-center px-4 py-3 bg-white">
        <button onClick={() => setOpen(o => !o)} className="flex items-center gap-2 flex-1 text-left">
          <span className="font-semibold">{loc.name}</span>
          <span className="text-xs text-gray-400">{loc.type}</span>
          <span className="text-gray-300 text-xs ml-1">{open ? '▲' : '▼'}</span>
        </button>
        {loc.status === 'approved'
          ? <span className="text-green-600 text-sm shrink-0">✔ อนุมัติแล้ว</span>
          : <button onClick={onApprove} className="text-sm px-3 py-1 bg-green-600 text-white rounded hover:bg-green-700 shrink-0">อนุมัติ</button>
        }
      </div>
      {open && (
        <div className="px-4 pb-4 pt-2 border-t bg-gray-50 space-y-2">
          <EditableField label="description" value={loc.description ?? ''} onSave={v => onUpdate({ description: v })} />
          <ImageResourceSlot slotKey={locationImageKey(loc._id)} resources={resources} />
        </div>
      )}
    </div>
  )
}

function FactionCard({ faction, onUpdate, onDelete, episodeId, projectId, resources, reference, onApproveReference }: {
  faction: Faction
  onUpdate: (data: Partial<Faction>) => Promise<unknown>
  onDelete: () => void
  episodeId: string
  projectId: string
  resources: EpisodeImageResources
  reference?: PropObject
  onApproveReference: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const qc = useQueryClient()
  const createReference = useMutation({
    mutationFn: () => createBibleEntry(episodeId, { kind: 'extra', factionName: faction.name, name: faction.name,
      description: faction.costumeDescription || faction.description, visualPrompt: faction.costumePrompt }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['props', projectId] }),
  })
  return (
    <div className="border rounded-lg overflow-hidden">
      <button onClick={() => setOpen(o => !o)} className="w-full flex justify-between items-center px-4 py-3 bg-white text-left">
        <div className="flex items-center gap-2">
          <span className="font-semibold">{faction.name}</span>
          <span className="text-xs text-gray-400">{faction.description}</span>
        </div>
        <span className="text-gray-300 text-xs">{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div className="px-4 pb-4 pt-2 border-t bg-gray-50 space-y-3">
          <EditableField label="บทบาทของกลุ่ม" value={faction.description} onSave={v => onUpdate({ description: v })} />
          <EditableField label="รายละเอียดชุด" value={faction.costumeDescription} onSave={v => onUpdate({ costumeDescription: v })} />
          <EditableField label="พรอมป์ชุด" value={faction.costumePrompt} onSave={v => onUpdate({ costumePrompt: v })} />
          {reference ? <div className="space-y-2">
            <ImageResourceSlot slotKey={propImageKey(reference._id)} resources={resources} />
            {reference.status === 'draft' && <button type="button" onClick={() => onApproveReference(reference._id)}
              className="rounded bg-green-600 px-3 py-1 text-sm text-white">อนุมัติภาพอ้างอิง</button>}
          </div> : <div className="space-y-2">
            <button type="button" onClick={() => createReference.mutate()} disabled={createReference.isPending}
              className="rounded border px-3 py-1 text-sm disabled:opacity-50">+ เพิ่มช่องแนบภาพอ้างอิง</button>
            {createReference.isError && <p role="alert" className="text-sm text-red-700">เพิ่มช่องแนบภาพไม่สำเร็จ กรุณาลองอีกครั้ง</p>}
          </div>}
          <button
            onClick={() => { if (confirm(`ลบ faction "${faction.name}"?`)) onDelete() }}
            className="text-xs px-2 py-1 text-red-500 border border-red-200 rounded hover:bg-red-50"
          >✕ ลบ</button>
        </div>
      )}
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
  const props = catalog.filter(item => !item.referenceOnly)
  const extras = catalog.filter(item => item.referenceOnly)
  const shownProps = tab === 'extras' ? extras : props
  const entryKind = manualTabs[tab]
  const addLabel = { chars: 'ตัวละคร', locs: 'สถานที่', props: 'สิ่งของ', extras: 'ภาพอ้างอิงอื่น ๆ', factions: 'กลุ่ม/ชุด' }[tab]

  const characterIds = new Set(statusData?.bible?.characterIds)
  const locationIds = new Set(statusData?.bible?.locationIds)
  const chars = showAll ? allChars : allChars.filter(c => characterIds.has(c._id))
  const locs = showAll ? allLocs : allLocs.filter(l => locationIds.has(l._id))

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
    <div className="p-6 max-w-4xl mx-auto space-y-4">
      <div className="flex justify-between items-center">
        <div className="flex items-center gap-3">
          <h2 className="text-xl font-semibold">ขั้น 2 – Story Bible</h2>
          <EpisodeScopeToggle episodeNumber={currentEp} showAll={showAll} onToggle={() => setShowAll(value => !value)} />
        </div>
        <button
          onClick={() => {
            if (statusData?.bibleAnalysis?.hasRun) {
              runS1.reset()
              setConfirmAnalysis(true)
            } else runS1.mutate(false)
          }}
          disabled={runS1.isPending || analysisActive}
          className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-40"
        >
          {(runS1.isPending || analysisActive) ? '⏳ กำลังวิเคราะห์…' : '🤖 ให้ AI วิเคราะห์'}
        </button>
      </div>
      {confirmAnalysis && <BibleAnalysisDialog episodeNumber={currentEp} onCancel={() => { setConfirmAnalysis(false); runS1.reset() }}
        onConfirm={() => { setConfirmAnalysis(false); runS1.mutate(true) }} />}

      {/* needsReview queue */}
      {needsReviewChars.length > 0 && (
        <div className="bg-orange-50 border border-orange-200 rounded-lg p-4 space-y-2">
          <div className="text-sm font-medium text-orange-800">⚠ ต้องตัดสินใจ ({needsReviewChars.length} รายการ)</div>
          {needsReviewChars.map(c => (
            <div key={c._id} className="flex items-center gap-3 text-sm">
              <span className="font-medium">{c.name}</span>
              <span className="text-gray-500">อาจซ้ำกับตัวละครที่มีอยู่</span>
              <div className="ml-auto flex items-center gap-2">
                <button type="button" disabled={allChars.length < 2} onClick={() => openMerge(c)}
                  className="rounded bg-blue-700 px-2 py-1 text-xs text-white">Merge</button>
                <button type="button" onClick={() => approveChar.mutate(c._id)}
                  className="rounded border px-2 py-1 text-xs">เก็บแยก</button>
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
          <div className="flex flex-wrap gap-2 border-b">
            {(['chars', 'locs', 'factions', 'props', 'extras'] as const).map(t => (
              <button key={t} onClick={() => { if (tab !== t) changeAiTab(() => setTab(t)) }}
                className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors
                  ${tab === t ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
                {t === 'chars' ? `ตัวละคร (${chars.length}${showAll ? '' : `/${allChars.length}`})` : t === 'locs' ? `สถานที่ (${locs.length}${showAll ? '' : `/${allLocs.length}`})` : t === 'factions' ? `กลุ่ม/ชุด (${factions.length})` : t === 'extras' ? `ภาพอ้างอิงอื่น ๆ (${extras.length})` : `สิ่งของ (${props.length})`}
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
            }} /> : <button type="button" onClick={() => { setSavedEntry(''); setEntryToAdd(entryKind) }}
              className="rounded-lg border border-blue-300 px-3 py-1.5 text-sm font-medium text-blue-700">+ เพิ่ม{addLabel}</button>}

          <details className="rounded-lg border px-3 py-2">
            <summary className="cursor-pointer text-sm font-medium">โฟลเดอร์สำหรับแนบภาพอ้างอิง</summary>
            <div className="mt-2"><ImageWorkspaceControls resources={resources} /></div>
          </details>

          <div className="space-y-3">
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
                  onAudioDone={() => qc.invalidateQueries({ queryKey: ['characters', projectId] })}
                />
              ))
            )}
            {tab === 'locs' && (loadingLocs
              ? <div className="text-gray-400">กำลังโหลด…</div>
              : locs.map(l => (
                <LocCard key={l._id} loc={l} resources={resources}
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
                  reference={extras.find(item => item.factionName === f.name)}
                  onApproveReference={id => approveProp.mutate(id)}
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
      <button
        onClick={onDone}
        disabled={!bibleApproved}
        className="px-6 py-2 bg-green-600 text-white rounded hover:bg-green-700 disabled:opacity-40"
      >
        อนุมัติ Bible และไปขั้น Scenes ▶
      </button>

      <JobProgressPanel job={streamJob} onDismiss={() => setJobId(null)} />
    </div>
  )
}
