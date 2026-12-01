import { shotTimeline } from "../utils/shortDrama.js";
import { cameraSetupDirection, type CameraSetup, type DramaCameraAngle } from "../utils/dramaCamera.js";
import type { AudioSlot, VideoReferenceSlot } from "../utils/videoClipInputs.js";
import { clipOpeningContinuity } from "./clipOpening.js";

type Reference = Omit<VideoReferenceSlot, "index"> & { description: string };
type Dialogue = { subject: number; text: string; language: string; delivery: string; actionDuringSpeech?: string };
type DirectedShot = {
  durationSec: number;
  cameraAngle?: DramaCameraAngle;
  cameraSetup?: CameraSetup;
  direction: string;
  portraitFraming?: string;
  propSubjects?: number[];
  dialogue: Dialogue[];
  voiceoverText?: string;
};

function timecode(seconds: number) {
  return `00:${seconds.toFixed(3).padStart(6, "0")}`;
}

export function assembleShortDramaH3(input: {
  overview: string;
  references: Reference[];
  audioSlots?: AudioSlot[];
  blocking: string;
  openingBlocking?: string;
  soundAndEditing: string;
  shots: DirectedShot[];
  aspectRatio?: string;
  artStyle?: string;
}) {
  const speakers = new Map<number, number>();
  const speakerShots = new Map<number, number[]>();
  input.shots.forEach((shot, index) => {
    for (const { subject } of shot.dialogue) {
      // S N = Subject N เสมอ เพื่อให้ audio slot ตรงกับภาพอ้างอิง
      if (!speakers.has(subject)) speakers.set(subject, subject);
      const numbers = speakerShots.get(subject) ?? [];
      if (!numbers.includes(index + 1)) numbers.push(index + 1);
      speakerShots.set(subject, numbers);
    }
  });

  // Build subject → audio index map from audioSlots (imageIndex = picture slot = subject index)
  const subjectAudioIndex = new Map<number, number>();
  for (const { imageIndex } of input.audioSlots ?? []) {
    subjectAudioIndex.set(imageIndex, imageIndex);
  }

  const references = input.references.map(({ name, role, resourceKey }, i) => ({ index: i + 1, name, role, ...(resourceKey && { resourceKey }) }));
  const subjectLines = input.references.map(({ description }, i) =>
    `<Subject ${i + 1}>: <Picture ${i + 1}>[${description}]`);

  const speakerLines = Array.from(speakers, ([subject, speaker]) =>
    `<Subject ${subject}> (S${speaker}) speaks only in ${speakerShots.get(subject)!.map(n => `[Shot ${n}]`).join(", ")}.`);
  const silent = input.shots.flatMap((shot, i) => shot.dialogue.length ? [] : [i + 1]);
  const timeRange = shotTimeline(input.shots);
  const durationSec = timeRange.at(-1)!.end;

  const shots = input.shots.map((shot, i) => [
    [
      `[Shot ${i + 1}] ${timecode(timeRange[i].start)}–${timecode(timeRange[i].end)}.`,
      shot.cameraAngle ? `Camera angle: ${shot.cameraAngle}.` : "",
      shot.cameraSetup ? cameraSetupDirection(shot.cameraSetup) : "",
      shot.direction,
    ].filter(Boolean).join(" "),
    ...(i === 0 && input.openingBlocking !== undefined ? [clipOpeningContinuity(input.openingBlocking)] : []),
    ...(shot.portraitFraming ? [`Portrait framing: ${shot.portraitFraming}`] : []),
    ...(shot.propSubjects?.length ? [`Match the props shown in this shot to ${shot.propSubjects.map(subject => `<Subject ${subject}>`).join(", ")}.`] : []),
    ...shot.dialogue.flatMap(({ subject, text, language, delivery, actionDuringSpeech }) => {
      const audioIdx = subjectAudioIndex.get(subject);
      const audioClause = audioIdx ? `, using exclusively <Audio ${audioIdx}>,` : "";
      return [
        ...(actionDuringSpeech ? [`Action during the next line: ${actionDuringSpeech}`] : []),
        `<Subject ${subject}> (S${speakers.get(subject)})${audioClause} says${delivery ? ` ${delivery}` : ""}: <d>[${language}] ${text}</d>`,
      ];
    }),
    ...(shot.voiceoverText ? [`VOICEOVER: <d>[Thai] ${shot.voiceoverText}</d>`] : []),
  ].join("\n"));

  const cleanSoundAndEditing = input.soundAndEditing
    .replace(/[^.!?]*(?:flute|strings?|piano|violin|cello|harp|drum|percussion|trumpet|horn|guitar|melody|motif|musical?|non[- ]?diegetic|bgm|background music|score|soundtrack|orchestr\w*|instrument\w*)[^.!?]*[.!?]?/gi, '')
    .replace(/\s{2,}/g, ' ').trim();

  const prompt = [
    `${durationSec} seconds, ${input.aspectRatio ?? "vertical 9:16"}. ${input.artStyle ?? "Ultra-realistic live-action Thai television drama"}. ${input.overview}`,
    ["SUBJECT REFERENCES", ...subjectLines].join("\n\n"),
    input.audioSlots?.length ? [
      "AUDIO REFERENCE MAPPING",
      input.references.map(({ name, description }, i) => {
        const subjectN = i + 1;
        const audioIdx = subjectAudioIndex.get(subjectN);
        if (audioIdx === undefined) return null;
        // Use first sentence of description (English, LLM-translated) as the display label
        const label = description.split(/[.。]/)[0].trim() || name;
        return [
          `<Subject ${subjectN}> ${label}`,
          `- Character reference: <Picture ${subjectN}>`,
          `- Exclusive voice reference: <Audio ${audioIdx}>`,
          `- Audio reference type: VOICE_IDENTITY`,
          `- Voice ownership: ${label} only`,
        ].join("\n");
      }).filter(Boolean).join("\n\n"),
      "Audio references are permanently bound to their assigned character identities within this generation.",
      "Never assign audio references according to subject numbering, picture numbering, speaking order, shot order, screen position, or camera proximity.",
    ].join("\n\n") : "",
    `FIXED BLOCKING, CAMERA AXIS AND LIGHT\n${input.blocking}`,
    [
      "SPEAKER LOCK",
      ...speakerLines,
      silent.length ? `Shots ${silent.join(", ")} are silent. Keep lips closed.` : "",
      speakers.size ? [
        "Speak only the tagged dialogue verbatim in the listed order and language. Keep all production directions unspoken. Play actions marked during a line simultaneously with that line, and let replies follow on a natural breath. Keep speakers visible as they move and speak. When turns share a shot, stay in the same take and follow the planned camera movement. Carry action and conversation across the planned cuts. Preserve distinct voices and natural lip sync. No narration or overlapping voices.",
        ...Array.from(speakers, ([subject]) => {
          const audioIdx = subjectAudioIndex.get(subject);
          if (!audioIdx) return null;
          const label = (input.references[subject - 1]?.description.split(/[.。]/)[0].trim()) || `Subject ${subject}`;
          return `Shot ${speakerShots.get(subject)!.join("/")} — Authorized speaker: <Subject ${subject}> ${label}. Exclusive voice reference: <Audio ${audioIdx}>. Silent characters: All other characters. Lip synchronization target: <Subject ${subject}> ${label} only.`;
        }).filter(Boolean),
      ].join("\n") : "",
      input.shots.some(s => s.voiceoverText) ? "VOICEOVER shots: keep all characters' lips closed. The tagged voiceover text is heard off-screen only — do not show anyone speaking it." : "",
    ].filter(Boolean).join("\n"),
    speakers.size ? [
      "STRICT MULTI-CHARACTER DIALOGUE PROTOCOL",
      "1. PERMANENT SPEAKER IDENTITY — Each Subject has one permanent ID, name and voice. Never introduce aliases that conflict with Subject numbering.",
      "2. SHOT-LEVEL SPEAKER OWNERSHIP — Each dialogue shot defines one authorized speaker. Only that speaker performs lip-sync. All others keep lips closed.",
      "3. EXCLUSIVE LIP SYNC — Never transfer dialogue or voice characteristics between characters.",
      "4. DIALOGUE BOUNDARY LOCK — Every line begins and finishes within its assigned shot. No dialogue crosses shot boundaries unless explicitly required. No overlapping dialogue unless explicitly required.",
      "5. VERBATIM DIALOGUE — Speak only the exact words inside the dialogue tags. Never speak production instructions, shot labels or character identifiers.",
      "6. SPEAKER ISOLATION — Prefer one visible speaking character per dialogue shot. If speaker reassignment persists, isolate the speaker in a separate clip.",
      "7. DIALOGUE TIMING VALIDATION — Allocate sufficient time for natural pronunciation, emotional pauses, physical actions and reaction beats. Never force long dialogue into insufficient shot duration.",
      "8. CONTINUITY LOCK — Preserve character identity, wardrobe, props, lighting, camera axis and spatial relationships across all shots and clips.",
    ].join("\n") : "",
    ...shots,
    `BACKGROUND ACTIVITY, SOUND AND EDITING\n${cleanSoundAndEditing}\nKeep background movement and sound below the main action. No non-diegetic music or BGM — retain only diegetic sound effects and environmental audio. No extra dialogue, captions, fade or cut to black. End at ${timecode(durationSec)}.`,
  ].filter(Boolean).join("\n\n");

  return { prompt, references };
}
