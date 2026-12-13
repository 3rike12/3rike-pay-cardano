import { ledgerRateBps } from "@/services/purseYield";
import { lockPurse } from "@/services/purseOnChain";
import crypto from "node:crypto";
import { prisma } from "@/db/prisma";
import { config } from "@/config";
import { findUserByPhone } from "@/services/stockGifts";
import { testPost, InsufficientTestFunds } from "@/services/testAccount";
import { OrderRefused } from "@/services/orderErrors";

// ============================================
// Purses (shared funds)
//
// One person proposes a purse and a share for everyone. Each member must approve; approving LOCKS their share (it
// leaves their test wallet and sits in the purse). When the last member approves the purse is active. If anyone
// declines, or the creator cancels while it is still pending, the purse is cancelled and every locked share goes back.
// Every money move has a key, so a repeated call moves nothing twice.
// Amounts are test naira in kobo for now; the Cardano script address and USDCx replace the test ledger later.
// ============================================

export interface PurseMemberView { userId: string; phone: string; name?: string | null; status: string; lockedKobo: bigint }
export interface PurseView {
  id: string; poolKobo?: bigint; rateBps?: number; name: string; creatorId: string; state: string; threshold: number; contribution: bigint;
  members: PurseMemberView[]; total: bigint;
}

const kobo = (naira: number) => BigInt(Math.round(naira * 100));
const view = (p: any): PurseView => ({
  id: p.id, poolKobo: p.poolKobo, rateBps: p.rateBps, name: p.name, creatorId: p.creatorId, state: p.state, threshold: p.threshold, contribution: p.contribution,
  members: p.members.map((m: any) => ({ userId: m.userId, phone: m.phone, status: m.status, lockedKobo: m.lockedKobo })),
  total: p.members.reduce((s: bigint, m: any) => s + m.lockedKobo, 0n),
});

const lockKey = (purseId: string, userId: string) => `purse-lock:${purseId}:${userId}`;
const refundKey = (purseId: string, userId: string) => `purse-refund:${purseId}:${userId}`;

export const MAX_MEMBERS = 10;

/** Start a purse. The creator's share is locked straight away (they approve by proposing). */
export async function createPurse(p: { creatorId: string; name: string; memberPhones: string[]; contributionNaira: number }): Promise<{ purse: PurseView; invited: { userId: string; phone: string }[] }> {
  const name = p.name.trim().slice(0, 40);
  if (!name) throw new OrderRefused("Give the purse a name.");
  if (!(p.contributionNaira > 0)) throw new OrderRefused("Say how much each person puts in.");
  const found = new Map<string, { userId: string; phone: string }>();
  const missing: string[] = [];
  for (const raw of p.memberPhones) {
    const u: any = await findUserByPhone(raw);
    if (!u) missing.push(raw);
    else if (u.id !== p.creatorId) found.set(u.id, { userId: u.id, phone: u.phone });
  }
  if (missing.length) throw new OrderRefused(`${missing.join(", ")} ${missing.length > 1 ? "aren't" : "isn't"} on 3riKE yet. Ask them to message us first, then try again.`);
  if (found.size < 1) throw new OrderRefused("A purse needs at least one other person on 3riKE.");
  if (found.size + 1 > MAX_MEMBERS) throw new OrderRefused(`A purse can have up to ${MAX_MEMBERS} people.`);

  const id = crypto.randomUUID();
  const share = kobo(p.contributionNaira);
  const creator: any = await prisma.user.findUnique({ where: { id: p.creatorId } });
  try {
    await testPost({ userId: p.creatorId, key: lockKey(id, p.creatorId), nairaMinor: -share, reason: `purse lock ${id}` });
  } catch (e) {
    if (e instanceof InsufficientTestFunds) throw new OrderRefused("You don't have enough test naira for your share. Try *get test naira*.");
    throw e;
  }
  const n = found.size + 1;
  const created = await prisma.purse.create({
    data: {
      id, name, creatorId: p.creatorId, threshold: Math.floor(n / 2) + 1, contribution: share, rateBps: await ledgerRateBps(),
      members: { create: [
        { userId: p.creatorId, phone: creator?.phone ?? "", status: "approved", lockedKobo: share, respondedAt: new Date() },
        ...[...found.values()].map((m) => ({ userId: m.userId, phone: m.phone })),
      ] },
    },
    include: { members: true },
  });
  return { purse: view(created), invited: [...found.values()] };
}

async function load(purseId: string) {
  return prisma.purse.findUnique({ where: { id: purseId }, include: { members: true } });
}

