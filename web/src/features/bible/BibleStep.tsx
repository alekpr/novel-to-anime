import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { AiLoadingBanner } from '../../components/AiLoadingBanner'
import { BadgeSource } from '../../components/BadgeSource'
import { JobProgressPanel } from '../../components/JobProgressPanel'
import { useJobProgress } from '../../hooks/useJobProgress'
import { charactersApi, episodesApi, factionsApi, locationsApi, propsApi } from '../../lib/api'
import type { Character, CreatePropInput, Faction, Location, PropObject } from '../../lib/api'
import type { EpisodeStatusResult } from '../../hooks/useEpisodeStatus'

interface Props {
  projectId: string
  episodeId: string
  statusData?: EpisodeStatusResult
  statusLoadFailed: boolean
  onDone: () => void
}

function EditableField({ label, value, onSave }: { label: string; value: string; onSave: (v: string) => void }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  return (
    <div className="flex gap-2 items-start">
      <span className="text-gray-400 w-24 shrink-0 text-sm">{label}</span>
      {editing ? (
        <div className="flex-1 flex gap-1">
          <input value={draft} onChange={e => setDraft(e.target.value)}
            className="flex-1 text-sm border rounded px-2 py-0.5" autoFocus />
          <button onClick={() => { onSave(draft); setEditing(false) }}
            className="text-xs px-2 py-1 bg-blue-600 text-white rounded">✔</button>
          <button onClick={() => { setDraft(value); setEditing(false) }}
            className="text-xs px-2 py-1 border rounded">✕</button>
        </div>
      ) : (
        <div className="flex-1 flex gap-1 items-center group">
          <span className="text-sm">{value || <span className="text-gray-300">—</span>}</span>
          <button onClick={() => setEditing(true)}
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

function CharCard({ char, onApprove, onUpdate, onDelete, onRegenerate, onReset, onFixUnknown, onAudioDone, currentEp, inCurrentEp, showAll }: {
  char: Character
  onApprove: () => void
  onUpdate: (data: Partial<Character>) => void
  onDelete: () => void
  onRegenerate: () => void
  onReset: () => void
  onFixUnknown: () => void
  onAudioDone: () => void
  currentEp: number
  inCurrentEp: boolean
  showAll?: boolean
}) {
  const [open, setOpen] = useState(char.status !== 'approved')
  const [regenLoading, setRegenLoading] = useState(false)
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
          {outfits.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-gray-500 uppercase tracking-wide">ชุดแต่งกาย</div>
              {outfits.map((o, i) => {
                const isNew = !o.usedInScenes || o.usedInScenes.length === 0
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
          )}

          {/* Voice Prompt */}
          {char.voice?.voicePrompt && (
            <div className="text-xs text-gray-500 bg-white border rounded p-2">
              <span className="font-medium text-gray-400 block mb-1">Voice Prompt</span>
              {char.voice.voicePrompt}
            </div>
          )}

          {/* Audio Reference */}
          <AudioRefButton char={char} onDone={onAudioDone} />
        </div>
      )}
    </div>
  )
}

function PropCard({ prop, onApprove, onUpdate, onDelete }: {
  prop: PropObject
  onApprove: () => void
  onUpdate: (data: Partial<PropObject>) => void
  onDelete: () => void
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
          <span className={`text-xs px-1.5 py-0.5 rounded ${categoryColors[prop.category] ?? categoryColors.other}`}>{prop.category}</span>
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
          <EditableField label="description" value={prop.description} onSave={v => onUpdate({ description: v })} />
          <EditableField label="visualPrompt" value={prop.visualPrompt} onSave={v => onUpdate({ visualPrompt: v })} />
          <EditableField label="significance" value={prop.significance} onSave={v => onUpdate({ significance: v })} />
        </div>
      )}
    </div>
  )
}

function LocCard({ loc, onApprove, onUpdate }: {
  loc: Location
  onApprove: () => void
  onUpdate: (data: Partial<Location>) => void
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
        </div>
      )}
    </div>
  )
}

function FactionCard({ faction, onUpdate, onDelete }: { faction: Faction; onUpdate: (data: Partial<Faction>) => void; onDelete: () => void }) {
  const [open, setOpen] = useState(false)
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
          <EditableField label="คำอธิบาย" value={faction.costumeDescription} onSave={v => onUpdate({ costumeDescription: v })} />
          <EditableField label="Costume Prompt" value={faction.costumePrompt} onSave={v => onUpdate({ costumePrompt: v })} />
          <button
            onClick={() => { if (confirm(`ลบ faction "${faction.name}"?`)) onDelete() }}
            className="text-xs px-2 py-1 text-red-500 border border-red-200 rounded hover:bg-red-50"
          >✕ ลบ</button>
        </div>
      )}
    </div>
  )
}

