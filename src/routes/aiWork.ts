import type { FastifyInstance } from "fastify";
import { AiCancelledError, runAiWork } from "../llm/aiWork.js";

export function registerAiCancellation(app: FastifyInstance) {
  const active = new Map<string, AbortController>();
  app.addHook("onRoute", route => {
    if (route.method !== "POST") return;
    const handler = route.handler;
    route.handler = async function (request, reply) {
      const id = request.headers["x-ai-operation-id"];
      if (typeof id !== "string" || !/^[a-f0-9-]{36}$/i.test(id)) return handler.call(this, request, reply);
      if (active.has(id)) return reply.code(409).send({ error: "กำลังดำเนินงาน AI นี้อยู่" });
      const controller = new AbortController();
      active.set(id, controller);
      try {
        return await runAiWork(controller.signal, () => handler.call(this, request, reply));
      } catch (error) {
        if (controller.signal.aborted && !reply.sent) {
          return reply.code(409).send({ error: "ยกเลิกงาน AI แล้ว" });
        }
        throw error;
      } finally {
        active.delete(id);
      }
    };
  });
  app.post<{ Params: { id: string } }>("/ai-operations/:id/cancel", async request => {
    const controller = active.get(request.params.id);
    controller?.abort(new AiCancelledError());
    return { cancelled: !!controller };
  });
}
