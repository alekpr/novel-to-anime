import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "../config/index.js";
import { Asset } from "../models/Asset.js";
import { Character } from "../models/Character.js";
import { Episode } from "../models/Episode.js";
import { GenerationTask } from "../models/GenerationTask.js";
import { Project } from "../models/Project.js";
import { Scene } from "../models/Scene.js";
import {
  characterVoiceReferenceDir, projectBgmDir, projectDialogueDir, projectExportsDir,
  projectManifestsDir, projectReferenceImagesDir, projectRunningHubDir, projectStorageRelative, projectVoiceReferencesDir,
} from "../utils/projectStorage.js";

async function exists(filename: string) { return !!await stat(filename).catch(() => undefined); }

async function mergeMove(source: string, destination: string) {
  if (!await exists(source)) return;
  await mkdir(path.dirname(destination), { recursive: true });
  if (!await exists(destination)) {
    await rename(source, destination);
    return;
  }
  await cp(source, destination, { recursive: true, force: false, errorOnExist: false });
}

async function migrateManifests(projectId: string, sceneIds: Set<string>) {
  const legacy = path.join(config.dataDir, "manifests");
  if (!await exists(legacy)) return;
  const folders = await readdir(legacy, { recursive: true, withFileTypes: true });
  for (const entry of folders) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const source = path.join(entry.parentPath, entry.name);
    try {
      const manifest = JSON.parse(await readFile(source, "utf8")) as {
        sceneId?: string; pictures?: Record<string, string>;
        audios?: { charId?: string; file?: string }[];
      };
      if (!manifest.sceneId || !sceneIds.has(manifest.sceneId)) continue;
      for (const [slot, filename] of Object.entries(manifest.pictures ?? {})) {
        if (!filename || !path.isAbsolute(filename) || !await exists(filename)) continue;
        const destination = path.join(projectReferenceImagesDir(projectId), "imported", path.basename(filename));
        await mergeMove(filename, destination);
        manifest.pictures![slot] = destination;
      }
      for (const audio of manifest.audios ?? []) {
        if (!audio.charId || !audio.file) continue;
        const destination = path.join(characterVoiceReferenceDir(projectId, audio.charId), path.basename(audio.file));
        if (path.isAbsolute(audio.file) && await exists(audio.file)) await mergeMove(audio.file, destination);
        audio.file = destination;
      }
      const destination = path.join(projectManifestsDir(projectId), entry.name);
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, JSON.stringify(manifest, null, 2) + "\n");
      await rm(source, { force: true });
    } catch {
      // Ignore unrelated or malformed legacy manifests.
    }
  }
}

async function repairProjectManifests(projectId: string) {
  const directory = projectManifestsDir(projectId);
  if (!await exists(directory)) return;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const filename = path.join(directory, entry.name);
    try {
      const manifest = JSON.parse(await readFile(filename, "utf8")) as {
        pictures?: Record<string, string>; audios?: { charId?: string; file?: string }[];
      };
      let changed = false;
      for (const [slot, current] of Object.entries(manifest.pictures ?? {})) {
        if (!current || await exists(current)) continue;
        const imported = path.join(projectReferenceImagesDir(projectId), "imported", path.basename(current));
        if (await exists(imported)) { manifest.pictures![slot] = imported; changed = true; }
      }
      for (const audio of manifest.audios ?? []) {
        if (!audio.charId || !audio.file || await exists(audio.file)) continue;
        const migrated = path.join(characterVoiceReferenceDir(projectId, audio.charId), path.basename(audio.file));
        if (await exists(migrated)) { audio.file = migrated; changed = true; }
      }
      if (changed) await writeFile(filename, JSON.stringify(manifest, null, 2) + "\n");
    } catch { /* ignore malformed manifest */ }
  }
}

async function migrateLegacyExports(projectId: string) {
  const root = path.join(config.dataDir, "exports");
  if (!await exists(root)) return;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === projectId) continue;
    const directory = path.join(root, entry.name);
    const jsonFiles = (await readdir(directory, { recursive: true, withFileTypes: true }))
      .filter(item => item.isFile() && item.name.endsWith(".json"));
    let matches = false;
    for (const json of jsonFiles) {
      try {
        const value = JSON.parse(await readFile(path.join(json.parentPath, json.name), "utf8")) as { episode?: { projectId?: unknown } };
        if (String(value.episode?.projectId ?? "") === projectId) { matches = true; break; }
      } catch { /* ignore unrelated exports */ }
    }
    if (matches) await mergeMove(directory, path.join(projectExportsDir(projectId), "legacy", entry.name));
  }
}

