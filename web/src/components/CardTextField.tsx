import { useId, useRef, useState, type ReactNode } from 'react'
import { isAxiosError } from 'axios'

interface Props {
  label: string
  value: string
  onSave: (value: string) => Promise<unknown>
  actions?: ReactNode
  children?: ReactNode
}

export function CardTextField({ label, value, onSave, actions, children }: Props) {
  const id = useId()
  const restoreFocus = useRef(false)
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const editing = draft !== null

  function close() {
    restoreFocus.current = true
    setDraft(null)
  }

  async function save() {
    if (draft === null || draft === value || saving) return
    setSaving(true)
    setError('')
    try {
      await onSave(draft)
      setSaved(true)
      close()
    } catch (cause) {
      const message = isAxiosError<{ error?: string }>(cause) ? cause.response?.data?.error : undefined
      setError(typeof message === 'string' ? message : 'บันทึกไม่สำเร็จ กรุณาลองอีกครั้ง')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="min-w-0 space-y-2 rounded-xl border bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {editing
          ? <label htmlFor={id} className="text-sm font-semibold">{label}</label>
          : <span className="text-xs font-semibold text-gray-600">{label}</span>}
        {!editing && (
          <div className="flex flex-wrap items-center gap-2">
            {saved && <span role="status" className="text-xs text-green-700">บันทึกแล้ว</span>}
            {actions}
            <button type="button" aria-label={`แก้ไข ${label}`}
              ref={button => {
                if (button && restoreFocus.current) {
                  restoreFocus.current = false
                  button.focus()
                }
              }}
              onClick={() => { setDraft(value); setSaved(false); setError('') }}
              className="border border-blue-300 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50">แก้ไข</button>
          </div>
        )}
      </div>
      {editing ? (
        <form className="space-y-2" onSubmit={event => { event.preventDefault(); void save() }}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault()
              if (!saving) close()
            }
          }}>
          <textarea id={id} value={draft} disabled={saving} autoFocus
            rows={value.length > 180 ? 6 : 3}
            onChange={event => setDraft(event.target.value)}
            className="block max-h-[50dvh] w-full resize-y rounded-lg border bg-white px-3 py-2 text-sm leading-relaxed" />
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button type="button" onClick={close} disabled={saving}
              className="border px-4 py-1.5 text-sm font-medium hover:bg-gray-50">ยกเลิก</button>
            <button type="submit" disabled={draft === value || saving}
              className="app-primary-action px-4 py-1.5 text-sm font-medium">
              {saving ? 'กำลังบันทึก…' : 'บันทึก'}
            </button>
          </div>
        </form>
      ) : children ?? <p className="whitespace-pre-wrap break-words text-sm">{value || '—'}</p>}
    </div>
  )
}
