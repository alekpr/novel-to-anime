export function EpisodeScopeToggle({ episodeNumber, showAll, onToggle }: {
  episodeNumber?: number
  showAll: boolean
  onToggle: () => void
}) {
  return (
    <button type="button" onClick={onToggle} aria-pressed={showAll}
      className={`rounded border px-2.5 py-1 text-xs transition-colors ${showAll
        ? 'border-blue-300 bg-blue-100 text-blue-700' : 'border-gray-300 text-gray-500 hover:bg-gray-50'}`}>
      {showAll ? '🌐 ทั้งโปรเจกต์' : episodeNumber ? `📌 EP${episodeNumber} เท่านั้น` : '📌 ตอนนี้เท่านั้น'}
    </button>
  )
}
