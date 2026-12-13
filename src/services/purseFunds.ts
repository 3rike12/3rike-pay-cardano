import { spendProposal, lendOnChain, repayOnChain, claimOnChain, loanTerms } from "@/services/purseOnChain";
import crypto from "node:crypto";
import { prisma } from "@/db/prisma";
import { config } from "@/config";
import { findUserByPhone } from "@/services/stockGifts";
import { testPost, InsufficientTestFunds } from "@/services/testAccount";
import { OrderRefused } from "@/services/orderErrors";

// ============================================
// Money inside an open purse
//
// The pool earns a simple yearly yield. A member can ask to SPEND from the pool (to another 3riKE user, to a wallet
// address, or out to fiat) or to BORROW from it. Either is a proposal; it runs when `threshold` members approve, and is
// rejected as soon as it can no longer reach that. A member may borrow up to the loan-to-value share of what their
// own share is worth; there is no automatic liquidation. Money moves once per key. Test naira for now.
// ============================================

const YEAR_MS = 365n * 24n * 60n * 60n * 1000n;
const isUnique = (e: unknown) => (e as { code?: string } | null)?.code === "P2002";
const ltvPercent = () => BigInt(Math.round(((config as any).bills?.ltvPercent ?? 50)));
const loanRateBps = () => Math.round(((config as any).bills?.loanRatePercent ?? 12) * 100);

const interest = (principal: bigint, rateBps: number, ms: bigint) => (principal * BigInt(rateBps) * (ms < 0n ? 0n : ms)) / (10_000n * YEAR_MS);

export interface Standing {
  poolKobo: bigint; loanedKobo: bigint; total: bigint; shareKobo: bigint; owedKobo: bigint; borrowLimitKobo: bigint;
}

async function load(purseId: string): Promise<any> {
  return prisma.purse.findUnique({ where: { id: purseId }, include: { members: true } });
}

/** Add the yield the pool has earned up to `now`. Safe to call from anywhere, any number of times. */
export async function accrue(purseId: string, now = new Date()): Promise<void> {
  const p: any = await prisma.purse.findUnique({ where: { id: purseId } });
  if (!p || p.state !== "active" || p.poolKobo <= 0n || !p.rateBps) return;
  const earned = interest(p.poolKobo, p.rateBps, BigInt(now.getTime() - new Date(p.accruedAt).getTime()));
  await prisma.purse.updateMany({ where: { id: purseId, accruedAt: p.accruedAt }, data: { poolKobo: p.poolKobo + earned, accruedAt: now } });
}

async function openLoans(purseId: string, userId?: string): Promise<any[]> {
  return prisma.purseLoan.findMany({ where: userId ? { purseId, userId, status: "open" } : { purseId, status: "open" } });
}
const owedOn = (l: any, now: Date): bigint => (l.principal as bigint) + interest(l.principal, l.rateBps, BigInt(now.getTime() - new Date(l.openedAt).getTime()));

/** Where a member stands in an open purse: their share (the pool plus money lent out, split by what each put in) and what they may borrow. */
export async function standing(purseId: string, userId: string, now = new Date()): Promise<Standing> {
  await accrue(purseId, now);
  const p = await load(purseId);
  const loans = await openLoans(purseId);
  const loaned: bigint = loans.reduce((t: bigint, l: any) => t + (l.principal as bigint), 0n);
  const put: bigint = p.members.reduce((t: bigint, m: any) => t + (m.lockedKobo as bigint), 0n);
  const mine: bigint = p.members.find((m: any) => m.userId === userId)?.lockedKobo ?? 0n;
  const total: bigint = (p.poolKobo as bigint) + loaned;
  const share: bigint = put > 0n ? (total * mine) / put : 0n;
  const owed: bigint = (await openLoans(purseId, userId)).reduce((t: bigint, l: any) => t + owedOn(l, now), 0n);
  const cap = (share * ltvPercent()) / 100n;
  return { poolKobo: p.poolKobo, loanedKobo: loaned, total, shareKobo: share, owedKobo: owed, borrowLimitKobo: cap > owed ? cap - owed : 0n };
}

export interface ProposalView { id: string; code: string; purseId: string; kind: string; destination: string; amount: bigint; status: string; proposerId: string; toUserId?: string | null; toAddress?: string | null }

const looksLikeAddress = (a: string) => /^(addr1|addr_test1)[a-z0-9]{20,}$/i.test(a) || /^0x[0-9a-fA-F]{40}$/.test(a);

