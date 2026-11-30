import { describe, expect, it } from "vitest";
import { assembleShortDramaH3 } from "../src/templates/shortDramaH3.js";
import { characterReferenceSheet, locationReferenceSheet } from "../src/templates/referenceSheet.js";
import { DRAMA_EP_SECONDS, alignDramaShotTiming, fitsDramaScene, hasInvalidDramaScenes, minimumDramaSceneCount } from "../src/utils/shortDrama.js";
import { usesLatinVideoPrompt, videoShotCameraDetails } from "../src/utils/videoPromptLanguage.js";
import { cameraAngleFromDirection, distinctDramaAngles, fitPortraitFocus } from "../src/utils/dramaCamera.js";
import { allocateDramaSceneTime, dramaSceneTiming } from "../src/utils/dramaSceneTiming.js";

describe("Thai short drama", () => {
  it("renders saved subject-relative camera height and Dutch tilt with the shot lens and direction", () => {
    const { prompt } = assembleShortDramaH3({
      overview: "A tense reveal.", references: [], blocking: "", soundAndEditing: "",
      shots: [
        { durationSec: 5, cameraAngle: "rear",
          cameraSetup: { focalLengthMm: 35, framing: "medium shot", height: "eye-level", tilt: "dutch" },
          direction: "Follow the driver through the door.", dialogue: [] },
        { durationSec: 4, cameraAngle: "high-angle",
          cameraSetup: { focalLengthMm: 24, framing: "wide shot", height: "ground-up" },
          direction: "Reveal the building.", dialogue: [] },
      ],
    });
    expect(prompt).toContain("35 mm medium shot, rear angle");
    expect(prompt).toContain("Camera height: Set the camera at the subject's eye level.");
    expect(prompt).toContain("Horizon: Roll the camera so the horizon is visibly tilted.");
    expect(prompt).toContain("Camera height: Place the camera near ground level and aim steeply upward.");
    expect(prompt).not.toContain("high-angle angle");
  });

  it("carries a selected camera move into Stage 6 without adding a preset to custom directions", () => {
    const { prompt } = assembleShortDramaH3({
      overview: "An arrival.", references: [], blocking: "", soundAndEditing: "",
      shots: [
        { durationSec: 4, cameraMovementType: "tracking", direction: "Follow the actor through the gate.", dialogue: [] },
        { durationSec: 4, cameraMovementType: "custom", direction: "Hold at the doorway.", dialogue: [] },
      ],
    });
    expect(prompt).toContain("Camera movement: Move with the subject at a matching pace.");
    expect(prompt.match(/Camera movement:/g)).toHaveLength(1);
    expect(prompt).toContain("Hold at the doorway.");
  });

  it("allows a small explicit timing tolerance without letting any clip exceed 15 seconds", () => {
    const timings = [dramaSceneTiming(13.4, 0.6), dramaSceneTiming(13.9, 0.9)];
    expect(allocateDramaSceneTime(timings, 28)).toMatchObject({ minimumSec: 29 });
    expect(allocateDramaSceneTime(timings, 28, 1)).toMatchObject({ durationSec: 29, durations: [14, 15] });
    expect(allocateDramaSceneTime([dramaSceneTiming(15, 1)], 15, 2).durations).toBeUndefined();
  });
  it("keeps the one-minute default and rejects invalid shot timing", () => {
    const durations = [0.6, 2.3, 5.4, 2.8, 2.9, 1];
    const shots = durations.map((durationSec, index) => ({
      order: index + 1, durationSec, dialogue: index === 2 ? ["บทพูด"] : [],
    }));
    expect(DRAMA_EP_SECONDS).toBe(60);
    expect(fitsDramaScene(shots, 15)).toBe(true);
    expect(fitsDramaScene(shots.map(shot => ({ ...shot, dialogue: [] })), 15)).toBe(true);
    expect(fitsDramaScene(shots.slice(0, -1), 15)).toBe(false);
    expect(fitsDramaScene([{ ...shots[0], durationSec: 0.65 }, ...shots.slice(1)], 15)).toBe(false);
  });

  it("calculates the minimum scene count from the full episode duration", () => {
    expect(minimumDramaSceneCount(60)).toBe(4);
    expect(minimumDramaSceneCount(120)).toBe(8);
    expect(minimumDramaSceneCount(121)).toBe(9);
  });

  it("repairs small time differences on silent shots and preserves spoken duration", () => {
    const shots = [
      { order: 1, durationSec: 3.8, dialogue: [] },
      { order: 2, durationSec: 5, dialogue: ["บทพูด"] },
      { order: 3, durationSec: 3, dialogue: [] },
    ];
    expect(alignDramaShotTiming(shots, 12).map(shot => shot.durationSec)).toEqual([4, 5, 3]);
    expect(alignDramaShotTiming(shots, 11).map(shot => shot.durationSec)).toEqual([3.3, 5, 2.7]);
    expect(fitsDramaScene(alignDramaShotTiming(shots, 15), 15)).toBe(true);
    expect(shots[0].durationSec).toBe(3.8);
  });

  it("extends a short dialogue shot when a small adjustment to a silent shot makes room", () => {
    const shots = [
      { order: 1, durationSec: 4, dialogue: [{ lineTh: Array(14).fill("go").join(" ") }] },
      { order: 2, durationSec: 3.9, dialogue: [] },
    ];

    const adjusted = alignDramaShotTiming(shots, 8);
    expect(adjusted.map(shot => shot.durationSec)).toEqual([4.3, 3.7]);
    expect(fitsDramaScene(adjusted, 8)).toBe(true);
    expect(shots.map(shot => shot.durationSec)).toEqual([4, 3.9]);
  });

  it("redistributes spare time between spoken shots without cutting below their speech estimates", () => {
    const turns = [
      ["แก...อย่าทำอะไรลูกฉัน"],
      ["คุณลุงครับ! ได้ยินผมไหมครับ!", "ฟ้าครับ ช่วยดูคุณลุงที"],
      ["พ่อ! พ่อคะ!", "พ่อคะ จับมือหนูไว้นะคะ"],
      ["คุณลุงครับ ผมอยู่นี่นะครับ"],
    ];
    const shots = [3.1, 4.4, 4, 3.5].map((durationSec, i) => ({ order: i + 1, durationSec, dialogue: turns[i] }));
    const adjusted = alignDramaShotTiming(shots, 15);
    expect(adjusted.map(shot => shot.durationSec)).toEqual([3, 4.5, 4, 3.5]);
    expect(fitsDramaScene(adjusted, 15)).toBe(true);
    expect(shots.map(shot => shot.durationSec)).toEqual([3.1, 4.4, 4, 3.5]);
    expect(alignDramaShotTiming(shots, 12)).toBe(shots);
    const over = shots.map(shot => ({ ...shot, durationSec: shot.durationSec + 0.5 }));
    expect(fitsDramaScene(alignDramaShotTiming(over, 15), 15)).toBe(true);
  });

  it("allows a continuous shot for the father's question and Non's full accusation", () => {
    const dialogue = [
      { lineTh: "นี่มันเรื่องอะไรกัน! แขกรอกันหมดแล้ว เฟิร์นอยู่ไหน!" },
      { lineTh: "คุณอาถามคนนี้เลยครับ มันเป็นคนพาเจ้าสาวของผมหนี" },
    ];
    const shots = [{ order: 1, durationSec: 10, dialogue }];
    expect(fitsDramaScene(shots, 10)).toBe(true);
    expect(alignDramaShotTiming(shots, 10)).toEqual(shots);
    const { prompt } = assembleShortDramaH3({
      overview: "The father enters and Non answers immediately.",
      references: [
        { name: "พ่อ", role: "character", description: "An older man in a suit" },
        { name: "นนท์", role: "character", description: "A younger man in a groom's suit" },
      ],
      blocking: "Keep both men visible beside the doorway.",
      soundAndEditing: "The door opens under the first line.",
      shots: [{
        durationSec: 10,
        direction: "Hold the two-shot as the younger man answers.",
        dialogue: dialogue.map(({ lineTh }, i) => ({ subject: i + 1, text: lineTh, language: "Thai", delivery: "" })),
      }],
    });
    expect(Array.from(prompt.matchAll(/<d>\[Thai\] (.*?)<\/d>/g), match => match[1])).toEqual(dialogue.map(line => line.lineTh));
    expect(prompt).not.toContain("[Shot 2]");
  });

  it("rejects saved drama scenes over 15 seconds before shot or clip generation", () => {
    const shots = [4, 4, 4, 4].map((durationSec, index) => ({ order: index + 1, durationSec }));
    expect(fitsDramaScene(shots, 16)).toBe(false);
    expect(fitsDramaScene(shots.slice(0, 3), 12)).toBe(true);
    expect(fitsDramaScene([{ order: 1, durationSec: 3 }], 3)).toBe(false);
    expect(hasInvalidDramaScenes([28, 32, 32, 28].map(estDurationSec => ({ dramaBeat: {}, estDurationSec })))).toBe(true);
    expect(hasInvalidDramaScenes([{ dramaBeat: {}, estDurationSec: 15 }])).toBe(false);
    expect(hasInvalidDramaScenes([{ estDurationSec: 28 }])).toBe(false);
  });

  it("uses the actual per-clip duration and a local timeline in shorter prompts", () => {
    const { prompt } = assembleShortDramaH3({
      overview: "Continue her reaction.",
      blocking: "Stay on the same axis.",
      soundAndEditing: "Carry over room tone.",
      references: [],
      shots: [
        { durationSec: 2.4, cameraAngle: "frontal", direction: "CU.", dialogue: [] },
        { durationSec: 3.6, cameraAngle: "side-profile", direction: "Reverse.", dialogue: [] },
      ],
    });
    expect(prompt).toMatch(/^6 seconds, vertical/);
    expect(prompt).toContain("[Shot 2] At 00:02.400, cut to a side-profile angle.");
    expect(prompt).toContain("End at 00:06.000.");
  });

  it("requires a clearly changed viewpoint at the scene boundary", () => {
    expect(cameraAngleFromDirection("ภาพใกล้ มุมหน้าตรง 50 มม.")).toBe("frontal");
    expect(cameraAngleFromDirection("Wide from front, head-on")).toBe("frontal");
    expect(distinctDramaAngles("frontal", "frontal")).toBe(false);
    expect(distinctDramaAngles("frontal", "three-quarter")).toBe(false);
    expect(distinctDramaAngles("overhead", "high-angle")).toBe(false);
    expect(distinctDramaAngles("frontal", "side-profile")).toBe(true);
    expect(distinctDramaAngles("side-profile", "low-angle")).toBe(true);
  });

  it("keeps the active speaker foremost while other visible people can support the portrait framing", () => {
    const framing = { layout: "depth-two-shot", placement: "Father is held while Fah and Win kneel beside him.",
      focusCharacterNames: ["พ่อ", "พี่อ้อย", "ฟ้า", "วิน"] } as const;
    const visible = ["พ่อ", "ฟ้า", "วิน"];
    const input = { ...framing, focusCharacterNames: [...framing.focusCharacterNames] };
    expect(fitPortraitFocus(input, visible, ["วิน", "ฟ้า"])).toEqual({ ...input, focusCharacterNames: ["วิน", "ฟ้า"] });
    expect(fitPortraitFocus({ ...input, layout: "single" }, visible, ["วิน"]).focusCharacterNames).toEqual(["วิน"]);
    expect(fitPortraitFocus(input, visible, []).focusCharacterNames).toEqual(["พ่อ", "ฟ้า"]);
  });

  it("keeps each line in its spoken language and binds speakers independently of picture order", () => {
    const { prompt, references } = assembleShortDramaH3({
      overview: "Start on her reaction.",
      blocking: "Win stays screen left.",
      soundAndEditing: "Distant traffic and natural room tone.",
      references: [
        { name: "วิน", role: "character", description: "Win in blue plaid" },
        { name: "ฟ้า", role: "character", characterName: "Fah", description: "A young woman with dark brown hair in a low bun. She wears an ivory satin bridal gown with floral straps, embroidery and a long train, plus a floral veil and pearl accessories." },
        { name: "รถตู้", role: "location", description: "Parked van" },
      ],
      shots: [
        { durationSec: 0.6, direction: "CU of lace.", dialogue: [] },
        { durationSec: 4.4, direction: "Cut to Fah.", sound: "<Subject 1> gives a brief grunt as he heaves the bag up, beneath Fah's line.",
          dialogue: [{ subject: 2, text: "ออกเลยค่ะ", language: "Thai", delivery: "in a low, steady voice" }] },
        { durationSec: 6, direction: "Reverse to Win.", dialogue: [{ subject: 1, text: "Where are we going?", language: "English", delivery: "" }] },
        { durationSec: 4, direction: "Cut to Fah.", dialogue: [{ subject: 2, text: "すぐわかるよ。", language: "Japanese", delivery: "in a firm voice" }] },
      ],
    });
    expect(references.map(ref => [ref.index, ref.name])).toEqual([[1, "วิน"], [2, "ฟ้า"], [3, "รถตู้"]]);
    expect(prompt).toContain("<Subject 2>: <Picture 2>[Fah, a young woman with dark brown hair in a low bun. She wears an ivory satin bridal gown with floral straps, embroidery and a long train, plus a floral veil and pearl accessories.]");
    expect(prompt).toContain("S1 is Fah, <Subject 2>.");
    expect(prompt).toContain("<Subject 2> (S1): <d>[Thai] ออกเลยค่ะ</d>\nVocal direction: in a low, steady voice.");
    expect(prompt).not.toContain("Finish before");
    expect(prompt).toContain("<Subject 1> (S2): <d>[English] Where are we going?</d>");
    expect(prompt).toContain("<Subject 2> (S1): <d>[Japanese] すぐわかるよ。</d>");
    expect(prompt).toContain("Only the tagged dialogue is spoken.");
    expect(prompt).toContain("Allow cued nonverbal sounds from the specified character.");
    expect(prompt).toContain("Sound: <Subject 1> gives a brief grunt as he heaves the bag up, beneath Fah's line.");
    expect(prompt.match(/<d>/g)).toHaveLength(3);
    expect(prompt).toContain("FIXED BLOCKING AND SPEAKER LOCK");
    expect(usesLatinVideoPrompt(prompt)).toBe(true);
    expect(prompt).toContain("[Shot 2] At 00:00.600,");
    expect(prompt).toContain("[Shot 4] At 00:11.000,");
    expect(prompt).toContain("End at 00:15.000.");
    expect(prompt).toContain("BACKGROUND ACTIVITY, SOUND AND EDITING");
  });

  it("reads camera details in the new shot headings and allows only exact spoken excerpts in vocal notes", () => {
    expect(videoShotCameraDetails("[Shot 1] 00:00.000–00:01.000. 35 mm medium-wide shot, frontal angle, 1.25 m from the subject."))
      .toEqual({ setup: "35 mm medium-wide shot", angle: "frontal", distance: "1.25" });
    expect(videoShotCameraDetails("[Shot 2] At 00:01.000, cut to a 65 mm close-up, rear angle."))
      .toMatchObject({ setup: "65 mm close-up", angle: "rear" });
    const prompt = '<Subject 2> (S1): <d>[Thai] คุณ ฉันขอไปด้วย.</d>\nVocal direction: Soften “คุณ” and stress “ขอไปด้วย”.';
    expect(usesLatinVideoPrompt(prompt)).toBe(true);
    expect(usesLatinVideoPrompt(prompt.replace("“คุณ”", "“คำใหม่”"))).toBe(false);
    expect(usesLatinVideoPrompt(prompt.replace("Vocal direction:", "Blocking:"))).toBe(false);
  });

  it("detects non-Latin text in references, directions and malformed dialogue tags", () => {
    expect(usesLatinVideoPrompt("<Subject 1>: <Picture 1>[วิน in blue plaid]")).toBe(false);
    expect(usesLatinVideoPrompt("[Shot 1] ショット。\n<d>[Thai] ไปกันเถอะ</d>")).toBe(false);
    expect(usesLatinVideoPrompt("Keep the eyeline.\n<d>[Thai] ไปกันเถอะ")).toBe(false);
    expect(usesLatinVideoPrompt("Keep the eyeline.\n<d><d>[Thai] ไปกันเถอะ</d></d>")).toBe(false);
  });

  it("builds shots of the same outfit and maps spatial continuity in 2×2 references", () => {
    const character = characterReferenceSheet("ฟ้า", "almond eyes", "ivory lace");
    expect(character).toContain("TOP RIGHT: true 90-degree right-facing profile");
    expect(character).toContain("Both start just below the chin and end at the floor");
    expect(locationReferenceSheet("รถตู้", "olive seatbacks")).toContain("BOTTOM RIGHT: high-angle spatial overview");
  });
});
