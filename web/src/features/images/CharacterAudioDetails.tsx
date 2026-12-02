import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { Icon } from '../../components/Icon'
import { charactersApi, elevenLabsApi, type Character } from '../../lib/api'
import { PromptBlock } from './PromptBlock'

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
        {current && <span className="text-xs text-green-600 bg-green-50 border border-green-200 rounded px-1.5 py-0.5">ตั้งค่าแล้ว</span>}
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
          {save.isPending ? '…' : saved ? 'บันทึกแล้ว' : 'บันทึก'}
        </button>
        {current && (
          <button aria-label="ลบ" type="button" onClick={() => { setInput(''); save.mutate('') }}
            disabled={save.isPending}
            className="shrink-0 rounded border border-red-200 px-2 py-1.5 text-xs text-red-500 hover:bg-red-50 disabled:opacity-40"><Icon name="close" /></button>
        )}
      </div>
      {save.isError && <p className="text-xs text-red-600">{(save.error as any)?.response?.data?.error ?? 'บันทึกไม่สำเร็จ'}</p>}
      <p className="text-xs text-slate-400">หา Voice ID ได้ที่ elevenlabs.io → Voices → คลิก voice → copy ID ใต้ชื่อ</p>
    </div>
  )
}

export function CharacterAudioDetails({ char, onRefresh }: { char: Character; onRefresh: () => void }) {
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
    <details className="rounded-xl bg-white">
      <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">เสียงอ้างอิง · {hasAudio ? 'พร้อม' : 'ยังไม่ได้แนบเสียง'}</summary>
    <div className="space-y-3 px-3 pb-3">
      {/* บทพูด */}
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-gray-500">บทพูดอ้างอิงเสียง</span>
        <button onClick={() => regenVoice.mutate()} disabled={regenVoice.isPending}
          className="text-xs px-2 py-1 bg-purple-600 text-white rounded hover:bg-purple-700 disabled:opacity-40 flex items-center gap-1">
          {regenVoice.isPending ? 'กำลังสร้าง…' : 'Generate บทพูด'}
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
      <PromptBlock label="Voice Prompt" text={char.voice?.voicePrompt ?? ''} />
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
              <span className="text-xs text-green-700 bg-green-50 border border-green-200 rounded px-2 py-1">พร้อม</span>
              <button type="button" onClick={() => inputRef.current?.click()} disabled={uploading}
                className="text-xs px-2 py-1 border rounded hover:bg-gray-50 disabled:opacity-40">
                {uploading ? 'อัปโหลด…' : '↑ เปลี่ยนไฟล์'}
              </button>
              <button aria-label="ลบ" type="button" onClick={handleDelete} disabled={uploading}
                className="text-xs px-2 py-1 text-red-500 border border-red-200 rounded hover:bg-red-50 disabled:opacity-40"><Icon name="close" /></button>
            </>
          ) : (
            <button type="button" onClick={() => inputRef.current?.click()} disabled={uploading}
              className="text-xs px-2 py-1 border border-dashed border-gray-300 rounded hover:bg-gray-50 disabled:opacity-40 text-gray-500">
              {uploading ? 'อัปโหลด…' : 'Upload Audio Ref'}
            </button>
          )}
          {uploadError && <span className="text-xs text-red-600">{uploadError}</span>}
        </div>
      </div>
    </div>
    </details>
  )
}
