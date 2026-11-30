import { AsyncLocalStorage } from "node:async_hooks";
import type PQueue from "p-queue";

const work = new AsyncLocalStorage<AbortSignal>();

export class AiCancelledError extends Error {
  constructor() { super("ยกเลิกงาน AI แล้ว"); }
}

export function aiSignal() { return work.getStore(); }
export function checkAiCancellation() { aiSignal()?.throwIfAborted(); }

export function runAiWork<T>(signal: AbortSignal, task: () => T): T {
  return work.run(signal, task);
}

export function enqueueAiWork<T>(queue: PQueue, task: () => Promise<T>) {
  const signal = aiSignal();
  return queue.add(() => signal ? runAiWork(signal, () => {
    checkAiCancellation();
    return task();
  }) : task(), { throwOnTimeout: true });
}
