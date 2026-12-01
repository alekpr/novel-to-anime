import type { Types } from "mongoose";
import { z } from "zod";
import { callStructured } from "../llm/client.js";
import { checkAiCancellation } from "../llm/aiWork.js";
import { loadPrompt } from "../llm/prompts.js";
import { LLMScene } from "../schemas/llm.js";
import { Character } from "../models/Character.js";
import { Location } from "../models/Location.js";
import { Episode } from "../models/Episode.js";
import { Scene } from "../models/Scene.js";
import { Shot } from "../models/Shot.js";
import { Job } from "../models/Job.js";
import { Project } from "../models/Project.js";
import { DRAMA_EP_SECONDS, DRAMA_MIN_CLIP_SECONDS, DRAMA_MAX_CLIP_SECONDS } from "../utils/shortDrama.js";
import { config } from "../config/index.js";
import { dramaSpeechSeconds, hasScriptStoryContent, resolveScriptedSpeaker, scriptedDramaDialogue } from "../utils/dramaDialogue.js";
import { allocateDramaSceneTime, dramaSceneTiming } from "../utils/dramaSceneTiming.js";
import { hasExplicitTimeJump } from "./sceneCameraHandoff.js";

const ClipTimingResult = z.object({
  scenes: z.array(LLMScene.pick({
    order: true, title: true, summary: true, locationName: true, locationId: true, timeOfDay: true,
    characterNames: true, characterIds: true, fromParagraph: true, toParagraph: true,
    estDurationSec: true, actionOnlyBeats: true,
  })).min(1),
});
type ClipTiming = z.infer<typeof ClipTimingResult>["scenes"][number];

function replaceIndexes(text: string, charMap: Map<string, string>, locMap: Map<string, string>): string {
  return text.replace(/(?:CHAR|LOC)_\d+/g, token => charMap.get(token) ?? locMap.get(token) ?? token);
}