export async function propose(p: {
  purseId: string; proposerId: string; kind: "spend" | "loan" | "claim"; amount: bigint; borrowerPhone?: string;
  destination?: "member" | "wallet" | "fiat"; toPhone?: string; toAddress?: string; now?: Date;
}): Promise<{ proposal: ProposalView; notify: { userId: string; phone: string }[] }> {
  const now = p.now ?? new Date();
  await accrue(p.purseId, now);
  const pr = await load(p.purseId);
  const me = pr?.members.find((m: any) => m.userId === p.proposerId);
  if (!pr || !me) throw new OrderRefused("You're not in that purse.");
  if (pr.state !== "active") throw new OrderRefused("That purse isn't open yet.");
  if (p.kind === "claim") return proposeClaim(p, pr, now);
  if (!(p.amount > 0n)) throw new OrderRefused("Say how much.");
  if (p.amount > pr.poolKobo) throw new OrderRefused("The purse doesn't have that much available right now.");
  let destination = p.kind === "loan" ? "member" : (p.destination ?? "member");
  let toUserId: string | null = p.kind === "loan" ? p.proposerId : null;
  let toAddress: string | null = null;
  if (p.kind === "loan") {
    const s = await standing(p.purseId, p.proposerId, now);
    if (p.amount > s.borrowLimitKobo) throw new OrderRefused(`You can borrow up to test ₦${(Number(s.borrowLimitKobo) / 100).toLocaleString("en-NG")} from this purse right now.`);
  } else if (destination === "member") {
    const u: any = p.toPhone ? await findUserByPhone(p.toPhone) : null;
    if (!u) throw new OrderRefused("I can't find that person on 3riKE. Check the number.");
    toUserId = u.id;
  } else if (destination === "wallet") {
    if (!p.toAddress || !looksLikeAddress(p.toAddress.trim())) throw new OrderRefused("That doesn't look like a wallet address.");
    toAddress = p.toAddress.trim();
  }
  let row: any;
  for (let i = 0; i < 5 && !row; i++) {
    const code = `P${crypto.randomInt(1000, 10000)}`;
    try {
      row = await prisma.purseProposal.create({ data: { code, purseId: p.purseId, proposerId: p.proposerId, kind: p.kind, destination, toUserId, toAddress, amount: p.amount } });
    } catch (e) {
      if (!isUnique(e)) throw e;
    }
  }
  if (!row) throw new Error("Could not make a proposal code");
  await prisma.purseVote.create({ data: { proposalId: row.id, userId: p.proposerId, approve: true } });
  return { proposal: row, notify: pr.members.filter((m: any) => m.userId !== p.proposerId).map((m: any) => ({ userId: m.userId, phone: m.phone })) };
}

/** Take the collateral of an overdue loan: a proposal the members approve like any other. */
async function proposeClaim(p: any, pr: any, now: Date) {
  const overdue = (await openLoans(p.purseId)).filter((l: any) => l.dueMs != null && Number(l.dueMs) <= now.getTime());
  if (!overdue.length) throw new OrderRefused("No loan in this purse is overdue.");
  const loan = overdue[0];
  const existing = await prisma.purseProposal.findFirst({ where: { purseId: p.purseId, kind: "claim", toUserId: loan.userId, status: "open" } });
  if (existing) throw new OrderRefused(`There's already a request to claim that loan: *${existing.code}*.`);
  const row: any = await prisma.purseProposal.create({ data: { code: `P${crypto.randomInt(1000, 10000)}`, purseId: p.purseId, proposerId: p.proposerId, kind: "claim", destination: "member", toUserId: loan.userId, amount: loan.principal } });
  await prisma.purseVote.create({ data: { proposalId: row.id, userId: p.proposerId, approve: true } });
  return { proposal: row, notify: pr.members.filter((m: any) => m.userId !== p.proposerId).map((m: any) => ({ userId: m.userId, phone: m.phone })) };
}

export type VoteResult =
  | { outcome: "recorded"; proposal: ProposalView; approvals: number; needed: number }
  | { outcome: "executed"; proposal: ProposalView; toPhone?: string; chainTx?: string }
  | { outcome: "rejected"; proposal: ProposalView }
  | { outcome: "ignored" };

export async function vote(p: { code: string; userId: string; approve: boolean; now?: Date }): Promise<VoteResult> {
  const now = p.now ?? new Date();
  const prop: any = await prisma.purseProposal.findUnique({ where: { code: p.code.toUpperCase() } });
  if (!prop || prop.status !== "open") return { outcome: "ignored" };
  const pr = await load(prop.purseId);
  if (!pr?.members.some((m: any) => m.userId === p.userId)) return { outcome: "ignored" };
  try {
    await prisma.purseVote.create({ data: { proposalId: prop.id, userId: p.userId, approve: p.approve } });
  } catch (e) {
    if (isUnique(e)) return { outcome: "ignored" };
    throw e;
  }
  const votes: any[] = await prisma.purseVote.findMany({ where: { proposalId: prop.id } });
  const approvals = votes.filter((v) => v.approve).length;
  const rejections = votes.length - approvals;
  if (approvals >= pr.threshold) return execute(prop, now);
  if (rejections > pr.members.length - pr.threshold) {
    await prisma.purseProposal.updateMany({ where: { id: prop.id, status: "open" }, data: { status: "rejected" } });
    return { outcome: "rejected", proposal: { ...prop, status: "rejected" } };
  }
  return { outcome: "recorded", proposal: prop, approvals, needed: pr.threshold };
}

