export type SubtitleScene = {
  sceneCode: string;
  estDurationSec?: number;
  clips?: readonly { clipCode: string; durationSec?: number; videoPrompt?: string; stale?: boolean }[];
};

export class SubtitleExportError extends Error {}

function promptTimeMs(time: string) {
  const [minutes, seconds] = time.split(":").map(Number);
  return minutes * 60_000 + Math.round(seconds * 1000);
}

function srtTime(ms: number) {
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor(ms / 60_000) % 60;
  const seconds = Math.floor(ms / 1000) % 60;
  return [hours, minutes, seconds].map(part => String(part).padStart(2, "0")).join(":") +
    "," + String(ms % 1000).padStart(3, "0");
}

function clipSubtitles(prompt: string, durationMs: number, clipCode: string) {
  if (!/<\/?d\b/i.test(prompt)) return [];
  const invalidTiming = `อ่านเวลาบทพูดในพรอมป์ของ ${clipCode} ไม่ได้ กรุณาตรวจพรอมป์ในขั้น Data Prompt`;
  const shots: { start?: number; end?: number; lines: string[] }[] = [];
  // Read dialogue and shot headings together so a line of speech cannot be mistaken for a cut.
  const tokens = /<d>((?:(?!<\/?d\b)[\s\S])*)<\/d>|<\/?d\b|^[ \t]*\[Shot[ \t]+\d+\][ \t]*(?:(?:At[ \t]+)?(\d{2,}:[0-5]\d\.\d{3})(?:[ \t]*[–—-][ \t]*(\d{2,}:[0-5]\d\.\d{3}))?)?/gim;
  for (const [token, dialogue, start, end] of prompt.matchAll(tokens)) {
    if (dialogue !== undefined) {
      const shot = shots.at(-1);
      if (!shot) throw new SubtitleExportError(invalidTiming);
      const text = dialogue.replace(/^\s*\[[A-Za-z][A-Za-z -]*\][ \t]*/, "").trim();
      if (text) shot.lines.push(...text.split(/\r?\n/).filter(line => line.trim()));
    } else {
      if (token.startsWith("<")) throw new SubtitleExportError(`แท็กบทพูดในพรอมป์ของ ${clipCode} ไม่สมบูรณ์`);
      shots.push({
        start: start ? promptTimeMs(start) : shots.length === 0 ? 0 : undefined,
        end: end ? promptTimeMs(end) : undefined,
        lines: [],
      });
    }
  }

  let previousEnd = 0;
  return shots.flatMap((shot, i) => {
    const start = shot.start;
    const nextShot = shots[i + 1];
    const end = shot.end ?? (nextShot ? nextShot.start : durationMs);
    if (start === undefined || end === undefined || start < previousEnd || end <= start || end > durationMs) {
      throw new SubtitleExportError(invalidTiming);
    }
    previousEnd = end;
    return shot.lines.length ? [{ start, end, lines: shot.lines }] : [];
  });
}

export function buildEpisodeSubtitles(scenes: readonly SubtitleScene[]) {
  if (!scenes.length) throw new SubtitleExportError("ตอนนี้ยังไม่มีซีนสำหรับส่งออกซับไตเติล");

  function durationMs(seconds?: number) {
    const ms = Math.round((seconds ?? 0) * 1000);
    return Number.isSafeInteger(ms) && ms > 0 ? ms : undefined;
  }
  let offsetMs = 0;
  const blocks: string[] = [];
  const skippedSceneCodes: string[] = [];
  let firstInvalidClip: SubtitleExportError | undefined;
  for (const scene of scenes) {
    const clips = scene.clips ?? [];
    const plannedMs = durationMs(scene.estDurationSec);
    const durations = clips.map(clip => durationMs(clip.durationSec));
    const knownMs = durations.reduce<number>((total, ms) => total + (ms ?? 0), 0);
    const unknownCount = durations.filter(ms => ms === undefined).length;
    const inferredGapMs = unknownCount === 1 && plannedMs !== undefined && plannedMs > knownMs ? plannedMs - knownMs : undefined;
    let clipOffsetMs: number | undefined = 0;
    let usable = false;
    let skipped = !clips.length;

    for (const [index, clip] of clips.entries()) {
      const length = durations[index];
      if (!clip.stale && clip.videoPrompt?.trim() && length !== undefined && clipOffsetMs !== undefined) {
        const start = offsetMs + clipOffsetMs;
        try {
          for (const cue of clipSubtitles(clip.videoPrompt, length, clip.clipCode)) {
            blocks.push([
              String(blocks.length + 1),
              `${srtTime(start + cue.start)} --> ${srtTime(start + cue.end)}`,
              ...cue.lines,
            ].join("\r\n"));
          }
          usable = true;
        } catch (error) {
          if (!(error instanceof SubtitleExportError)) throw error;
          firstInvalidClip ??= error;
          skipped = true;
        }
      } else {
        skipped = true;
      }
      const gap = length ?? inferredGapMs;
      clipOffsetMs = clipOffsetMs === undefined || gap === undefined ? undefined : clipOffsetMs + gap;
    }
    if (skipped) skippedSceneCodes.push(scene.sceneCode);
    // Keep time for unfinished scenes so later cues still line up with the planned episode.
    offsetMs += !usable ? plannedMs ?? knownMs : skipped ? Math.max(plannedMs ?? 0, knownMs) : knownMs;
  }
  if (!blocks.length) throw firstInvalidClip ?? new SubtitleExportError("ยังไม่มีบทพูดจาก Video Prompt ที่พร้อมส่งออก");
  return { text: blocks.join("\r\n\r\n") + "\r\n", cueCount: blocks.length, skippedSceneCodes };
}
