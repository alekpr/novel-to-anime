type ShotBlockingSource = {
  locationId?: unknown;
  direction?: { blocking?: string; endBlocking?: string; carryIn?: string };
};

export type ShotBlocking = { startBlocking?: string; endBlocking?: string; carryIn?: string };
export const screenRelativeSide = /\b(?:(?:screen|frame|image)[ -]+(?:left|right)|(?:left|right)(?:-hand)? (?:side )?of (?:the )?(?:screen|frame|image))\b/iu;

export function planShotBlocking(shots: readonly ShotBlockingSource[], sceneLocationId?: unknown, previousEndBlocking?: string) {
  const location = (shot: ShotBlockingSource) => String(shot.locationId ?? sceneLocationId ?? "");
  return shots.map((shot, index) => {
    const previous = shots[index - 1];
    const next = shots[index + 1];
    const sameSetAsPrevious = !!previous && location(previous) === location(shot);
    const endBefore = sameSetAsPrevious ? previous.direction?.endBlocking?.trim() : undefined;
    const blockingToTranslate: ShotBlocking = {
      startBlocking: (index === 0 ? previousEndBlocking : endBefore) ? undefined : shot.direction?.blocking?.trim() || undefined,
      endBlocking: next && location(next) === location(shot) ? shot.direction?.endBlocking?.trim() || undefined : undefined,
      carryIn: index === 0 || sameSetAsPrevious ? shot.direction?.carryIn?.trim() || undefined : undefined,
    };
    return { sameSetAsPrevious, blockingToTranslate };
  });
}

export function shotBlockingLines(shot: ShotBlocking, opening?: string) {
  const line = (label: string, value?: string) => value?.trim()
    ? `${label}: ${value.replace(/\s+/gu, " ").trim()}` : undefined;
  return {
    opening: [
      opening || line("Blocking at start", shot.startBlocking),
      line("Action in progress", shot.carryIn),
    ].filter((value): value is string => !!value),
    ending: line("Blocking at cut", shot.endBlocking),
  };
}
