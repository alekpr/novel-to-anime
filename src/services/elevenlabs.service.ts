import { ElevenLabsClient } from "@elevenlabs/elevenlabs-js";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { isObjectIdOrHexString, Types } from "mongoose";
import { config } from "../config/index.js";
import { Character } from "../models/Character.js";
import { Scene } from "../models/Scene.js";
import { Shot } from "../models/Shot.js";
import { Episode } from "../models/Episode.js";
import { sceneDialogueDir } from "../utils/projectStorage.js";

function client() {
  if (!config.elevenLabs.apiKey) throw new Error("กรุณาตั้งค่า ELEVENLABS_API_KEY ใน .env ก่อน");
  return new ElevenLabsClient({ apiKey: config.elevenLabs.apiKey });
}

export async function listElevenLabsVoices() {
  if (!config.elevenLabs.apiKey) throw new Error("กรุณาตั้งค่า ELEVENLABS_API_KEY ใน .env ก่อน");
  const el = new ElevenLabsClient({ apiKey: config.elevenLabs.apiKey });
  try {
    const res = await el.voices.getAll();
    return res.voices.map(v => ({
      voiceId: v.voiceId, name: v.name, category: v.category,
      previewUrl: v.previewUrl, labels: v.labels,
    }));
  } catch (e: any) {
    // voices_read permission ไม่มี — return empty list แทน throw
    if (e?.statusCode === 401 || e?.status === 401) return [];
    throw e;
  }
}

export async function setCharacterVoiceId(characterId: string, voiceId: string) {
  if (!isObjectIdOrHexString(characterId)) throw new Error("ไม่พบตัวละคร");
  const char = await Character.findByIdAndUpdate(
    characterId,
    { $set: { "voice.elevenLabsVoiceId": voiceId || null } },
    { new: true }
  ).lean();
  if (!char) throw new Error("ไม่พบตัวละคร");
  return char;
}

type DialogueLine = {
  lineIndex: number;
  shotNum: number;
  startSec: number;
  endSec: number;
  speakerName: string;
  speakerId: string;
  voiceId: string;
  text: string;
  tone?: string;
  availableTags: string[];
  filePath?: string;
};

export function dialoguePromptLine(line: Pick<DialogueLine, "shotNum" | "startSec" | "endSec" | "text" | "tone" | "availableTags">) {
  const tag = line.tone?.trim() || line.availableTags[0] || "calm";
  return `// Shot ${line.shotNum} (${line.startSec.toFixed(1)}s–${line.endSec.toFixed(1)}s)\n[${tag}]${line.text}[/${tag}]<break time="0.5s" />`;
}

export async function getSceneDialogueLines(sceneId: string): Promise<{
  lines: DialogueLine[];
  speakers: { name: string; voiceId: string | null; availableTags: string[] }[];
}> {
  if (!isObjectIdOrHexString(sceneId)) throw new Error("ไม่พบซีน");

  const scene = await Scene.findById(sceneId).select("projectId sceneCode title").lean();
  if (!scene) throw new Error("ไม่พบซีน");

  const shots = await Shot.find({ sceneId })
    .sort({ order: 1 })
    .populate("dialogue.speakerId", "name")
    .lean() as any[];

  let cursor = 0;
  const lines: DialogueLine[] = [];
  const speakerIds = new Set<string>();

  for (const shot of shots) {
    const start = +cursor.toFixed(3);
    const end = +(cursor + shot.durationSec).toFixed(3);
    cursor = end;
    for (const d of shot.dialogue ?? []) {
      if (!d.lineTh?.trim()) continue;
      const name = d.speakerId?.name ?? "Unknown";
      const id = d.speakerId?._id?.toString() ?? "";
      if (id) speakerIds.add(id);
      lines.push({ lineIndex: lines.length + 1, shotNum: shot.order, startSec: start, endSec: end, speakerName: name, speakerId: id, voiceId: "", text: d.lineTh.trim(), tone: d.tone, availableTags: [] });
    }
  }

  if (!lines.length) return { lines: [], speakers: [] };

  const chars = await Character.find(
    { _id: { $in: [...speakerIds].map(id => new Types.ObjectId(id)) } },
    { name: 1, "voice.elevenLabsVoiceId": 1, "voice.audioLines": 1 }
  ).lean() as any[];

  const charMap = new Map(chars.map((c: any) => [c.name, c.voice]));
  for (const line of lines) {
    const v = charMap.get(line.speakerName) as any;
    line.voiceId = v?.elevenLabsVoiceId ?? "";
    line.availableTags = (v?.audioLines ?? []).map((a: any) => a.tag);
  }

  const existing = new Set(await readdir(sceneDialogueDir(String(scene.projectId), sceneId)).catch(() => []));
  for (const line of lines) {
    const filename = `shot${String(line.shotNum).padStart(3, "0")}-line${String(line.lineIndex).padStart(3, "0")}.mp3`;
    const legacy = `shot${String(line.shotNum).padStart(3, "0")}-${line.speakerName.replace(/[^a-zA-Z0-9]/g, "_")}.mp3`;
    const stored = existing.has(filename) ? filename : existing.has(legacy) ? legacy : undefined;
    if (stored) line.filePath = `/api/elevenlabs/audio/${sceneId}/${stored}`;
  }

  const speakers = [...new Set(lines.map(l => l.speakerName))].map(name => {
    const v = charMap.get(name) as any;
    return { name, voiceId: v?.elevenLabsVoiceId ?? null, availableTags: (v?.audioLines ?? []).map((a: any) => a.tag) };
  });

  return { lines, speakers };
}

