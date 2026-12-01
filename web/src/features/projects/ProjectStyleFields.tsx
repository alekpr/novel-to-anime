import { useId } from 'react'
import type { ProjectStyleDraft } from '../../../../src/utils/projectStyle'

const ASPECT_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']

export function ProjectStyleFields({ value, onChange }: {
  value: ProjectStyleDraft
  onChange: (value: ProjectStyleDraft) => void
}) {
  const ratioLabelId = useId()
  const artStyleId = useId()
  const promptPrefixId = useId()
  const negativePromptId = useId()
  const { aspectRatio: ratio, artStyle, promptPrefix, negativePrompt } = value

  function update(field: keyof ProjectStyleDraft, text: string) {
    onChange({ ...value, [field]: text })
  }

  return (
    <div className="space-y-3">
      <div>
        <div id={ratioLabelId} className="block text-xs font-medium text-gray-600 mb-1">Aspect Ratio</div>
        <div role="group" aria-labelledby={ratioLabelId} className="flex flex-wrap gap-2">
          {ASPECT_RATIOS.map(r => (
            <button key={r} type="button"
              aria-pressed={ratio === r}
              onClick={() => update("aspectRatio", r)}
              className={`px-3 py-1.5 rounded border text-sm font-mono ${
                ratio === r ? 'bg-blue-600 text-white border-blue-600' : 'border-gray-300 hover:bg-gray-50'
              }`}>
              {r}
            </button>
          ))}
          <input
            value={ASPECT_RATIOS.includes(ratio) ? '' : ratio}
            aria-label="Custom Aspect Ratio"
            onChange={e => update("aspectRatio", e.target.value)}
            placeholder="custom e.g. 2:1"
            className="border rounded px-2 py-1 text-sm font-mono w-32 focus:outline-none focus:ring-1 focus:ring-blue-400"
          />
        </div>
        <p className="text-xs text-gray-400 mt-1">ค่าปัจจุบัน: <span className="font-mono">{ratio}</span></p>
      </div>
      <div>
        <label htmlFor={artStyleId} className="block text-xs font-medium text-gray-600 mb-1">Art Style</label>
        <input id={artStyleId} value={artStyle} onChange={e => update("artStyle", e.target.value)}
          className="w-full border rounded px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400" />
      </div>
      <div>
        <label htmlFor={promptPrefixId} className="block text-xs font-medium text-gray-600 mb-1">Prompt Prefix</label>
        <input id={promptPrefixId} value={promptPrefix} onChange={e => update("promptPrefix", e.target.value)}
          className="w-full border rounded px-3 py-1.5 text-sm font-mono focus:outline-none focus:ring-1 focus:ring-blue-400" />
      </div>
      <div>
        <label htmlFor={negativePromptId} className="block text-xs font-medium text-gray-600 mb-1">Negative Prompt</label>
        <textarea id={negativePromptId} value={negativePrompt} onChange={e => update("negativePrompt", e.target.value)} rows={2}
          className="w-full border rounded px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400 resize-none" />
      </div>
    </div>
  )
}
