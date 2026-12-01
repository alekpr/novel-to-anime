import { useMutation, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { useState, useRef } from 'react'
import { EpisodeScopeToggle } from '../../components/EpisodeScopeToggle'
import { changeAiTab } from '../../lib/aiWork'
import { charactersApi, elevenLabsApi, locationsApi } from '../../lib/api'
import { characterReferenceSheet, locationReferenceSheet, propReferenceSheet } from '../../../../src/templates/referenceSheet'
import type { Character, Location, PropObject } from '../../lib/api'
import { hasUnattachedImage, ImageResourceSlot, ImageWorkspaceControls, RefStatusBadges, RefTabWarnings } from './ImageResourceControls'
import { MAX_REFERENCE_IMAGES } from '../../../../src/utils/videoClipInputs'
import { characterImageKey, locationImageKey, outfitImageKeys, propImageKey } from './useImageResources'
import { characterReferenceKeys } from '../../../../src/utils/imageReferenceKeys'
import type { EpisodeImageResources } from './useImageResources'

interface Props { projectId: string; currentEp: number; resources: EpisodeImageResources }

const missingImageBorder = 'border-orange-400 border-l-4'

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  function copy() {
    navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <button onClick={copy} className="text-xs px-2 py-1 border rounded hover:bg-gray-50 shrink-0">
      {copied ? '✔ copied' : 'copy'}
    </button>
  )
}

function PromptBlock({ label, text, highlight, reference }: {
  label: string; text: string; highlight?: boolean
  reference?: { slotKey: string; resources: EpisodeImageResources }
}) {
  if (!text) return null
  return (
    <div className="space-y-1">
      <div className="flex justify-between items-center">
        <span className={`text-xs font-medium uppercase tracking-wide ${highlight ? 'text-purple-600' : 'text-gray-500'}`}>
          {highlight && '★ '}{label}
        </span>
        <CopyButton text={text} />
      </div>
      <pre className={`text-xs border rounded p-3 whitespace-pre-wrap font-mono leading-relaxed overflow-x-auto
        ${highlight ? 'bg-purple-50 border-purple-200' : 'bg-gray-50'}`}>
        {text}
      </pre>
      {reference && <ImageResourceSlot {...reference} />}
    </div>
  )
}

function SpinIcon() {
  return (
    <svg className="animate-spin h-3 w-3" viewBox="0 0 24 24" fill="none">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
    </svg>
  )
}