export async function generateSceneAudio(
  sceneId: string,
  _dataDir: string,
  options?: { stability?: number; similarityBoost?: number; style?: number; force?: boolean }
): Promise<{ lineIndex: number; speakerName: string; shotNum: number; text: string; prompt: string; filePath: string }[]> {
  if (!isObjectIdOrHexString(sceneId)) throw new Error("ไม่พบซีน");
  const scene = await Scene.findById(sceneId).select("projectId").lean();
  if (!scene) throw new Error("ไม่พบซีน");
  const { lines } = await getSceneDialogueLines(sceneId);
  if (!lines.length) throw new Error("ไม่มีบทสนทนาในซีนนี้");

  const pendingLines = options?.force ? lines : lines.filter(line => !line.filePath);
  if (!pendingLines.length) return [];
  const missing = pendingLines.filter(l => !l.voiceId).map(l => l.speakerName);
  if (missing.length) throw new Error(`ตัวละครต่อไปนี้ยังไม่ได้ตั้ง ElevenLabs Voice ID: ${[...new Set(missing)].join(", ")}`);
  const el = client();

  const outDir = sceneDialogueDir(String(scene.projectId), sceneId);
  await mkdir(outDir, { recursive: true });

  const results: { lineIndex: number; speakerName: string; shotNum: number; text: string; prompt: string; filePath: string }[] = [];

  for (const line of pendingLines) {
    const filename = `shot${String(line.shotNum).padStart(3, "0")}-line${String(line.lineIndex).padStart(3, "0")}.mp3`;
    const filePath = path.join(outDir, filename);

    const stream = await el.textToSpeech.convert(line.voiceId, {
      text: line.text,
      modelId: "eleven_v4",
      outputFormat: "mp3_44100_128",
      voiceSettings: {
        stability: options?.stability ?? 0.5,
        similarityBoost: options?.similarityBoost ?? 0.75,
        style: options?.style ?? 0.3,
        useSpeakerBoost: true,
      },
    });

    const chunks: Buffer[] = [];
    for await (const chunk of stream as AsyncIterable<Buffer>) chunks.push(chunk);
    await writeFile(filePath, Buffer.concat(chunks));
    results.push({ lineIndex: line.lineIndex, speakerName: line.speakerName, shotNum: line.shotNum, text: line.text,
      prompt: dialoguePromptLine(line), filePath: `/api/elevenlabs/audio/${sceneId}/${filename}` });
  }

  return results;
}

