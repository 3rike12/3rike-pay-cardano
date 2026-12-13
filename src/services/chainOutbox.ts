import { prisma } from "@/db/prisma";
import { logger } from "@/utils/logger";
import { journalStore } from "@/services/cardano/purseChain";

// ============================================
// Every Cardano step is a job. A failed transaction is retried with growing waits instead of being forgotten, and a
// job that already succeeded is never run twice. One job per (kind, thing), so a repeat request returns the first result.
// ============================================

export type JobKind = "lock" | "spend" | "loan" | "repay" | "claim" | "stake" | "supply" | "unstake" | "return";
/** `run` builds, signs and submits (the signed tx is saved first); `finalize` records the result once the tx is known. */
export interface Handler { run: (refId: string) => Promise<string>; finalize: (refId: string, txHash: string) => Promise<void> }
export interface ChainOps { submitSigned: (cbor: string) => Promise<string>; confirmed: (hash: string) => Promise<boolean> }
export const MAX_ATTEMPTS = 8;
/** If a saved transaction can no longer be submitted and has not confirmed after this long, it never will: build a new one. */
export const STALE_SIGNED_MS = 10 * 60_000;

/** Wait before the next try: 30s, 1m, 2m, 4m ... up to an hour. */
export const backoffMs = (attempts: number) => Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 3_600_000);

const handlers = new Map<JobKind, Handler>();
export const registerHandler = (kind: JobKind, h: Handler) => void handlers.set(kind, h);
let getOps: () => Promise<ChainOps> = async () => { throw new Error("chain not configured"); };
export const setChainOps = (f: () => Promise<ChainOps>) => { getOps = f; };

/**
 * Run (or resume) the job for this thing. Returns the tx hash, or null if it is still pending.
 *
 * No double spend: the signed transaction and its hash are saved BEFORE it is submitted. If the server dies in between,
 * the retry does not build a new transaction. It asks the chain about the saved one, and resubmits that very same
 * transaction if needed (the ledger refuses to apply the same transaction twice).
 */
export async function runJob(kind: JobKind, refId: string): Promise<string | null> {
  const h = handlers.get(kind);
  if (!h) return null;
  const job: any = await prisma.chainJob.upsert({ where: { kind_refId: { kind, refId } }, create: { kind, refId }, update: {} });
  if (job.status === "done") return job.txHash ?? null;
  if (job.status === "failed") return null;
  // Claim the attempt, so two workers never run the same job at once.
  const claimed = await prisma.chainJob.updateMany({ where: { id: job.id, status: "pending", attempts: job.attempts }, data: { attempts: job.attempts + 1, nextAt: new Date(Date.now() + 120_000) } });
  if (claimed.count !== 1) return null;
  try {
    let tx: string;
    if (job.signedTx && job.txHash) {
      const ops = await getOps();
      if (await ops.confirmed(job.txHash)) tx = job.txHash;
      else {
        try {
          tx = await ops.submitSigned(job.signedTx);
        } catch (e) {
          if (await ops.confirmed(job.txHash)) tx = job.txHash;
          else {
            // Not on chain and not accepted: it may be in the mempool right now, or its inputs were spent by something else.
            if (job.signedAt && Date.now() - +new Date(job.signedAt) > STALE_SIGNED_MS)
              await prisma.chainJob.update({ where: { id: job.id }, data: { signedTx: null, txHash: null, signedAt: null } });
            throw e;
          }
        }
      }
    } else {
      const save = async (hash: string, cbor: string) => void (await prisma.chainJob.update({ where: { id: job.id }, data: { signedTx: cbor, txHash: hash, signedAt: new Date() } }));
      tx = await journalStore.run({ save }, () => h.run(refId));
    }
    await h.finalize(refId, tx);
    await prisma.chainJob.update({ where: { id: job.id }, data: { status: "done", txHash: tx, signedTx: null, lastError: null } });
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
