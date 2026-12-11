import { warn } from "node:console";
import type { Types } from "mongoose";
import { z } from "zod";
import { callStructured, LLMOutputValidationError, type StructuredRepair } from "../llm/client.js";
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
import { DRAMA_EP_SECONDS, DRAMA_MIN_CLIP_SECONDS, DRAMA_MAX_CLIP_SECONDS, DRAMA_EP_DURATION_TOLERANCE_SECONDS } from "../utils/shortDrama.js";
import { config } from "../config/index.js";
import { dramaSpeechSeconds, hasScriptStoryContent, isSpokenLine, resolveScriptedSpeaker, scriptedDramaDialogue } from "../utils/dramaDialogue.js";
import { allocateDramaSceneTime, dramaSceneTiming } from "../utils/dramaSceneTiming.js";
import { hasExplicitTimeJump } from "./sceneCameraHandoff.js";

const SourceClipTimingSchema = LLMScene.pick({
  order: true, title: true, summary: true, locationName: true, locationId: true, timeOfDay: true,
  characterNames: true, characterIds: true, fromParagraph: true, toParagraph: true,
  estDurationSec: true, actionOnlyBeats: true,
});
const AddedDialogueLineSchema = LLMScene.shape.addedDialogue.removeDefault().element;
const ClipTimingSchema = SourceClipTimingSchema.extend({
  addedDialogue: z.array(AddedDialogueLineSchema.extend({
    audioSource: z.preprocess(value => {
      if (value === null) return undefined;
      if (typeof value !== "string") return value;
      const label = value.trim().toLowerCase();
      if (["ในสาย", "เสียงในสาย", "ทางโทรศัพท์", "เสียงทางโทรศัพท์", "ผ่านโทรศัพท์"].includes(label)) return "phone";
      if (["นอกจอ", "เสียงนอกจอ", "นอกเฟรม", "เสียงนอกเฟรม"].includes(label)) return "offscreen";
      return label || undefined;
    }, AddedDialogueLineSchema.shape.audioSource),
  })).default([]),
  inserted: z.boolean().default(false),
  adaptationNote: z.string().trim().max(300).optional(),
});
const AdaptedClipTimingResult = z.object({
  scenes: z.array(ClipTimingSchema).min(1),
});
type ClipTiming = z.infer<typeof ClipTimingSchema>;
const SourceClipTimingResult = z.object({ scenes: z.array(SourceClipTimingSchema).min(1) })
  .transform(({ scenes }): { scenes: ClipTiming[] } => ({
    scenes: scenes.map(clip => ({ ...clip, inserted: false, addedDialogue: [] })),
  }));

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
  const previousEpisode = episode.number > 1 ? await Episode.findOne({ projectId, number: episode.number - 1 })
    .select("number title summary paragraphs").lean() : undefined;
  const previousScene = previousEpisode ? await Scene.findOne({ projectId, episodeId: previousEpisode._id })
    .sort({ order: -1 }).select("sceneCode summary locationId timeOfDay dramaBeat")
    .lean<{ summary?: string; locationId?: Types.ObjectId; timeOfDay?: string; dramaBeat?: { exit?: string } }>() : undefined;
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

  const locList = locations.map((l, i) => `- ${useGemini ? `LOC_${i + 1}` : l.name}: ${l.name}; ${l.description || l.locationBlock || ""}`).join("\n");

  let novelText = episode.paragraphs.map((p) => `[${p.idx}] ${p.text}`).join("\n\n");
  if (useGemini) {
    for (const [name, idx] of charIndexMap) novelText = novelText.split(name).join(idx);
    for (const [name, idx] of locIndexMap) novelText = novelText.split(name).join(idx);
  }

  const locationField = useGemini ? `"locationId": "LOC_1"` : `"locationName": "ชื่อสถานที่จาก Bible"`;
  const charField = useGemini ? `"characterIds": ["CHAR_1", "CHAR_2"]` : `"characterNames": ["ชื่อตัวละคร"]`;
  const charNote = useGemini ? "use CHAR_N/LOC_N IDs only" : "ใช้ชื่อจริงจาก Bible";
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

