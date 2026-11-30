import { DRAMA_MAX_CLIP_SECONDS, DRAMA_MIN_CLIP_SECONDS } from "./shortDrama.js";

export function dramaSceneTiming(speechSec: number, actionOnlySec: number) {
  const occupiedSec = (Math.ceil(speechSec * 10 - 1e-8) + Math.round(actionOnlySec * 10)) / 10;
  const minimumSec = Math.max(DRAMA_MIN_CLIP_SECONDS, Math.ceil(occupiedSec));
  const breathSec = Math.min(2.5, Math.max(1, occupiedSec * 0.2));
  const maximumSec = Math.min(DRAMA_MAX_CLIP_SECONDS, Math.max(minimumSec, Math.floor(occupiedSec + breathSec)));
  return { occupiedSec, minimumSec, maximumSec };
}

export function allocateDramaSceneTime(timings: readonly ReturnType<typeof dramaSceneTiming>[], targetSec: number, allowedOverageSec = 0) {
  const durations = timings.map(timing => timing.minimumSec);
  const minimumSec = durations.reduce((sum, duration) => sum + duration, 0);
  const maximumSec = timings.reduce((sum, timing) => sum + timing.maximumSec, 0);
  if (targetSec + allowedOverageSec < minimumSec || timings.some(t => t.minimumSec > t.maximumSec)) {
    return { minimumSec, maximumSec };
  }
  const durationSec = Math.min(Math.max(targetSec, minimumSec), maximumSec);
  for (let remaining = durationSec - minimumSec; remaining > 0; remaining--) {
    let chosen = -1;
    let leastPadding = Infinity;
    timings.forEach((timing, index) => {
      const padding = durations[index] - timing.occupiedSec;
      if (durations[index] < timing.maximumSec && padding < leastPadding) {
        chosen = index;
        leastPadding = padding;
      }
    });
    durations[chosen]++;
  }
  return { durations, durationSec, minimumSec, maximumSec };
}