function CharCard({ char, currentEp, onRefresh, resources }: {
  char: Character; currentEp: number; onRefresh: () => void; resources: EpisodeImageResources
}) {
  const [open, setOpen] = useState(false)
  const outfits = char.outfits ?? []
  const outfitKeys = outfitImageKeys(char)
  const photoKeys = characterReferenceKeys(char)
  const needsImage = hasUnattachedImage(photoKeys, resources)
  const appearance = char.appearanceBlock ||
    [char.appearance?.hair, char.appearance?.skin, char.appearance?.eyes, char.appearance?.build].filter(Boolean).join(', ')
  const isFirstEp = char.episodes?.[0] === currentEp
  const missingPrompts = outfits.filter((o) => !o.outfitPrompt || !o.outfitSheetPrompt)
  const hasNewOutfit = !isFirstEp && outfits.some((o) => !o.usedInScenes?.length)

  const genOutfits = useMutation({
    mutationFn: () => charactersApi.generateOutfitPrompts(char._id),
    onSuccess: onRefresh,
  })

  const regenAppearance = useMutation({
    mutationFn: () => charactersApi.regenerateAppearance(char._id, currentEp || undefined),
    onSuccess: onRefresh,
  })

  const resetAppearance = useMutation({
    mutationFn: () => charactersApi.resetAppearance(char._id),
    onSuccess: onRefresh,
  })

  return (
    <div className={`border rounded-lg overflow-hidden ${needsImage ? missingImageBorder : hasNewOutfit ? 'border-purple-300' : ''}`}>
      <div className={`flex flex-wrap items-center justify-between gap-2 px-4 py-3 ${needsImage ? 'bg-orange-50' : 'bg-white'}`}>
        <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}
          className="flex flex-1 flex-wrap items-center gap-2 text-left hover:text-blue-700">
          <span className="font-medium">{char.name}</span>
          <RefStatusBadges slotKeys={photoKeys} resources={resources} />
          <span className={`text-xs px-1.5 py-0.5 rounded ${char.role === 'main' ? 'bg-blue-100 text-blue-700' : 'bg-gray-100 text-gray-600'}`}>
            {char.role}
          </span>
          {char.status === 'approved' && <span className="text-green-600 text-xs">✔</span>}
          {hasNewOutfit && (
            <span className="text-xs bg-purple-100 text-purple-700 px-1.5 py-0.5 rounded">
              ★ ชุดใหม่ EP{currentEp}
            </span>
          )}
          {missingPrompts.length > 0 && (
            <span className="text-xs bg-orange-100 text-orange-700 px-1.5 py-0.5 rounded">
              ⚠ {missingPrompts.length} ชุดไม่มี prompt
            </span>
          )}
          <span aria-hidden="true" className="text-gray-400 text-sm">{open ? '▲' : '▼'}</span>
        </button>
        <div className="flex items-center gap-2 shrink-0">
          {missingPrompts.length > 0 && (
            <button
              onClick={() => genOutfits.mutate()}
              disabled={genOutfits.isPending}
              className="text-xs px-2 py-1 bg-purple-600 text-white rounded hover:bg-purple-700 disabled:opacity-40 flex items-center gap-1"
            >
              {genOutfits.isPending ? <><SpinIcon /> generating…</> : '🤖 Generate Outfit Prompts'}
            </button>
          )}
          <button
            onClick={() => resetAppearance.mutate()}
            disabled={resetAppearance.isPending}
            title="Reset appearanceBlock + characterSheetPrompt กลับไปยึดข้อมูลจากนิยายต้นฉบับ"
            className="text-xs px-2 py-1 bg-gray-500 text-white rounded hover:bg-gray-600 disabled:opacity-40 flex items-center gap-1"
          >
            {resetAppearance.isPending ? <><SpinIcon /> resetting…</> : '↩ Reset'}
          </button>
          <button
            onClick={() => regenAppearance.mutate()}
            disabled={regenAppearance.isPending}
            title="ออกแบบชุดหลักใหม่ให้เข้ากับเรื่องและแตกต่างจากชุดที่มี"
            className="text-xs px-2 py-1 bg-amber-500 text-white rounded hover:bg-amber-600 disabled:opacity-40 flex items-center gap-1"
          >
            {regenAppearance.isPending ? <><SpinIcon /> generating…</> : '🔄 Regen Appearance'}
          </button>
        </div>
      </div>
      {regenAppearance.isError && (
        <p role="alert" className="px-4 py-2 text-xs text-red-700">
          {isAxiosError<{ error?: string }>(regenAppearance.error) && regenAppearance.error.response?.data?.error
            || 'สร้างชุดใหม่ไม่สำเร็จ กรุณาลองอีกครั้ง'}
        </p>
      )}
      {open && (
        <div className="px-4 pb-4 space-y-4 border-t bg-white pt-3">

          {/* Outfit prompts — แยกต่อชุด */}
          {outfits.length > 0 && (
            <div className="space-y-3">
              <div className="text-xs font-medium text-gray-500 uppercase tracking-wide">Outfit Prompts</div>
              {outfits.map((o, i) => {
                const isNew = !o.usedInScenes?.length && !isFirstEp
                const needsOutfitImage = !char.singleImageReference && hasUnattachedImage([outfitKeys[i]], resources)
                return (
                  <div key={outfitKeys[i]} className={`rounded-lg border p-3 space-y-2 ${needsOutfitImage
                    ? `${missingImageBorder} bg-orange-50` : isNew ? 'border-purple-200 bg-purple-50' : 'border-gray-100'}`}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium">{o.name}</span>
                      {needsOutfitImage && <RefStatusBadges slotKeys={[outfitKeys[i]]} resources={resources} />}
                      {isNew && <span className="text-xs bg-purple-100 text-purple-700 px-1.5 py-0.5 rounded">ใหม่ EP{currentEp}</span>}
                      <span className="text-xs text-gray-400 flex-1 truncate">{o.description}</span>
                    </div>
                    {o.outfitPrompt
                      ? <PromptBlock label="Outfit Prompt (video/scene)" text={[!char.singleImageReference && o.referenceAppearance, o.outfitPrompt].filter(Boolean).join('\n')} highlight={isNew} />
                      : <div className="text-xs text-orange-500">⚠ ยังไม่มี outfitPrompt</div>
                    }
                    {!char.singleImageReference && <PromptBlock label="Character Reference 2×2" text={characterReferenceSheet(char.name, o.referenceAppearance || appearance, o.outfitPrompt || o.description)} highlight={isNew}
                      reference={{ slotKey: outfitKeys[i], resources }} />}
                  </div>
                )
              })}
            </div>
          )}

          {/* Base appearance (ไม่มีชุด) */}
          <PromptBlock label="Appearance Block (base — ไม่มีชุด)" text={appearance} />
          {char.singleImageReference && <PromptBlock label="ภาพอ้างอิงหลักของตัวละคร" text={characterReferenceSheet(char.name, appearance, char.referenceWardrobe || outfits[0]?.outfitPrompt || outfits[0]?.description || '')}
            reference={{ slotKey: photoKeys[0], resources }} />}
          {!char.singleImageReference && !outfits.length && <PromptBlock label="Character Reference 2×2" text={characterReferenceSheet(char.name, appearance, char.referenceWardrobe || char.appearance?.defaultOutfit || '')}
            reference={{ slotKey: characterImageKey(char._id), resources }} />}
          <PromptBlock label="Voice Prompt" text={char.voice?.voicePrompt ?? ''} />
        </div>
      )}
    </div>
  )
}