/** Purses waiting on this person. */
export async function invitationsFor(userId: string): Promise<PurseView[]> {
  const rows: any[] = await prisma.purseMember.findMany({ where: { userId, status: "invited" } });
  const out: PurseView[] = [];
  for (const r of rows) {
    const pr: any = await load(r.purseId);
    if (pr && pr.state === "pending") out.push(view(pr));
  }
  return out;
}

export async function myPurses(userId: string): Promise<PurseView[]> {
  const rows: any[] = await prisma.purseMember.findMany({ where: { userId } });
  const out: PurseView[] = [];
  for (const r of rows) {
    const pr: any = await load(r.purseId);
    if (pr && pr.state !== "cancelled") out.push(view(pr));
  }
  return out;
}

/** Pick the purse a person means: by name if they said one, else their only pending invitation. */
export async function resolveInvitation(userId: string, name?: string): Promise<PurseView | "none" | "many"> {
  const inv = await invitationsFor(userId);
  const hit = name ? inv.filter((p) => p.name.toLowerCase() === name.trim().toLowerCase()) : inv;
  if (hit.length === 1) return hit[0];
  return hit.length === 0 ? "none" : "many";
}

export type RespondResult = { outcome: "approved"; purse: PurseView; activated: boolean; chainTx?: string } | { outcome: "declined"; purse: PurseView } | { outcome: "ignored" };

/** Approve (locks the share) or decline (cancels the purse and returns every locked share). */
export async function respond(p: { userId: string; purseId: string; approve: boolean }): Promise<RespondResult> {
  const pr: any = await load(p.purseId);
  const me = pr?.members.find((m: any) => m.userId === p.userId);
  if (!pr || !me || pr.state !== "pending" || me.status !== "invited") return { outcome: "ignored" };

  if (!p.approve) {
    const claimed = await prisma.purseMember.updateMany({ where: { purseId: p.purseId, userId: p.userId, status: "invited" }, data: { status: "declined", respondedAt: new Date() } });
    if (claimed.count !== 1) return { outcome: "ignored" };
    await cancelAndRefund(p.purseId);
    return { outcome: "declined", purse: view(await load(p.purseId)) };
  }

  const claimed = await prisma.purseMember.updateMany({ where: { purseId: p.purseId, userId: p.userId, status: "invited" }, data: { status: "approved", lockedKobo: pr.contribution, respondedAt: new Date() } });
  if (claimed.count !== 1) return { outcome: "ignored" };
  try {
    await testPost({ userId: p.userId, key: lockKey(p.purseId, p.userId), nairaMinor: -(pr.contribution as bigint), reason: `purse lock ${p.purseId}` });
  } catch (e) {
    await prisma.purseMember.updateMany({ where: { purseId: p.purseId, userId: p.userId }, data: { status: "invited", lockedKobo: 0n, respondedAt: null } });
    if (e instanceof InsufficientTestFunds) throw new OrderRefused("You don't have enough test naira for your share. Try *get test naira*, then approve again.");
    throw e;
  }
  const after: any = await load(p.purseId);
  let activated = false;
  if (after.members.every((m: any) => m.status === "approved")) {
    const r = await prisma.purse.updateMany({ where: { id: p.purseId, state: "pending" }, data: { state: "active", poolKobo: after.members.reduce((t: bigint, m: any) => t + m.lockedKobo, 0n), accruedAt: new Date() } });
    activated = r.count === 1;
  }
  const chainTx = activated ? await lockPurse(p.purseId) : null;
  return { outcome: "approved", purse: view(await load(p.purseId)), activated, ...(chainTx ? { chainTx } : {}) };
}

/** The creator pulls a purse that is still waiting. */
export async function cancelPurse(p: { userId: string; purseId: string }): Promise<boolean> {
  const pr: any = await load(p.purseId);
  if (!pr || pr.creatorId !== p.userId || pr.state !== "pending") return false;
  await cancelAndRefund(p.purseId);
  return true;
}

async function cancelAndRefund(purseId: string) {
  await prisma.purse.updateMany({ where: { id: purseId, state: "pending" }, data: { state: "cancelled" } });
  const pr: any = await load(purseId);
  if (!pr || pr.state !== "cancelled") return;
  for (const m of pr.members) {
    if (m.lockedKobo > 0n) {
      await testPost({ userId: m.userId, key: refundKey(purseId, m.userId), nairaMinor: m.lockedKobo, reason: `purse refund ${purseId}` });
      await prisma.purseMember.updateMany({ where: { purseId, userId: m.userId }, data: { lockedKobo: 0n } });
    }
  }
}
