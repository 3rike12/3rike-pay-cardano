import { prisma } from "@/db/prisma";

// ============================================
// Test funds (naira T-bill proof of concept)
//
// A separate little ledger for test naira and test bills. It is NOT the money ledger (`ledger`) or the stock positions
// (`positions`): nothing that adds up real money reads these tables, so test funds cannot leak into real balances,
// solvency checks or reports, and real money can never be spent on the test bills.
//
// Every change has a key and happens at most once (the entry is unique on it, written in the same transaction as the
// balance change). A change that would take a balance below zero is refused and changes nothing.
// ============================================

const isUnique = (e: unknown) => (e as { code?: string } | null)?.code === "P2002";

export class InsufficientTestFunds extends Error {
  name = "InsufficientTestFunds";
}

export interface TestBalance {
  /** Test naira, in kobo. */
  nairaMinor: bigint;
  /** Test bills, raw units. */
  billUnits: bigint;
}

export async function testBalance(userId: string): Promise<TestBalance> {
  const a = await prisma.testAccount.findUnique({ where: { userId } });
  return { nairaMinor: a?.nairaMinor ?? 0n, billUnits: a?.billUnits ?? 0n };
}

/** Change a test account by `nairaMinor` and/or `billUnits` (negative takes). Once per key. Throws InsufficientTestFunds. */
export async function testPost(p: { userId: string; key: string; nairaMinor?: bigint; billUnits?: bigint; reason: string }): Promise<{ duplicate: boolean }> {
  const dn = p.nairaMinor ?? 0n;
  const db = p.billUnits ?? 0n;
  if (await prisma.testEntry.findUnique({ where: { key: p.key } })) return { duplicate: true };
  try {
    await prisma.$transaction(async (tx: any) => {
      await tx.testEntry.create({ data: { key: p.key, userId: p.userId, nairaMinor: dn, billUnits: db, reason: p.reason } });
      await tx.testAccount.upsert({ where: { userId: p.userId }, create: { userId: p.userId }, update: {} });
      const res = await tx.testAccount.updateMany({
        where: { userId: p.userId, nairaMinor: { gte: dn < 0n ? -dn : 0n }, billUnits: { gte: db < 0n ? -db : 0n } },
        data: { nairaMinor: { increment: dn }, billUnits: { increment: db } },
      });
      if (res.count !== 1) throw new InsufficientTestFunds(dn < 0n ? "Insufficient test naira" : "Insufficient test bills");
    });
  } catch (error) {
    if (isUnique(error)) return { duplicate: true }; // a simultaneous call with the same key won
    throw error;
  }
  return { duplicate: false };
}
