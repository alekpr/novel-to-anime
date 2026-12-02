export const DRAMA_DIALOGUE_REQUIRED = "ตอนนี้ต้องมีช็อตที่มีบทพูดพร้อมผู้พูดและผ่านการอนุมัติอย่างน้อยหนึ่งช็อต";

export function isSilentInsertedScene(scene: { dramaBeat?: unknown }) {
  const beat = scene.dramaBeat;
  return !!beat && typeof beat === "object" && "manualInsert" in beat && beat.manualInsert === true &&
    "dialoguePurpose" in beat && beat.dialoguePurpose === "";
}

export const OFFSCREEN_AUDIO_SOURCES = ["phone", "offscreen"] as const;
export type OffscreenAudioSource = typeof OFFSCREEN_AUDIO_SOURCES[number];
export type AddedDramaLine = {
  paragraph: number; position: "before" | "after"; speakerName: string; lineTh: string; audioSource?: OffscreenAudioSource;
};

export function plannedDramaDialogue(
  source: readonly { idx: number; speaker: string; lineTh: string; audioSource?: OffscreenAudioSource }[],
  added: readonly AddedDramaLine[],
) {
  const inserts = (position: AddedDramaLine["position"]) => added.filter(line => line.position === position).map(line => ({
    idx: line.paragraph, speaker: line.speakerName, lineTh: line.lineTh, audioSource: line.audioSource, source: "generated" as const, position,
  }));
  return [...inserts("before"), ...source.map(line => ({ ...line, source: "original" as const, position: undefined })), ...inserts("after")]
    .sort((a, b) => a.idx - b.idx);
}

export function isOffscreenAudioSource(value: unknown): value is OffscreenAudioSource {
  return value === "phone" || value === "offscreen";
}

export function isSpokenLine(text: unknown): text is string {
  return typeof text === "string" && /[\p{L}\p{N}]/u.test(text);
}

export function hasSpecificActingCue(text: string) {
  const cue = text.trim().replace(/[.!。]+$/u, "").trim();
  return isSpokenLine(cue) && !/^(?:ปกติ|ธรรมชาติ|เป็นธรรมชาติ|เศร้า|โกรธ|ดีใจ|ตกใจ|กังวล|นิ่ง|natural(?:ly)?|normal(?:ly)?|neutral|sad|angry|happy|surprised|worried|calm|urgent)$/iu.test(cue);
}

const spokenWords = new Intl.Segmenter("th", { granularity: "word" });
const endingLabels = new Set(["จบตอน", "end of episode"]);
const scriptDirectionLabels = new Set([
  "สถานที่", "เวลา", "อารมณ์", "ภาพ", "ภาพเชื่อม", "ภาพเชื่อมสั้น ๆ", "การกระทำ", "คำกำกับ", "เสียง", "เสียงประกอบ",
  "หมายเหตุ", "ข้อความบนจอ", "หัวข้อ", "ชื่อฉาก", "ชื่อตอน", "location", "time", "time of day", "mood", "action", "direction",
  "sound", "sfx", "note", "title", "on-screen text", ...endingLabels,
]);

function normalizeScriptLabel(label: string) {
  return label.normalize("NFC").trim().toLowerCase().replace(/\s+/gu, " ");
}

export function hasScriptStoryContent(text: string | null | undefined) {
  return (text ?? "").split(/\r?\n/u).some(line => {
    const trimmed = line.trim();
    if (!isSpokenLine(trimmed) || trimmed.startsWith("#")) return false;
    const tagged = trimmed.match(/^\*\*([^*:]+):\*\*\s*(.*)$/u);
    if (!tagged) return true;
    const label = normalizeScriptLabel(tagged[1]);
    if (endingLabels.has(label)) {
      return isSpokenLine(tagged[2].replace(/\b(?:cut|fade) to black\b|ตัดดำ|เฟดดำ/giu, ""));
    }
    return !scriptDirectionLabels.has(label);
  });
}

export function dramaSpeechSeconds(lines: readonly { lineTh?: unknown }[]): number {
  return lines.reduce((seconds, { lineTh }) => {
    if (!isSpokenLine(lineTh)) return seconds;
    const words = [...spokenWords.segment(lineTh)].filter(word => word.isWordLike).length;
    const letters = lineTh.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
    // A planning estimate for natural delivery, with room to speak before the cut.
    return seconds + Math.max(words / 3.5, letters / 14) + 0.25;
  }, 0);
}

type CastName = string | { name: string; aliases?: readonly string[] };
type ScriptParagraph = { idx?: number | null; text?: string | null };
const taggedDialogue = /^\s*(?:\*\*([^*:\r\n：]+?)(?:[:：]\*\*|\*\*\s*[:：])|([\p{L}][^*:\r\n：]{0,48}?)\s*[:：]|([\p{L}][^*:\r\n：]{0,48}?)\s+[—–-])\s*(.*)$/u;
const quoteAtStart = /^(?:“([^”]*)”|"([^"]*)"|「([^」]*)」)\s*(.*)$/u;
const speechVerb = "(?:พูด(?:ว่า)?|บอก(?:ว่า)?|ถาม(?:ว่า)?|ตอบ(?:ว่า)?|กระซิบ(?:ว่า)?|ตะโกน(?:ว่า)?|พึมพำ(?:กับตัวเอง|ว่า)?|says?|asks?|replies|whispers)";
const speechLead = new RegExp(`^(.{1,48}?)\\s*${speechVerb}\\s*[:：]?\\s*(.*)$`, "iu");
const speechTail = new RegExp(`^[,，]?[ \\t]*(.{1,48}?)\\s*${speechVerb}[.!。]?$`, "iu");

