import { dramaSpeechSeconds } from "./dramaDialogue.js";

export const DRAMA_EP_SECONDS = 60;
export const DRAMA_MAX_CLIP_SECONDS = 15;
export const DRAMA_MIN_CLIP_SECONDS = 4;
export const DRAMA_REPLAN_MESSAGE = "แผนนี้มีซีนที่อยู่นอกช่วง 4–15 วินาที กรุณาแบ่งฉากอัตโนมัติใหม่";

const TICKS_PER_SECOND = 10;

type DramaShot = {
  order: number;
  durationSec: number;
  dialogue?: readonly unknown[];
  narration?: string | null;
};

export function shotTimeline(shots: { durationSec: number }[]) {
  let elapsed = 0;
  return shots.map(({ durationSec }) => {
    const start = elapsed / TICKS_PER_SECOND;
    elapsed += Math.round(durationSec * TICKS_PER_SECOND);
    return { start, end: elapsed / TICKS_PER_SECOND };
  });
}

export function isDramaClipDuration(seconds: unknown): seconds is number {
  return typeof seconds === "number" && Number.isInteger(seconds) &&
    seconds >= DRAMA_MIN_CLIP_SECONDS && seconds <= DRAMA_MAX_CLIP_SECONDS;
}

export function minimumDramaSceneCount(episodeDurationSec: number): number {
  return Math.ceil(episodeDurationSec / DRAMA_MAX_CLIP_SECONDS);
}

export function hasInvalidDramaScenes(scenes: readonly { dramaBeat?: unknown; estDurationSec?: unknown }[]): boolean {
  return scenes.some(scene => scene.dramaBeat && !isDramaClipDuration(scene.estDurationSec));
}

export function needsDramaVideoPromptRefresh(scene: {
  dramaBeat?: unknown;
  clips?: readonly { videoPrompt?: string; stale?: boolean }[];
}): boolean {
  return !!scene.dramaBeat && !!scene.clips?.some(clip => clip.stale && clip.videoPrompt?.trim());
}

export function fitsDramaScene(shots: DramaShot[], sceneDurationSec: unknown): boolean {
  return isDramaClipDuration(sceneDurationSec) &&
    shots.length > 0 &&
    shots.every(({ order, durationSec }, index) =>
      order === index + 1 && durationSec >= 0.5 && durationSec <= sceneDurationSec &&
      Math.abs(durationSec * TICKS_PER_SECOND - Math.round(durationSec * TICKS_PER_SECOND)) < 1e-8
    ) &&
    Math.abs((shotTimeline(shots).at(-1)?.end ?? 0) - (sceneDurationSec as number)) < 1e-8;
}

export function alignDramaShotTiming<T extends DramaShot>(shots: T[], sceneDurationSec: number): T[] {
  const sceneTicks = Math.round(sceneDurationSec * TICKS_PER_SECOND);
  const adjusted = shots.map(shot => {
    const lines = (shot.dialogue ?? []).map(line => ({
      lineTh: line && typeof line === "object" && "lineTh" in line ? line.lineTh : line,
      tone: line && typeof line === "object" && "tone" in line ? line.tone : undefined,
    }));
    const speechSec = dramaSpeechSeconds(lines);
    if (speechSec <= shot.durationSec) return { ...shot };
    const needed = Math.ceil(speechSec * TICKS_PER_SECOND) / TICKS_PER_SECOND;
    return { ...shot, durationSec: Math.max(shot.durationSec, needed) };
  });
  // clamp: ถ้า total speech > sceneDuration ให้ cap แต่ละ shot ไม่เกิน sceneDuration
  // เพื่อให้ Pass 1/2 สามารถ redistribute ได้
  for (const shot of adjusted) {
    const ticks = Math.round(shot.durationSec * TICKS_PER_SECOND);
    if (ticks > sceneTicks) shot.durationSec = sceneDurationSec;
  }
  const lastFrame = shotTimeline(adjusted).at(-1)?.end ?? 0;
  let remaining = Math.round((sceneDurationSec - lastFrame) * TICKS_PER_SECOND);
  // Pass 1: small corrections on silent shots (±0.5s each)
  for (const shot of adjusted) {
    if (remaining === 0) break;
    if (shot.dialogue?.length || shot.narration?.trim() || !Number.isFinite(shot.durationSec)) continue;
    const ticks = Math.round(shot.durationSec * TICKS_PER_SECOND);
    if (ticks < 5 || Math.abs(shot.durationSec * TICKS_PER_SECOND - ticks) > 1e-8) continue;
    const correction = remaining > 0
      ? Math.min(remaining, 5)
      : Math.max(remaining, -5, 5 - ticks);
    shot.durationSec = (ticks + correction) / TICKS_PER_SECOND;
    remaining -= correction;
  }
  if (remaining === 0) return adjusted;
  // Pass 2: large deficit — steal from longest silent shot or shrink longest dialogue shot
  const byDuration = [...adjusted].sort((a, b) => b.durationSec - a.durationSec);
  for (const shot of byDuration) {
    if (remaining === 0) break;
    const ticks = Math.round(shot.durationSec * TICKS_PER_SECOND);
    const minTicks = shot.dialogue?.length
      ? Math.min(
          Math.ceil(dramaSpeechSeconds((shot.dialogue as { lineTh?: unknown; tone?: unknown }[]).map(l => ({ lineTh: l && typeof l === "object" && "lineTh" in l ? l.lineTh : l, tone: l && typeof l === "object" && "tone" in l ? l.tone : undefined }))) * TICKS_PER_SECOND),
          sceneTicks  // cap: ไม่ให้ minTicks เกิน sceneDuration
        )
      : 5; // min 0.5s for silent
    const correction = remaining > 0
      ? remaining
      : Math.max(remaining, minTicks - ticks);
    shot.durationSec = (ticks + correction) / TICKS_PER_SECOND;
    remaining -= correction;
  }
  if (remaining === 0) return adjusted;
  // Pass 3: proportional scale — total still doesn't fit, scale all shots to fill sceneDuration exactly
  const totalTicks = adjusted.reduce((s, sh) => s + Math.round(sh.durationSec * TICKS_PER_SECOND), 0);
  if (totalTicks > 0) {
    let assigned = 0;
    adjusted.forEach((shot, i) => {
      const isLast = i === adjusted.length - 1;
      const ticks = isLast
        ? sceneTicks - assigned
        : Math.max(5, Math.round(Math.round(shot.durationSec * TICKS_PER_SECOND) / totalTicks * sceneTicks));
      shot.durationSec = ticks / TICKS_PER_SECOND;
      assigned += ticks;
    });
  }
  return adjusted;
}
