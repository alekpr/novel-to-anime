import { audioReferenceBindings, videoDuration, videoRatio } from "./videoClipInputs.js";
import { CAMERA_FRAMINGS, DRAMA_CAMERA_ANGLES } from "./dramaCamera.js";

const nonLatinText = /(?![\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}])[\p{L}\p{M}\p{N}]/u;
const dialogueTag = /<\/?d\b/i;

export function usesLatinVideoDirection(text: string) {
  return !nonLatinText.test(text) && !dialogueTag.test(text);
}

export function usesLatinVideoPrompt(prompt: string) {
  const direction = prompt.replace(/<d>((?:(?!<\/?d\b)[\s\S])*)<\/d>(?:\r?\nVocal direction:[ \t]*([^\r\n]*))?/gi,
    (_, spoken: string, cue?: string) => cue === undefined ? "" : withoutDialogueExcerpts(cue, spoken.replace(/^\[[^\]]+\]\s*/u, "")));
  return usesLatinVideoDirection(direction);
}

function withoutDialogueExcerpts(cue: string, line: string) {
  return cue.replace(/“([^”\r\n]+)”|"([^"\r\n]+)"/gu, (quoted, curly: string | undefined, straight: string | undefined) => {
    const excerpt = (curly ?? straight ?? "").trim();
    return excerpt && line.includes(excerpt) ? "" : quoted;
  });
}

export function usesLatinVocalDirection(cue: string, originalLine: string) {
  return usesLatinVideoDirection(withoutDialogueExcerpts(cue, originalLine)) && !/[<>\r\n]/u.test(cue);
}

const lensInHeading = new RegExp(`^\\[Shot \\d+\\] (?:At )?\\d{2}:\\d{2}\\.\\d{3}(?:–\\d{2}:\\d{2}\\.\\d{3})?[.,] +(?:cut to an? )?(\\d+(?:\\.\\d+)? mm (?:${CAMERA_FRAMINGS.join("|")}))(?=[,.])`, "i");
const angleInHeading = new RegExp(`\\b(${DRAMA_CAMERA_ANGLES.join("|")}) angle(?=[,.])`, "i");

export function videoShotCameraDetails(text: string) {
  const heading = text.split("\n", 1)[0];
  return {
    setup: heading.match(/\bCamera setup: ([^\r\n]+?) \(full-frame equivalent\)\./i)?.[1] ?? heading.match(lensInHeading)?.[1],
    angle: (heading.match(/\bCamera angle: ([a-z-]+)\./i)?.[1] ?? heading.match(angleInHeading)?.[1])?.toLowerCase(),
    distance: heading.match(/\b(?:Camera-to-subject distance: (\d+(?:\.\d+)?) m\.|(\d+(?:\.\d+)?) m from the subject\.)/i)?.slice(1).find(Boolean),
  };
}

export function videoPromptStructure(prompt: string, { allowCameraEdits = false, ignoreReferenceTags = false } = {}) {
  const tags = [...new Set(Array.from(prompt.matchAll(/<(Subject|Picture)\s+(\d+)>/gi), ([, label, index]) =>
    `${label.toLowerCase()} ${index}`))].sort();
  const bindings = Array.from(prompt.matchAll(/^<Subject\s+(\d+)>(?::| is\b)[^\r\n]*/gmi), ([line, subject]) =>
    Array.from(line.matchAll(/<Picture\s+(\d+)>/gi), ([, picture]) => [subject, picture])).flat();
  const shots = prompt.split(/(?=^\[Shot\s+\d+\](?:\s|$))/mi).map((shot, index, blocks) => {
    const camera = videoShotCameraDetails(shot);
    return {
      shotNum: shot.match(/^\[Shot\s+(\d+)\]/i)?.[1],
      timing: shot.match(/^\[Shot\s+\d+\]\s*(?:At\s+)?(\d{2,}:\d{2}\.\d{3})(?:\s*[–—-]\s*(\d{2,}:\d{2}\.\d{3}))?/i)?.slice(1),
      cameraAngle: protectCameraDetail(camera.angle,
        allowCameraEdits && !!blocks[index - 1]?.match(/^\[Shot\s+\d+\]/i) && index < blocks.length - 1),
      cameraSetup: protectCameraDetail(camera.setup, allowCameraEdits),
      subjectDistance: protectCameraDetail(camera.distance, allowCameraEdits),
      cameraHeight: protectCameraDetail(shot.match(/\bCamera height: ([^\r\n.]+)\./i)?.[1], allowCameraEdits),
      cameraTilt: protectCameraDetail(shot.match(/\bHorizon: ([^\r\n.]+)\./i)?.[1], allowCameraEdits),
      cameraMovement: protectCameraDetail(shot.match(/\bCamera movement: ([^\r\n.]+)\./i)?.[1], allowCameraEdits),
      blocking: [...shot.matchAll(/^(?:Opening continuity|Blocking at start|Blocking at cut|Action in progress): [^\r\n]+/gmi)].map(match => match[0]),
      lines: Array.from(shot.matchAll(/(?:<Subject\s+(\d+)>\s*\(S(\d+|\?)\)[^<>\r\n]*)?(<d>[\s\S]*?<\/d>)/gi),
        ([line, subject, speaker, spoken]) => [subject, speaker, spoken,
          line.slice(0, -spoken.length).match(/(?:\bsays |\)\s+)(through the phone speaker|from offscreen)\b/i)?.[1]?.toLowerCase()]),
    };
  });
  const legacyDuration = prompt.match(/\bThe target is a (\d+(?:\.\d+)?)-second\b/i)?.[1];
  const duration = videoDuration(prompt) ?? (legacyDuration ? Number(legacyDuration) : undefined);
  return JSON.stringify({ tags: ignoreReferenceTags ? undefined : tags, bindings, audio: audioReferenceBindings(prompt), shots, ratio: videoRatio(prompt), duration });
}

export function videoPromptShots(prompt: string) {
  const headers = [...prompt.matchAll(/^\[Shot[ \t]+(\d+)\](?=[ \t]|$)/gmi)];
  return headers.map((header, index) => {
    const start = header.index!;
    const next = headers[index + 1]?.index ?? prompt.length;
    const block = prompt.slice(start, next);
    const footer = block.search(/^(?:BACKGROUND ACTIVITY, SOUND AND EDITING|overall_soundscape:)\s*$/mi);
    const text = (footer < 0 ? block : block.slice(0, footer)).trimEnd();
    return { number: Number(header[1]), start, end: start + text.length, text };
  });
}

function protectCameraDetail(value: string | undefined, editable: boolean) {
  return editable ? !!value : value;
}

export function changedVideoPromptLines(before: string, after: string) {
  const normalize = (text: string) => text.trim().replace(/\s+/gu, " ");
  if (normalize(before) === normalize(after)) return [];
  const lines = (prompt: string) => [...new Set(prompt.split(/\r?\n/u).map(normalize).filter(Boolean))];
  const prior = lines(before);
  const current = lines(after);
  const changes = [
    ...current.filter(line => !prior.includes(line)).map(text => ({ kind: "added" as const, text })),
    ...prior.filter(line => !current.includes(line)).map(text => ({ kind: "removed" as const, text })),
  ];
  return changes.slice(0, 12);
}
