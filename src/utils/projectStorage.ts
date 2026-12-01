import path from "node:path";
import { config } from "../config/index.js";

export const projectStorageRoot = (projectId: string) => path.join(config.dataDir, "projects", projectId);
export const projectImagesDir = (projectId: string) => path.join(projectStorageRoot(projectId), "images");
export const projectReferenceImagesDir = (projectId: string) => path.join(projectImagesDir(projectId), "references");
export const projectAudioDir = (projectId: string) => path.join(projectStorageRoot(projectId), "audio");
export const projectVoiceReferencesDir = (projectId: string) => path.join(projectAudioDir(projectId), "voice-references");
export const characterVoiceReferenceDir = (projectId: string, characterId: string) => path.join(projectVoiceReferencesDir(projectId), characterId);
export const projectDialogueDir = (projectId: string) => path.join(projectAudioDir(projectId), "dialogue");
export const sceneDialogueDir = (projectId: string, sceneId: string) => path.join(projectDialogueDir(projectId), sceneId);
export const projectBgmDir = (projectId: string) => path.join(projectAudioDir(projectId), "bgm");
export const projectVideosDir = (projectId: string) => path.join(projectStorageRoot(projectId), "videos");
export const projectRunningHubDir = (projectId: string) => path.join(projectVideosDir(projectId), "runninghub");
export const runningHubTaskDir = (projectId: string, taskId: string) => path.join(projectRunningHubDir(projectId), taskId);
export const projectManifestsDir = (projectId: string) => path.join(projectStorageRoot(projectId), "manifests");
export const projectExportsDir = (projectId: string) => path.join(projectStorageRoot(projectId), "exports");
export const projectCacheDir = (projectId: string) => path.join(projectStorageRoot(projectId), "cache");
export const projectRunningHubCacheDir = (projectId: string, taskId: string) =>
  path.join(projectCacheDir(projectId), "runninghub", taskId);

export const projectStorageRelative = (projectId: string, ...parts: string[]) =>
  path.posix.join("projects", projectId, ...parts);

export const projectStoragePath = (relative: string) => path.join(config.dataDir, relative);
