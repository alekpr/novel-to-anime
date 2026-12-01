import { constants } from "node:fs";
import { access, copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isObjectIdOrHexString } from "mongoose";
import { Episode } from "../models/Episode.js";
import { Project } from "../models/Project.js";
import { Scene } from "../models/Scene.js";
import { GenerationTask } from "../models/GenerationTask.js";
import { buildEpisodeSubtitles, SubtitleExportError, type SubtitleScene } from "../utils/episodeSubtitles.js";
import { latestRunningHubVideo, runningHubFootageFile } from "./runningHubVideo.service.js";
import { projectBgmDir } from "../utils/projectStorage.js";

export class ProjectWorkspaceError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message); }
}

function safeWorkspacePath(input: string) {
  const resolved = path.resolve(input);
  if (!path.isAbsolute(input) || resolved === path.parse(resolved).root) {
    throw new ProjectWorkspaceError(400, "กรุณาระบุ absolute path ของโฟลเดอร์งาน โดยห้ามใช้รากของไดรฟ์");
  }
  return resolved;
}

export async function configureProjectWorkspace(projectId: string, input: string) {
  if (!isObjectIdOrHexString(projectId)) throw new ProjectWorkspaceError(400, "รหัสโปรเจกต์ไม่ถูกต้อง");
  const workspacePath = safeWorkspacePath(input);
  const project = await Project.findById(projectId).select("+workspacePath");
  if (!project) throw new ProjectWorkspaceError(404, "ไม่พบโปรเจกต์");
  try {
    await mkdir(path.join(workspacePath, "Images"), { recursive: true });
    await mkdir(path.join(workspacePath, "Footages"), { recursive: true });
    await access(path.join(workspacePath, "Footages"), constants.R_OK | constants.W_OK);
  } catch {
    throw new ProjectWorkspaceError(422, "สร้างหรือเขียนโฟลเดอร์งานไม่ได้ กรุณาตรวจ path และสิทธิ์ของโฟลเดอร์");
  }
  project.workspacePath = workspacePath;
  await project.save();
  return { configured: true, path: workspacePath, images: path.join(workspacePath, "Images"), footages: path.join(workspacePath, "Footages") };
}

export async function projectWorkspaceStatus(projectId: string) {
  if (!isObjectIdOrHexString(projectId)) throw new ProjectWorkspaceError(400, "รหัสโปรเจกต์ไม่ถูกต้อง");
  const project = await Project.findById(projectId).select("+workspacePath").lean();
  if (!project) throw new ProjectWorkspaceError(404, "ไม่พบโปรเจกต์");
  const workspacePath = project.workspacePath;
  return workspacePath
    ? { configured: true, path: workspacePath, images: path.join(workspacePath, "Images"), footages: path.join(workspacePath, "Footages") }
    : { configured: false };
}

export async function clearProjectWorkspace(projectId: string) {
  if (!isObjectIdOrHexString(projectId)) throw new ProjectWorkspaceError(400, "รหัสโปรเจกต์ไม่ถูกต้อง");
  const project = await Project.findByIdAndUpdate(projectId, { $unset: { workspacePath: "" } });
  if (!project) throw new ProjectWorkspaceError(404, "ไม่พบโปรเจกต์");
  return { configured: false };
}

function safeName(value: string) {
  return value.replace(/[^a-z0-9_-]/gi, "-").replace(/-+/g, "-") || "Video";
}

async function saveEpisodeSubtitle(episodeId: string, footages: string) {
  const episode = await Episode.findById(episodeId).select("number").lean();
  if (!episode) throw new ProjectWorkspaceError(404, "ไม่พบตอนของคลิปนี้");
  const scenes = await Scene.find({ episodeId }).sort({ order: 1, _id: 1 })
    .select("sceneCode clips.clipCode clips.durationSec clips.stale clips.videoPrompt").lean<SubtitleScene[]>();
  const result = buildEpisodeSubtitles(scenes);
  const filename = `EP${String(episode.number).padStart(2, "0")}-subtitles.srt`;
  const destination = path.join(footages, filename);
  const partial = `${destination}.partial`;
  await writeFile(partial, result.text, "utf8");
  await rename(partial, destination);
  return { path: destination, cueCount: result.cueCount };
}