export async function getSceneVoiceoverLines(sceneId: string): Promise<{
  lines: { shotNum: number; startSec: number; endSec: number; text: string; filePath?: string }[];
  narratorVoiceId: string | null;
}> {
  if (!isObjectIdOrHexString(sceneId)) throw new Error("ไม่พบซีน");

  const scene = await Scene.findById(sceneId).select("projectId").lean() as any;
  if (!scene) throw new Error("ไม่พบซีน");

  const shots = await Shot.find({ sceneId }).sort({ order: 1 }).lean() as any[];

  let cursor = 0;
  const lines: { shotNum: number; startSec: number; endSec: number; text: string; filePath?: string }[] = [];

  for (const shot of shots) {
    const start = +cursor.toFixed(3);
    const end = +(cursor + shot.durationSec).toFixed(3);
    cursor = end;
    if (shot.narration?.trim()) {
      lines.push({ shotNum: shot.order, startSec: start, endSec: end, text: shot.narration.trim() });
    }
  }

  // ดึง narrator voice จาก project settings หรือ fallback ไปใช้ elevenLabsVoiceId ของตัวละครหลัก
  const project = await import("../models/Project.js").then(m =>
    m.Project.findById(scene.projectId).select("narratorVoiceId").lean()
  ) as any;

  let narratorVoiceId: string | null = project?.narratorVoiceId ?? null;
  if (!narratorVoiceId) {
    const { Character } = await import("../models/Character.js");
    const mainChar = await Character.findOne(
      { projectId: scene.projectId, status: "approved", "voice.elevenLabsVoiceId": { $exists: true, $nin: [null, ""] } },
      { "voice.elevenLabsVoiceId": 1 }
    ).lean() as any;
    narratorVoiceId = mainChar?.voice?.elevenLabsVoiceId ?? null;
  }

  const existing = new Set(await readdir(sceneDialogueDir(String(scene.projectId), sceneId)).catch(() => []));
  for (const line of lines) {
    const filename = `vo_shot${String(line.shotNum).padStart(3, "0")}.mp3`;
    if (existing.has(filename)) line.filePath = `/api/elevenlabs/audio/${sceneId}/${filename}`;
  }

  return { lines, narratorVoiceId };
}

export async function getEpisodeDialogueProduction(episodeId: string) {
  if (!isObjectIdOrHexString(episodeId)) throw new Error("ไม่พบตอน");
  const episode = await Episode.findById(episodeId).select("projectId number title").lean();
  if (!episode) throw new Error("ไม่พบตอน");
  const scenes = await Scene.find({ episodeId }).sort({ order: 1 }).select("sceneCode title voiceoverPurpose").lean() as any[];
  const production = [];
  for (const scene of scenes) {
    const dialogue = await getSceneDialogueLines(String(scene._id));
    const voiceover = await getSceneVoiceoverLines(String(scene._id));
    const missingVoiceIds = dialogue.speakers.filter(speaker => !speaker.voiceId).map(speaker => speaker.name);
    const scripts = dialogue.speakers.map(speaker => ({
      speakerName: speaker.name,
      voiceId: speaker.voiceId,
      availableTags: speaker.availableTags,
      prompt: dialogue.lines.filter(line => line.speakerName === speaker.name).map(dialoguePromptLine).join("\n"),
    }));
    production.push({
      sceneId: String(scene._id), sceneCode: scene.sceneCode, title: scene.title ?? "",
      dialogue: {
        ...dialogue, scripts, missingVoiceIds,
        readyToGenerate: dialogue.lines.length > 0 && missingVoiceIds.length === 0,
        generatedAudioCount: dialogue.lines.filter(line => line.filePath).length,
      },
      voiceover: {
        ...voiceover,
        readyToGenerate: voiceover.lines.length > 0 && !!voiceover.narratorVoiceId,
        generatedAudioCount: voiceover.lines.filter(line => line.filePath).length,
        prompt: voiceover.lines.map(line => `// Shot ${line.shotNum} (${line.startSec.toFixed(1)}s–${line.endSec.toFixed(1)}s)\n${line.text}`).join("\n"),
      },
    });
  }
  const dialogueScenes = production.filter(scene => scene.dialogue.lines.length > 0);
  const voiceoverScenes = production.filter(scene => scene.voiceover.lines.length > 0);
  return {
    episode: { id: String(episode._id), projectId: String(episode.projectId), number: episode.number, title: episode.title },
    summary: {
      sceneCount: production.length,
      dialogueSceneCount: dialogueScenes.length,
      voiceoverSceneCount: voiceoverScenes.length,
      readyDialogueSceneCount: dialogueScenes.filter(scene => scene.dialogue.readyToGenerate).length,
      readyVoiceoverSceneCount: voiceoverScenes.filter(scene => scene.voiceover.readyToGenerate).length,
      missingVoiceIds: [...new Set(dialogueScenes.flatMap(scene => scene.dialogue.missingVoiceIds))],
    },
    scenes: production,
  };
}

