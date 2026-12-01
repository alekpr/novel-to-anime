import { Types } from "mongoose";
import fs from "fs";
import path from "path";
import { ZipArchive } from "archiver";
import { config } from "../config/index.js";
import { Episode } from "../models/Episode.js";
import { Character } from "../models/Character.js";
import { Location } from "../models/Location.js";
import { Scene } from "../models/Scene.js";
import { Shot } from "../models/Shot.js";
import { GenerationTask } from "../models/GenerationTask.js";
import { buildEpisodeSubtitles } from "../utils/episodeSubtitles.js";
import { projectBgmDir, projectDialogueDir, projectExportsDir } from "../utils/projectStorage.js";
import { markProjectCacheForCleanup } from "./storageCleanup.service.js";
import { getEpisodeDialogueProduction } from "./elevenlabs.service.js";

type ClipDoc = {
  clipCode: string;
  startOffsetSec: number;
  durationSec: number;
  videoPrompt: string;
  promptVersion: number;
  stale?: boolean;
  referenceSlots?: { index: number; name: string }[];
};

type ShotDoc = {
  _id: Types.ObjectId;
  sceneId: Types.ObjectId;
  shotCode: string;
  shotType: string;
  camera?: string;
  durationSec: number;
  action?: string;
  emotion?: string;
  direction?: { blocking: string; performance: string; cut: string; backgroundActivity: string };
  narration?: string | null;
  sfx?: string;
  music?: string;
  dialogue: Array<{ source: string; speakerId?: Types.ObjectId; lineTh?: string; tone?: string }>;
  prompts?: { video?: string; image?: string; voice?: Array<{ speakerId?: Types.ObjectId; text?: string }> };
};

type SceneDoc = {
  _id: Types.ObjectId;
  sceneCode: string;
  title?: string;
  summary?: string;
  mood?: string;
  timeOfDay?: string;
  estDurationSec?: number;
  totalDurationSec?: number;
  clips: ClipDoc[];
};

