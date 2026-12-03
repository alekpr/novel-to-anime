export function EpisodeScopeToggle({ episodeNumber, showAll, onToggle }: {
  episodeNumber?: number
  showAll: boolean
  onToggle: () => void
}) {
  return (
    <button data-action="select" type="button" onClick={onToggle} aria-pressed={showAll}
      className="px-3 py-1 text-xs">
      {showAll ? 'ทั้งโปรเจกต์' : episodeNumber ? `EP${episodeNumber} เท่านั้น` : 'ตอนนี้เท่านั้น'}
    </button>
  )
}