function readQuote(text: string) {
  const match = text.match(quoteAtStart);
  if (match) return { lineTh: (match[1] ?? match[2] ?? match[3]).trim(), tail: match[4].trim() };
}

export function readScriptDialogue(paragraphs: readonly ScriptParagraph[], cast: readonly CastName[] = []) {
  const lines = paragraphs.flatMap(({ idx, text }) => typeof idx === "number" && typeof text === "string"
    ? text.split(/\r?\n/u).map(raw => ({ idx, raw, text: raw.trim() })) : []);
  const turns: { idx: number; speaker: string; lineTh: string }[] = [];
  const narrativeByParagraph = new Map<number, string[]>();
  const known = (label: string) => !!resolveCastName(resolveScriptedSpeaker(label, cast).speaker, cast);
  const labels = (label: string) => scriptDirectionLabels.has(normalizeScriptLabel(label));
  function dialogue(idx: number, speaker: string, lineTh: string) {
    if (isSpokenLine(lineTh)) turns.push({ idx, speaker, lineTh });
  }
  let cue: { speaker: string; idx: number; allowsUnquoted: boolean; raw: string } | undefined;
  function addNarration(idx: number, raw: string) {
    const remaining = narrativeByParagraph.get(idx) ?? [];
    remaining.push(raw);
    narrativeByParagraph.set(idx, remaining);
  }

  for (const { idx, raw, text } of lines) {
    if (!text) continue;
    const tagged = text.match(taggedDialogue);
    const label = (tagged?.[1] ?? tagged?.[2] ?? tagged?.[3])?.trim();
    const body = tagged?.[4]?.trim() ?? "";
    const taggedQuote = readQuote(body);
    const attributed = text.match(speechLead);
    const attribution = attributed?.[1].trim();
    const knownAttribution = attribution && known(attribution);
    const attributedQuote = attributed && readQuote(attributed[2]);
    const quoted = readQuote(text);
    const trailingSpeaker = quoted?.tail.match(speechTail)?.[1].trim();
    const isolated = text.replace(/^\*\*|\*\*$/gu, "").trim();
    const explicit = label && !labels(label) && (tagged?.[1] || known(label) || (tagged?.[2] && taggedQuote));
    const followsCue = cue && idx <= cue.idx + 1 && !tagged && !text.startsWith("#") &&
      !known(isolated) && !knownAttribution && (quoted || (cue.allowsUnquoted && !/^[([（\[]/u.test(text)));

    if (cue && !followsCue) addNarration(cue.idx, cue.raw);
    const precedingCue = cue;
    cue = undefined;
    if (attribution && attributedQuote && knownAttribution) {
      dialogue(idx, attribution, attributedQuote.lineTh);
      if (attributedQuote.tail) addNarration(idx, attributedQuote.tail);
    } else if (explicit && body) {
      dialogue(idx, label, taggedQuote?.lineTh ?? body);
      if (taggedQuote?.tail) addNarration(idx, taggedQuote.tail);
    } else if (quoted && trailingSpeaker && known(trailingSpeaker)) {
      dialogue(idx, trailingSpeaker, quoted.lineTh);
    } else if (followsCue && precedingCue) {
      dialogue(idx, precedingCue.speaker, quoted?.lineTh ?? text);
      if (quoted?.tail) addNarration(idx, quoted.tail);
    } else if (explicit && !body) {
      cue = { speaker: label, idx, allowsUnquoted: true, raw };
    } else if (attribution && attributed && !attributed[2].trim() && knownAttribution) {
      cue = { speaker: attribution, idx, allowsUnquoted: false, raw };
    } else if (known(isolated)) {
      cue = { speaker: isolated, idx, allowsUnquoted: text.startsWith("**") || /^[A-Z][A-Z .'-]+$/.test(text), raw };
    } else addNarration(idx, raw);
  }
  if (cue) addNarration(cue.idx, cue.raw);
  return { turns, narrativeByParagraph };
}

export function scriptedDramaDialogue(paragraphs: readonly ScriptParagraph[], cast: readonly CastName[] = []) {
  return readScriptDialogue(paragraphs, cast).turns;
}

export function resolveCastName(label: string, approvedCast: readonly CastName[]) {
  const cast = approvedCast.map(entry => typeof entry === "string" ? { name: entry } : entry);
  const name = normalizeScriptLabel(label);
  const exact = cast.filter(entry => normalizeScriptLabel(entry.name) === name);
  if (exact.length) return exact.length === 1 ? exact[0].name : undefined;
  const aliases = cast.filter(entry => entry.aliases?.some(alias => normalizeScriptLabel(alias) === name));
  if (aliases.length) return aliases.length === 1 ? aliases[0].name : undefined;
  const role = /^(?:เพื่อน|ลูกน้อง|หัวหน้า|คนขับรถ|หมอ|พยาบาล|ตำรวจ|พี่ชาย|พี่สาว|น้องชาย|น้องสาว)$/u.test(name);
  const related = cast.filter(entry => {
    const full = normalizeScriptLabel(entry.name);
    return full.startsWith(`${name}ของ`) || (role && full.startsWith(name));
  });
  return related.length === 1 ? related[0].name : undefined;
}

export function resolveScriptedSpeaker(label: string, approvedCast: readonly CastName[]): { speaker: string; audioSource?: OffscreenAudioSource } {
  const annotated = label.match(/^(.+?)\s*[（(]\s*([^()（）]+?)\s*[）)]$/u);
  const audio = annotated?.[2] ?? "";
  const phone = /^(?:ในสาย|ทางโทรศัพท์|ผ่านโทรศัพท์|over the phone|on the phone)$/iu.test(audio);
  const offscreen = /^(?:นอกเฟรม|นอกจอ|(?:จาก)?นอกห้อง.*|off[ -]?screen|o\.?s\.?|v\.?o\.?|voice[ -]over)$/iu.test(audio);
  const rawName = annotated?.[1].trim() ?? label.trim();
  const knownName = resolveCastName(rawName, approvedCast);
  const speaker = knownName ?? (phone || offscreen ? rawName : label.trim());
  return { speaker, ...(phone ? { audioSource: "phone" as const } : offscreen ? { audioSource: "offscreen" as const } : {}) };
}

export function isImmediateScriptedReply(
  previous: { idx: number; speaker: string; position?: AddedDramaLine["position"] },
  next: { idx: number; speaker: string; position?: AddedDramaLine["position"] },
  actionParagraphs: ReadonlySet<number>,
) {
  if (next.speaker === previous.speaker || next.idx < previous.idx || next.idx > previous.idx + 1) return false;
  // An authored action sits between additions anchored before and after its paragraph.
  return ![...actionParagraphs].some(idx =>
    (idx > previous.idx || (idx === previous.idx && previous.position === "before")) &&
    (idx < next.idx || (idx === next.idx && next.position === "after")));
}

const dialogueWords = (text: string) => text.normalize("NFC").replace(/\s+/gu, "");

type PlannedDialogueTurn = {
  speaker: string; lineTh: string; source: "original" | "generated"; audioSource?: OffscreenAudioSource;
};

export function splitMergedDramaDialogue(
  expected: readonly PlannedDialogueTurn[], actual: { speaker: string; lineTh: string; audioSource?: OffscreenAudioSource },
) {
  const text = dialogueWords(actual.lineTh);
  const turns = expected.map(turn => ({ ...turn, words: dialogueWords(turn.lineTh) }));
  const sameSpeaker = (turn: PlannedDialogueTurn) => turn.speaker === actual.speaker && turn.audioSource === actual.audioSource;
  if (turns.some(turn => sameSpeaker(turn) && turn.words === text)) return undefined;
  let match: readonly PlannedDialogueTurn[] | undefined;
  for (let start = 0; start < turns.length; start++) {
    let position = 0;
    for (let end = start; end < turns.length && sameSpeaker(turns[end]); end++) {
      const { words } = turns[end];
      if (!words || !text.startsWith(words, position)) break;
      position += words.length;
      if (position !== text.length) continue;
      if (match) return undefined;
      match = expected.slice(start, end + 1);
      break;
    }
  }
  return match;
}

export function matchScriptedDramaDialogue(
  expected: readonly { speaker: string; lineTh: string }[],
  actual: readonly { speaker: string; lineTh: string }[],
) {
  const matches: { start: number; end: number }[] = [];
  let index = 0;
  for (const turn of expected) {
    const text = dialogueWords(turn.lineTh);
    let matched = false;
    while (index < actual.length && !matched) {
      let end = index;
      let combined = "";
      while (end < actual.length && actual[end].speaker === turn.speaker) {
        combined += dialogueWords(actual[end++].lineTh);
        if (!text.startsWith(combined)) break;
        if (combined === text) {
          matched = true;
          matches.push({ start: index, end: end - 1 });
          index = end;
          break;
        }
      }
      if (!matched) index++;
    }
    if (!matched) return undefined;
  }
  return matches;
}

export function countDramaDialogue(shots: readonly {
  dialogue?: readonly unknown[];
  characterIds?: readonly unknown[];
}[], reviewedOnly = false): number {
  return shots.reduce((count, shot) => {
    const cast = new Set(shot.characterIds?.map(String));
    return count + (shot.dialogue ?? []).filter(line =>
      !!line && typeof line === "object" &&
      "lineTh" in line && isSpokenLine(line.lineTh) &&
      "speakerId" in line && line.speakerId != null &&
      (cast.has(String(line.speakerId)) || ("audioSource" in line && isOffscreenAudioSource(line.audioSource))) &&
      (!reviewedOnly || ("reviewed" in line && line.reviewed === true))
    ).length;
  }, 0);
}
