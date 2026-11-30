import { FastifyInstance } from "fastify";
import { Job } from "../models/Job.js";
import { cancelJob } from "../queues/dispatcher.js";

export async function jobRoutes(app: FastifyInstance) {
  app.post<{ Params: { id: string } }>("/jobs/:id/cancel", async req => ({ cancelled: await cancelJob(req.params.id) }));
  app.get("/jobs/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const job = await Job.findById(id);
    if (!job) return reply.code(404).send({ error: "Not found" });
    return job;
  });

  // SSE stream สำหรับ progress
  app.get("/jobs/:id/stream", async (req, reply) => {
    const { id } = req.params as { id: string };
    reply.raw.setHeader("Content-Type", "text/event-stream");
    reply.raw.setHeader("Cache-Control", "no-cache");
    reply.raw.setHeader("Connection", "keep-alive");

    const send = (data: object) => {
      reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    const poll = setInterval(async () => {
      const job = await Job.findById(id).lean();
      if (!job) { clearInterval(poll); reply.raw.end(); return; }
      send({ _id: job._id, stage: job.stage, projectId: job.projectId, status: job.status, progress: job.progress, statusMessage: job.statusMessage ?? null, error: job.error, createdAt: job.createdAt });
      if (["succeeded", "failed", "interrupted", "cancelled"].includes(job.status)) {
        clearInterval(poll);
        reply.raw.end();
      }
    }, 1000);

    req.raw.on("close", () => clearInterval(poll));
  });
}