function AddFactionModal({ onClose, onSave }: { onClose: () => void; onSave: (f: Partial<Faction> & { name: string }) => void }) {
  const [form, setForm] = useState({ name: '', description: '', costumeDescription: '', costumePrompt: '' })
  const set = (k: string, v: string) => setForm(f => ({ ...f, [k]: v }))
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg p-6 space-y-4" onClick={e => e.stopPropagation()}>
        <div className="flex justify-between items-center">
          <h3 className="font-semibold text-lg">เพิ่ม Faction / กลุ่ม</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">✕</button>
        </div>
        <div className="space-y-3">
          <div>
            <label className="text-xs text-gray-500 mb-1 block">ชื่อกลุ่ม *</label>
            <input className="w-full border rounded px-3 py-2 text-sm" placeholder="เช่น ศิษย์สายใน" value={form.name} onChange={e => set('name', e.target.value)} />
          </div>
          <div>
            <label className="text-xs text-gray-500 mb-1 block">คำอธิบาย (ไทย)</label>
            <input className="w-full border rounded px-3 py-2 text-sm" placeholder="บทบาทของกลุ่มในเรื่อง" value={form.description} onChange={e => set('description', e.target.value)} />
          </div>
          <div>
            <label className="text-xs text-gray-500 mb-1 block">บรรยายชุด (ไทย)</label>
            <textarea className="w-full border rounded px-3 py-2 text-sm resize-none" rows={2} placeholder="ชุดสีอะไร วัสดุอะไร ลวดลายอะไร" value={form.costumeDescription} onChange={e => set('costumeDescription', e.target.value)} />
          </div>
          <div>
            <label className="text-xs text-gray-500 mb-1 block">Costume Prompt (English — สำหรับ image gen)</label>
            <textarea className="w-full border rounded px-3 py-2 text-sm resize-none font-mono" rows={3} placeholder='wearing pale blue inner robe with silver embroidery, white sash, inner disciple style' value={form.costumePrompt} onChange={e => set('costumePrompt', e.target.value)} />
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button onClick={onClose} className="px-4 py-2 text-sm border rounded hover:bg-gray-50">ยกเลิก</button>
          <button
            onClick={() => { if (form.name.trim()) { onSave(form); onClose() } }}
            disabled={!form.name.trim()}
            className="px-4 py-2 text-sm bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-40"
          >บันทึก</button>
        </div>
      </div>
    </div>
  )
}

const PROP_CATEGORIES: PropObject['category'][] = [
  'weapon', 'artifact', 'clothing', 'document', 'container', 'tool', 'food', 'vehicle', 'other',
]

function AddPropModal({ currentEp, onClose, onSave }: {
  currentEp: number
  onClose: () => void
  onSave: (prop: CreatePropInput) => void
}) {
  const [form, setForm] = useState({
    name: '', aliases: '', category: 'other' as PropObject['category'],
    description: '', visualPrompt: '', significance: '',
  })
  const set = (key: keyof typeof form, value: string) => setForm(current => ({ ...current, [key]: value }))
  const save = () => {
    const name = form.name.trim()
    if (!name) return
    onSave({
      name,
      aliases: form.aliases.split(',').map(value => value.trim()).filter(Boolean),
      category: form.category,
      description: form.description.trim(),
      visualPrompt: form.visualPrompt.trim(),
      significance: form.significance.trim(),
      episodes: currentEp ? [currentEp] : [],
    })
    onClose()
  }
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg p-6 space-y-4" onClick={event => event.stopPropagation()}>
        <div className="flex justify-between items-center">
          <h3 className="font-semibold text-lg">เพิ่มสิ่งของ / Prop</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">✕</button>
        </div>
        <div className="space-y-3">
          <label className="block text-xs text-gray-500">
            ชื่อสิ่งของ *
            <input className="mt-1 w-full border rounded px-3 py-2 text-sm" value={form.name}
              onChange={event => set('name', event.target.value)} />
          </label>
          <label className="block text-xs text-gray-500">
            ชื่ออื่น (คั่นด้วย comma)
            <input className="mt-1 w-full border rounded px-3 py-2 text-sm" value={form.aliases}
              onChange={event => set('aliases', event.target.value)} />
          </label>
          <label className="block text-xs text-gray-500">
            ประเภท
            <select className="mt-1 w-full border rounded px-3 py-2 text-sm" value={form.category}
              onChange={event => set('category', event.target.value)}>
              {PROP_CATEGORIES.map(category => <option key={category} value={category}>{category}</option>)}
            </select>
          </label>
          <label className="block text-xs text-gray-500">
            คำอธิบาย
            <textarea className="mt-1 w-full border rounded px-3 py-2 text-sm" rows={2} value={form.description}
              onChange={event => set('description', event.target.value)} />
          </label>
          <label className="block text-xs text-gray-500">
            Visual Prompt (English)
            <textarea className="mt-1 w-full border rounded px-3 py-2 text-sm font-mono" rows={3} value={form.visualPrompt}
              onChange={event => set('visualPrompt', event.target.value)} />
          </label>
          <label className="block text-xs text-gray-500">
            ความสำคัญต่อเรื่อง
            <textarea className="mt-1 w-full border rounded px-3 py-2 text-sm" rows={2} value={form.significance}
              onChange={event => set('significance', event.target.value)} />
          </label>
        </div>
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 text-sm border rounded">ยกเลิก</button>
          <button onClick={save} disabled={!form.name.trim()}
            className="px-4 py-2 text-sm bg-blue-600 text-white rounded disabled:opacity-40">บันทึก</button>
        </div>
      </div>
    </div>
  )
}

