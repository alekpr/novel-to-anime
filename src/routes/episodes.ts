import { FastifyInstance } from "fastify";
import { Character } from "../models/Character.js";
import { Episode } from "../models/Episode.js";
import { Location } from "../models/Location.js";
import { Scene } from "../models/Scene.js";
import { analyzeEpisodeBgm, getEpisodeBgmAnalysis } from "../services/episodeBgm.service.js";
import { generateLyriaAudio } from "../services/lyria.service.js";
import { projectBgmDir } from "../utils/projectStorage.js";
import { config } from "../config/index.js";
import { Shot } from "../models/Shot.js";
import { episodeProductionProgress } from "../utils/episodeProduction.js";
import { episodeBibleSelector } from "../utils/episodeBible.js";
import { dispatchJob } from "../queues/dispatcher.js";
import { buildShotsForScene } from "../services/shot.service.js";
import { Character as CharacterModel } from "../models/Character.js";
import { Job } from "../models/Job.js";
import { holdProjectActivity } from "../services/projectLifecycle.service.js";
import { Asset } from "../models/Asset.js";
import { PropObject } from "../models/PropObject.js";
import { GenerationTask } from "../models/GenerationTask.js";
import { characterImageKey, locationImageKey, outfitImageKeys, propImageKey } from "../utils/imageReferenceKeys.js";
import { projectExportsDir } from "../utils/projectStorage.js";
import { stat } from "node:fs/promises";
import path from "node:path";

