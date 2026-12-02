import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { episodesApi } from '../lib/api'

interface Props {
  episodeId: string
  highlightRange?: { fromParagraph: number; toParagraph: number }
}

export function SourceTextPane({ episodeId, highlightRange }: Props) {
  const { data: episode } = useQuery({
    queryKey: ['episode', episodeId],
    queryFn: () => episodesApi.get(episodeId),
  })
  const scrollPane = useRef<HTMLDivElement>(null)
  const highlightRef = useRef<HTMLDivElement>(null)
  const fromParagraph = highlightRange?.fromParagraph
  const toParagraph = highlightRange?.toParagraph

  useEffect(() => {
    const pane = scrollPane.current
    const target = highlightRef.current
    if (!pane || !target) return
    const bounds = target.getBoundingClientRect()
    const top = pane.scrollTop + bounds.top - pane.getBoundingClientRect().top - (pane.clientHeight - bounds.height) / 2
    pane.scrollTo({ top, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }, [episode?._id, fromParagraph, toParagraph])

  if (!episode) return <div className="p-4 text-gray-400 text-sm">กำลังโหลด…</div>

  return (
    <div ref={scrollPane} className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-y-contain p-4 text-sm leading-relaxed">
      <div className="text-xs font-medium text-gray-400 uppercase tracking-wide mb-3">
        ต้นฉบับ EP{episode.number}
      </div>
      {episode.paragraphs.map(p => {
        const inRange = highlightRange &&
          p.idx >= highlightRange.fromParagraph &&
          p.idx <= highlightRange.toParagraph
        return (
          <div
            key={p.idx}
            ref={inRange ? highlightRef : undefined}
            className={`rounded px-2 py-1 transition-colors ${inRange ? 'bg-yellow-100 border-l-2 border-yellow-400' : 'text-gray-600'}`}
          >
            <span className="text-xs text-gray-300 mr-2 select-none">{p.idx}</span>
            {p.text}
          </div>
        )
      })}
    </div>
  )
}