export function BibleStep({ projectId, episodeId, statusData, statusLoadFailed, onDone }: Props) {
  const qc = useQueryClient()
  const [tab, setTab] = useState<'chars' | 'locs' | 'factions' | 'props'>('chars')
  const [showAll, setShowAll] = useState(false)
  const [showAddFaction, setShowAddFaction] = useState(false)
  const [showAddProp, setShowAddProp] = useState(false)
  const [jobId, setJobId] = useState<string | null>(null)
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
  const { data: props = [] } = useQuery({
    queryKey: ['props', projectId],
    queryFn: () => propsApi.list(projectId),
  })

  const characterIds = new Set(statusData?.bible?.characterIds)
  const locationIds = new Set(statusData?.bible?.locationIds)
  const chars = showAll ? allChars : allChars.filter(c => characterIds.has(c._id))
  const locs = showAll ? allLocs : allLocs.filter(l => locationIds.has(l._id))

  const runS1 = useMutation({
    mutationFn: () => episodesApi.runStage(episodeId, 'S1'),
    onSuccess: (id) => { jobIdRef.current = id; setJobId(id) },
  })

  useEffect(() => {
    if (streamJob?.status === 'succeeded' && jobIdRef.current) {
      jobIdRef.current = null
      qc.invalidateQueries({ queryKey: ['characters', projectId] })
      qc.invalidateQueries({ queryKey: ['locations', projectId] })
      qc.invalidateQueries({ queryKey: ['factions', projectId] })
      qc.invalidateQueries({ queryKey: ['props', projectId] })
      qc.invalidateQueries({ queryKey: ['episode-status', episodeId] })
      setTimeout(() => setJobId(null), 1500)
    }
  }, [streamJob?.status, projectId, episodeId, qc])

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
    mutationFn: (id: string) => charactersApi.regenerateAppearance(id),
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
  const createFaction = useMutation({
    mutationFn: (data: Partial<Faction> & { name: string }) => factionsApi.create(projectId, data),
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
  const createProp = useMutation({
    mutationFn: (data: CreatePropInput) => propsApi.create(projectId, data),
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
          <button
            onClick={() => setShowAll(v => !v)}
            aria-pressed={showAll}
            className={`text-xs px-2.5 py-1 rounded border transition-colors ${
              showAll ? 'bg-blue-100 border-blue-300 text-blue-700' : 'border-gray-300 text-gray-500 hover:bg-gray-50'
            }`}
          >
            {showAll ? '🌐 ทั้งโปรเจกต์' : currentEp ? `📌 EP${currentEp} เท่านั้น` : '📌 ตอนนี้เท่านั้น'}
          </button>
        </div>
        <button
          onClick={() => runS1.mutate()}
          disabled={runS1.isPending || !!jobId}
          className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-40"
        >
          {(runS1.isPending || streamJob?.status === 'queued' || streamJob?.status === 'running') ? '⏳ กำลังวิเคราะห์…' : '🤖 ให้ AI วิเคราะห์'}
        </button>
      </div>

      {/* needsReview queue */}
      {needsReviewChars.length > 0 && (
        <div className="bg-orange-50 border border-orange-200 rounded-lg p-4 space-y-2">
          <div className="text-sm font-medium text-orange-800">⚠ ต้องตัดสินใจ ({needsReviewChars.length} รายการ)</div>
          {needsReviewChars.map(c => (
            <div key={c._id} className="flex items-center gap-3 text-sm">
              <span className="font-medium">{c.name}</span>
              <span className="text-gray-500">อาจซ้ำกับตัวละครที่มีอยู่</span>
              <button onClick={() => approveChar.mutate(c._id)}
                className="ml-auto text-xs px-2 py-1 bg-green-600 text-white rounded">รวม/อนุมัติ</button>
            </div>
          ))}
        </div>
      )}

      <AiLoadingBanner job={streamJob} pending={runS1.isPending} label="AI กำลังอ่านนิยายและสร้าง Story Bible" />
      {runS1.isError && <p role="alert" className="text-sm text-red-700">เริ่มงานไม่สำเร็จ กรุณาลองอีกครั้ง</p>}

      {statusData && !loadingChars && !loadingLocs && chars.length === 0 && locs.length === 0 && !jobId && (
        <div className="text-gray-500 text-sm bg-gray-50 rounded p-4">
          {showAll ? 'ยังไม่มีข้อมูลใน Bible ของโปรเจกต์นี้' : 'ยังไม่มีข้อมูลใน Bible ของตอนนี้'}
        </div>
      )}

      {!loadingChars && !loadingLocs && (
        <>
          <div className="flex gap-2 border-b">
            {(['chars', 'locs', 'factions', 'props'] as const).map(t => (
              <button key={t} onClick={() => setTab(t)}
                className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors
                  ${tab === t ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
                {t === 'chars' ? `ตัวละคร (${chars.length}${showAll ? '' : `/${allChars.length}`})` : t === 'locs' ? `สถานที่ (${locs.length}${showAll ? '' : `/${allLocs.length}`})` : t === 'factions' ? `กลุ่ม/ชุด (${factions.length})` : `สิ่งของ (${props.length})`}
              </button>
            ))}
          </div>

          <div className="space-y-3">
            {tab === 'chars' && (loadingChars
              ? <div className="text-gray-400">กำลังโหลด…</div>
              : chars.map(c => (
                <CharCard key={c._id} char={c}
                  currentEp={currentEp}
                  inCurrentEp={characterIds.has(c._id)}
                  showAll={showAll}
                  onApprove={() => approveChar.mutate(c._id)}
                  onDelete={() => deleteChar.mutate(c._id)}
                  onUpdate={(data) => updateChar.mutate({ id: c._id, data })}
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
                <LocCard key={l._id} loc={l}
                  onApprove={() => approveLoc.mutate(l._id)}
                  onUpdate={(data) => updateLoc.mutate({ id: l._id, data })}
                />
              ))
            )}
            {tab === 'factions' && (
              <>
                <button
                  onClick={() => setShowAddFaction(true)}
                  className="text-sm px-3 py-1.5 border border-blue-300 text-blue-600 rounded hover:bg-blue-50"
                >
                  + เพิ่ม Faction
                </button>
                {factions.length === 0
                  ? <div className="text-gray-400 text-sm">ยังไม่มีข้อมูลกลุ่ม — ให้ AI วิเคราะห์หรือเพิ่มเอง</div>
                  : factions.map(f => (
                    <FactionCard key={f.name} faction={f}
                      onUpdate={(data) => updateFaction.mutate({ name: f.name, data })}
                      onDelete={() => deleteFaction.mutate(f.name)}
                    />
                  ))
                }
              </>
            )}
            {tab === 'props' && (
              <>
                <button onClick={() => setShowAddProp(true)}
                  className="text-sm px-3 py-1.5 border border-blue-300 text-blue-600 rounded hover:bg-blue-50">
                  + เพิ่มสิ่งของ
                </button>
                {createProp.isError && <p role="alert" className="text-sm text-red-700">{createProp.error.message}</p>}
                {props.length === 0
                  ? <div className="text-gray-400 text-sm">ยังไม่มีสิ่งของ — ให้ AI วิเคราะห์หรือเพิ่มเอง</div>
                  : props.map(p => (
                    <PropCard key={p._id} prop={p}
                      onApprove={() => approveProp.mutate(p._id)}
                      onUpdate={(data) => updateProp.mutate({ id: p._id, data })}
                      onDelete={() => deleteProp.mutate(p._id)}
                    />
                  ))}
              </>
            )}
          </div>
        </>
      )}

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
      {showAddFaction && (
        <AddFactionModal
          onClose={() => setShowAddFaction(false)}
          onSave={(data) => createFaction.mutate(data)}
        />
      )}
      {showAddProp && (
        <AddPropModal
          currentEp={currentEp}
          onClose={() => setShowAddProp(false)}
          onSave={data => createProp.mutate(data)}
        />
      )}
    </div>
  )
}