function PropCard({ prop, resources }: { prop: PropObject; resources: EpisodeImageResources }) {
  const [open, setOpen] = useState(false)
  const slotKey = propImageKey(prop._id)
  const needsImage = hasUnattachedImage([slotKey], resources)
  return (
    <div className={`border rounded-lg overflow-hidden ${needsImage ? missingImageBorder : ''}`}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}
        className={`flex flex-1 w-full flex-wrap items-center gap-2 px-4 py-3 text-left hover:text-blue-700 ${needsImage ? 'bg-orange-50' : 'bg-white'}`}>
        <span className="font-medium">{prop.name}</span>
        <RefStatusBadges slotKeys={[slotKey]} resources={resources} />
        {!prop.referenceOnly && <span className="text-xs text-gray-400">{prop.category}</span>}
        {prop.status === 'approved' && <span className="text-green-600 text-xs">✔</span>}
        <span aria-hidden="true" className="text-gray-400 text-sm ml-auto">{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div className="px-4 pb-4 space-y-3 border-t bg-white pt-3">
          {prop.description && <p className="text-xs text-gray-500">{prop.description}</p>}
          <PromptBlock label="Visual Prompt" text={prop.visualPrompt} />
          {prop.referenceOnly ? <ImageResourceSlot slotKey={slotKey} resources={resources} /> :
            <PromptBlock label="Prop Reference 2×2" text={propReferenceSheet(prop.name, prop.visualPrompt)} reference={{ slotKey, resources }} />}
        </div>
      )}
    </div>
  )
}

function ElevenLabsVoiceField({ char, onRefresh }: { char: Character; onRefresh: () => void }) {
  const [input, setInput] = useState(char.voice?.elevenLabsVoiceId ?? '')
  const [saved, setSaved] = useState(false)
  const save = useMutation({
    mutationFn: (voiceId: string) => elevenLabsApi.setVoice(char._id, voiceId),
    onSuccess: () => { setSaved(true); setTimeout(() => setSaved(false), 2000); onRefresh() },
  })
  const current = char.voice?.elevenLabsVoiceId ?? ''
  const dirty = input.trim() !== current
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-gray-500">ElevenLabs Voice ID</span>
        {current && <span className="text-xs text-green-600 bg-green-50 border border-green-200 rounded px-1.5 py-0.5">✓ ตั้งค่าแล้ว</span>}
      </div>
      <div className="flex gap-1.5">
        <input type="text" value={input} onChange={e => setInput(e.target.value)}
          placeholder="วาง Voice ID จาก elevenlabs.io/app/voice-lab"
          className="flex-1 rounded border px-2 py-1.5 text-xs font-mono text-slate-700 placeholder:text-slate-300"
        />
        <button type="button"
          onClick={() => save.mutate(input.trim())}
          disabled={save.isPending || !dirty}
          className="shrink-0 rounded bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-700 disabled:opacity-40">
          {save.isPending ? '…' : saved ? '✓' : 'บันทึก'}
        </button>
        {current && (
          <button type="button" onClick={() => { setInput(''); save.mutate('') }}
            disabled={save.isPending}
            className="shrink-0 rounded border border-red-200 px-2 py-1.5 text-xs text-red-500 hover:bg-red-50 disabled:opacity-40">✕</button>
        )}
      </div>
      {save.isError && <p className="text-xs text-red-600">{(save.error as any)?.response?.data?.error ?? 'บันทึกไม่สำเร็จ'}</p>}
      <p className="text-xs text-slate-400">หา Voice ID ได้ที่ elevenlabs.io → Voices → คลิก voice → copy ID ใต้ชื่อ</p>
    </div>
  )
}