## Previous episode ending (continuity context, not part of this episode)
${previousEpisode ? JSON.stringify({ number: previousEpisode.number, title: previousEpisode.title, summary: previousEpisode.summary,
    ending: previousEpisode.paragraphs?.slice(-8).map(p => p.text).join("\n").slice(-7000),
    lastClip: previousScene && { summary: previousScene.summary, location: locations.find(l => String(l._id) === String(previousScene.locationId))?.name,
      timeOfDay: previousScene.timeOfDay, exit: previousScene.dramaBeat?.exit } }) : "(none)"}
Compare this ending with the current episode opening. If the script continues in the same physical location, select that existing Bible location, even across episodes. If the script indicates a change or is ambiguous, follow the script and do not invent continuity. This context is not source text to include in the current episode.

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
  const clipDialogue = (clip: ClipTiming) => clip.inserted ? [] : dialogueInRange(clip.fromParagraph, clip.toParagraph);
  const clipSpeech = (clip: ClipTiming) => dramaSpeechSeconds([
    ...clipDialogue(clip), ...clip.addedDialogue.map(line => ({ lineTh: replaceIndexes(line.lineTh, charReverseMap, locReverseMap) })),
  ]);
  const timeClip = (clip: ClipTiming) => dramaSceneTiming(clipSpeech(clip), actionSeconds(clip));
  const dialogueKey = (line: string) => line.normalize("NFC").replace(/[^\p{L}\p{M}\p{N}]/gu, "");
  const originalDialogue = new Set(scriptedDialogue.map(line => dialogueKey(line.lineTh)));
  const minimumTarget = Math.max(DRAMA_MIN_CLIP_SECONDS, targetEpDurationSec - DRAMA_EP_DURATION_TOLERANCE_SECONDS);
  const maximumTarget = targetEpDurationSec + DRAMA_EP_DURATION_TOLERANCE_SECONDS;
  const schemaFor = (baselineDuration?: number) => (
    baselineDuration === undefined ? SourceClipTimingResult : AdaptedClipTimingResult
  ).superRefine(({ scenes }, ctx) => {
    const timings = scenes.map(timeClip);
    const allocation = allocateDramaSceneTime(timings, targetEpDurationSec, DRAMA_EP_DURATION_TOLERANCE_SECONDS);
    const covered = new Set<number>();
    const supplementalDialogue = new Set<string>();
    let lastCovered: number | undefined;
    scenes.forEach((clip, index) => {
      const previous = scenes[index - 1];
      const locRef = clip.locationId || clip.locationName;
      const location = locReverseMap.get(locRef) ?? locRef;
      const cast = (clip.characterIds.length ? clip.characterIds : clip.characterNames).map(ref => charReverseMap.get(ref) ?? ref);
      const sourceDialogue = clipDialogue(clip);
      const indexes = clip.inserted ? [] : storyParagraphs.filter(idx => idx >= clip.fromParagraph && idx <= clip.toParagraph);
      const insertionAnchor = lastCovered ?? storyParagraphs[0];
      const validRange = clip.inserted
        ? clip.fromParagraph === insertionAnchor && clip.toParagraph === insertionAnchor && lastCovered !== storyParagraphs.at(-1)
        : indexes.length > 0 && (lastCovered === undefined || clip.fromParagraph > lastCovered) && !indexes.some(idx => covered.has(idx));
      if (clip.order !== index + 1 || !paragraphIds.has(clip.fromParagraph) || !paragraphIds.has(clip.toParagraph) || !validRange) {
        ctx.addIssue({ code: "custom", path: ["scenes", index, "fromParagraph"], message:
          "Assign every source paragraph once in chronological order. For an inserted clip use the preceding source beat's last story paragraph, or the first story paragraph if opening the episode, for both indexes. Keep the original ending." });
      }
      indexes.forEach(idx => covered.add(idx));
      lastCovered = indexes.at(-1) ?? lastCovered;
      if ((location && !locMap.has(location)) || cast.some(name => !charMap.has(name)) ||
          sourceDialogue.some(line => charMap.has(line.speaker) && !cast.includes(line.speaker))) {
        ctx.addIssue({ code: "custom", path: ["scenes", index], message:
          "Use the location and characters named in the source and approved in the Bible. Include all scripted speakers." });
      }
      if ((clip.inserted || clip.addedDialogue.length) && !clip.adaptationNote) {
        ctx.addIssue({ code: "custom", path: ["scenes", index, "adaptationNote"], message:
          "Explain what the new clip or dialogue changes in the story." });
      }
      clip.addedDialogue.forEach((line, lineIndex) => {
        const key = dialogueKey(replaceIndexes(line.lineTh, charReverseMap, locReverseMap));
        const speaker = charReverseMap.get(line.speakerName) ?? line.speakerName;
        if (!cast.includes(speaker) || !charMap.has(speaker) || !storyParagraphIds.has(line.paragraph) ||
            line.paragraph < clip.fromParagraph || line.paragraph > clip.toParagraph ||
            (!clip.inserted && line.paragraph === storyParagraphs.at(-1) && line.position === "after") || (clip.inserted && line.position !== "after") ||
            !isSpokenLine(line.lineTh) || !key || originalDialogue.has(key) || supplementalDialogue.has(key)) {
          ctx.addIssue({ code: "custom", path: ["scenes", index, "addedDialogue", lineIndex], message:
            "Write a new spoken line for an approved clip character, anchor it to a story paragraph in this clip, and preserve the original ending and lines." });
        }
        supplementalDialogue.add(key);
      });
      if (clip.actionOnlyBeats?.some(beat => beat.paragraph < clip.fromParagraph || beat.paragraph > clip.toParagraph ||
          !storyParagraphIds.has(beat.paragraph)) || timings[index].occupiedSec === 0) {
        ctx.addIssue({ code: "custom", path: ["scenes", index, "actionOnlyBeats"], message:
          "Anchor each standalone action to a valid story paragraph in its clip. Each clip needs playable speech or action." });
      }
      if (timings[index].minimumSec > DRAMA_MAX_CLIP_SECONDS) {
        ctx.addIssue({ code: "custom", path: ["scenes", index, "toParagraph"], message:
          `These source paragraphs need ${timings[index].occupiedSec}s. Split at a complete line or action to fit ${DRAMA_MAX_CLIP_SECONDS}s.` });
      }
      const reply = sourceDialogue[0];
      const priorLine = previous && dialogueInRange(previous.fromParagraph, previous.toParagraph).at(-1);
      const priorLocation = previous && (previous.locationId || previous.locationName);
      if (baselineDuration === undefined && reply && priorLine && location === (locReverseMap.get(priorLocation ?? "") ?? priorLocation) &&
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
    if (allocation.minimumSec > maximumTarget) {
      ctx.addIssue({ code: "custom", path: ["scenes"], message:
        `The target is ${targetEpDurationSec}s and these beats need at least ${allocation.minimumSec}s. ${baselineDuration === undefined
          ? "Try grouping consecutive source beats where they fit."
          : "Trim or combine supplemental dialogue and actions while keeping the original story intact."}` });
    }
    if (baselineDuration !== undefined && allocation.durationSec !== undefined &&
        Math.abs(targetEpDurationSec - allocation.durationSec) >= targetEpDurationSec - baselineDuration) {
      ctx.addIssue({ code: "custom", path: ["scenes"], message:
        `This plan reaches ${allocation.durationSec}s. Beat the original ${baselineDuration}s plan by adding meaningful spoken lines or visible actions closer to ${targetEpDurationSec}s.` });
    }
  }).transform(({ scenes }) => {
    const { durations } = allocateDramaSceneTime(scenes.map(timeClip), targetEpDurationSec, DRAMA_EP_DURATION_TOLERANCE_SECONDS);
    return { scenes: scenes.map((clip, index) => ({ ...clip, estDurationSec: durations![index] })) };
  });

  function repairAdaptedTiming(candidate: unknown, issues: readonly z.ZodIssue[]): StructuredRepair | undefined {
    if (!issues.every(issue => issue.code === "custom" && issue.path[0] === "scenes" &&
        (issue.path.length === 1 || issue.path[2] === "toParagraph"))) return;
    const parsed = AdaptedClipTimingResult.safeParse(candidate);
    if (!parsed.success) return;

    const { scenes } = parsed.data;
    const timings = scenes.map(timeClip);
    const { minimumSec, maximumSec } = allocateDramaSceneTime(timings, targetEpDurationSec, DRAMA_EP_DURATION_TOLERANCE_SECONDS);
    const affectedOrders = issues.flatMap(issue => typeof issue.path[1] === "number" ? [scenes[issue.path[1]].order] : []);
    return {
      system: `Edit the supplemental content of the supplied Thai short-drama clip plan. Keep all source paragraphs, dialogue and story outcomes intact in order. Return JSON with a scenes array containing only changed, complete scene objects with their original order and paragraph indexes. Shorten or combine supplemental actions or lines that are causing the problem. Preserve natural speech and action pacing. Estimate new timings from the edited content.`,
      user: `Keep the plan between ${minimumTarget}s and ${maximumTarget}s, aiming for ${targetEpDurationSec}s. Current computed minimum is ${minimumSec}s and maximum is ${maximumSec}s. Every clip must fit ${DRAMA_MAX_CLIP_SECONDS}s. ${affectedOrders.length ? `Fix these specific clips: ${affectedOrders.join(", ")}. Change elsewhere only if the episode still falls outside the time range.` : "Edit as few clips as possible to correct the total."}

Validation feedback:
${issues.map(issue => issue.message).join("\n")}

Source script:
${novelText}

Candidate clips with computed speech, action and duration:
${JSON.stringify(scenes.map((clip, index) => ({ ...clip, computed: { speechSec: clipSpeech(clip).toFixed(1), actionSec: actionSeconds(clip), ...timings[index] } })))}`,
      maxTokens: 6500,
      merge: response => {
        const patch = AdaptedClipTimingResult.parse(response);
        const byOrder = new Map(patch.scenes.map(clip => [clip.order, clip]));
        if (byOrder.size !== patch.scenes.length || patch.scenes.some(clip => !scenes.some(original =>
          original.order === clip.order && original.fromParagraph === clip.fromParagraph &&
          original.toParagraph === clip.toParagraph && original.inserted === clip.inserted))) {
          throw new Error("Timing repair must retain unique clip orders and the original paragraph anchors.");
        }
        return { scenes: scenes.map(clip => byOrder.get(clip.order) ?? clip) };
      },
    };
  }

  const { data, tokens } = await callStructured({
    system: loadPrompt(shortDrama ? "s2-short-drama.txt" : "s2-scenes.txt"),
    user: userPrompt,
    schema: shortDrama ? schemaFor() : SourceClipTimingResult,
    temperature: 0.1,
  });
  const totalDuration = ({ scenes }: typeof data) => scenes.reduce((sum, clip) => sum + clip.estDurationSec, 0);
  let plan = data;
  let bestDuration = totalDuration(data);
  let adapted = false;
  for (let pass = 0; shortDrama && bestDuration < minimumTarget && pass < 2; pass++) {
    if (jobId) await Job.findByIdAndUpdate(jobId, { progress: 0.45, statusMessage:
      `แผนปัจจุบันได้ ${bestDuration} วินาที กำลังปรับบทและจังหวะคลิปให้ใกล้เป้าหมาย…` });
    const system = loadPrompt("s2-adapt-duration.txt");
    try {
      const revised = await callStructured({
        system,
        user: `${userPrompt}\n\nThe episode target is ${targetEpDurationSec}s. The acceptable runtime is ${minimumTarget}–${maximumTarget}s.\n\n## Current plan (${bestDuration}s, ${targetEpDurationSec - bestDuration}s short)\n${JSON.stringify(plan.scenes)}\n\nReturn the full revised plan in the same format, with the additional fields defined above.`,
        schema: schemaFor(bestDuration),
        temperature: 0.3,
        maxRetries: pass === 0 ? 2 : 1,
        repair: repairAdaptedTiming,
      });
      plan = revised.data;
      bestDuration = totalDuration(plan);
      tokens.in += revised.tokens.in;
      tokens.out += revised.tokens.out;
      adapted = true;
    } catch (error) {
      checkAiCancellation();
      if (error instanceof LLMOutputValidationError) {
        tokens.in += error.tokens?.in ?? 0;
        tokens.out += error.tokens?.out ?? 0;
      }
      warn(`[S2] Duration adaptation failed for episode ${episodeId} (${error instanceof Error ? error.name : "unknown error"})`);
      break;
    }
  }
  if (shortDrama && bestDuration < minimumTarget) {
    if (jobId) await Job.findByIdAndUpdate(jobId, { "tokens.in": tokens.in, "tokens.out": tokens.out });
    throw new Error(`แผนที่ประเมินได้ใกล้ที่สุด ${bestDuration} วินาที จากเป้าหมาย ${targetEpDurationSec} วินาที ต้องได้อย่างน้อย ${minimumTarget} วินาที จึงยังไม่ได้บันทึกแผนใหม่`);
  }
  return { data: plan, tokens, episode, shortDrama, targetEpDurationSec, useGemini, charReverseMap, locReverseMap, locMap, charMap, adapted, clipSpeech };
}

export async function runSceneBreakdown(projectId: string, episodeId: string, jobId: string): Promise<void> {
  const { data, tokens, episode, shortDrama, targetEpDurationSec, useGemini, charReverseMap, locReverseMap,
    locMap, charMap, adapted, clipSpeech } = await planSceneBreakdown(projectId, episodeId, jobId);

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
    const openingParagraphs = s.inserted ? [] : episode.paragraphs.filter(p => typeof p.idx === "number" && p.idx >= s.fromParagraph && p.idx <= s.toParagraph);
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
      ...(!(shortDrama && s.inserted) && { sourceRange: { fromParagraph: s.fromParagraph, toParagraph: s.toParagraph } }),
      estDurationSec: s.estDurationSec,
      dramaBeat: shortDrama ? {
        timingOnly: true,
        ...(s.inserted && { manualInsert: true, dialoguePurpose: s.addedDialogue.length ? undefined : "" }),
        ...(hasExplicitTimeJump(openingText) && { sourceTimeJump: true }),
        ...(adapted && {
          adaptedTiming: true,
          adaptationNote: s.adaptationNote && replaceIndexes(s.adaptationNote, charReverseMap, locReverseMap),
          actionOnlyBeats: s.actionOnlyBeats?.map(beat => ({ ...beat, action: replaceIndexes(beat.action, charReverseMap, locReverseMap) })),
          addedDialogue: s.addedDialogue.map(line => ({ ...line,
            speakerName: charReverseMap.get(line.speakerName) ?? line.speakerName,
            lineTh: replaceIndexes(line.lineTh, charReverseMap, locReverseMap),
          })),
        }),
        dialogueBudgetSec: Math.ceil(clipSpeech(s) * 10 - 1e-8) / 10 || 0,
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
    statusMessage: adapted
      ? `ปรับแผนเป็น ${totalEst} วินาที จากเป้าหมาย ${targetEpDurationSec} วินาที`
      : shortDrama && totalEst !== targetEpDurationSec
        ? `แบ่งได้ ${totalEst} วินาทีตามบท จากเป้าหมาย ${targetEpDurationSec} วินาที`
        : null,
    "tokens.in": tokens.in,
    "tokens.out": tokens.out,
    finishedAt: new Date(),
  });
}