export async function migrateProjectStorage() {
  const projects = await Project.find().select("_id").lean();
  for (const project of projects) {
    const projectId = String(project._id);
    await Promise.all([
      projectReferenceImagesDir(projectId), projectVoiceReferencesDir(projectId), projectDialogueDir(projectId),
      projectBgmDir(projectId), projectRunningHubDir(projectId), projectManifestsDir(projectId), projectExportsDir(projectId),
    ].map(directory => mkdir(directory, { recursive: true })));

    await mergeMove(path.join(config.dataDir, "assets", projectId, "references"), projectReferenceImagesDir(projectId));
    await mergeMove(path.join(config.dataDir, "assets", projectId, "runninghub"), projectRunningHubDir(projectId));
    await mergeMove(path.join(config.dataDir, "exports", projectId), projectExportsDir(projectId));
    await migrateLegacyExports(projectId);

    const assets = await Asset.find({ projectId, purpose: "reference_image" });
    for (const asset of assets) {
      const filename = path.basename(asset.storageKey || "");
      if (!filename) continue;
      asset.storageKey = projectStorageRelative(projectId, "images", "references", filename);
      await asset.save();
    }

    const characters = await Character.find({ projectId }).select("voice.audioReference");
    for (const character of characters) {
      const charId = String(character._id);
      await mergeMove(path.join(config.dataDir, "assets", "audio-ref", charId), characterVoiceReferenceDir(projectId, charId));
      const current = character.voice?.audioReference;
      if (typeof current === "string" && current) {
        const filename = path.basename(current);
        await Character.updateOne({ _id: character._id }, { $set: {
          "voice.audioReference": projectStorageRelative(projectId, "audio", "voice-references", charId, filename),
        } });
      }
    }

    const scenes = await Scene.find({ projectId }).select("_id").lean();
    const sceneIds = new Set(scenes.map(scene => String(scene._id)));
    for (const sceneId of sceneIds) {
      await mergeMove(path.join(config.dataDir, "assets", "elevenlabs", sceneId), path.join(projectDialogueDir(projectId), sceneId));
    }
    await migrateManifests(projectId, sceneIds);
    await repairProjectManifests(projectId);

    const episodes = await Episode.find({ projectId }).select("bgmAnalysis");
    const episodeIds = new Set(episodes.map(episode => String(episode._id)));
    for (const episode of episodes) {
      const cues = (episode.bgmAnalysis as { cues?: { audioUrl?: string }[] } | null)?.cues ?? [];
      let changed = false;
      for (const cue of cues) {
        const filename = cue.audioUrl ? path.basename(cue.audioUrl) : "";
        if (!filename || !/^ep_[\w-]+\.mp3$/i.test(filename)) continue;
        const source = path.join(config.audioDir, filename);
        const destination = path.join(projectBgmDir(projectId), filename);
        if (await exists(source)) await mergeMove(source, destination);
        cue.audioUrl = `/api/projects/${projectId}/audio/bgm/${filename}`;
        changed = true;
      }
      if (changed) await episode.save();
    }
    if (await exists(config.audioDir)) {
      for (const filename of await readdir(config.audioDir)) {
        const match = /^ep_([a-f0-9]{24})_.+\.mp3$/i.exec(filename);
        if (match && episodeIds.has(match[1])) {
          await mergeMove(path.join(config.audioDir, filename), path.join(projectBgmDir(projectId), filename));
        }
      }
    }

    const tasks = await GenerationTask.find({ projectId, "outputs.url": /^\/generated-videos\// });
    for (const task of tasks) {
      let changed = false;
      for (const output of task.outputs) {
        if (!output.url?.startsWith("/generated-videos/")) continue;
        const filename = path.basename(output.url);
        output.url = `/generated-videos/${projectId}/videos/runninghub/${task._id}/${filename}`;
        changed = true;
      }
      if (changed) await task.save();
    }
  }
}