export async function planSceneBreakdown(
  projectId: string,
  episodeId: string,
  jobId?: string,
) {
  const episode = await Episode.findById(episodeId).lean();
  if (!episode) throw new Error(`Episode ${episodeId} not found`);

  if (jobId) await Job.findByIdAndUpdate(jobId, { status: "running", progress: 0.1, statusMessage: "โหลดข้อมูล Bible…" });

  const characters = await Character.find({ projectId, status: "approved" })
    .select("name aliases role")
    .lean<Array<{ _id: Types.ObjectId; name: string; aliases?: string[]; role: string }>>();
  const locations = await Location.find({ projectId, status: "approved" }).lean();
  const project = await Project.findById(projectId).lean();
  const configuredDuration = episode.targetDurationSec ?? project?.targetEpDurationSec ?? DRAMA_EP_SECONDS;
  const shortDrama = (project?.videoModel?.name ?? project?.styleGuide?.targetVideoModel ?? "minimax-h3") === "minimax-h3";
  const targetEpDurationSec = shortDrama ? Math.round(configuredDuration) : configuredDuration;
  if (shortDrama && targetEpDurationSec < DRAMA_MIN_CLIP_SECONDS) {
    throw new Error(`เวลารวมของตอนต้องอย่างน้อย ${DRAMA_MIN_CLIP_SECONDS} วินาทีสำหรับ MiniMax H3`);
  }

  const useGemini = config.llm.provider === "gemini";

  // Gemini: ใช้ CHAR_N/LOC_N แทนชื่อภาษาไทย | DeepSeek: ใช้ชื่อจริงตรงๆ
  const charIndexMap = new Map(characters.map((c, i) => [c.name as string, `CHAR_${i + 1}`]));
  const locIndexMap = new Map(locations.map((l, i) => [l.name as string, `LOC_${i + 1}`]));
  const charReverseMap = new Map(characters.map((c, i) => [`CHAR_${i + 1}`, c.name as string]));
  const locReverseMap = new Map(locations.map((l, i) => [`LOC_${i + 1}`, l.name as string]));

  const charList = characters.map((c, i) => {
    const label = useGemini ? `CHAR_${i + 1}` : c.name;
    return `- ${label} (${c.role})`;
  }).join("\n");

  const locList = useGemini
    ? locations.map((l, i) => `- LOC_${i + 1}`).join("\n")
    : locations.map((l) => `- ${l.name}`).join("\n");

  let novelText = episode.paragraphs.map((p) => `[${p.idx}] ${p.text}`).join("\n\n");
  if (useGemini) {
    for (const [name, idx] of charIndexMap) novelText = novelText.split(name).join(idx);
    for (const [name, idx] of locIndexMap) novelText = novelText.split(name).join(idx);
  }

  const locationField = useGemini ? `"locationId": "LOC_1"` : `"locationName": "ชื่อสถานที่จาก Bible"`;
  const charField = useGemini ? `"characterIds": ["CHAR_1", "CHAR_2"]` : `"characterNames": ["ชื่อตัวละคร"]`;
  const charNote = useGemini ? "use CHAR_N/LOC_N IDs only" : "ใช้ชื่อจริงจาก Bible";
  const allowedOverageSec = Math.min(3, Math.floor(targetEpDurationSec * 0.03));
  const scriptedDialogue = shortDrama ? scriptedDramaDialogue(Array.from(episode.paragraphs), characters).map(line => ({
    ...line, ...resolveScriptedSpeaker(line.speaker, characters),
  })) : [];
  const dialogueInRange = (from: number, to: number) => scriptedDialogue.filter(line => line.idx >= from && line.idx <= to);
  const storyParagraphs = episode.paragraphs.flatMap(({ idx, text }) =>
    typeof idx === "number" && hasScriptStoryContent(text) ? [idx] : [],
  ).sort((a, b) => a - b);
  const storyParagraphIds = new Set(storyParagraphs);
  const userPrompt = `
## Target EP duration
${shortDrama
  ? `จัดเวลาให้ใกล้ ${targetEpDurationSec} วินาทีตามเนื้อหาที่มี คลิปละ ${DRAMA_MIN_CLIP_SECONDS}–${DRAMA_MAX_CLIP_SECONDS} วินาที ระบบคำนวณเวลาพูดจากบทต้นฉบับ ให้ประเมินเฉพาะเวลาการกระทำเดิมที่จำเป็นต้องเกิดนอกช่วงพูด`
  : `เวลาเป้าหมาย ${targetEpDurationSec} วินาที ประเมินเวลาตามเนื้อหาที่มี`}

## Characters in Bible (${charNote})
${charList || "(none)"}

## Locations in Bible (${charNote})
${locList || "(none)"}

## Novel text EP ${episode.number}
${novelText}

Use timeOfDay only if the script states or clearly establishes it. Return an empty string when the time of day is unspecified.

${scriptedDialogue.length ? `## Estimated speaking time for labelled dialogue
${scriptedDialogue.map(({ idx, speaker, audioSource, lineTh }) =>
    `[${idx}] ${useGemini ? charIndexMap.get(speaker) ?? speaker : speaker}${audioSource ? ` (${audioSource})` : ""} ~${dramaSpeechSeconds([{ lineTh }]).toFixed(1)}s`).join("\n")}
Assign every labelled dialogue paragraph once, in source order, with its complete words. Keep immediate replies together when they fit. A phone or offscreen speaker still needs time to speak and belongs in the scene cast as a voice.` : ""}

## Return JSON (ตัวอย่างโครงสร้างของหนึ่งรายการ):
\`\`\`json
{
  "scenes": [
    {
      "order": 1,
      "title": "ชื่อฉากภาษาไทย",
      "summary": "สรุปสั้นๆ ภาษาไทย",
      ${locationField},
      "timeOfDay": "",
      ${charField},
      "fromParagraph": 0,
      "toParagraph": 5,
      ${shortDrama ? '"actionOnlyBeats": [{ "paragraph": 2, "action": "โทรศัพท์สั่นก่อนยกขึ้นรับ", "seconds": 1.2 }]' : '"estDurationSec": 45'}
    }
  ]
}
\`\`\`
`.trim();

  if (jobId) await Job.findByIdAndUpdate(jobId, { progress: 0.3, statusMessage: "AI กำลังวิเคราะห์และแบ่งฉาก…" });

  const locMap = new Map(locations.map((l) => [l.name, l._id]));
  const charMap = new Map(characters.map((c) => [c.name, c._id]));
  const paragraphIds = new Set(episode.paragraphs.map(p => p.idx));
  const actionSeconds = (clip: ClipTiming) => clip.actionOnlyBeats?.reduce((sum, beat) => sum + beat.seconds, 0) ?? 0;
  const timeClip = (clip: ClipTiming) => dramaSceneTiming(
    dramaSpeechSeconds(dialogueInRange(clip.fromParagraph, clip.toParagraph)), actionSeconds(clip),
  );
  const schema = shortDrama ? ClipTimingResult.superRefine(({ scenes }, ctx) => {
    const timings = scenes.map(timeClip);
    const allocation = allocateDramaSceneTime(timings, targetEpDurationSec, allowedOverageSec);
    const covered = new Set<number>();
    scenes.forEach((clip, index) => {
      const previous = scenes[index - 1];
      const locRef = clip.locationId || clip.locationName;
      const location = locReverseMap.get(locRef) ?? locRef;
      const cast = (clip.characterIds.length ? clip.characterIds : clip.characterNames).map(ref => charReverseMap.get(ref) ?? ref);
      const sourceDialogue = dialogueInRange(clip.fromParagraph, clip.toParagraph);
      const indexes = storyParagraphs.filter(idx => idx >= clip.fromParagraph && idx <= clip.toParagraph);
      if (clip.order !== index + 1 || !paragraphIds.has(clip.fromParagraph) || !paragraphIds.has(clip.toParagraph) ||
          !indexes.length || indexes.some(idx => covered.has(idx)) || (previous && clip.fromParagraph < previous.fromParagraph)) {
        ctx.addIssue({ code: "custom", path: ["scenes", index, "fromParagraph"], message:
          "Assign each story paragraph once, in chronological order, using real paragraph indexes." });
      }
      indexes.forEach(idx => covered.add(idx));
      if ((location && !locMap.has(location)) || cast.some(name => !charMap.has(name)) ||
          sourceDialogue.some(line => charMap.has(line.speaker) && !cast.includes(line.speaker))) {
        ctx.addIssue({ code: "custom", path: ["scenes", index], message:
          "Use the location and characters named in the source and approved in the Bible. Include all scripted speakers." });
      }
      if (clip.actionOnlyBeats?.some(beat => beat.paragraph < clip.fromParagraph || beat.paragraph > clip.toParagraph ||
          !storyParagraphIds.has(beat.paragraph)) || timings[index].occupiedSec === 0) {
        ctx.addIssue({ code: "custom", path: ["scenes", index, "actionOnlyBeats"], message:
          "Estimate the necessary standalone action from the assigned source paragraphs. Each clip needs original speech or action." });
      }
      if (timings[index].minimumSec > DRAMA_MAX_CLIP_SECONDS) {
        ctx.addIssue({ code: "custom", path: ["scenes", index, "toParagraph"], message:
          `These source paragraphs need ${timings[index].occupiedSec}s. Split at a complete line or action to fit ${DRAMA_MAX_CLIP_SECONDS}s.` });
      }
      const reply = sourceDialogue[0];
      const priorLine = previous && dialogueInRange(previous.fromParagraph, previous.toParagraph).at(-1);
      const priorLocation = previous && (previous.locationId || previous.locationName);
      if (reply && priorLine && location === (locReverseMap.get(priorLocation ?? "") ?? priorLocation) &&
          clip.timeOfDay.trim().toLowerCase() === previous.timeOfDay.trim().toLowerCase() &&
          reply.idx === indexes[0] && !storyParagraphs.some(idx => idx > priorLine.idx && idx < reply.idx)) {
        const replyActionSec = clip.actionOnlyBeats?.filter(beat => beat.paragraph === reply.idx)
          .reduce((sum, beat) => sum + beat.seconds, 0) ?? 0;
        const together = dramaSceneTiming(dramaSpeechSeconds([...dialogueInRange(previous.fromParagraph, previous.toParagraph),
          ...sourceDialogue.filter(line => line.idx === reply.idx)]), actionSeconds(previous) + replyActionSec);
        const rest = dramaSceneTiming(dramaSpeechSeconds(sourceDialogue.filter(line => line.idx > reply.idx)), actionSeconds(clip) - replyActionSec);
        const rebalanced = [...timings];
        rebalanced.splice(index - 1, 2, together, ...(rest.occupiedSec > 0 ? [rest] : []));
        const total = allocation.durationSec ?? targetEpDurationSec;
        if (allocateDramaSceneTime(rebalanced, total).durationSec === total) {
          ctx.addIssue({ code: "custom", path: ["scenes", index, "fromParagraph"], message:
            `The immediate continuation in paragraph ${reply.idx} fits the preceding clip. Keep that exchange together.` });
        }
      }
    });
    const omittedDialogue = [...new Set(scriptedDialogue.map(line => line.idx))].filter(idx => !covered.has(idx));
    const omittedAction = storyParagraphs.filter(idx => !covered.has(idx) && !omittedDialogue.includes(idx));
    if (omittedDialogue.length) ctx.addIssue({ code: "custom", path: ["scenes"], message:
      `Include the scripted dialogue in paragraphs ${omittedDialogue.join(", ")}.` });
    if (omittedAction.length) ctx.addIssue({ code: "custom", path: ["scenes"], message:
      `Include the source action in paragraphs ${omittedAction.join(", ")}.` });
    if (!allocation.durations && timings.every(timing => timing.minimumSec <= timing.maximumSec)) {
      ctx.addIssue({ code: "custom", path: ["scenes"], message:
        `The target is ${targetEpDurationSec}s and these beats need at least ${allocation.minimumSec}s. Try grouping consecutive source beats where they fit.` });
    }
  }).transform(({ scenes }) => {
    const { durations } = allocateDramaSceneTime(scenes.map(timeClip), targetEpDurationSec, allowedOverageSec);
    return { scenes: scenes.map((clip, index) => ({ ...clip, estDurationSec: durations![index] })) };
  }) : ClipTimingResult;

  const { data, tokens } = await callStructured({
    system: loadPrompt(shortDrama ? "s2-short-drama.txt" : "s2-scenes.txt"),
    user: userPrompt,
    schema,
    temperature: 0.1,
  });
  return { data, tokens, episode, shortDrama, targetEpDurationSec, useGemini, charReverseMap, locReverseMap, locMap, charMap, scriptedDialogue };
}

