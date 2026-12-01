import type { Types } from "mongoose";
import { callStructured } from "../llm/client.js";
import { loadPrompt } from "../llm/prompts.js";
import { SceneBreakdownResult } from "../schemas/llm.js";
import { Character } from "../models/Character.js";
import { Location } from "../models/Location.js";
import { Episode } from "../models/Episode.js";
import { Scene } from "../models/Scene.js";
import { Shot } from "../models/Shot.js";
import { Job } from "../models/Job.js";
import { Project } from "../models/Project.js";
import { DRAMA_EP_SECONDS, DRAMA_MIN_CLIP_SECONDS, DRAMA_MAX_CLIP_SECONDS, isDramaClipDuration, minimumDramaSceneCount } from "../utils/shortDrama.js";
import { config } from "../config/index.js";
import { DRAMA_CAMERA_ANGLES, distinctDramaAngles, isPortraitRatio } from "../utils/dramaCamera.js";
import { dramaSpeechSeconds, isImmediateScriptedReply, scriptedDramaDialogue } from "../utils/dramaDialogue.js";

function replaceIndexes(text: string, charMap: Map<string, string>, locMap: Map<string, string>): string {
  return text.replace(/(?:CHAR|LOC)_\d+/g, token => charMap.get(token) ?? locMap.get(token) ?? token);
}

