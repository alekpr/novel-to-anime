export const DRAMA_DIALOGUE_REQUIRED = "ตอนนี้ต้องมีช็อตที่มีบทพูดพร้อมผู้พูดและผ่านการอนุมัติอย่างน้อยหนึ่งช็อต";

export function isSpokenLine(text: unknown): text is string {
  return typeof text === "string" && /[\p{L}\p{N}]/u.test(text);
}

const spokenWords = new Intl.Segmenter("th", { granularity: "word" });
const scriptDirectionLabels = new Set([
  "สถานที่", "เวลา", "อารมณ์", "จบตอน", "เสียง", "เสียงพูด", "นารเรเตอร์",
  "location", "time", "time of day", "mood", "end of episode", "voice", "narrator", "sound",
]);

// คำที่บ่งชี้ว่า speaker เป็น section header / direction ไม่ใช่ชื่อตัวละคร
const directionKeywords = /วินาที|นาที|กฎ|หมายเหตุ|note|rule|เป้าหมาย|จุดประสงค์|วัตถุประสงค์|ฉาก|ตอน|scene|episode|goal|objective|purpose/iu;

// speaker ที่ไม่ใช่ชื่อตัวละคร: ขึ้นต้นด้วยตัวเลข, ยาวเกิน 20 ตัวอักษร, หรือมีคำที่บ่งชี้ว่าเป็น direction
function isDirectionLabel(speaker: string): boolean {
  const s = speaker.normalize("NFC");
  if (scriptDirectionLabels.has(s.toLowerCase().replace(/\s+/gu, " "))) return true;
  if (/^\d/u.test(s)) return true; // ขึ้นต้นด้วยตัวเลข
  if (s.length > 20) return true;  // ยาวเกินไปสำหรับชื่อตัวละคร
  if (directionKeywords.test(s)) return true;
  if (/[()\[\]|#`]/.test(s)) return true; // markdown/table/code สัญลักษณ์
  return false;
}

// Tone-aware syllable rate (syllables/sec) per ARMP §3 baseline
// emotional/fearful/sad/angry → slow (2.5), calm/gentle/soft → measured (3.0),
// normal/default → natural (4.0), energetic/excited/fast/urgent → fast (5.0)
function speechRateFromTone(tone?: unknown): number {
  if (typeof tone !== "string" || !tone.trim()) return 4.0;
  const t = tone.toLowerCase();
  if (/\b(energetic|excited|fast|urgent|rapid|brisk|rushed)\b/.test(t)) return 5.0;
  if (/\b(emotional|fearful|scared|sad|sorrowful|grief|anguish|angry|furious|intense|desperate|broken)\b/.test(t)) return 2.5;
  if (/\b(calm|gentle|soft|tender|quiet|slow|measured|deliberate|solemn|hushed)\b/.test(t)) return 3.0;
  return 4.0;
}

export function dramaSpeechSeconds(lines: readonly { lineTh?: unknown; tone?: unknown }[]): number {
  return lines.reduce((seconds, { lineTh, tone }) => {
    if (!isSpokenLine(lineTh)) return seconds;
    const syllables = [...spokenWords.segment(lineTh)].filter(w => w.isWordLike).length;
    const rate = speechRateFromTone(tone);
    // dialogue duration = syllables / rate + natural pause between lines
    return seconds + syllables / rate + 0.25;
  }, 0);
}

export function scriptedDramaDialogue(paragraphs: readonly { idx?: number | null; text?: string | null }[]) {
  return paragraphs.flatMap(({ idx, text }) => typeof idx === "number" && typeof text === "string"
    ? Array.from(text.matchAll(/^[ \t]*\*\*([^*:\r\n]+):\*\*[ \t]*(.+)$/gmu), ([, speaker, lineTh]) =>
      ({ idx, speaker: speaker.trim(), lineTh: lineTh.trim() }))
    : []).filter(({ speaker, lineTh }) => {
    if (isDirectionLabel(speaker)) return false;
    // ตัด lineTh ที่ดูเหมือน description/label ไม่ใช่บทพูด: ไม่มีคำเชื่อม เป็นแค่ adjective/noun list
    if (!isSpokenLine(lineTh)) return false;
    // ถ้า lineTh ไม่มีช่องว่าง และไม่มีคำเชื่อมประโยค (คำเชื่อมทั่วไปในภาษาไทย) ให้ถือว่าเป็น description
    const hasConnector = /และ|หรือ|แต่|เพราะ|จึง|ก็|ดังนั้น|ถ้า|หาก|เมื่อ|กับ|ให้|ได้|จะ|ครับ|ค่ะ|นะ|สิ|เอย|เลย|ด้วย|หน่อย|เถอะ|อะ|อีก|ไง|ไหน|ใคร|อะไร|ยังไง|ทำไม/.test(lineTh);
    const hasVerb = /พูด|บอก|ถาม|ตอบ|เดิน|ยืน|นั่ง|มอง|รู้|คิด|ทำ|ไป|มา|อยาก|ต้อง|ควร|ห้าม|ให้|รับ|ส่ง|เอา|เอ็น|เอีย/.test(lineTh);
    if (!hasConnector && !hasVerb && lineTh.length < 30) return false;
    return true;
  });
}

export function isImmediateScriptedReply(
  previous: { idx: number; speaker: string }, next: { idx: number; speaker: string },
) {
  return next.speaker !== previous.speaker && (next.idx === previous.idx || next.idx === previous.idx + 1);
}

export function matchScriptedDramaDialogue(
  expected: readonly { speaker: string; lineTh: string }[],
  actual: readonly { speaker: string; lineTh: string }[],
) {
  const norm = (text: string) => text.normalize("NFC").replace(/\s+/gu, "");
  // Fuzzy overlap: ≥60% of the shorter string must appear in the longer one
  const overlaps = (a: string, b: string) => {
    const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
    if (longer.includes(shorter)) return true;
    const threshold = Math.floor(shorter.length * 0.6);
    for (let i = 0; i <= shorter.length - threshold; i++) {
      if (longer.includes(shorter.slice(i, i + threshold))) return true;
    }
    return false;
  };
  const matches: { start: number; end: number }[] = [];
  let index = 0;
  for (const turn of expected) {
    const text = norm(turn.lineTh);
    let matched = false;
    while (index < actual.length && !matched) {
      let end = index;
      let combined = "";
      while (end < actual.length && actual[end].speaker === turn.speaker) {
        combined += norm(actual[end++].lineTh);
        if (!text.startsWith(combined) && !overlaps(text, combined)) break;
        if (combined === text || overlaps(text, combined)) {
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
      "speakerId" in line && line.speakerId != null && cast.has(String(line.speakerId)) &&
      (!reviewedOnly || ("reviewed" in line && line.reviewed === true))
    ).length;
  }, 0);
}