export async function saveClipToProjectWorkspace(sceneId: string, clipCode: string, index = 1) {
  if (!isObjectIdOrHexString(sceneId) || !Number.isSafeInteger(index) || index < 1) {
    throw new ProjectWorkspaceError(400, "รหัสซีนหรือ video index ไม่ถูกต้อง");
  }
  const scene = await Scene.findById(sceneId).select("projectId episodeId sceneCode clips.clipCode").lean<{
    projectId: unknown; episodeId: unknown; sceneCode: string; clips: { clipCode: string }[];
  }>();
  if (!scene || !scene.clips.some(clip => clip.clipCode === clipCode)) throw new ProjectWorkspaceError(404, "ไม่พบคลิป");
  const workspace = await projectWorkspaceStatus(String(scene.projectId));
  if (!workspace.configured || !workspace.footages) throw new ProjectWorkspaceError(409, "กำหนดโฟลเดอร์งานด้วย workspace set ก่อนบันทึกวิดีโอ");

  const job = await latestRunningHubVideo(sceneId, clipCode);
  if (!job) throw new ProjectWorkspaceError(404, "ยังไม่มีงาน RunningHub สำหรับคลิปนี้");
  if (job.status !== "succeeded") throw new ProjectWorkspaceError(409, `งาน RunningHub ยังไม่พร้อมบันทึก (สถานะ ${job.status})`);
  const source = await runningHubFootageFile(job.id, index);
  const suffix = index > 1 ? `-${String(index).padStart(2, "0")}` : "";
  const destination = path.join(workspace.footages, `${safeName(clipCode)}${suffix}.mp4`);
  const partial = `${destination}.partial`;
  try {
    await copyFile(source, partial);
    await rename(partial, destination);
    const saved = await GenerationTask.updateOne(
      { _id: job.id, [`outputs.${index - 1}.type`]: "video" },
      { $set: { [`outputs.${index - 1}.workspaceSavedAt`]: new Date() } },
    );
    if (!saved.matchedCount) throw new Error("Video output metadata not found");
  } catch {
    await rm(partial, { force: true }).catch(() => {});
    throw new ProjectWorkspaceError(500, "บันทึกวิดีโอลง Footages ไม่สำเร็จ");
  }

  let subtitle: { path: string; cueCount: number } | undefined;
  let subtitleError: string | undefined;
  try {
    subtitle = await saveEpisodeSubtitle(String(scene.episodeId), workspace.footages);
  } catch (error) {
    subtitleError = error instanceof SubtitleExportError ? error.message : "สร้างไฟล์ซับไตเติลไม่สำเร็จ";
  }
  return { projectId: String(scene.projectId), sceneId, clipCode, jobId: job.id, video: { path: destination, index }, subtitle, subtitleError };
}

type StoredBgmCue = { cueNumber: number; title: string; audioUrl?: string };

export async function saveEpisodeBgmToProjectWorkspace(episodeId: string, onlyCue?: number) {
  if (!isObjectIdOrHexString(episodeId) || (onlyCue !== undefined && (!Number.isSafeInteger(onlyCue) || onlyCue < 1))) {
    throw new ProjectWorkspaceError(400, "รหัสตอนหรือ cue number ไม่ถูกต้อง");
  }
  const episode = await Episode.findById(episodeId).select("projectId number bgmAnalysis").lean<{
    projectId: unknown; number: number; bgmAnalysis?: { cues?: StoredBgmCue[] } | null;
  }>();
  if (!episode) throw new ProjectWorkspaceError(404, "ไม่พบตอน");
  const workspace = await projectWorkspaceStatus(String(episode.projectId));
  if (!workspace.configured || !workspace.footages) throw new ProjectWorkspaceError(409, "กำหนดโฟลเดอร์งานด้วย workspace set ก่อนบันทึก BGM");
  const cues = (episode.bgmAnalysis?.cues ?? []).filter(cue => onlyCue === undefined || cue.cueNumber === onlyCue);
  if (!cues.length) throw new ProjectWorkspaceError(404, onlyCue ? `ไม่พบ BGM cue ${onlyCue}` : "ยังไม่มี BGM analysis สำหรับตอนนี้");

  const directory = path.join(workspace.footages, "BGM");
  await mkdir(directory, { recursive: true });
  const saved: { cueNumber: number; path: string }[] = [];
  const skipped: { cueNumber: number; reason: string }[] = [];
  for (const cue of cues) {
    const match = /^\/api\/(?:projects\/[a-f0-9]{24}\/audio\/bgm|audio)\/([\w.-]+\.mp3)$/i.exec(cue.audioUrl ?? "");
    if (!match || path.basename(match[1]) !== match[1]) {
      skipped.push({ cueNumber: cue.cueNumber, reason: cue.audioUrl ? "รองรับการบันทึกไฟล์เสียงที่สร้างในแอปเท่านั้น" : "cue นี้ยังไม่มี audio" });
      continue;
    }
    const source = path.join(projectBgmDir(String(episode.projectId)), match[1]);
    const destination = path.join(directory, `EP${String(episode.number).padStart(2, "0")}-Cue${String(cue.cueNumber).padStart(2, "0")}-${safeName(cue.title)}.mp3`);
    const partial = `${destination}.partial`;
    try {
      await access(source, constants.R_OK);
      await copyFile(source, partial);
      await rename(partial, destination);
      saved.push({ cueNumber: cue.cueNumber, path: destination });
    } catch {
      await rm(partial, { force: true }).catch(() => {});
      skipped.push({ cueNumber: cue.cueNumber, reason: "ไม่พบหรืออ่านไฟล์เสียงต้นฉบับไม่ได้" });
    }
  }
  return { projectId: String(episode.projectId), episodeId, directory, saved, skipped };
}