function CharAudioCard({ char, onRefresh }: { char: Character; onRefresh: () => void }) {
  const [open, setOpen] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const qc = useQueryClient()
  const hasAudio = !!char.voice?.audioReference
  const audioLines = char.voice?.audioLines ?? []
  const regenVoice = useMutation({
    mutationFn: () => charactersApi.regenerateVoicePrompt(char._id),
    onSuccess: onRefresh,
  })

  async function handleUpload(file: File) {
    setUploading(true); setUploadError(null)
    try {
      await charactersApi.uploadAudio(char._id, file)
      await qc.invalidateQueries({ queryKey: ['characters'] })
      onRefresh()
    } catch (e: any) {
      setUploadError(e?.response?.data?.error ?? 'อัปโหลดไม่สำเร็จ')
    } finally { setUploading(false) }
  }

  async function handleDelete() {
    if (!confirm(`ลบไฟล์เสียงของ "${char.name}"?`)) return
    setUploading(true); setUploadError(null)
    try {
      await charactersApi.deleteAudio(char._id)
      await qc.invalidateQueries({ queryKey: ['characters'] })
      onRefresh()
    } catch (e: any) {
      setUploadError(e?.response?.data?.error ?? 'ลบไม่สำเร็จ')
    } finally { setUploading(false) }
  }

  return (
    <div className="border rounded-lg overflow-hidden">
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}
        className="flex flex-1 w-full flex-wrap items-center gap-2 px-4 py-3 bg-white text-left hover:text-blue-700">
        <span className="font-medium">{char.name}</span>
        <span className={`text-xs px-1.5 py-0.5 rounded ${char.role === 'main' ? 'bg-blue-100 text-blue-700' : 'bg-gray-100 text-gray-600'}`}>{char.role}</span>
        {audioLines.length > 0
          ? <span className="text-xs bg-green-100 text-green-700 px-1.5 py-0.5 rounded">💬 {audioLines.length} บรรทัด</span>
          : <span className="text-xs bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded">⚠ ยังไม่มีบทพูด</span>
        }
        {hasAudio
          ? <span className="text-xs bg-green-100 text-green-700 px-1.5 py-0.5 rounded">🎙 Audio ref พร้อม</span>
          : <span className="text-xs bg-gray-100 text-gray-500 px-1.5 py-0.5 rounded">🎙 ยังไม่มี audio</span>
        }
        <span aria-hidden="true" className="text-gray-400 text-sm ml-auto">{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div className="px-4 pb-4 space-y-3 border-t bg-white pt-3">
          {/* บทพูด */}
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-gray-500">บทพูดอ้างอิงเสียง</span>
            <button onClick={() => regenVoice.mutate()} disabled={regenVoice.isPending}
              className="text-xs px-2 py-1 bg-purple-600 text-white rounded hover:bg-purple-700 disabled:opacity-40 flex items-center gap-1">
              {regenVoice.isPending ? <><SpinIcon /> generating…</> : '✨ Generate บทพูด'}
            </button>
          </div>
          {audioLines.length === 0
            ? <p className="text-xs text-gray-400 bg-gray-50 rounded px-3 py-2">กด Generate บทพูด เพื่อสร้างบทพูด + emotion tags</p>
            : (
              <div className="space-y-2">
                {audioLines.map((l, i) => (
                  <div key={i} className="flex gap-2 items-start bg-gray-50 rounded px-3 py-2">
                    <span className="text-xs font-mono bg-purple-100 text-purple-700 px-1.5 py-0.5 rounded shrink-0">{l.tag}</span>
                    <span className="text-sm">{l.line}</span>
                  </div>
                ))}
              </div>
            )
          }
          {char.voice?.voicePrompt && <p className="text-xs text-gray-500 italic">🎙 {char.voice.voicePrompt}</p>}
          {/* ElevenLabs Voice ID */}
          <div className="border-t pt-3">
            <ElevenLabsVoiceField char={char} onRefresh={onRefresh} />
          </div>
          {/* Upload audio ref */}
          <div className="border-t pt-3">
            <input ref={inputRef} type="file" accept=".mp3,.wav,.m4a,.aac,.ogg,.flac" className="hidden"
              onChange={e => { const f = e.target.files?.[0]; if (f) handleUpload(f); e.target.value = '' }} />
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-gray-500">Audio Reference:</span>
              {hasAudio ? (
                <>
                  <span className="text-xs text-green-700 bg-green-50 border border-green-200 rounded px-2 py-1">🎙 พร้อม</span>
                  <button type="button" onClick={() => inputRef.current?.click()} disabled={uploading}
                    className="text-xs px-2 py-1 border rounded hover:bg-gray-50 disabled:opacity-40">
                    {uploading ? 'อัปโหลด…' : '↑ เปลี่ยนไฟล์'}
                  </button>
                  <button type="button" onClick={handleDelete} disabled={uploading}
                    className="text-xs px-2 py-1 text-red-500 border border-red-200 rounded hover:bg-red-50 disabled:opacity-40">✕</button>
                </>
              ) : (
                <button type="button" onClick={() => inputRef.current?.click()} disabled={uploading}
                  className="text-xs px-2 py-1 border border-dashed border-gray-300 rounded hover:bg-gray-50 disabled:opacity-40 text-gray-500">
                  {uploading ? 'อัปโหลด…' : '🎙 Upload Audio Ref'}
                </button>
              )}
              {uploadError && <span className="text-xs text-red-600">{uploadError}</span>}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function LocCard({ loc, onRefresh, resources }: { loc: Location; onRefresh: () => void; resources: EpisodeImageResources }) {
  const [open, setOpen] = useState(false)
  const slotKey = locationImageKey(loc._id)
  const needsImage = hasUnattachedImage([slotKey], resources)

  const regenPrompts = useMutation({
    mutationFn: () => locationsApi.regeneratePrompts(loc._id),
    onSuccess: onRefresh,
  })

  const resetPrompts = useMutation({
    mutationFn: () => locationsApi.resetPrompts(loc._id),
    onSuccess: onRefresh,
  })

  return (
    <div className={`border rounded-lg overflow-hidden ${needsImage ? missingImageBorder : ''}`}>
      <div className={`flex flex-wrap items-center justify-between gap-2 px-4 py-3 ${needsImage ? 'bg-orange-50' : 'bg-white'}`}>
        <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}
          className="flex flex-1 flex-wrap items-center gap-2 text-left hover:text-blue-700">
          <span className="font-medium">{loc.name}</span>
          <RefStatusBadges slotKeys={[slotKey]} resources={resources} />
          <span className="text-xs text-gray-500">{loc.type}</span>
          {loc.status === 'approved' && <span className="text-green-600 text-xs">✔</span>}
          <span aria-hidden="true" className="text-gray-400 text-sm">{open ? '▲' : '▼'}</span>
        </button>
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => resetPrompts.mutate()}
            disabled={resetPrompts.isPending}
            title="Reset locationBlock + masterPrompt กลับไปยึดข้อมูลจากนิยายต้นฉบับ"
            className="text-xs px-2 py-1 bg-gray-500 text-white rounded hover:bg-gray-600 disabled:opacity-40 flex items-center gap-1"
          >
            {resetPrompts.isPending ? <><SpinIcon /> resetting…</> : '↩ Reset'}
          </button>
          <button
            onClick={() => regenPrompts.mutate()}
            disabled={regenPrompts.isPending}
            title="Regenerate locationBlock + masterPrompt ใหม่"
            className="text-xs px-2 py-1 bg-amber-500 text-white rounded hover:bg-amber-600 disabled:opacity-40 flex items-center gap-1"
          >
            {regenPrompts.isPending
              ? <><SpinIcon /> generating…</>
              : '🔄 Regen Prompts'
            }
          </button>
        </div>
      </div>
      {open && (
        <div className="px-4 pb-4 space-y-3 border-t bg-white pt-3">
          <PromptBlock label="Location Block (ใส่ใน video prompt)" text={loc.locationBlock ?? ''} />
          <PromptBlock label="Location Reference 2×2" text={locationReferenceSheet(loc.name, loc.locationBlock || loc.description || loc.masterPrompt || '')}
            reference={{ slotKey, resources }} />
        </div>
      )}
    </div>
  )
}