export async function episodeRoutes(app: FastifyInstance) {
  app.post("/episodes/:id/run/:stage", { config: { rawBody: false } }, async (req, reply) => {
    const { id, stage } = req.params as { id: string; stage: string };
    const validStages = ["S1", "S2", "S3", "S5"];
    if (!validStages.includes(stage)) {
      return reply.code(400).send({ error: `Invalid stage. Use: ${validStages.join(", ")}` });
    }

    const episode = await Episode.findById(id).lean();
    if (!episode) return reply.code(404).send({ error: "Episode not found" });

    // รับ targetDurationSec จาก body (optional) — บันทึกลง episode ก่อน run
    const body = req.body as { targetDurationSec?: number | null };
    if (body?.targetDurationSec !== undefined) {
      if (body.targetDurationSec !== null && (!Number.isFinite(body.targetDurationSec) || body.targetDurationSec <= 0)) {
        return reply.code(400).send({ error: "เวลารวมของตอนต้องมากกว่าศูนย์" });
      }
      await Episode.findByIdAndUpdate(id, { targetDurationSec: body.targetDurationSec ?? null });
    }

    const jobId = await dispatchJob(
      episode.projectId.toString(),
      id,
      stage as "S1" | "S2" | "S3" | "S5"
    );
    return reply.code(202).send({ jobId });
  });

  // S3 with skipExisting option
  app.post("/episodes/:id/generate-shots", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { skipExisting } = (req.query as { skipExisting?: string });
    const episode = await Episode.findById(id).lean();
    if (!episode) return reply.code(404).send({ error: "Episode not found" });

    const allScenes = await Scene.find({ episodeId: id }).sort({ order: 1 }).lean();
    if (!allScenes.length) return reply.code(400).send({ error: "No scenes found — run S2 first" });

    const scenes = skipExisting === "true"
      ? allScenes.filter(sc => !sc.shotCount || sc.shotCount === 0)
      : allScenes;

    if (!scenes.length) return reply.code(200).send({ skipped: allScenes.length, generated: 0 });

    const projectId = episode.projectId.toString();
    const release = await holdProjectActivity(projectId);
    const job = await Job.create({ projectId, episodeId: id, stage: "S3", status: "running", progress: 0.05, statusMessage: "เตรียมข้อมูล…" });
    const jobId = job._id.toString();

    void (async () => {
      try {
        const characters = await CharacterModel.find({ projectId, status: "approved" }).lean();
        let prevSummary = episode.summary ?? "";
        for (let i = 0; i < scenes.length; i++) {
          const sc = scenes[i];
          await Job.findByIdAndUpdate(jobId, { statusMessage: `AI กำลังสร้าง shots: ${sc.sceneCode}…` });
          const result = await buildShotsForScene(sc, episode, characters, prevSummary);
          prevSummary = result.sceneSummary;
          await Job.findByIdAndUpdate(jobId, { progress: 0.05 + ((i + 1) / scenes.length) * 0.9 });
        }
        await Episode.findByIdAndUpdate(id, { status: "shots_review" });
        await Job.findByIdAndUpdate(jobId, { status: "succeeded", progress: 1, finishedAt: new Date() });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await Job.findByIdAndUpdate(jobId, { status: "failed", error: msg, finishedAt: new Date() });
      } finally {
        release();
      }
    })();

    return reply.code(202).send({ jobId, skipped: allScenes.length - scenes.length, total: scenes.length });
  });

  // สถานะ 8 ขั้นของ episode
  app.get("/episodes/:id/status", async (req, reply) => {
    const { id } = req.params as { id: string };
    const ep = await Episode.findById(id).lean();
    if (!ep) return reply.code(404).send({ error: "Not found" });

    const projectId = ep.projectId.toString();
    const [allChars, allLocs, allProps, scenes] = await Promise.all([
      Character.find({ projectId }).select("name episodes firstAppearanceEp status outfits voice.elevenLabsVoiceId").lean(),
      Location.find({ projectId }).select("name episodes status").lean(),
      PropObject.find({ projectId }).select("name status").lean(),
      Scene.find({ episodeId: id }).lean(),
    ]);
    const shots = scenes.length
      ? await Shot.find({ sceneId: { $in: scenes.map(s => s._id) } }).lean()
      : [];

    const selectForEpisode = episodeBibleSelector(ep);
    const sceneCharacterIds = new Set(scenes.flatMap(scene => (scene.characterIds ?? []).map(String)));
    const sceneLocationIds = new Set(scenes.flatMap(scene => {
      const beat = scene.dramaBeat;
      const supportingIds = beat && typeof beat === "object" && "supportingLocationIds" in beat &&
        Array.isArray(beat.supportingLocationIds) ? beat.supportingLocationIds : [];
      return [scene.locationId, ...supportingIds].filter(Boolean).map(String);
    }));
    const chars = selectForEpisode(allChars, sceneCharacterIds);
    const locs = selectForEpisode(allLocs, sceneLocationIds);
    const referenceKeys = [
      ...chars.flatMap(char => char.outfits?.length ? outfitImageKeys({
        _id: String(char._id), outfits: (char.outfits as any[]).map(outfit => ({ name: outfit.name })),
      }) : [characterImageKey(String(char._id))]),
      ...locs.map(location => locationImageKey(String(location._id))),
      ...allProps.map(prop => propImageKey(String(prop._id))),
    ];
    const [referenceAssets, videoTasks] = await Promise.all([
      referenceKeys.length ? Asset.find({ projectId, purpose: "reference_image", resourceKey: { $in: referenceKeys } }).select("resourceKey").lean() : [],
      GenerationTask.find({ episodeId: id, workflowKey: "runninghub-video", status: "succeeded" })
        .select("target params outputs").lean(),
    ]);
    const readyReferenceKeys = new Set(referenceAssets.map(asset => asset.resourceKey));
    const imagesComplete = referenceKeys.length > 0 && referenceKeys.every(key => readyReferenceKeys.has(key));

    const hasText = (ep.paragraphs?.length ?? 0) > 0;
    const charsApproved = chars.filter(c => c.status === "approved").length;
    const locsApproved = locs.filter(l => l.status === "approved").length;
    const bibleApproved = hasText && chars.length > 0 && charsApproved === chars.length && locsApproved === locs.length;
    const {
      hasScenes, scenesReady, hasShots, shotsApproved, dialogueMissing, dialogueApproved,
      unreviewedDialogue, scenesWithClips, clipsHavePrompts,
    } = episodeProductionProgress(scenes, shots);
    const promptedClips = scenes.flatMap(scene => ((scene.clips ?? []) as any[])
      .filter(clip => !clip.stale && clip.videoPrompt?.trim())
      .map(clip => ({ sceneId: String(scene._id), clipCode: clip.clipCode, promptVersion: clip.promptVersion })));
    const succeededVideos = new Set(videoTasks.flatMap(task =>
      task.outputs?.some(output => output.type === "video" && output.url)
        ? [`${String(task.target?.id)}:${String((task.params as any)?.clipCode)}:${String((task.params as any)?.promptVersion ?? 1)}`]
        : []));
    const readyVideos = promptedClips.filter(clip =>
      succeededVideos.has(`${clip.sceneId}:${clip.clipCode}:${String(clip.promptVersion ?? 1)}`)).length;
    const videosComplete = promptedClips.length > 0 && promptedClips.every(clip =>
      succeededVideos.has(`${clip.sceneId}:${clip.clipCode}:${String(clip.promptVersion ?? 1)}`));
    const dialogueSpeakerIds = new Set(shots.flatMap(shot => (shot.dialogue ?? []).flatMap((line: any) => line.speakerId ? [String(line.speakerId)] : [])));
    const voiceByCharacter = new Map(allChars.map(char => [String(char._id), char.voice?.elevenLabsVoiceId ?? ""]));
    const missingDialogueVoiceIds = [...dialogueSpeakerIds].filter(characterId => !voiceByCharacter.get(characterId));
    const epCode = `EP${String(ep.number).padStart(2, "0")}`;
    const exportPath = path.join(projectExportsDir(projectId), epCode, `${epCode}-package.zip`);
    const exportComplete = !!(await stat(exportPath).catch(() => undefined));

    type StepStatus = "locked" | "ready" | "needs_review" | "approved";
    const step = (condition: boolean, prev: boolean, hasData: boolean): StepStatus => {
      if (!prev) return "locked";
      if (hasData) return condition ? "approved" : "needs_review";
      return "ready";
    };

    return {
      steps: [
        { key: "import",  label: "นำเข้า",   status: step(hasText, true, hasText) },
        { key: "bible",   label: "Bible",    status: step(bibleApproved, hasText, chars.length > 0 || locs.length > 0) },
        { key: "scenes",  label: "Scenes",   status: step(scenesReady, bibleApproved, hasScenes) },
        { key: "shots",   label: "Shots",    status: step(shotsApproved, scenesReady, hasShots) },
        { key: "images",  label: "ภาพ Prompt", status: step(imagesComplete, scenesReady && hasShots, referenceAssets.length > 0) },
        { key: "clips",   label: "Clips",    status: step(clipsHavePrompts, scenesReady && hasShots, scenesWithClips > 0) },
        { key: "video",   label: "Video Prompt", status: step(videosComplete, clipsHavePrompts, videoTasks.length > 0) },
        { key: "export",  label: "Export",   status: step(exportComplete, videosComplete, exportComplete) },
      ],
      bible: {
        characterIds: chars.map(char => String(char._id)),
        locationIds: locs.map(loc => String(loc._id)),
      },
      counts: {
        chars: chars.length, charsApproved,
        locs: locs.length, locsApproved,
        scenes: scenes.length, shots: shots.length,
        unreviewedDialogue, scenesWithClips, dialogueMissing, dialogueApproved,
        referenceImages: { required: referenceKeys.length, ready: readyReferenceKeys.size, complete: imagesComplete },
        videos: { required: promptedClips.length, ready: readyVideos, complete: videosComplete },
        dialogueVoices: { required: dialogueSpeakerIds.size, missingCharacterIds: missingDialogueVoiceIds, complete: missingDialogueVoiceIds.length === 0 },
        exportComplete,
      },
    };
  });

  app.get("/episodes/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const ep = await Episode.findById(id).lean();
    if (!ep) return reply.code(404).send({ error: "Not found" });
    return ep;
  });

  app.patch("/episodes/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const ep = await Episode.findByIdAndUpdate(id, req.body as object, { new: true });
    if (!ep) return reply.code(404).send({ error: "Not found" });
    return ep;
  });

  app.get("/episodes/:id/bgm-analysis", async (req, reply) => {
    const { id } = req.params as { id: string };
    try { return { analysis: await getEpisodeBgmAnalysis(id) }; }
    catch (e) { return reply.code(422).send({ error: (e as Error).message }); }
  });

  app.post("/episodes/:id/analyze-bgm", async (req, reply) => {
    const { id } = req.params as { id: string };
    try { return { analysis: await analyzeEpisodeBgm(id) }; }
    catch (e) { return reply.code(422).send({ error: (e as Error).message }); }
  });

  // Manually set audioUrl for a cue (without regenerating)
  app.patch("/episodes/:id/bgm-cue/:cueNumber/audio-url", async (req, reply) => {
    const { id, cueNumber } = req.params as { id: string; cueNumber: string };
    const { audioUrl } = req.body as { audioUrl: string };
    if (!audioUrl?.trim()) return reply.code(400).send({ error: "audioUrl is required" });
    const idx = parseInt(cueNumber, 10) - 1;
    await Episode.findByIdAndUpdate(id, { [`bgmAnalysis.cues.${idx}.audioUrl`]: audioUrl });
    return { ok: true };
  });

  // Generate Lyria audio for a specific cue
  app.post("/episodes/:id/generate-lyria-cue", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { cueNumber, prompt, durationSec } = req.body as { cueNumber: number; prompt: string; durationSec: number };
    if (!prompt?.trim()) return reply.code(400).send({ error: "prompt is required" });
    if (!durationSec || durationSec <= 0) return reply.code(400).send({ error: "durationSec is required" });
    try {
      const episode = await Episode.findById(id).select("projectId").lean();
      if (!episode) return reply.code(404).send({ error: "ไม่พบตอน" });
      const projectId = String(episode.projectId);
      const filename = `ep_${id}_cue${cueNumber}_v${Date.now()}.mp3`;
      const generated = await generateLyriaAudio(prompt, durationSec, projectBgmDir(projectId), filename);
      const result = { ...generated, url: `/api/projects/${projectId}/audio/bgm/${filename}` };
      // persist audioUrl into bgmAnalysis.cues
      await Episode.findByIdAndUpdate(id, {
        [`bgmAnalysis.cues.${cueNumber - 1}.audioUrl`]: result.url,
      });
      return result;
    } catch (e) {
      const msg = (e as Error).message;
      console.error("[lyria] generate error:", msg);
      return reply.code(422).send({ error: msg });
    }
  });

  // Serve generated audio files
  app.get("/audio/:filename", async (req, reply) => {
    const { filename } = req.params as { filename: string };
    if (filename.includes("..") || filename.includes("/")) return reply.code(400).send({ error: "invalid" });
    const filePath = `${config.audioDir}/${filename}`;
    try {
      const stream = (await import("fs")).createReadStream(filePath);
      return reply.type("audio/mpeg").send(stream);
    } catch { return reply.code(404).send({ error: "not found" }); }
  });

  app.get("/projects/:projectId/audio/bgm/:filename", async (req, reply) => {
    const { projectId, filename } = req.params as { projectId: string; filename: string };
    if (!/^[a-f0-9]{24}$/i.test(projectId) || !/^[\w.-]+\.mp3$/i.test(filename)) return reply.code(400).send({ error: "invalid" });
    const filePath = `${projectBgmDir(projectId)}/${filename}`;
    try {
      const { size } = await import("node:fs/promises").then(module => module.stat(filePath));
      return reply.type("audio/mpeg").header("Content-Length", size).send((await import("fs")).createReadStream(filePath));
    } catch { return reply.code(404).send({ error: "not found" }); }
  });
}