export async function runSceneBreakdown(
  projectId: string,
  episodeId: string,
  jobId: string
): Promise<void> {
  const episode = await Episode.findById(episodeId).lean();
  if (!episode) throw new Error(`Episode ${episodeId} not found`);

  await Job.findByIdAndUpdate(jobId, { status: "running", progress: 0.1, statusMessage: "โหลดข้อมูล Bible…" });

  const characters = await Character.find({ projectId, status: "approved" })
    .select("name role outfits.name")
    .lean<Array<{ _id: Types.ObjectId; name: string; role: string; outfits?: { name: string }[] }>>();
  const locations = await Location.find({ projectId, status: "approved" }).lean();
  const project = await Project.findById(projectId).lean();
  const configuredDuration = episode.targetDurationSec ?? project?.targetEpDurationSec ?? DRAMA_EP_SECONDS;
  const shortDrama = (project?.videoModel?.name ?? project?.styleGuide?.targetVideoModel ?? "minimax-h3") === "minimax-h3";
  const aspectRatio = project?.styleGuide?.aspectRatio ?? (shortDrama ? "9:16" : "16:9");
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
    const wardrobe = shortDrama && c.outfits?.length ? ` | wardrobe: ${c.outfits.map(o => o.name).join(", ")}` : "";
    return `- ${label} (${c.role})${wardrobe}`;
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
  const minimumScenes = minimumDramaSceneCount(targetEpDurationSec);
  const scriptedDialogue = shortDrama ? scriptedDramaDialogue(Array.from(episode.paragraphs)) : [];
  const dialogueInRange = (from: number, to: number) => scriptedDialogue.filter(line => line.idx >= from && line.idx <= to);

  const userPrompt = `
## Target EP duration
${shortDrama
  ? `${targetEpDurationSec} วินาทีพอดี คำนวณได้อย่างน้อย ${minimumScenes} ซีน เลือกจำนวนจริงตามเนื้อเรื่อง หนึ่งซีนสร้างหนึ่งคลิป ให้ estDurationSec ของทุกซีนเป็นจำนวนเต็ม ${DRAMA_MIN_CLIP_SECONDS}–${DRAMA_MAX_CLIP_SECONDS} วินาที และผลรวมตรงกับเวลาของตอน ส่ง entry, exit, openingAngle, closingAngle และ dialogueBudgetSec ทุกซีน สำหรับซีนที่ไม่มีบทพูดแต่มีเสียงบรรยายให้ระบุ voiceoverPurpose แทน dialoguePurpose มุมใช้ ${DRAMA_CAMERA_ANGLES.join(", ")} พร้อม supportingLocations สำหรับสถานที่รองที่เห็นจากสถานที่หลัก และ wardrobe โดยใช้ชื่อชุดจากรายการเมื่อกำหนดได้`
  : `อย่างน้อย ${targetEpDurationSec} วินาที — รวม estDurationSec ทุก scene ต้องได้ถึงเป้าหมายนี้`}
${isPortraitRatio(aspectRatio) ? `\nเฟรมแนวตั้ง ${aspectRatio} ให้ entry และ exit บอกว่าใครหรืออะไรเป็นจุดสนใจ และวางคนที่เหลื่อมกันตามความลึกเมื่อมีบทโต้ตอบ จัดมุมรอยต่อให้ยังอ่านสายตาและการเคลื่อนไหวได้ในเฟรมแคบ` : ""}
${project?.genre ? `
## Drama genre
${JSON.stringify(project.genre)} — ใช้กำกับอารมณ์และจังหวะของซีนตามเหตุการณ์ในต้นฉบับ` : ""}

## Characters in Bible (${charNote})
${charList || "(none)"}

## Locations in Bible (${charNote})
${locList || "(none)"}

## Novel text EP ${episode.number}
${novelText}

${scriptedDialogue.length ? `## Estimated speaking time for labelled dialogue
${scriptedDialogue.map(line => `[${line.idx}] ~${dramaSpeechSeconds([line]).toFixed(1)}s`).join("\n")}
Assign every labelled dialogue paragraph once, in source order, with its complete words. If the previous scene has enough time for the next speaker's immediate reply, end that scene on the reply and start the next scene on what happens because of it. Use the speaking estimates before allocating visual action.` : ""}

## Return JSON (ตัวอย่างโครงสร้างของหนึ่งรายการ):
\`\`\`json
{
  "scenes": [
    {
      "order": 1,
      "title": "ชื่อฉากภาษาไทย",
      "summary": "สรุปสั้นๆ ภาษาไทย",
      ${locationField},
      "timeOfDay": "เช้า|กลางวัน|เย็น|กลางคืน",
      "mood": "อารมณ์ของฉาก",
      ${charField},
      "fromParagraph": 0,
      "toParagraph": 5,
      "estDurationSec": ${shortDrama ? 12 : 45}${shortDrama ? ', "entry": "สภาพเปิด", "exit": "สภาพจบ", "continuesPrevious": false, "openingAngle": "side-profile", "closingAngle": "frontal", "dialoguePurpose": "ข้อมูลหรือการตัดสินใจเดียวที่คำพูดขยับ หรือสตริงว่างสำหรับซีนภาพล้วน", "voiceoverPurpose": "สิ่งที่เสียงบรรยายสื่อในซีนนี้ หรือสตริงว่างถ้าไม่มี", "dialogueBudgetSec": 3, "supportingLocations": [], "wardrobe": {}' : ""}
    }
  ]
}
\`\`\`
`.trim();

  await Job.findByIdAndUpdate(jobId, { progress: 0.3, statusMessage: "AI กำลังวิเคราะห์และแบ่งฉาก…" });

  const locMap = new Map(locations.map((l) => [l.name, l._id]));
  const charMap = new Map(characters.map((c) => [c.name, c._id]));
  const outfitNames = new Map(characters.map(c => [c.name, new Set((c.outfits ?? []).map(o => o.name))]));
  const paragraphIds = new Set(episode.paragraphs.map(p => p.idx));
  const schema = shortDrama ? SceneBreakdownResult.superRefine(({ scenes }, ctx) => {
    if (!scenes.some(scene => scene.dialoguePurpose)) {
      ctx.addIssue({ code: "custom", path: ["scenes"], message:
        "Plan meaningful spoken dialogue in at least one scene. Set dialoguePurpose for that scene and include its speaker in the approved cast." });
    }
    if (scenes.length < minimumScenes || scenes.some(scene => !isDramaClipDuration(scene.estDurationSec))) {
      ctx.addIssue({ code: "custom", path: ["scenes"], message:
        `For a ${targetEpDurationSec}s episode, return at least ${minimumScenes} scenes, each ${DRAMA_MIN_CLIP_SECONDS}–${DRAMA_MAX_CLIP_SECONDS} whole seconds. Split longer beats into consecutive scenes.` });
    }
    const duration = scenes.reduce((sum, scene) => sum + scene.estDurationSec, 0);
    if (duration !== targetEpDurationSec) {
      ctx.addIssue({ code: "custom", path: ["scenes"], message:
        `The scene durations total ${duration} seconds. Adjust the scene budgets to total exactly ${targetEpDurationSec} seconds.` });
    }
    const claimedDialogueParagraphs = new Set<number>();
    scenes.forEach((scene, index) => {
      const previous = scenes[index - 1];
      if (!scene.openingAngle || !scene.closingAngle ||
          (previous?.closingAngle && !distinctDramaAngles(previous.closingAngle, scene.openingAngle))) {
        ctx.addIssue({ code: "custom", path: ["scenes", index, "openingAngle"], message:
          `Supply openingAngle and closingAngle. The opener must clearly differ from the previous closer (${previous?.closingAngle ?? "none"}). A closer crop, new lens or slight pivot is the same setup.` });
      }
      const budget = scene.dialogueBudgetSec;
      const sourceDialogue = dialogueInRange(scene.fromParagraph, scene.toParagraph);
      const minimumSpeech = dramaSpeechSeconds(sourceDialogue);
      const minSceneDur = Math.ceil(minimumSpeech + 2); // speech + 2s visual buffer
      if (sourceDialogue.length && sourceDialogue.some(line => claimedDialogueParagraphs.has(line.idx))) {
        ctx.addIssue({ code: "custom", path: ["scenes", index], message:
          `Dialogue paragraphs ${sourceDialogue.map(l => l.idx).join(", ")} are already assigned to another scene. Each paragraph must appear in exactly one scene.` });
      } else if (sourceDialogue.length && !scene.dialoguePurpose) {
        ctx.addIssue({ code: "custom", path: ["scenes", index, "dialoguePurpose"], message:
          `This scene contains scripted dialogue (~${minimumSpeech.toFixed(1)}s). Set dialoguePurpose to describe what the exchange achieves.` });
      } else if (sourceDialogue.length && minimumSpeech > scene.estDurationSec) {
        ctx.addIssue({ code: "custom", path: ["scenes", index, "estDurationSec"], message:
          `The scripted dialogue needs ~${minimumSpeech.toFixed(1)}s to speak naturally. Set estDurationSec to at least ${minSceneDur}s (speech + 2s for action), then reduce another scene by the same amount to keep the episode total at ${targetEpDurationSec}s.` });
      }
      if (previous && scene.fromParagraph < previous.fromParagraph) {
        ctx.addIssue({ code: "custom", path: ["scenes", index, "fromParagraph"], message:
          "Keep the source paragraphs in chronological order." });
      }
      const reply = sourceDialogue[0];
      if (previous && reply && scene.fromParagraph === reply.idx && previous.toParagraph === reply.idx - 1) {
        const earlierDialogue = dialogueInRange(previous.fromParagraph, previous.toParagraph);
        const priorLine = earlierDialogue.at(-1);
        const replyParagraph = sourceDialogue.filter(line => line.idx === reply.idx);
        const hasNextBeat = episode.paragraphs.some(({ idx, text }) =>
          typeof idx === "number" && idx > reply.idx && idx <= scene.toParagraph && !!text?.trim() && !text.trimStart().startsWith("#"));
        if (priorLine && hasNextBeat && isImmediateScriptedReply(priorLine, reply) &&
            dramaSpeechSeconds([...earlierDialogue, ...replyParagraph]) <= previous.estDurationSec) {
          ctx.addIssue({ code: "custom", path: ["scenes", index, "fromParagraph"], message:
            `The immediate reply in paragraph ${reply.idx} fits the preceding scene. Keep the two turns together and open this scene on the next action or line.` });
        }
      }
      sourceDialogue.forEach(line => claimedDialogueParagraphs.add(line.idx));
      if (!sourceDialogue.length && (budget === undefined || (scene.dialoguePurpose ? budget < 1 || budget > scene.estDurationSec : budget !== 0))) {
        ctx.addIssue({ code: "custom", path: ["scenes", index, "dialogueBudgetSec"], message:
          "Budget only the seconds needed for the essential spoken beat, from 1s to the scene duration, or 0 for a silent scene." });
      }
      const locRef = scene.locationId || scene.locationName;
      const charRefs = scene.characterIds.length ? scene.characterIds : scene.characterNames;
      const castNames = charRefs.map(ref => charReverseMap.get(ref) ?? ref);
      const missingSpeakers = [...new Set(sourceDialogue.map(line => line.speaker))]
        .filter(name => charMap.has(name) && !castNames.includes(name));
      if (missingSpeakers.length) {
        ctx.addIssue({ code: "custom", path: ["scenes", index, "characterNames"], message:
          `Include the scripted speakers in this scene's cast: ${missingSpeakers.join(", ")}.` });
      }
      if (scene.dialoguePurpose && !charRefs.length) {
        ctx.addIssue({ code: "custom", path: ["scenes", index, "dialoguePurpose"], message:
          "A scene with spoken dialogue needs at least one character in its cast." });
      }
      if (scene.order !== index + 1 || !scene.entry || !scene.exit ||
          !locMap.has(locReverseMap.get(locRef) ?? locRef) ||
          charRefs.some(ref => !charMap.has(charReverseMap.get(ref) ?? ref)) ||
          scene.supportingLocations.some(ref => !locMap.has(locReverseMap.get(ref) ?? ref)) ||
          Object.entries(scene.wardrobe).some(([ref, outfit]) => {
            const name = charReverseMap.get(ref) ?? ref;
            return !charRefs.some(char => (charReverseMap.get(char) ?? char) === name) || !outfitNames.get(name)?.has(outfit);
          }) ||
          new Set(charRefs).size + new Set([locRef, ...scene.supportingLocations]).size > (project?.videoModel?.maxRefImages ?? 9) ||
          !paragraphIds.has(scene.fromParagraph) || !paragraphIds.has(scene.toParagraph) ||
          scene.fromParagraph > scene.toParagraph) {
        ctx.addIssue({ code: "custom", path: ["scenes", index], message: "Check scene order, entry/exit, Bible references and original paragraph indexes." });
      }
    });
    const omitted = [...new Set(scriptedDialogue.map(line => line.idx))].filter(idx => !claimedDialogueParagraphs.has(idx));
    if (omitted.length) {
      ctx.addIssue({ code: "custom", path: ["scenes"], message:
        `Include the scripted dialogue in paragraphs ${omitted.join(", ")}. Give it enough speaking time and assign each paragraph once.` });
    }
  }) : SceneBreakdownResult;
  const { data, tokens } = await callStructured({
    system: loadPrompt(shortDrama ? "s2-short-drama.txt" : "s2-scenes.txt"),
    user: userPrompt,
    schema,
    temperature: 0.1,
    maxTokens: 32000,
  });

  await Job.findByIdAndUpdate(jobId, { progress: 0.6, statusMessage: `บันทึก ${data.scenes.length} ฉากลงฐานข้อมูล…`, "tokens.in": tokens.in, "tokens.out": tokens.out });

  // enforce minimum EP duration — scale up estDurationSec ถ้ารวมไม่ถึง target
  const totalEst = data.scenes.reduce((s, sc) => s + sc.estDurationSec, 0);
  if (!shortDrama && totalEst < targetEpDurationSec) {
    const scale = targetEpDurationSec / totalEst;
    data.scenes.forEach(sc => {
      sc.estDurationSec = Math.round(sc.estDurationSec * scale);
    });
  }

  // shortDrama: clamp estDurationSec ให้ ≥ speech + 2s buffer แล้ว redistribute ส่วนที่เกินออกจาก scene อื่น
  // ใช้ scriptedDramaDialogue ถ้ามี ไม่งั้น fallback ไปที่ dialogueBudgetSec
  if (shortDrama) {
    for (const sc of data.scenes) {
      const scriptedSpeech = dramaSpeechSeconds(dialogueInRange(sc.fromParagraph, sc.toParagraph));
      const speech = scriptedSpeech > 0 ? scriptedSpeech : (sc.dialogueBudgetSec ?? 0);
      if (!speech) continue;
      const minDur = Math.min(Math.ceil(speech + 2), DRAMA_MAX_CLIP_SECONDS);
      if (sc.estDurationSec >= minDur) continue;
      const deficit = minDur - sc.estDurationSec;
      sc.estDurationSec = minDur;
      // ดึงเวลาคืนจาก scene ที่ยาวที่สุดที่ยังลดได้
      const donor = data.scenes
        .filter(other => other !== sc && other.estDurationSec - deficit >= DRAMA_MIN_CLIP_SECONDS)
        .sort((a, b) => b.estDurationSec - a.estDurationSec)[0];
      if (donor) donor.estDurationSec -= deficit;
    }
  }

  // reset S2/S3/S4 ของ EP นี้ก่อนสร้างใหม่
  const oldScenes = await Scene.find({ episodeId }).select("_id").lean();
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

    await Scene.create({
      projectId,
      episodeId,
      order: s.order,
      sceneCode,
      title: useGemini ? replaceIndexes(s.title, charReverseMap, locReverseMap) : s.title,
      summary: useGemini ? replaceIndexes(s.summary, charReverseMap, locReverseMap) : s.summary,
      locationId,
      timeOfDay: s.timeOfDay,
      mood: s.mood,
      characterIds: [...new Set(characterIds)],
      sourceRange: { fromParagraph: s.fromParagraph, toParagraph: s.toParagraph },
      estDurationSec: s.estDurationSec,
      dramaBeat: shortDrama ? {
        entry: replaceIndexes(s.entry, charReverseMap, locReverseMap),
        exit: replaceIndexes(s.exit, charReverseMap, locReverseMap),
        continuesPrevious: s.continuesPrevious,
        dialoguePurpose: replaceIndexes(s.dialoguePurpose, charReverseMap, locReverseMap),
        voiceoverPurpose: replaceIndexes(s.voiceoverPurpose ?? "", charReverseMap, locReverseMap),
        dialogueBudgetSec: dialogueInRange(s.fromParagraph, s.toParagraph).length
          ? Math.ceil(dramaSpeechSeconds(dialogueInRange(s.fromParagraph, s.toParagraph)) * 10) / 10
          : s.dialogueBudgetSec,
        openingAngle: s.openingAngle,
        closingAngle: s.closingAngle,
        clipDurationsSec: [s.estDurationSec],
        supportingLocationIds: [...new Set(s.supportingLocations.map(ref => locReverseMap.get(ref) ?? ref))]
          .filter(name => name !== locName).map(name => locMap.get(name)),
        wardrobe: Object.entries(s.wardrobe).map(([ref, outfit]) => ({
          characterId: charMap.get(charReverseMap.get(ref) ?? ref),
          outfit,
        })),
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
    "tokens.in": tokens.in,
    "tokens.out": tokens.out,
    finishedAt: new Date(),
  });
}