export function ImagePromptsStep({ projectId, currentEp, resources }: Props) {
  const qc = useQueryClient()
  const [tab, setTab] = useState<'chars' | 'locs' | 'props' | 'extras' | 'audio'>('chars')
  const [showAll, setShowAll] = useState(false)

  const refreshChars = () => qc.invalidateQueries({ queryKey: ['characters', projectId] })
  const refreshLocs = () => qc.invalidateQueries({ queryKey: ['locations', projectId] })
  const chars = showAll ? resources.catalogChars : resources.chars
  const locs = showAll ? resources.catalogLocs : resources.locs
  const visibleProps = showAll ? resources.props : resources.props.filter(prop =>
    !prop.episodes?.length || prop.episodes.includes(currentEp))
  const props = visibleProps.filter(prop => !prop.referenceOnly)
  const extras = visibleProps.filter(prop => prop.referenceOnly)

  const charsWithNewOutfit = resources.chars.filter(c => {
    const outfits = c.outfits ?? []
    const isFirstEp = c.episodes?.[0] === currentEp
    return !isFirstEp && outfits.some((o) => !o.usedInScenes?.length)
  })

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-4">
      <div>
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-xl font-semibold">ขั้น 5 – Image Prompts</h2>
          <EpisodeScopeToggle episodeNumber={currentEp} showAll={showAll}
            onToggle={() => changeAiTab(() => setShowAll(value => !value))} />
        </div>
        <p className="text-sm text-gray-500 mt-1">หลังแนบหรือเปลี่ยนรูป ให้กด อัปเดต Ref ทุกครั้ง · พรอมป์วิดีโอใช้ได้สูงสุด {MAX_REFERENCE_IMAGES} รูปต่อคลิป</p>
      </div>

      <ImageWorkspaceControls resources={resources} />

      {charsWithNewOutfit.length > 0 && (
        <div className="bg-purple-50 border border-purple-200 rounded-lg p-3 text-sm text-purple-800">
          ★ {charsWithNewOutfit.length} ตัวละครมีชุดใหม่ใน EP{currentEp}: {charsWithNewOutfit.map(c => c.name).join(', ')}
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-b">
        {([
          { key: 'chars', label: `ตัวละคร (${chars.length})`, slots: chars.flatMap(characterReferenceKeys) },
          { key: 'locs', label: `สถานที่ (${locs.length})`, slots: locs.map(loc => locationImageKey(loc._id)) },
          { key: 'props', label: `สิ่งของ (${props.length})`, slots: props.map(prop => propImageKey(prop._id)) },
          { key: 'extras', label: `ภาพอ้างอิงอื่น ๆ (${extras.length})`, slots: undefined },
          { key: 'audio', label: `Audio Ref (${chars.length})`, slots: undefined },
        ] as const).map(t => (
          <button key={t.key} onClick={() => { if (tab !== t.key) changeAiTab(() => setTab(t.key)) }}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors
              ${tab === t.key ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
            {t.label}
            {t.slots && <RefTabWarnings slotKeys={t.slots} resources={resources} />}
          </button>
        ))}
      </div>
      <div className="space-y-3">
        {tab === 'chars' && chars.map(c => <CharCard key={c._id} char={c} currentEp={currentEp} resources={resources} onRefresh={refreshChars} />)}
        {tab === 'locs' && locs.map(l => <LocCard key={l._id} loc={l} resources={resources} onRefresh={refreshLocs} />)}
        {!resources.isLoading && tab === 'locs' && locs.length === 0 && (
          <p className="rounded bg-gray-50 p-4 text-sm text-gray-500">
            {showAll ? 'ยังไม่มีสถานที่ในโปรเจกต์' : 'ยังไม่มีสถานที่ในตอนนี้'}
          </p>
        )}
        {tab === 'props' && (
          props.length === 0
            ? <div className="text-gray-400 text-sm bg-gray-50 rounded p-4">{showAll ? 'ยังไม่มีสิ่งของในโปรเจกต์' : 'ยังไม่มีสิ่งของในตอนนี้'}</div>
            : props.map(p => <PropCard key={p._id} prop={p} resources={resources} />)
        )}
        {tab === 'extras' && (extras.length ? extras.map(p => <PropCard key={p._id} prop={p} resources={resources} />)
          : <p className="text-sm text-gray-500">เพิ่มภาพอ้างอิงอื่น ๆ ได้ในขั้น 2 – Story Bible</p>)}
        {tab === 'audio' && (
          chars.length === 0
            ? <div className="text-gray-400 text-sm bg-gray-50 rounded p-4">ยังไม่มีตัวละคร — รัน Bible ก่อน</div>
            : chars.map(c => <CharAudioCard key={c._id} char={c} onRefresh={refreshChars} />)
        )}
        {!resources.isLoading && tab === 'chars' && chars.length === 0 && (
          <div className="text-gray-400 text-sm bg-gray-50 rounded p-4">ยังไม่มีตัวละคร — รัน Bible ก่อน</div>
        )}
      </div>
    </div>
  )
}