export async function exportEpisode(
  projectId: string,
  episodeId: string,
  format: "json" | "md" | "csv"
): Promise<string> {
  const episode = await Episode.findById(episodeId).lean();
  if (!episode) throw new Error("Episode not found");

  const [characters, locations, scenes] = await Promise.all([
    Character.find({ projectId }).lean(),
    Location.find({ projectId }).lean(),
    Scene.find({ episodeId }).sort({ order: 1 }).lean() as unknown as Promise<SceneDoc[]>,
  ]);

  const charNameMap = new Map(
    (characters as unknown as Array<{ _id: Types.ObjectId; name: string }>).map((c) => [c._id.toString(), c.name])
  );

  const sceneIds = scenes.map((s) => s._id);
  const shots = await Shot.find({ sceneId: { $in: sceneIds } })
    .sort({ sceneId: 1, order: 1 })
    .lean() as unknown as ShotDoc[];

  const epCode = `EP${String(episode.number).padStart(2, "0")}`;
  const exportDir = path.join(projectExportsDir(projectId), epCode);
  fs.mkdirSync(exportDir, { recursive: true });

  // ---- JSON ----
  if (format === "json") {
    const data = { episode, characters, locations, scenes, shots };
    const filePath = path.join(exportDir, "export.json");
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
    return filePath;
  }

  // ---- Markdown ----
  if (format === "md") {
    const lines: string[] = [`# ${epCode}: ${episode.title}\n`];

    for (const scene of scenes) {
      lines.push(`## ${scene.sceneCode} — ${scene.title ?? ""}`);
      if (scene.summary) lines.push(`> ${scene.summary}`);
      if (scene.mood || scene.timeOfDay) {
        lines.push(`> อารมณ์: ${scene.mood ?? ""} | เวลา: ${scene.timeOfDay ?? ""} | ความยาว: ${scene.totalDurationSec ?? scene.estDurationSec ?? 0}s`);
      }
      lines.push("");

      // Shot list
      const sceneShots = shots.filter((sh) => sh.sceneId.toString() === scene._id.toString());
      if (sceneShots.length > 0) {
        lines.push("### Shot List\n");
        for (const sh of sceneShots) {
          lines.push(`#### ${sh.shotCode} [${sh.shotType}] ${sh.durationSec}s`);
          if (sh.camera) lines.push(`- กล้อง: ${sh.camera}`);
          if (sh.action) lines.push(`- การกระทำ: ${sh.action}`);
          if (sh.emotion) lines.push(`- อารมณ์: ${sh.emotion}`);
          if (sh.direction) {
            lines.push(`- ตำแหน่งและทิศมอง: ${sh.direction.blocking}`);
            lines.push(`- การแสดง: ${sh.direction.performance}`);
            lines.push(`- จังหวะตัด: ${sh.direction.cut}`);
            lines.push(`- Background Activity: ${sh.direction.backgroundActivity}`);
          }
          if (sh.narration) lines.push(`- Narration: ${sh.narration}`);
          for (const d of sh.dialogue) {
            const speaker = charNameMap.get(d.speakerId?.toString() ?? "") ?? d.speakerId ?? "?";
            const tag = d.source === "generated" ? " *(AI)*" : "";
            const tone = d.tone ? ` [${d.tone}]` : "";
            lines.push(`> **${speaker}**${tone}: ${d.lineTh}${tag}`);
          }
          if (sh.prompts?.video) {
            lines.push(`\n**[Video Prompt]**\n\`\`\`\n${sh.prompts.video}\n\`\`\``);
          }
          if (sh.prompts?.image) {
            lines.push(`\n**[Image Prompt]**\n\`\`\`\n${sh.prompts.image}\n\`\`\``);
          }
          if (sh.prompts?.voice && sh.prompts.voice.length > 0) {
            lines.push("\n**[Voice Prompts]**");
            for (const v of sh.prompts.voice) {
              const speaker = charNameMap.get(v.speakerId?.toString() ?? "") ?? "?";
              lines.push(`- ${speaker}: ${v.text ?? ""}`);
            }
          }
          lines.push("");
        }
      }

      // Clip video prompts (S4)
      if (scene.clips && scene.clips.length > 0) {
        lines.push("### Video Prompts (Clips)\n");
        for (const clip of scene.clips) {
          lines.push(`#### ${clip.clipCode} [${clip.durationSec}s] (v${clip.promptVersion})`);
          if (clip.stale) {
            lines.push("_(ช็อตเปลี่ยนแล้ว กรุณาอนุมัติและสร้างพรอมป์ใหม่)_");
          } else if (clip.videoPrompt) {
            for (const ref of clip.referenceSlots ?? []) lines.push(`- Picture ${ref.index} · ${ref.name}`);
            if (clip.referenceSlots?.length) lines.push("");
            lines.push(`\`\`\`\n${clip.videoPrompt}\n\`\`\``);
          } else {
            lines.push("_(ยังไม่มี prompt — รัน Generate Prompt ก่อน)_");
          }
          lines.push("");
        }
      }

      lines.push("---\n");
    }

    const filePath = path.join(exportDir, "export.md");
    fs.writeFileSync(filePath, lines.join("\n"), "utf-8");
    return filePath;
  }

  // ---- CSV ----
  const rows = ["sceneCode,shotCode,shotType,durationSec,action,dialogueCount,generatedDialogue,hasVideoPrompt,hasImagePrompt,clipCount"];
  for (const scene of scenes) {
    const sceneShots = shots.filter((sh) => sh.sceneId.toString() === scene._id.toString());
    const clipCount = scene.clips?.length ?? 0;
    for (const sh of sceneShots) {
      const genCount = sh.dialogue.filter((d) => d.source === "generated").length;
      const hasVideo = sh.prompts?.video ? 1 : 0;
      const hasImage = sh.prompts?.image ? 1 : 0;
      rows.push([
        scene.sceneCode,
        sh.shotCode,
        sh.shotType,
        sh.durationSec,
        `"${(sh.action ?? "").replace(/"/g, '""')}"`,
        sh.dialogue.length,
        genCount,
        hasVideo,
        hasImage,
        clipCount,
      ].join(","));
    }
  }
  const filePath = path.join(exportDir, "shots.csv");
  fs.writeFileSync(filePath, rows.join("\n"), "utf-8");
  return filePath;
}

