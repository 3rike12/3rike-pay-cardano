import { prisma } from "@/db/prisma";
import { logger } from "@/utils/logger";

// ============================================
// Every Cardano step is a job. A failed transaction is retried with growing waits instead of being forgotten, and a
// job that already succeeded is never run twice. One job per (kind, thing), so a repeat request returns the first result.
// ============================================

export type JobKind = "lock" | "spend" | "loan" | "repay";
export type Handler = (refId: string) => Promise<string>;
export const MAX_ATTEMPTS = 8;

/** Wait before the next try: 30s, 1m, 2m, 4m ... up to an hour. */
export const backoffMs = (attempts: number) => Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 3_600_000);

const handlers = new Map<JobKind, Handler>();
export const registerHandler = (kind: JobKind, h: Handler) => void handlers.set(kind, h);

/** Run (or resume) the job for this thing. Returns the tx hash, or null if it is still pending. */
export async function runJob(kind: JobKind, refId: string): Promise<string | null> {
  const h = handlers.get(kind);
  if (!h) return null;
  let job: any = await prisma.chainJob.upsert({ where: { kind_refId: { kind, refId } }, create: { kind, refId }, update: {} });
  if (job.status === "done") return job.txHash ?? null;
  if (job.status === "failed") return null;
  // Claim the attempt, so two workers never run the same job at once.
  const claimed = await prisma.chainJob.updateMany({ where: { id: job.id, status: "pending", attempts: job.attempts }, data: { attempts: job.attempts + 1, nextAt: new Date(Date.now() + 120_000) } });
  if (claimed.count !== 1) return null;
  try {
    const tx = await h(refId);
    await prisma.chainJob.update({ where: { id: job.id }, data: { status: "done", txHash: tx, lastError: null } });
    return tx;
  } catch (e: any) {
    const attempts = job.attempts + 1;
    const giveUp = attempts >= MAX_ATTEMPTS;
    await prisma.chainJob.update({ where: { id: job.id }, data: { status: giveUp ? "failed" : "pending", lastError: String(e?.message || e).slice(0, 500), nextAt: new Date(Date.now() + backoffMs(attempts)) } });
    logger.error(giveUp ? "chain job gave up" : "chain job failed, will retry", { kind, refId, attempts, error: e?.message });
    return null;
  }
}

/** Retry every pending job whose wait is over. */
export async function retryDue(now = new Date()): Promise<number> {
  const due: any[] = await prisma.chainJob.findMany({ where: { status: "pending", nextAt: { lte: now } }, orderBy: { createdAt: "asc" }, take: 20 });
  for (const j of due) await runJob(j.kind, j.refId);
  return due.length;
}

let timer: NodeJS.Timeout | null = null;
export function startChainWorker(everyMs = 60_000) {
  if (timer) return;
  timer = setInterval(() => retryDue().catch((e) => logger.error("chain worker failed", { error: e?.message })), everyMs);
  timer.unref?.();
}
export const stopChainWorker = () => { if (timer) clearInterval(timer); timer = null; };

/** Jobs that need a person to look at them. */
export const stuckJobs = () => prisma.chainJob.findMany({ where: { status: "failed" } });
