import { FastifyInstance } from "fastify";
import { isObjectIdOrHexString } from "mongoose";
import { z } from "zod";
import { Character } from "../models/Character.js";
import { Project } from "../models/Project.js";
import { PropObject } from "../models/PropObject.js";
import { ProjectActivityError, withProjectActivity } from "../services/projectLifecycle.service.js";

const PropCategory = z.enum(["weapon", "artifact", "clothing", "document", "container", "tool", "food", "vehicle", "other"]);
const CreatePropBody = z.object({
  name: z.string().trim().min(1, "กรุณากรอกชื่อสิ่งของ").max(200),
  aliases: z.array(z.string().trim().min(1).max(200)).default([]).transform(values => [...new Set(values)]),
  category: PropCategory.default("other"),
  description: z.string().trim().max(5000).default(""),
  visualPrompt: z.string().trim().max(10000).default(""),
  significance: z.string().trim().max(5000).default(""),
  ownedBy: z.array(z.string().refine(isObjectIdOrHexString, "รหัสเจ้าของไม่ถูกต้อง")).default([])
    .transform(values => [...new Set(values)]),
  episodes: z.array(z.number().int().positive().safe()).default([])
    .transform(values => [...new Set(values)].sort((a, b) => a - b)),
  status: z.enum(["draft", "approved"]).default("draft"),
}).strict();

export async function propRoutes(app: FastifyInstance) {
  app.post("/projects/:projectId/props", async (req, reply) => {
    const { projectId } = req.params as { projectId: string };
    if (!isObjectIdOrHexString(projectId)) return reply.code(400).send({ error: "รหัสโปรเจกต์ไม่ถูกต้อง" });
    const parsed = CreatePropBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0].message });
    if (!await Project.exists({ _id: projectId })) return reply.code(404).send({ error: "ไม่พบโปรเจกต์" });
    if (parsed.data.ownedBy.length) {
      const owners = await Character.countDocuments({ _id: { $in: parsed.data.ownedBy }, projectId });
      if (owners !== parsed.data.ownedBy.length) {
        return reply.code(400).send({ error: "มีเจ้าของสิ่งของที่ไม่พบหรือไม่ได้อยู่ในโปรเจกต์นี้" });
      }
    }
    try {
      const prop = await withProjectActivity(projectId, () => PropObject.create({ projectId, ...parsed.data }));
      return reply.code(201).send(prop);
    } catch (error) {
      if (error instanceof ProjectActivityError) return reply.code(error.statusCode).send({ error: error.message });
      if (error && typeof error === "object" && "code" in error && error.code === 11000) {
        return reply.code(409).send({ error: "ชื่อสิ่งของนี้มีอยู่แล้วในโปรเจกต์" });
      }
      throw error;
    }
  });

  // List props for a project
  app.get("/projects/:projectId/props", async (req, reply) => {
    const { projectId } = req.params as { projectId: string };
    const props = await PropObject.find({ projectId }).sort({ category: 1, name: 1 }).lean();
    return props;
  });

  // Update a prop
  app.patch("/props/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const prop = await PropObject.findByIdAndUpdate(id, req.body as object, { new: true });
    if (!prop) return reply.code(404).send({ error: "Not found" });
    return prop;
  });

  // Approve a prop
  app.post("/props/:id/approve", async (req, reply) => {
    const { id } = req.params as { id: string };
    const prop = await PropObject.findByIdAndUpdate(id, { status: "approved" }, { new: true });
    if (!prop) return reply.code(404).send({ error: "Not found" });
    return prop;
  });

  // Delete a prop
  app.delete("/props/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    await PropObject.findByIdAndDelete(id);
    return { ok: true };
  });
}