// ---- ZIP Export ----

const assetPath = (key: string) => path.join(config.dataDir, "projects", key);
const generatedPrefix = "/generated-videos/";

function localVideoPath(url: string): string | undefined {
  return url.startsWith(generatedPrefix)
    ? assetPath(url.slice(generatedPrefix.length))
    : undefined;
}

function sanitize(name: string) {
  return name.replace(/[^a-zA-Z0-9ก-๙\-_.]/g, "_").replace(/_+/g, "_");
}

export async function exportEpisodeZip(projectId: string, episodeId: string): Promise<string> {
  const episode = await Episode.findById(episodeId).lean() as any;
  if (!episode) throw new Error("Episode not found");

  const scenes = await Scene.find({ episodeId }).sort({ order: 1 }).lean() as any[];
  const epCode = `EP${String(episode.number).padStart(2, "0")}`;
  const exportDir = path.join(projectExportsDir(projectId), epCode);
  fs.mkdirSync(exportDir, { recursive: true });

  const zipPath = path.join(exportDir, `${epCode}-package.zip`);
  const output = fs.createWriteStream(zipPath);
  const archive = new ZipArchive({ zlib: { level: 6 } });

  await new Promise<void>((resolve, reject) => {
    output.on("close", resolve);
    archive.on("error", reject);
    archive.pipe(output);

    // ---- 1. Videos (latest succeeded take per scene) ----
    for (const scene of scenes) {
      const clip = scene.clips?.find((c: any) => !c.stale && c.videoPrompt);
      if (!clip) continue;

      // หา GenerationTask ล่าสุดที่ succeeded ของ scene นี้
      // (sync — ต้องทำ async ก่อน pipe ดังนั้นเราจะ collect ก่อน)
    }

    archive.finalize();
  });

  // ทำ async data collection ก่อน แล้วค้าง archive ใหม่
  output.destroy();
  fs.unlinkSync(zipPath);

  // ---- Collect all files ----
  type ZipEntry = { srcPath: string; zipName: string };
  const entries: ZipEntry[] = [];
  const guideLines: string[] = [
    `# ${epCode}: ${episode.title ?? ""}`,
    `สร้างเมื่อ ${new Date().toLocaleString("th-TH")}`,
    "",
    "## โครงสร้างไฟล์",
    "```",
    `${epCode}-package.zip`,
    "├── videos/          ← วิดีโอ version ล่าสุดของแต่ละ scene",
    "├── bgm/             ← เพลงประกอบ (BGM) แยก cue",
    "├── dialogue/        ← เสียงพากย์ ElevenLabs แยก scene",
    "│   └── prompts/     ← script, emotion tags, voice IDs และ JSON สำหรับสร้างเสียงเอง",
    "├── subtitles/       ← ซับไตเติล .srt",
    "└── guide.md         ← ไฟล์นี้",
    "```",
    "",
    "## รายละเอียด Scene",
  ];

  // 1. Videos
  const tasks = await GenerationTask.find({
    episodeId,
    status: "succeeded",
    "target.type": "scene",
  }).sort({ createdAt: 1 }).lean() as any[];

  // group by sceneId → เอา task ล่าสุด
  const latestTaskByScene = new Map<string, any>();
  const packagedOutputs: { taskId: Types.ObjectId; outputIndex: number }[] = [];
  for (const task of tasks) {
    latestTaskByScene.set(String(task.target.id), task);
  }

  for (const scene of scenes) {
    const sceneCode = scene.sceneCode as string;
    const task = latestTaskByScene.get(String(scene._id));
    const videoOutputs = (task?.outputs ?? []).filter((o: any) => o.type === "video" && o.url);
    const clip = (scene.clips ?? []).find((c: any) => !c.stale && c.videoPrompt);

    guideLines.push(`### ${sceneCode} — ${scene.title ?? ""}`);
    guideLines.push(`- ความยาว: ${scene.estDurationSec ?? 0}s | อารมณ์: ${scene.mood ?? "-"} | เวลา: ${scene.timeOfDay ?? "-"}`);
    if (scene.summary) guideLines.push(`- สรุป: ${scene.summary}`);

    if (videoOutputs.length > 0) {
      // เอา output ล่าสุด (index สุดท้าย)
      const output = videoOutputs[videoOutputs.length - 1];
      const localPath = localVideoPath(output.url);
      if (localPath && fs.existsSync(localPath)) {
        const ext = path.extname(localPath) || ".mp4";
        const zipName = `videos/${sceneCode}${ext}`;
        entries.push({ srcPath: localPath, zipName });
        const outputIndex = task.outputs.findIndex((candidate: any) => candidate === output || candidate.url === output.url);
        if (outputIndex >= 0) packagedOutputs.push({ taskId: task._id, outputIndex });
        guideLines.push(`- วิดีโอ: ${zipName}`);
      } else if (output.sourceUrl) {
        guideLines.push(`- วิดีโอ: (ดาวน์โหลดจาก ${output.sourceUrl})`);
      }
    } else {
      guideLines.push(`- วิดีโอ: ยังไม่มี`);
    }

    if (clip?.videoPrompt) {
      guideLines.push(`- Prompt version: v${clip.promptVersion ?? 1}`);
    }
    guideLines.push("");
  }

  // 2. BGM audio
  const bgmAnalysis = (episode as any).bgmAnalysis;
  if (bgmAnalysis?.cues?.length) {
    guideLines.push("## BGM Cues");
    for (const cue of bgmAnalysis.cues) {
      guideLines.push(`### Cue ${cue.cueNumber}: ${cue.title}`);
      guideLines.push(`- Scenes: ${(cue.scenes ?? []).join(", ")} | ${cue.startSec}s–${cue.endSec}s (${cue.durationSec}s)`);
      guideLines.push(`- Emotional arc: ${cue.emotionalArc}`);
      guideLines.push(`- Instrumentation: ${cue.instrumentation} | Tempo: ${cue.tempo}`);
      guideLines.push(`- Dynamics: ${cue.dynamics}`);
      guideLines.push(`- Rationale: ${cue.rationale}`);
      guideLines.push(`\n**Music Generation Prompt:**\n\`\`\`\n${cue.prompt}\n\`\`\``);

      if (cue.audioUrl) {
        // audioUrl = /api/audio/filename.mp3
        const filename = path.basename(cue.audioUrl);
        const srcPath = path.join(projectBgmDir(projectId), filename);
        if (fs.existsSync(srcPath)) {
          const zipName = `bgm/cue${String(cue.cueNumber).padStart(2, "0")}_${sanitize(cue.title)}.mp3`;
          entries.push({ srcPath, zipName });
          guideLines.push(`- ไฟล์เสียง: ${zipName}`);
        }
      }
      guideLines.push("");
    }
  }

  // 3. Dialogue audio (ElevenLabs)
  for (const scene of scenes) {
    const sceneCode = scene.sceneCode as string;
    const dialogueDir = path.join(projectDialogueDir(projectId), String(scene._id));
    if (!fs.existsSync(dialogueDir)) continue;
    const files = fs.readdirSync(dialogueDir).filter(f => f.endsWith(".mp3"));
    if (!files.length) continue;
    for (const file of files.sort()) {
      entries.push({
        srcPath: path.join(dialogueDir, file),
        zipName: `dialogue/${sceneCode}/${file}`,
      });
    }
  }

  // 3b. Dialogue prompts and production metadata
  const dialoguePromptEntries: { name: string; content: string }[] = [];
  const dialogueProduction = await getEpisodeDialogueProduction(episodeId);
  dialoguePromptEntries.push({
    name: "dialogue/prompts/episode-dialogue.json",
    content: JSON.stringify(dialogueProduction, null, 2),
  });
  for (const productionScene of dialogueProduction.scenes) {
    if (!productionScene.dialogue.lines.length && !productionScene.voiceover.lines.length) continue;
    const lines = [`# ${productionScene.sceneCode} — ${productionScene.title}`, "", "## Dialogue", ""];
    if (!productionScene.dialogue.scripts.length) lines.push("_(ไม่มีบทสนทนา)_", "");
    for (const script of productionScene.dialogue.scripts) {
      lines.push(`### ${script.speakerName}`, `- Voice ID: ${script.voiceId ?? "NOT SET"}`,
        `- Available tags: ${script.availableTags.join(", ") || "none"}`, "", "```text", script.prompt, "```", "");
    }
    if (productionScene.voiceover.lines.length) {
      lines.push("## Voiceover", `- Narrator Voice ID: ${productionScene.voiceover.narratorVoiceId ?? "NOT SET"}`,
        "", "```text", productionScene.voiceover.prompt, "```", "");
    }
    dialoguePromptEntries.push({ name: `dialogue/prompts/${productionScene.sceneCode}.md`, content: lines.join("\n") });
  }

  // 4. Subtitles
  let srtText: string | undefined;
  try {
    const subtitleScenes = scenes.map(sc => ({
      sceneCode: sc.sceneCode,
      clips: (sc.clips ?? []).map((c: any) => ({
        clipCode: c.clipCode,
        durationSec: c.durationSec,
        videoPrompt: c.videoPrompt,
        stale: c.stale,
      })),
    }));
    const result = buildEpisodeSubtitles(subtitleScenes);
    srtText = result.text;
  } catch {
    // subtitle ไม่พร้อม — ข้ามไป
  }

  // 5. Guide
  guideLines.push("## วิธีใช้งาน");
  guideLines.push("1. **videos/** — นำวิดีโอแต่ละ scene ไปตัดต่อตามลำดับ sceneCode");
  guideLines.push("2. **bgm/** — วาง BGM cue ตาม startSec–endSec ที่ระบุในไฟล์นี้");
  guideLines.push("3. **dialogue/** — วางเสียงพากย์ให้ตรงกับ shot timing ใน Video Prompt");
  guideLines.push("4. **subtitles/** — import .srt เข้า video editor ได้เลย");
  guideLines.push("");
  guideLines.push("## Prompt Reference");
  for (const scene of scenes) {
    const clip = (scene.clips ?? []).find((c: any) => !c.stale && c.videoPrompt);
    if (!clip) continue;
    guideLines.push(`### ${scene.sceneCode} — Video Prompt (v${clip.promptVersion ?? 1})`);
    guideLines.push("```");
    guideLines.push(clip.videoPrompt);
    guideLines.push("```");
    guideLines.push("");
  }

  // ---- Build ZIP ----
  const output2 = fs.createWriteStream(zipPath);
  const archive2 = new ZipArchive({ zlib: { level: 6 } });

  await new Promise<void>((resolve, reject) => {
    output2.on("close", resolve);
    archive2.on("error", reject);
    archive2.pipe(output2);

    for (const entry of entries) {
      if (fs.existsSync(entry.srcPath)) {
        archive2.file(entry.srcPath, { name: entry.zipName });
      }
    }
    for (const entry of dialoguePromptEntries) archive2.append(entry.content, { name: entry.name });

    archive2.append(guideLines.join("\n"), { name: "guide.md" });

    if (srtText) {
      archive2.append(srtText, { name: `subtitles/${epCode}.srt` });
    }

    archive2.finalize();
  });

  const exportedAt = new Date();
  if (packagedOutputs.length) {
    await GenerationTask.bulkWrite(packagedOutputs.map(({ taskId, outputIndex }) => ({
      updateOne: {
        filter: { _id: taskId },
        update: { $set: { [`outputs.${outputIndex}.packageExportedAt`]: exportedAt } },
      },
    })));
  }

  await markProjectCacheForCleanup(projectId);

  return zipPath;
}
