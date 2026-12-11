import { shotBlockingLines, type ShotBlocking } from "../utils/shotBlocking.js";
import { shotTimeline } from "../utils/shortDrama.js";
import { cameraMovementDirection, cameraPositionDirections, cameraSetupLabel, isPortraitRatio, isVerticalCameraAngle, type CameraMovementType, type CameraSetup, type DramaCameraAngle } from "../utils/dramaCamera.js";
import type { VideoAudioReferenceSlot, VideoReferenceSlot } from "../utils/videoClipInputs.js";
import type { OffscreenAudioSource } from "../utils/dramaDialogue.js";
import { namedCharacterDescription } from "../utils/videoReferenceNames.js";
import { vehicleCabinDirections, type VehicleCabinView } from "../utils/vehicleCabin.js";

type Reference = Omit<VideoReferenceSlot, "index"> & { description: string; characterName?: string; picture?: false; wardrobe?: string };
type Dialogue = { subject: number; text: string; language: string; delivery: string; actionDuringSpeech?: string; audioSource?: OffscreenAudioSource };
type DirectedShot = ShotBlocking & {
  durationSec: number;
  cameraAngle?: DramaCameraAngle;
  cameraMovementType?: CameraMovementType;
  cameraMotion?: string;
  cameraSetup?: CameraSetup;
  direction: string;
  depthOfField?: string;
  locationSubject?: number;
  vehicleCabinView?: VehicleCabinView;
  vehicleCabinReferenceSubject?: number;
  sound?: string;
  cut?: string;
  propSubjects?: number[];
  dialogue: Dialogue[];
};

function timecode(seconds: number) {
  return `00:${seconds.toFixed(3).padStart(6, "0")}`;
}

