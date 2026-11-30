export const MAX_REFERENCE_IMAGES = 9;
export const PROMPT_IMAGE_LIMIT_MESSAGE = `พรอมป์ใช้ภาพอ้างอิงได้สูงสุด ${MAX_REFERENCE_IMAGES} รูปต่อคลิป`;

export function hasMissingClipPrompts(scene: { dramaBeat?: unknown; clips?: readonly { videoPrompt?: unknown }[] }) {
  const clips = scene.clips ?? [];
  const hasPrompt = (clip: (typeof clips)[number]) => typeof clip.videoPrompt === "string" && !!clip.videoPrompt.trim();
  return scene.dramaBeat ? !clips.some(hasPrompt) : !clips.length || clips.some(clip => !hasPrompt(clip));
}

export function exceedsPromptImageLimit(prompt: string, count = 0) {
  return count > MAX_REFERENCE_IMAGES || [...pictureReferenceIndices(prompt)].some(index => index > MAX_REFERENCE_IMAGES);
}

export function pictureReferenceIndices(prompt: string) {
  const direction = prompt.replace(/<d>(?:(?!<\/?d\b)[\s\S])*<\/d>/gi, "");
  return new Set(Array.from(direction.matchAll(/<Picture\s+(\d+)>|@Image\s*(\d+)\b/gi), match => Number(match[1] ?? match[2])));
}

export class PromptImageLimitError extends Error {
  constructor() { super(`${PROMPT_IMAGE_LIMIT_MESSAGE} กรุณาปรับภาพที่ใช้ในซีนแล้วสร้างพรอมป์ใหม่`); }
}
export type VideoReferenceSlot = {
  index: number;
  name: string;
  role: "character" | "location" | "prop" | "extra";
  resourceKey?: string;
  shotOnly?: boolean;
};

export const MAX_REFERENCE_AUDIOS = 3;
export type VideoAudioReferenceSlot = { index: number; characterId: string; subject: number; name: string };

export function audioReferenceBindings(prompt: string) {
  return Array.from(prompt.matchAll(/^<Audio\s+(\d+)>:\s+<Subject\s+(\d+)>[^\r\n]*$/gmi),
    ([, index, subject]) => ({ index: Number(index), subject: Number(subject) }));
}

export function validAudioReferenceBindings(prompt: string, slots: readonly Pick<VideoAudioReferenceSlot, "index" | "subject">[]) {
  const bindings = audioReferenceBindings(prompt);
  return bindings.length === slots.length && slots.every((slot, i) =>
    slot.index === i + 1 && bindings[i].index === slot.index && bindings[i].subject === slot.subject);
}
export const MAX_REFERENCE_AUDIO_BYTES = 20_000_000;
export function supportedReferenceAudio(name: string, bytes: number) {
  return /\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(name) && bytes > 0 && bytes <= MAX_REFERENCE_AUDIO_BYTES;
}
export const MAX_REFERENCE_IMAGE_BYTES = 10_000_000;
export const videoRatio = (prompt: string) => prompt.split("\n", 1)[0].match(/\b([1-9]\d{0,2}:[1-9]\d{0,2})\b/)?.[1];
export const videoDuration = (prompt: string) => {
  const seconds = prompt.match(/^\s*(\d+(?:\.\d+)?)\s+(?:seconds?\b|วินาที)/i)?.[1];
  return seconds ? Number(seconds) : undefined;
};

export function validPictureSlots(prompt: string, slots: readonly { index: number }[]) {
  if (!slots.length || slots.length > MAX_REFERENCE_IMAGES || slots.some((slot, i) => slot.index !== i + 1)) return false;
  const tags = pictureReferenceIndices(prompt);
  return tags.size === 0 || (tags.size === slots.length && slots.every(slot => tags.has(slot.index)));
}

export function supportedReferenceImage(name: string, bytes: number) {
  return /\.(png|jpe?g|webp)$/i.test(name) && bytes > 0 && bytes <= MAX_REFERENCE_IMAGE_BYTES;
}
