import { Job } from "../models/Job.js";
import { runBibleExtraction } from "../services/bible.service.js";
import { runSceneBreakdown } from "../services/scene.service.js";
import { runShotList } from "../services/shot.service.js";
import { runQA } from "../services/qa.service.js";
import { holdProjectActivity } from "../services/projectLifecycle.service.js";
import { queues } from "./jobRunner.js";
import { AiCancelledError, runAiWork } from "../llm/aiWork.js";

type Stage = "S1" | "S2" | "S3" | "S5";
type ActiveJob = { controller: AbortController; started: boolean; finished?: Promise<void> };
const activeJobs = new Map<string, ActiveJob>();

export async function cancelJob(jobId: string) {
  const job = activeJobs.get(jobId);
  if (!job) return false;
  job.controller.abort(new AiCancelledError());
  await Job.updateOne({ _id: jobId, status: "queued" }, {
    status: "cancelled", statusMessage: "ยกเลิกงาน AI แล้ว", finishedAt: new Date(),
  });
  if (job.started) await job.finished;
  return true;
}

export async function dispatchJob(
  projectId: string,
  episodeId: string,
  stage: Stage,
  options: { regenerateAll?: boolean } = {},
): Promise<string> {
  const queueMap: Record<Stage, typeof queues.bible> = {
    S1: queues.bible,
    S2: queues.scenes,
    S3: queues.shots,
    S5: queues.qa,
  };

  const runnerMap: Record<Stage, (p: string, e: string, j: string) => Promise<void>> = {
    S1: runBibleExtraction,
    S2: runSceneBreakdown,
    S3: (p, e, j) => runShotList(p, e, j, options),
    S5: async (p, e, j) => {
      await Job.findByIdAndUpdate(j, { status: "running", progress: 0.1 });
      const report = await runQA(p, e);
      await Job.findByIdAndUpdate(j, {
        status: "succeeded",
        progress: 1,
        error: report.passed ? null : `พบ ${report.issues.filter(i => i.severity === "error").length} errors`,
        finishedAt: new Date(),
      });
    },
  };

  const release = await holdProjectActivity(projectId);
  try {
    const job = await Job.create({ projectId, episodeId, stage, status: "queued" });
    const jobId = job._id.toString();
    const controller = new AbortController();
    const active: ActiveJob = { controller, started: false };
    activeJobs.set(jobId, active);
    active.finished = queueMap[stage].add(async () => {
      active.started = true;
      try {
        controller.signal.throwIfAborted();
        await runAiWork(controller.signal, () => runnerMap[stage](projectId, episodeId, jobId));
      } catch (err: unknown) {
        if (controller.signal.aborted) {
          await Job.findByIdAndUpdate(jobId, {
            status: "cancelled", statusMessage: "ยกเลิกงาน AI แล้ว", error: null, finishedAt: new Date(),
          });
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[dispatcher] stage=${stage} FAILED:`, err);
        await Job.findByIdAndUpdate(jobId, {
          status: "failed",
          error: msg,
          finishedAt: new Date(),
        });
      }
    }).catch(error => console.error(`[dispatcher] job ${jobId} could not be finalized:`, error)).finally(() => {
      activeJobs.delete(jobId);
      release();
    });
    return jobId;
  } catch (error) {
    release();
    throw error;
  }
}
