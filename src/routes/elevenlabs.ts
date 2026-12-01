import type { FastifyInstance } from "fastify";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { config } from "../config/index.js";
import { generateEpisodeDialogueAudio, generateSceneAudio, generateVoiceoverAudio, getEpisodeDialogueProduction, getSceneDialogueLines, getSceneVoiceoverLines, listElevenLabsVoices, setCharacterVoiceId } from "../services/elevenlabs.service.js";
import { Scene } from "../models/Scene.js";
import { sceneDialogueDir } from "../utils/projectStorage.js";

export async function elevenLabsRoutes(app: FastifyInstance) {
  app.addHook("onRequest", async (_req, reply) => { reply.header("Cache-Control", "no-store"); });

  // List available voices
  app.get("/elevenlabs/voices", async (_req, reply) => {
    try {
      return { voices: await listElevenLabsVoices() };
    } catch (e) {
      return reply.code(422).send({ error: (e as Error).message });
    }
  });

  app.get<{ Params: { id: string } }>("/episodes/:id/dialogue-production", async (req, reply) => {
    try {
      return await getEpisodeDialogueProduction(req.params.id);
    } catch (e) {
      return reply.code(422).send({ error: (e as Error).message });
    }
  });

  app.post<{ Params: { id: string }; Body: { stability?: number; similarityBoost?: number; style?: number; includeVoiceover?: boolean; force?: boolean } }>(
    "/episodes/:id/generate-dialogue-audio", async (req, reply) => {
      try {
        return await generateEpisodeDialogueAudio(req.params.id, req.body);
      } catch (e) {
        return reply.code(409).send({ error: (e as Error).message });
      }
    },
  );

  // Set voice ID for a character
  app.post<{ Params: { id: string }; Body: { voiceId: string } }>("/characters/:id/set-elevenlabs-voice", async (req, reply) => {
    try {
      return await setCharacterVoiceId(req.params.id, req.body.voiceId ?? "");
    } catch (e) {
      return reply.code(422).send({ error: (e as Error).message });
    }
  });

  // Get dialogue lines + voice assignments for a scene
  app.get<{ Params: { id: string } }>("/scenes/:id/elevenlabs-lines", async (req, reply) => {
    try {
      return await getSceneDialogueLines(req.params.id);
    } catch (e) {
      return reply.code(422).send({ error: (e as Error).message });
    }
  });

  // Generate audio for all lines in a scene
  app.post<{ Params: { id: string }; Body: { stability?: number; similarityBoost?: number; style?: number; force?: boolean } }>(
    "/scenes/:id/generate-elevenlabs-audio", async (req, reply) => {
      try {
        const results = await generateSceneAudio(req.params.id, config.dataDir, req.body);
        return { results };
      } catch (e) {
        return reply.code(422).send({ error: (e as Error).message });
      }
    }
  );

  // Get voiceover lines for a scene
  app.get<{ Params: { id: string } }>("/scenes/:id/voiceover-lines", async (req, reply) => {
    try {
      return await getSceneVoiceoverLines(req.params.id);
    } catch (e) {
      return reply.code(422).send({ error: (e as Error).message });
    }
  });

  // Generate voiceover audio for a scene
  app.post<{ Params: { id: string }; Body: { stability?: number; similarityBoost?: number; style?: number; force?: boolean } }>(
    "/scenes/:id/generate-voiceover-audio", async (req, reply) => {
      try {
        const results = await generateVoiceoverAudio(req.params.id, config.dataDir, req.body);
        return { results };
      } catch (e) {
        return reply.code(422).send({ error: (e as Error).message });
      }
    }
  );

  // Serve generated audio files
  app.get<{ Params: { sceneId: string; filename: string } }>("/elevenlabs/audio/:sceneId/:filename", async (req, reply) => {
    const { sceneId, filename } = req.params;
    if (!/^[a-f0-9]{24}$/.test(sceneId) || !/^[\w-]+\.mp3$/.test(filename)) {
      return reply.code(400).send({ error: "Invalid path" });
    }
    const scene = await Scene.findById(sceneId).select("projectId").lean();
    if (!scene) return reply.code(404).send({ error: "ไม่พบซีน" });
    const filePath = path.join(sceneDialogueDir(String(scene.projectId), sceneId), filename);
    try {
      const { size } = await stat(filePath);
      return reply.header("Content-Type", "audio/mpeg").header("Content-Length", size).send(createReadStream(filePath));
    } catch {
      return reply.code(404).send({ error: "ไม่พบไฟล์เสียง" });
    }
  });
}