export async function generateEpisodeDialogueAudio(
  episodeId: string,
  options?: { stability?: number; similarityBoost?: number; style?: number; includeVoiceover?: boolean; force?: boolean },
) {
  const status = await getEpisodeDialogueProduction(episodeId);
  const missingForPending = [...new Set(status.scenes.flatMap(scene => scene.dialogue.lines
    .filter(line => (options?.force || !line.filePath) && !line.voiceId)
    .map(line => line.speakerName)))];
  if (missingForPending.length) {
    throw new Error(`ตัวละครต่อไปนี้ยังไม่ได้ตั้ง ElevenLabs Voice ID: ${missingForPending.join(", ")}`);
  }
  const unreadyVoiceover = options?.includeVoiceover
    ? status.scenes.filter(scene => scene.voiceover.lines.some(line => options.force || !line.filePath) && !scene.voiceover.narratorVoiceId)
    : [];
  if (unreadyVoiceover.length) {
    throw new Error(`ยังไม่ได้ตั้ง Narrator Voice ID สำหรับ voiceover: ${unreadyVoiceover.map(scene => scene.sceneCode).join(", ")}`);
  }
  const settings = { stability: options?.stability, similarityBoost: options?.similarityBoost, style: options?.style, force: options?.force };
  const results = [];
  for (const scene of status.scenes) {
    const dialogue = scene.dialogue.lines.length
      ? await generateSceneAudio(scene.sceneId, config.dataDir, settings) : [];
    const voiceover = options?.includeVoiceover && scene.voiceover.lines.length
      ? await generateVoiceoverAudio(scene.sceneId, config.dataDir, settings) : [];
    if (dialogue.length || voiceover.length) results.push({ sceneId: scene.sceneId, sceneCode: scene.sceneCode, dialogue, voiceover });
  }
  return { episodeId, generatedSceneCount: results.length, results };
}

export async function generateVoiceoverAudio(
  sceneId: string,
  _dataDir: string,
  options?: { stability?: number; similarityBoost?: number; style?: number; force?: boolean }
): Promise<{ shotNum: number; text: string; filePath: string }[]> {
  if (!isObjectIdOrHexString(sceneId)) throw new Error("ไม่พบซีน");
  const scene = await Scene.findById(sceneId).select("projectId").lean();
  if (!scene) throw new Error("ไม่พบซีน");
  const { lines, narratorVoiceId } = await getSceneVoiceoverLines(sceneId);
  if (!lines.length) throw new Error("ไม่มี voiceover ในซีนนี้");
  if (!narratorVoiceId) throw new Error("กรุณาตั้งค่า Narrator Voice ID ในการตั้งค่าโปรเจกต์ก่อน");
  const pendingLines = options?.force ? lines : lines.filter(line => !line.filePath);
  if (!pendingLines.length) return [];
  const el = client();

  const outDir = sceneDialogueDir(String(scene.projectId), sceneId);
  await mkdir(outDir, { recursive: true });

  const results: { shotNum: number; text: string; filePath: string }[] = [];

  for (const line of pendingLines) {
    const filename = `vo_shot${String(line.shotNum).padStart(3, "0")}.mp3`;
    const filePath = path.join(outDir, filename);

    const stream = await el.textToSpeech.convert(narratorVoiceId, {
      text: line.text,
      modelId: "eleven_v4",
      outputFormat: "mp3_44100_128",
      voiceSettings: {
        stability: options?.stability ?? 0.6,
        similarityBoost: options?.similarityBoost ?? 0.75,
        style: options?.style ?? 0.2,
        useSpeakerBoost: true,
      },
    });

    const chunks: Buffer[] = [];
    for await (const chunk of stream as AsyncIterable<Buffer>) chunks.push(chunk);
    await writeFile(filePath, Buffer.concat(chunks));
    results.push({ shotNum: line.shotNum, text: line.text, filePath: `/api/elevenlabs/audio/${sceneId}/${filename}` });
  }

  return results;
}