async function execute(prop: any, now: Date): Promise<VoteResult> {
  const claimed = await prisma.purseProposal.updateMany({ where: { id: prop.id, status: "open" }, data: { status: "executed", executedAt: now } });
  if (claimed.count !== 1) return { outcome: "ignored" };
  let loanId: string | null = null;
  const revert = () => prisma.purseProposal.updateMany({ where: { id: prop.id }, data: { status: "open", executedAt: null } });
  if (prop.kind === "claim") return executeClaim(prop);
  await accrue(prop.purseId, now);
  const pr = await load(prop.purseId);
  const took = await prisma.purse.updateMany({ where: { id: prop.purseId, poolKobo: pr.poolKobo }, data: { poolKobo: (pr.poolKobo as bigint) - (prop.amount as bigint) } });
  if (pr.poolKobo < prop.amount || took.count !== 1) {
    await revert();
    throw new OrderRefused("The purse doesn't have that much available any more.");
  }
  try {
    if (prop.kind === "loan") {
      const created: any = await prisma.purseLoan.create({ data: { purseId: prop.purseId, userId: prop.proposerId, principal: prop.amount, rateBps: loanRateBps(), openedAt: now, ...loanTerms(prop.amount, now) } });
      loanId = created.id;
      await testPost({ userId: prop.proposerId, key: `purse-pay:${prop.code}`, nairaMinor: prop.amount, reason: `purse loan ${prop.code}` });
    } else if (prop.destination === "member" && prop.toUserId) {
      await testPost({ userId: prop.toUserId, key: `purse-pay:${prop.code}`, nairaMinor: prop.amount, reason: `purse payment ${prop.code}` });
    } // wallet / fiat: the money leaves the pool; the Cardano and ramp side sends it on
  } catch (e) {
    await prisma.purse.updateMany({ where: { id: prop.purseId }, data: { poolKobo: { increment: prop.amount } } });
    await revert();
    throw e;
  }
  const to: any = prop.toUserId ? await prisma.user.findUnique({ where: { id: prop.toUserId } }) : null;
  const chainTx = loanId ? await lendOnChain(loanId) : await spendProposal(prop);
  return { outcome: "executed", proposal: { ...prop, status: "executed" }, toPhone: to?.phone, ...(chainTx ? { chainTx } : {}) };
}

/** The purse takes an overdue loan's collateral: the loan closes, and the borrower's locked share covers it. */
async function executeClaim(prop: any): Promise<VoteResult> {
  const loan: any = (await openLoans(prop.purseId, prop.toUserId))[0];
  if (!loan) return { outcome: "executed", proposal: { ...prop, status: "executed" } };
  const closed = await prisma.purseLoan.updateMany({ where: { id: loan.id, status: "open" }, data: { status: "claimed", closedAt: new Date() } });
  if (closed.count === 1) {
    const ltv = ltvPercent();
    const forfeit = ((loan.principal as bigint) * 100n) / ltv;
    const m: any = (await prisma.purseMember.findMany({ where: { purseId: prop.purseId, userId: prop.toUserId } }))[0];
    if (m) await prisma.purseMember.updateMany({ where: { purseId: prop.purseId, userId: prop.toUserId }, data: { lockedKobo: m.lockedKobo > forfeit ? m.lockedKobo - forfeit : 0n } });
  }
  const chainTx = closed.count === 1 ? await claimOnChain(loan.id) : null;
  return { outcome: "executed", proposal: { ...prop, status: "executed" }, ...(chainTx ? { chainTx } : {}) };
}

/** Pay back a member's open loan in full, with interest. The interest stays in the pool. */
export async function repayLoan(p: { purseId: string; userId: string; now?: Date }): Promise<{ paid: bigint; interest: bigint; chainTx?: string } | null> {
  const now = p.now ?? new Date();
  await accrue(p.purseId, now);
  const loan = (await openLoans(p.purseId, p.userId))[0];
  if (!loan) return null;
  const owed: bigint = owedOn(loan, now);
  try {
    await testPost({ userId: p.userId, key: `purse-repay:${loan.id}`, nairaMinor: -(owed as bigint), reason: `purse repay ${loan.id}` });
  } catch (e) {
    if (e instanceof InsufficientTestFunds) throw new OrderRefused(`You owe test ₦${(Number(owed) / 100).toLocaleString("en-NG")} and don't have enough test naira.`);
    throw e;
  }
  const closed = await prisma.purseLoan.updateMany({ where: { id: loan.id, status: "open" }, data: { status: "repaid", closedAt: now } });
  if (closed.count === 1) await prisma.purse.updateMany({ where: { id: p.purseId }, data: { poolKobo: { increment: owed } } });
  const chainTx = closed.count === 1 ? await repayOnChain(loan.id) : null;
  return { paid: owed, interest: owed - (loan.principal as bigint), ...(chainTx ? { chainTx } : {}) };
}