export async function runSceneBreakdown(projectId: string, episodeId: string, jobId: string): Promise<void> {
  const { data, tokens, episode, shortDrama, targetEpDurationSec, useGemini, charReverseMap, locReverseMap,
    locMap, charMap, scriptedDialogue } = await planSceneBreakdown(projectId, episodeId, jobId);
  const dialogueInRange = (from: number, to: number) => scriptedDialogue.filter(line => line.idx >= from && line.idx <= to);

  await Job.findByIdAndUpdate(jobId, { progress: 0.6, statusMessage: `บันทึก ${data.scenes.length} ฉากลงฐานข้อมูล…`, "tokens.in": tokens.in, "tokens.out": tokens.out });

  const totalEst = data.scenes.reduce((seconds, clip) => seconds + clip.estDurationSec, 0);

  // reset S2/S3/S4 ของ EP นี้ก่อนสร้างใหม่
  const oldScenes = await Scene.find({ episodeId }).select("_id").lean();
  checkAiCancellation();
  const oldSceneIds = oldScenes.map(s => s._id);
  if (oldSceneIds.length > 0) {
    await Shot.deleteMany({ sceneId: { $in: oldSceneIds } });
  }
  await Scene.deleteMany({ episodeId });

  for (const s of data.scenes) {
    const sceneCode = `EP${String(episode.number).padStart(2, "0")}-S${String(s.order).padStart(2, "0")}`;

    // map LOC_N หรือชื่อจริง → ObjectId
    const locRef = s.locationId || s.locationName;
    const locName = locReverseMap.get(locRef) ?? locRef;
    const locationId = locMap.get(locName);

    // map CHAR_N หรือชื่อจริง → ObjectId
    const rawCharRefs = s.characterIds.length > 0 ? s.characterIds : s.characterNames;
    const characterIds = rawCharRefs
      .map(ref => charMap.get(charReverseMap.get(ref) ?? ref))
      .filter(Boolean);
    const openingParagraphs = episode.paragraphs.filter(p => typeof p.idx === "number" && p.idx >= s.fromParagraph && p.idx <= s.toParagraph);
    const firstStory = openingParagraphs.find(p => hasScriptStoryContent(p.text));
    const openingText = [openingParagraphs[0], firstStory].flatMap(p => {
      const line = p?.text?.trim().split(/\r?\n/u, 1)[0];
      return line && !scriptedDramaDialogue([{ idx: p?.idx, text: line }], [...charMap.keys()]).length ? [line] : [];
    }).join("\n");

    await Scene.create({
      projectId,
      episodeId,
      order: s.order,
      sceneCode,
      title: useGemini ? replaceIndexes(s.title, charReverseMap, locReverseMap) : s.title,
      summary: useGemini ? replaceIndexes(s.summary, charReverseMap, locReverseMap) : s.summary,
      locationId,
      timeOfDay: s.timeOfDay,
      characterIds: [...new Set(characterIds)],
      sourceRange: { fromParagraph: s.fromParagraph, toParagraph: s.toParagraph },
      estDurationSec: s.estDurationSec,
      dramaBeat: shortDrama ? {
        timingOnly: true,
        ...(hasExplicitTimeJump(openingText) && { sourceTimeJump: true }),
        dialogueBudgetSec: Math.ceil(dramaSpeechSeconds(dialogueInRange(s.fromParagraph, s.toParagraph)) * 10 - 1e-8) / 10 || 0,
        clipDurationsSec: [s.estDurationSec],
      } : undefined,
      status: "draft",
      clips: [],
      videoPromptDraft: null,
    });
  }

  await Episode.findByIdAndUpdate(episodeId, { status: "scenes_review" });
  await Job.findByIdAndUpdate(jobId, {
    status: "succeeded",
    progress: 1,
    statusMessage: shortDrama && totalEst !== targetEpDurationSec
      ? `แบ่งได้ ${totalEst} วินาทีตามบท จากเป้าหมาย ${targetEpDurationSec} วินาที`
      : null,
    "tokens.in": tokens.in,
    "tokens.out": tokens.out,
    finishedAt: new Date(),
  });
}
