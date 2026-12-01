import { describe, expect, it } from "vitest";
import { countDramaDialogue, dramaSpeechSeconds, hasScriptStoryContent, isSpokenLine, matchScriptedDramaDialogue, readScriptDialogue, resolveScriptedSpeaker, scriptedDramaDialogue, splitMergedDramaDialogue } from "../src/utils/dramaDialogue.js";

describe("short drama dialogue", () => {
  it("resolves a short scripted role or alias only when it identifies one approved character", () => {
    expect(resolveScriptedSpeaker("เพื่อน", ["เฟิร์น", "เพื่อนเฟิร์น"])).toEqual({ speaker: "เพื่อนเฟิร์น" });
    expect(resolveScriptedSpeaker("เพื่อน", ["เพื่อนเฟิร์น", "เพื่อนวิน"])).toEqual({ speaker: "เพื่อน" });
    expect(resolveScriptedSpeaker("คนขับ", [{ name: "ธนา", aliases: ["คนขับ"] }, "เฟิร์น"])).toEqual({ speaker: "ธนา" });
  });
  it("restores each required entry when the model joins exact lines from the same speaker", () => {
    const planned = [
      { speaker: "วิน", lineTh: "คุณลุงครับ! ได้ยินผมไหมครับ!", source: "original" },
      { speaker: "วิน", lineTh: "ฟ้าครับ ช่วยดูคุณลุงที", source: "generated" },
    ] as const;
    const merged = { speaker: "วิน", lineTh: planned.map(line => line.lineTh).join(" ") };
    expect(splitMergedDramaDialogue(planned, merged)).toEqual(planned);
    expect(splitMergedDramaDialogue(planned, { ...merged, lineTh: merged.lineTh.replace("คุณลุงที", "คุณลุงก่อน") })).toBeUndefined();
    expect(splitMergedDramaDialogue([planned[0], { ...planned[1], audioSource: "phone" }], merged)).toBeUndefined();
    expect(splitMergedDramaDialogue([...planned, ...planned], merged)).toBeUndefined();
  });
  it("recognizes words and ignores ellipses, pauses, and empty text", () => {
    expect(isSpokenLine("เธอไม่ต้องรอฉัน")).toBe(true);
    expect(isSpokenLine("… !")).toBe(false);
    expect(isSpokenLine("    ")).toBe(false);
  });

  it("counts reviewed spoken lines attributed to a character visible in the shot", () => {
    const shots = [{ characterIds: ["lead"], dialogue: [
      { speakerId: "lead", lineTh: "เดี๋ยวฉันพูดเอง", reviewed: true },
      { speakerId: "lead", lineTh: "ไปก่อนเลย", reviewed: false },
      { speakerId: "other", lineTh: "รอฉันด้วย", reviewed: true },
      { lineTh: "ใครอยู่ตรงนั้น", reviewed: true },
      { speakerId: "lead", lineTh: "…", reviewed: true },
    ] }];
    expect(countDramaDialogue(shots)).toBe(2);
    expect(countDramaDialogue(shots, true)).toBe(1);
    expect(countDramaDialogue([{ characterIds: ["lead"], dialogue: [] }], true)).toBe(0);
  });

  it("measures unspaced Thai dialogue against the time available for speech", () => {
    expect(dramaSpeechSeconds([{ lineTh: "ไปก่อน" }])).toBeLessThan(1.5);
    expect(dramaSpeechSeconds([{ lineTh: "ฉันคิดว่าคงต้องอธิบายให้คุณฟังตั้งแต่แรกว่าเมื่อวานเกิดอะไรขึ้นบ้าง" }])).toBeGreaterThan(4);
    expect(dramaSpeechSeconds([{ lineTh: "..." }])).toBe(0);
  });

  it("resolves a scripted phone voice to its approved character and counts it without an on-camera appearance", () => {
    expect(resolveScriptedSpeaker("ลูกน้อง (ในสาย)", ["นนท์", "ลูกน้องของนนท์"]))
      .toEqual({ speaker: "ลูกน้องของนนท์", audioSource: "phone" });
    expect(resolveScriptedSpeaker("ลูกน้อง (ในสาย)", ["ลูกน้องของนนท์", "ลูกน้องของพ่อ"]))
      .toEqual({ speaker: "ลูกน้อง", audioSource: "phone" });
    const dialogue = [
      { speakerId: "caller", lineTh: "เจอแล้วครับ", audioSource: "phone", reviewed: true },
      { speakerId: "unmarked", lineTh: "เดี๋ยวไป", reviewed: true },
    ];
    expect(countDramaDialogue([{ characterIds: ["listener"], dialogue }], true)).toBe(1);
  });

  it("requires the complete accusation after the father's question", () => {
    const source = scriptedDramaDialogue([
      { idx: 12, text: "ประตูร้านเปิดแรง" },
      { idx: 13, text: "**พ่อ:** นี่มันเรื่องอะไรกัน! แขกรอกันหมดแล้ว เฟิร์นอยู่ไหน!" },
      { idx: 14, text: "**นนท์:** คุณอาถามคนนี้เลยครับ มันเป็นคนพาเจ้าสาวของผมหนี" },
    ]);
    expect(source.map(turn => turn.idx)).toEqual([13, 14]);
    expect(dramaSpeechSeconds(source)).toBeGreaterThan(8);
    expect(dramaSpeechSeconds(source)).toBeLessThan(10);
    expect(matchScriptedDramaDialogue(source, source.slice(0, 1))).toBeUndefined();
    expect(matchScriptedDramaDialogue(source, [source[0], { speaker: "นนท์", lineTh: "มันเป็นคนพาเจ้าสาวของผมหนี" }])).toBeUndefined();
    expect(matchScriptedDramaDialogue(source, [
      source[0], { speaker: "นนท์", lineTh: "คุณอาถามคนนี้เลยครับ" }, { speaker: "นนท์", lineTh: "มันเป็นคนพาเจ้าสาวของผมหนี" },
    ])).toEqual([{ start: 0, end: 0 }, { start: 1, end: 2 }]);
  });

  it("keeps scene notes and episode endings out of the spoken transcript", () => {
    expect(scriptedDramaDialogue([
      { idx: 10, text: "**สถานที่:** ร้านดอกไม้ / บ้านเพื่อนเฟิร์น • กลางวัน  \n**อารมณ์:** ปะทะ กดดัน" },
      { idx: 13, text: "**พ่อ:** เฟิร์นอยู่ไหน!" },
      { idx: 39, text: "**จบตอน:** ค้างใบหน้าพ่อที่เริ่มสั่นไหว ตัดดำ" },
      { idx: 40, text: "**Time of day:** Afternoon\n**Mood:** Tense" },
    ])).toEqual([{ idx: 13, speaker: "พ่อ", lineTh: "เฟิร์นอยู่ไหน!" }]);
  });

  it("reads plain speaker labels from an imported script and ignores prose and scene notes", () => {
    expect(scriptedDramaDialogue([
      { idx: 0, text: "ฉากที่ 1 — ห้องน้ำ / เช้า" },
      { idx: 3, text: "บอล: “หนึ่ง... สอง... สาม... ตรงหมดเลยเหรอวะ!”" },
      { idx: 4, text: "ภาพเชื่อมสั้น ๆ: บอลมองกระดาษ\nสถานที่: ห้องน้ำ\n**ฝน**: ไปทำงานไหมเนี่ย" },
      { idx: 5, text: "ฝน (นอกเฟรม)：สายแล้วนะ!" },
    ], ["บอล", "ฝน"])).toEqual([
      { idx: 3, speaker: "บอล", lineTh: "หนึ่ง... สอง... สาม... ตรงหมดเลยเหรอวะ!" },
      { idx: 4, speaker: "ฝน", lineTh: "ไปทำงานไหมเนี่ย" },
      { idx: 5, speaker: "ฝน (นอกเฟรม)", lineTh: "สายแล้วนะ!" },
    ]);
  });

  it("extracts quoted dialogue with an attributable speaker across mixed formats without losing accompanying action", () => {
    const result = readScriptDialogue([
      { idx: 1, text: 'บอล: "ครบแล้ว!" เขากำลอตเตอรี่แน่น' },
      { idx: 2, text: 'ฝนพูดว่า: "สายแล้วนะ"' },
      { idx: 3, text: '"กำลังไป" บอลตอบ' },
      { idx: 4, text: 'ฝน (ทางโทรศัพท์)' },
      { idx: 5, text: '"ได้ยินไหม?"' },
      { idx: 6, text: 'หัวข้อ: "รางวัลที่หนึ่ง"\nบอลเห็นคำว่า "ถูกรางวัล" บนจอ' },
      { idx: 7, text: '"ไม่มีชื่อผู้พูด"' },
      { idx: 8, text: 'บอล (กระซิบ) — "อย่าบอกใคร"' },
    ], ["บอล", "ฝน"]);
    expect(result.turns.map(({ idx, speaker, lineTh }) => [idx, resolveScriptedSpeaker(speaker, ["บอล", "ฝน"]), lineTh])).toEqual([
      [1, { speaker: "บอล" }, "ครบแล้ว!"],
      [2, { speaker: "ฝน" }, "สายแล้วนะ"],
      [3, { speaker: "บอล" }, "กำลังไป"],
      [5, { speaker: "ฝน", audioSource: "phone" }, "ได้ยินไหม?"],
      [8, { speaker: "บอล" }, "อย่าบอกใคร"],
    ]);
    expect(result.narrativeByParagraph.get(1)).toEqual(["เขากำลอตเตอรี่แน่น"]);
    expect(result.narrativeByParagraph.get(6)).toEqual(['หัวข้อ: "รางวัลที่หนึ่ง"', 'บอลเห็นคำว่า "ถูกรางวัล" บนจอ']);
    expect(result.narrativeByParagraph.get(7)).toEqual(['"ไม่มีชื่อผู้พูด"']);
  });

  it("recognizes the filmed action in an episode ending and ignores editorial markers", () => {
    expect(hasScriptStoryContent("**จบตอน:** พ่อหายใจติดขัด มือจับขอบเคาน์เตอร์")).toBe(true);
    expect(hasScriptStoryContent("**End of episode:** Fade to black.")).toBe(false);
    expect(hasScriptStoryContent("**จบตอน:** ตัดดำ")).toBe(false);
    expect(hasScriptStoryContent("---")).toBe(false);
  });
});
