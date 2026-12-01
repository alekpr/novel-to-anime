import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  clearProjectWorkspace, configureProjectWorkspace, ProjectWorkspaceError,
  projectWorkspaceStatus, saveClipToProjectWorkspace, saveEpisodeBgmToProjectWorkspace,
} from "../services/projectWorkspace.service.js";
import { RunningHubError } from "../services/runningHub.service.js";
import { projectVideoStorageStatus } from "../services/videoStorageCleanup.service.js";

function respond(reply: FastifyReply, error: unknown) {
  if (error instanceof ProjectWorkspaceError || error instanceof RunningHubError) {
    return reply.code(error.statusCode).send({ error: error.message });
  }
  throw error;
}

export async function projectWorkspaceRoutes(app: FastifyInstance) {
  app.get("/projects/:id/storage-status", async (req, reply) => {
    const projectId = (req.params as { id: string }).id;
    if (!/^[a-f0-9]{24}$/i.test(projectId)) return reply.code(400).send({ error: "รหัสโปรเจกต์ไม่ถูกต้อง" });
    return projectVideoStorageStatus(projectId);
  });

  app.get("/projects/:id/workspace", async (req, reply) => {
    try { return await projectWorkspaceStatus((req.params as { id: string }).id); }
    catch (error) { return respond(reply, error); }
  });

  app.put("/projects/:id/workspace", async (req, reply) => {
    const body = z.object({ path: z.string().trim().min(1).max(4_096) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "กรุณาระบุ path ของโฟลเดอร์งาน" });
    try { return await configureProjectWorkspace((req.params as { id: string }).id, body.data.path); }
    catch (error) { return respond(reply, error); }
  });

  app.delete("/projects/:id/workspace", async (req, reply) => {
    try { return await clearProjectWorkspace((req.params as { id: string }).id); }
    catch (error) { return respond(reply, error); }
  });

  app.post("/scenes/:sceneId/clips/:clipCode/save-footage", async (req, reply) => {
    const query = z.object({ index: z.coerce.number().int().positive().default(1) }).safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: "video index ไม่ถูกต้อง" });
    const { sceneId, clipCode } = req.params as { sceneId: string; clipCode: string };
    try { return await saveClipToProjectWorkspace(sceneId, clipCode, query.data.index); }
    catch (error) { return respond(reply, error); }
  });

  app.post("/episodes/:id/save-bgm", async (req, reply) => {
    const query = z.object({ cue: z.coerce.number().int().positive().optional() }).safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: "cue number ไม่ถูกต้อง" });
    try { return await saveEpisodeBgmToProjectWorkspace((req.params as { id: string }).id, query.data.cue); }
    catch (error) { return respond(reply, error); }
  });
}
