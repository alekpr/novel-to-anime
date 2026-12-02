import { Scene } from "../models/Scene.js";
import { Shot } from "../models/Shot.js";
import { Episode } from "../models/Episode.js";
import { cameraAngleFromDirection, distinctDramaAngles, type DramaCameraAngle } from "../utils/dramaCamera.js";

type ContinuityScene = {
  locationId?: unknown;
  timeOfDay?: string;
  characterIds?: readonly unknown[];
  dramaBeat?: { entry?: string; exit?: string; sourceTimeJump?: boolean;
    continuesPrevious?: boolean; continuesPreviousEpisode?: boolean };
};
type NeighborScene = ContinuityScene & { _id: unknown; sceneCode: string; summary?: string; shotsApproved?: boolean };
type EpisodePosition = { projectId?: unknown; number?: number };
const handoffFields = "sceneCode summary dramaBeat locationId timeOfDay characterIds shotsApproved";

export function hasExplicitTimeJump(text: string) {
  return /ข้ามเวลา|วันถัดไป|วันต่อมา|เช้าวันใหม่|เวลาผ่านไป|ย้อนอดีต|กลับสู่ปัจจุบัน|(?:ชั่วโมง|นาที|เดือน|ปี)ต่อมา|time jump|time skip|flashback|the next (?:day|morning)|\b(?:hours?|minutes?|months?|years?) later\b/iu.test(text);
}

async function readHandoff(neighbor: NeighborScene, previous: boolean, crossEpisode = false) {
  const order = previous ? -1 : 1;
  const shot = !crossEpisode || neighbor.shotsApproved ? await Shot.findOne({ sceneId: neighbor._id }).sort({ order })
    .select("camera cameraAngle locationId characterIds direction.blocking direction.endBlocking")
    .lean<{ camera?: string; cameraAngle?: DramaCameraAngle; locationId?: unknown; characterIds?: unknown[]; direction?: { blocking?: string; endBlocking?: string } }>() : undefined;
  const separateLocation = shot?.locationId && String(shot.locationId) !== String(neighbor.locationId);
  return {
    sceneCode: neighbor.sceneCode,
    locationId: shot?.locationId ?? neighbor.locationId,
    timeOfDay: neighbor.timeOfDay,
    characterIds: separateLocation ? shot?.characterIds : neighbor.characterIds,
    dramaBeat: neighbor.dramaBeat,
    crossEpisode,
    summary: neighbor.summary,
    frame: previous ? neighbor.dramaBeat?.exit : shot?.direction?.blocking || neighbor.dramaBeat?.entry,
    endBlocking: previous ? shot?.direction?.endBlocking?.trim() || neighbor.dramaBeat?.exit?.trim() ||
      (!crossEpisode ? shot?.direction?.blocking?.trim() : undefined) : undefined,
    camera: shot?.camera,
    angle: shot?.cameraAngle ?? cameraAngleFromDirection(shot?.camera),
  };
}

export async function readEpisodeBoundary(episode: EpisodePosition, previous: boolean) {
  const { projectId, number } = episode;
  if (!projectId || typeof number !== "number" || !Number.isInteger(number) || (previous && number <= 1)) return;
  const adjacent = await Episode.findOne({ projectId, number: number + (previous ? -1 : 1) })
    .select("_id").lean<{ _id: unknown }>();
  if (!adjacent) return;
  const neighbor = await Scene.findOne({ projectId, episodeId: adjacent._id })
    .sort({ order: previous ? -1 : 1 }).select(handoffFields).lean<NeighborScene>();
  if (neighbor) return readHandoff(neighbor, previous, true);
}

export async function readNeighbor(scene: { episodeId: unknown; order: number }, previous: boolean, episode?: EpisodePosition) {
  const neighbor = await Scene.findOne({ episodeId: scene.episodeId,
    order: previous ? { $lt: scene.order } : { $gt: scene.order },
  }).sort({ order: previous ? -1 : 1 }).select(handoffFields).lean<NeighborScene>();
  return neighbor ? readHandoff(neighbor, previous) : episode ? readEpisodeBoundary(episode, previous) : undefined;
}

export async function readPreviousBlocking(scene: ContinuityScene & { episodeId: unknown; order: number }, episode?: EpisodePosition) {
  const previous = await readNeighbor(scene, true, episode);
  if (previous?.endBlocking && continuesFromNeighbor(scene, previous)) return previous;
}

export function continuesFromNeighbor(
  scene: ContinuityScene,
  previous: (ContinuityScene & { crossEpisode?: boolean }) | undefined,
): boolean {
  if (!scene.locationId || !previous?.locationId || String(scene.locationId) !== String(previous.locationId)) return false;
  const currentTime = scene.timeOfDay?.trim().toLowerCase();
  const previousTime = previous.timeOfDay?.trim().toLowerCase();
  if (currentTime && previousTime && currentTime !== previousTime) return false;
  const changed = scene.dramaBeat?.sourceTimeJump || hasExplicitTimeJump(scene.dramaBeat?.entry ?? "");
  if (changed) return false;
  if (!previous.crossEpisode) return scene.dramaBeat?.continuesPrevious ?? true;
  if (scene.dramaBeat?.continuesPreviousEpisode !== undefined) return scene.dramaBeat.continuesPreviousEpisode;
  // Older plans always marked the first clip false. Infer only when the context matches.
  return !!currentTime && currentTime === previousTime &&
    !!scene.characterIds?.some(id => previous.characterIds?.some(other => String(id) === String(other)));
}

export async function readSceneHandoffs(scene: ContinuityScene & { episodeId: unknown; order: number }, episode?: EpisodePosition) {
  const [previous, next] = await Promise.all([readNeighbor(scene, true, episode), readNeighbor(scene, false, episode)]);
  return {
    previous: previous?.crossEpisode && !continuesFromNeighbor(scene, previous) ? undefined : previous,
    next: next?.crossEpisode && !continuesFromNeighbor(next, { ...scene, crossEpisode: true }) ? undefined : next,
  };
}

export class SceneCameraHandoffError extends Error {}

export async function validateSceneCameraHandoff(
  scene: ContinuityScene & { episodeId: unknown; order: number; sceneCode: string },
  shots: readonly { cameraAngle?: DramaCameraAngle | null; camera?: string | null }[],
) {
  const first = shots[0];
  const last = shots.at(-1);
  const opening = first?.cameraAngle ?? cameraAngleFromDirection(first?.camera ?? undefined);
  const closing = last?.cameraAngle ?? cameraAngleFromDirection(last?.camera ?? undefined);
  const episode = await Episode.findById(scene.episodeId, "projectId number").lean<EpisodePosition>();
  const { previous, next } = await readSceneHandoffs(scene, episode ?? undefined);
  if (opening && previous?.angle && !distinctDramaAngles(previous.angle, opening)) {
    throw new SceneCameraHandoffError(`มุมเปิดของ ${scene.sceneCode} เหมือนหรือใกล้กับมุมปิดของ ${previous.sceneCode} กรุณาเปลี่ยนมุมกล้องของช็อตแรกในขั้น Shots แล้วอนุมัติช็อตอีกครั้ง`);
  }
  if (closing && next?.angle && !distinctDramaAngles(closing, next.angle)) {
    throw new SceneCameraHandoffError(`มุมปิดของ ${scene.sceneCode} เหมือนหรือใกล้กับมุมเปิดของ ${next.sceneCode} กรุณาเปลี่ยนมุมกล้องของช็อตสุดท้ายในขั้น Shots แล้วอนุมัติช็อตอีกครั้ง`);
  }
  return previous;
}