export function assembleShortDramaH3(input: {
  overview: string;
  references: Reference[];
  audioOnlySubjects?: number[];
  audioReferences?: Pick<VideoAudioReferenceSlot, "index" | "subject">[];
  blocking: string;
  openingBlocking?: string;
  soundAndEditing: string;
  outfitChanges?: { subject: number; targetSubject: number; targetDescription: string }[];
  shots: DirectedShot[];
  aspectRatio?: string;
  artStyle?: string;
}) {
  const speakers = new Map<number, number>();
  for (const shot of input.shots) {
    for (const { subject } of shot.dialogue) {
      if (!speakers.has(subject)) speakers.set(subject, speakers.size + 1);
    }
  }

  const references: VideoReferenceSlot[] = [];
  const subjectLines = input.references.map(({ name, role, resourceKey, description, characterName, picture }, i) => {
    const detail = role === "character" ? namedCharacterDescription(description, characterName) : description;
    if (picture === false) return `<Subject ${i + 1}>: ${detail}`;
    const index = references.length + 1;
    references.push({ index, name, role, ...(resourceKey && { resourceKey }) });
    return `<Subject ${i + 1}>: <Picture ${index}>[${detail}]`;
  });
  for (const subject of input.audioOnlySubjects ?? []) {
    subjectLines.push(`<Subject ${subject}>: Offscreen voice only.`);
  }

  const speakerLock = Array.from(speakers, ([subject, speaker]) => {
    const name = input.references[subject - 1]?.characterName;
    return `S${speaker} is ${name ? name + ", " : ""}<Subject ${subject}>.`;
  });
  const changingSubjects = new Set((input.outfitChanges ?? []).map(change => change.subject));
  const wardrobe = input.references.flatMap((reference, i) => reference.wardrobe && !changingSubjects.has(i + 1) ?
    [`Wardrobe for <Subject ${i + 1}>: ${reference.wardrobe.replace(/\s+/gu, " ").trim()}`] : []);
  const changes = (input.outfitChanges ?? []).map(({ subject, targetSubject, targetDescription }) =>
    `For <Subject ${subject}>, start in the initial outfit${input.references[subject - 1]?.wardrobe ? `: ${input.references[subject - 1].wardrobe}` : ' shown in the initial reference'}. Change to the target outfit described by <Subject ${targetSubject}>: ${targetDescription}. Both references show the same person; <Subject ${targetSubject}> is clothing reference only, not another character. Follow the approved shot action for when and how the change occurs; carry an unfinished change across the cut and keep the new outfit after the change.`);
  const timeRange = shotTimeline(input.shots);
  const durationSec = timeRange.at(-1)!.end;

  const shots = input.shots.map((shot, i) => {
    const { start, end } = timeRange[i];
    const camera = [
      shot.cameraSetup && cameraSetupLabel(shot.cameraSetup),
      shot.cameraAngle && (!shot.cameraSetup?.height || !isVerticalCameraAngle(shot.cameraAngle)) && `${shot.cameraAngle} angle`,
    ].filter(Boolean).join(", ");
    const heading = i === 0 ? `[Shot 1] ${timecode(start)}–${timecode(end)}.` : `[Shot ${i + 1}] At ${timecode(start)},`;
    const movement = cameraMovementDirection(shot.cameraMovementType);
    const motion = shot.cameraMotion?.trim();
    const motionLine = [movement, motion && (movement ? motion : `Camera movement: ${motion}`)].filter(Boolean).join(" ");
    const opening = i === 0 ? input.openingBlocking?.trim() : undefined;
    const continuity = shotBlockingLines(shot, opening ? `Opening continuity: ${opening}` : undefined);
    const stagedText = [...continuity.opening, shot.direction, shot.sound, ...shot.dialogue.map(line => line.actionDuringSpeech)].join(" ");
    const propsToLabel = shot.propSubjects?.filter(subject => !stagedText.includes(`<Subject ${subject}>`)) ?? [];
    return [
      [heading, camera ? (i === 0 ? `${camera}.` : `cut to a ${camera}.`) : "", !continuity.opening.length && shot.direction].filter(Boolean).join(" "),
      ...continuity.opening,
      ...(continuity.opening.length ? [shot.direction] : []),
      ...cameraPositionDirections(shot.cameraSetup),
      ...(motionLine ? [motionLine] : []),
      ...(shot.locationSubject ? [`Setting: <Subject ${shot.locationSubject}>.`] : []),
      ...(shot.vehicleCabinView ? [[`Vehicle cabin: ${vehicleCabinDirections[shot.vehicleCabinView]}`,
        shot.vehicleCabinReferenceSubject && `Use <Subject ${shot.vehicleCabinReferenceSubject}> to match the seating, console and steering wheel layout from this viewpoint.`,
      ].filter(Boolean).join(" ")] : []),
      ...(shot.depthOfField ? [`Focus: ${shot.depthOfField}`] : []),
      ...(propsToLabel.length ? [`Props in frame: ${propsToLabel.map(subject => `<Subject ${subject}>`).join(", ")}.`] : []),
      ...shot.dialogue.flatMap(({ subject, text, language, delivery, actionDuringSpeech, audioSource }, index) => {
        const source = audioSource === "phone" ? " through the phone speaker" : audioSource === "offscreen" ? " from offscreen" : "";
        const cue = delivery && (/[.!?]$/u.test(delivery) ? delivery : `${delivery}.`);
        const direction = [cue, actionDuringSpeech ? `During the line, ${actionDuringSpeech}` : ""].filter(Boolean).join(" ");
        return [
          ...(audioSource === "phone" ? ["Keep tight on the receiving phone for the incoming line. Everyone in frame listens with their lips still until the line ends."] : []),
          ...(!audioSource && shot.dialogue[index - 1]?.audioSource === "phone"
            ? [`As the incoming line ends, bring <Subject ${subject}> into clear view for the reply from the same camera side. Show the speaker's face before the first word.`] : []),
          `<Subject ${subject}> (S${speakers.get(subject)})${source}: <d>[${language}] ${text}</d>`,
          ...(direction ? [`Vocal direction: ${direction}`] : []),
        ];
      }),
      ...(shot.sound ? [`Sound: ${shot.sound}`] : []),
      ...(continuity.ending ? [continuity.ending] : []),
      ...(shot.cut ? [shot.cut] : []),
    ].join("\n");
  });

  const cleanSoundAndEditing = input.soundAndEditing
    .replace(/[^.!?]*\b(?:non[- ]?diegetic|bgm|background music|musical score|soundtrack)\b[^.!?]*[.!?]?/gi, "")
    .replace(/\s{2,}/g, ' ').trim();

  const ratio = input.aspectRatio ?? "9:16";
  const frame = isPortraitRatio(ratio) && !/^vertical\b/iu.test(ratio) ? `vertical ${ratio}` : ratio;
  const audioReferences = (input.audioReferences ?? []).map(({ index, subject }) =>
    `<Audio ${index}>: <Subject ${subject}> (S${speakers.get(subject)}), voice reference.`);
  const prompt = [
    `${durationSec} seconds, ${frame}. ${input.artStyle ?? "Live-action contemporary Thai film"}. Cinematic coverage. ${input.overview}`,
    ...(subjectLines.length ? [["SUBJECT REFERENCES", ...subjectLines].join("\n")] : []),
    ...(wardrobe.length ? [["Keep the following wardrobe throughout the clip. These selections take precedence over clothing shown in photos or other shot notes.", ...wardrobe].join("\n")] : []),
    ...(changes.length ? [["OUTFIT CHANGES", ...changes].join("\n")] : []),
    ...(audioReferences.length ? [["AUDIO REFERENCES", ...audioReferences].join("\n")] : []),
    ...(input.blocking || speakers.size ? [[
      "FIXED BLOCKING AND SPEAKER LOCK",
      input.blocking,
      ...speakerLock,
      speakers.size ? "Only the tagged dialogue is spoken. Allow cued nonverbal sounds from the specified character. Other characters do not mouth the tagged lines." : "",
    ].filter(Boolean).join("\n")] : []),
    ...shots,
    ["BACKGROUND ACTIVITY, SOUND AND EDITING", cleanSoundAndEditing,
      `No score, captions or fade. End at ${timecode(durationSec)}.`].filter(Boolean).join("\n"),
  ].join("\n\n");

  return { prompt, references };
}
