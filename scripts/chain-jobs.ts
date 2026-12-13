/**
 * Lists the Cardano jobs that are not finished, with the last error, and can retry the ones that gave up.
 *   npx tsx scripts/chain-jobs.ts            list pending and failed jobs
 *   npx tsx scripts/chain-jobs.ts --retry    put failed jobs back in the queue (the running bot picks them up within a minute)
 */
import { prisma } from "../src/db/prisma";

(async () => {
  const jobs: any[] = await prisma.chainJob.findMany({ where: { status: { in: ["pending", "failed"] } }, orderBy: { createdAt: "asc" } });
  if (!jobs.length) console.log("Nothing waiting: every chain step is done.");
  for (const j of jobs) console.log(`${j.status.padEnd(8)} ${j.kind.padEnd(6)} ${j.refId}  tries ${j.attempts}  ${j.signedTx ? "signed, " : ""}${j.txHash ?? ""}  ${j.lastError ?? ""}`);
  if (process.argv.includes("--retry")) {
    const r = await prisma.chainJob.updateMany({ where: { status: "failed" }, data: { status: "pending", attempts: 0, nextAt: new Date() } });
    console.log(`Put ${r.count} failed job(s) back in the queue.`);
  }
  await prisma.$disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });
