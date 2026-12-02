import { dramaSpeechSeconds } from "./dramaDialogue.js";

export const DRAMA_EP_SECONDS = 60;
export const DRAMA_MAX_CLIP_SECONDS = 15;
export const DRAMA_MIN_CLIP_SECONDS = 4;
export const DRAMA_EP_DURATION_TOLERANCE_SECONDS = 10;
export const DRAMA_REPLAN_MESSAGE = "แผนนี้มีซีนที่อยู่นอกช่วง 4–15 วินาที กรุณาแบ่งฉากอัตโนมัติใหม่";

const TICKS_PER_SECOND = 10;

export type DramaActionBeat = { paragraph: number; action: string; seconds: number; overlapWithDialogueSec?: number };

export function actionOutsideDialogueSeconds(beat: { seconds?: number; overlapWithDialogueSec?: number }) {
  return Math.max(0, (beat.seconds ?? 0) - (beat.overlapWithDialogueSec ?? 0));
}

export function plannedActionOnlySeconds(beats: readonly { seconds?: number; overlapWithDialogueSec?: number }[] = []) {
  return Math.round(beats.reduce((sum, beat) => sum + actionOutsideDialogueSeconds(beat), 0) * TICKS_PER_SECOND) / TICKS_PER_SECOND;
}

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

function minimumShotTicks(shot: DramaShot) {
  const lines = (shot.dialogue ?? []).map(line => ({
    lineTh: line && typeof line === "object" && "lineTh" in line ? line.lineTh : line,
  }));
  const speech = Math.ceil(dramaSpeechSeconds(lines) * TICKS_PER_SECOND - 1e-8);
  return Math.max(5, speech);
}

export function minimumDramaShotDuration(shots: readonly DramaShot[]) {
  return shots.reduce((total, shot) => total + minimumShotTicks(shot), 0) / TICKS_PER_SECOND;
}

export function alignDramaShotTiming<T extends DramaShot>(shots: T[], sceneDurationSec: number, { preferSilentDonors = false } = {}): T[] {
  if (!isDramaClipDuration(sceneDurationSec) || !shots.length || shots.some(shot => !Number.isFinite(shot.durationSec))) return shots;
  const minimumTicks = shots.map(shot => Math.max(minimumShotTicks(shot),
    shot.narration?.trim() ? Math.round(shot.durationSec * TICKS_PER_SECOND) : 0));
  const target = sceneDurationSec * TICKS_PER_SECOND;
  if (minimumTicks.reduce((sum, ticks) => sum + ticks, 0) > target) return shots;
  const ticks = shots.map((shot, i) => Math.max(minimumTicks[i], Math.round(shot.durationSec * TICKS_PER_SECOND)));
  let remaining = target - ticks.reduce((sum, duration) => sum + duration, 0);
  const silent = shots.map(shot => !shot.dialogue?.length && !shot.narration?.trim());
  // Small differences can be absorbed by action-only shots without changing dialogue pacing.
  for (const [i, duration] of ticks.entries()) {
    if (remaining === 0) break;
    if (!silent[i]) continue;
    const correction = remaining > 0
      ? Math.min(remaining, 5)
      : -Math.min(-remaining, 5, duration - minimumTicks[i]);
    ticks[i] += correction;
    remaining -= correction;
  }
  if (remaining < 0) {
    const donors = ticks.map((duration, index) => ({ index, spare: duration - minimumTicks[index] }))
      .sort((a, b) => (preferSilentDonors ? Number(silent[b.index]) - Number(silent[a.index])
        : Number(silent[a.index]) - Number(silent[b.index])) || b.spare - a.spare);
    for (const { index, spare } of donors) {
      const transfer = Math.min(-remaining, spare);
      ticks[index] -= transfer;
      remaining += transfer;
      if (remaining === 0) break;
    }
  } else if (remaining > 0) {
    // Preserve the relative pacing when more than a small correction is needed.
    const allocated = target - remaining;
    let elapsed = 0;
    let distributed = 0;
    for (const [i, duration] of ticks.entries()) {
      elapsed += duration;
      const throughShot = Math.round(elapsed * remaining / allocated);
      ticks[i] += throughShot - distributed;
      distributed = throughShot;
    }
  }
  return shots.map((shot, i) => ({ ...shot, durationSec: ticks[i] / TICKS_PER_SECOND }));
}
