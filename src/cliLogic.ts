export type EpisodeStatus = {
  steps: { key: string; label: string; status: string }[];
  counts?: Record<string, unknown>;
};

export type SeasonEpisode = { number: number; title: string; text: string };

export function parseMarkdownSeason(source: string): { preamble: string; episodes: SeasonEpisode[] } {
  const heading = /^##\s+EP(\d{1,3})\s*[—–-]\s*(.+?)\s*$/gim;
  const matches = [...source.matchAll(heading)];
  if (!matches.length) throw new Error("No episode headings matching '## EP01 — Title' were found");

  const episodeIndex = /^##\s+Episode Index\s*$/im.exec(source);
  const preambleEnd = episodeIndex?.index ?? matches[0].index ?? 0;
  const preamble = source.slice(0, preambleEnd).trim();
  const episodes = matches.map((match, index) => {
    const number = Number(match[1]);
    const title = match[2].trim();
    const contentStart = (match.index ?? 0) + match[0].length;
    const contentEnd = matches[index + 1]?.index ?? source.length;
    const body = source.slice(contentStart, contentEnd).replace(/^\s*---\s*$/gm, "").trim();
    return { number, title, text: `${index === 0 && preamble ? `${preamble}\n\n` : ""}${body}`.trim() };
  });
  for (let i = 0; i < episodes.length; i++) {
    if (episodes[i].number !== i + 1) throw new Error(`Episode numbering must be contiguous from EP01; found EP${episodes[i].number} at position ${i + 1}`);
    if (!episodes[i].text) throw new Error(`EP${String(episodes[i].number).padStart(2, "0")} has no content`);
  }
  return { preamble, episodes };
}

export function episodeNextAction(status: EpisodeStatus) {
  const actionable = status.steps.find(step => step.status !== "approved" && step.status !== "locked")
    ?? status.steps.find(step => step.status !== "approved")
    ?? null;
  if (!actionable) return { complete: true, step: null, command: null };
  const commands: Record<string, string> = {
    import: "novel-anime episodes import --project <project-id> --number <n> --file <novel.txt>",
    bible: "novel-anime stage run --stage S1 --episode <episode-id> --wait",
    scenes: "novel-anime stage run --stage S2 --episode <episode-id> --wait",
    shots: "novel-anime shots generate --episode <episode-id> --wait",
    images: "novel-anime references list --episode <episode-id>",
    clips: "novel-anime dy generate --episode <episode-id>",
    video: "novel-anime video submit --scene <scene-id> --clip <clip-code> --manifest <refs.json>",
    export: "novel-anime export --episode <episode-id> --format zip --output <file.zip>",
  };
  return { complete: false, step: actionable, command: commands[actionable.key] ?? null };
}
