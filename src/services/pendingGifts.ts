import { prisma } from "@/db/prisma";
import { positions } from "@/services/positions";
import { toWhatsAppPhone } from "@/utils/helpers";
import { createLogger } from "@/utils/logger";

const logger = createLogger("pending-gifts");

export const GIFT_HOLD_DAYS = 30;
/** How many gifts one person may send to numbers not on 3riKE, per day. Each one sends a message to a stranger. */
export const NEW_MEMBER_GIFTS_PER_DAY = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
const STUCK_MS = 5 * 60_000;

export class GiftRefused extends Error {
  name = "GiftRefused";
}

export interface HeldGift {
  reference: string;
  fromUserId: string;
  toPhone: string;
  tokenAddress: string;
  units: bigint;
  anonymous: boolean;
  senderName: string | null;
}

/**
 * Take the shares from the sender and keep them for this phone number. Safe to repeat for one reference: the debit
 * has a key made from it, and the row is unique on it.
 */
export async function holdGift(p: Omit<HeldGift, "senderName" | "anonymous"> & { anonymous?: boolean; senderName?: string | null }, now = Date.now()) {
  const existing = await prisma.pendingGift.findUnique({ where: { reference: p.reference } });
  if (!existing) {
    const since = new Date(now - DAY_MS);
    const sent = await prisma.pendingGift.count({ where: { fromUserId: p.fromUserId, createdAt: { gte: since } } });
    if (sent >= NEW_MEMBER_GIFTS_PER_DAY) throw new GiftRefused(`You can gift to ${NEW_MEMBER_GIFTS_PER_DAY} new people a day. Please try again tomorrow.`);
  }
  await positions.debit({
    userId: p.fromUserId, tokenAddress: p.tokenAddress, units: p.units, reference: p.reference,
    description: "Gift held for a new member", metadata: { type: "stock_gift_held", to: toWhatsAppPhone(p.toPhone) }, idempotencyKey: `stock-gift:${p.reference}:out`,
  });
  if (existing) return existing;
  return prisma.pendingGift.create({
    data: {
      reference: p.reference, fromUserId: p.fromUserId, toKey: toWhatsAppPhone(p.toPhone), toPhone: p.toPhone,
      tokenAddress: p.tokenAddress.toLowerCase(), units: p.units, anonymous: !!p.anonymous, senderName: p.senderName ?? null,
      expiresAt: new Date(now + GIFT_HOLD_DAYS * DAY_MS),
    },
  });
}

export interface SettledGift { reference: string; fromUserId: string; senderName: string | null; anonymous: boolean; tokenAddress: string; units: bigint }

/** Credit one gift to whoever it now belongs to (claim) or back to the sender (return). Idempotent, so a crash can be re-driven. */
async function settle(row: any, mode: "claim" | "return", toUserId: string): Promise<SettledGift> {
  await positions.credit({
    userId: toUserId, tokenAddress: row.tokenAddress, units: row.units, reference: row.reference,
    description: mode === "claim" ? "Gift received" : "Gift returned",
    metadata: { type: mode === "claim" ? "stock_gift_in" : "stock_gift_returned", from: row.fromUserId },
    idempotencyKey: `stock-gift:${row.reference}:${mode === "claim" ? "in" : "back"}`,
  });
  await prisma.pendingGift.updateMany({ where: { id: row.id }, data: { status: mode === "claim" ? "claimed" : "returned", settledAt: new Date() } });
  return { reference: row.reference, fromUserId: row.fromUserId, senderName: row.senderName, anonymous: row.anonymous, tokenAddress: row.tokenAddress, units: row.units };
}

/**
 * They messaged us: hand over any gifts waiting for their number. Never throws (it must not get in the way of
 * answering them). Returns what arrived, so they can be told.
 */
export async function claimPendingGifts(user: { id: string; phone: string }): Promise<SettledGift[]> {
  try {
    const key = toWhatsAppPhone(user.phone);
    const stale = new Date(Date.now() - STUCK_MS);
    // Waiting ones, plus any a crash left half claimed (their credit is idempotent, so doing it again is safe).
    const rows = await prisma.pendingGift.findMany({
      where: { toKey: key, OR: [{ status: "pending" }, { status: "claiming", updatedAt: { lt: stale } }] },
    });
    const done: SettledGift[] = [];
    for (const row of rows) {
      if (row.status === "pending") {
        // One winner: only the call that flips pending -> claiming goes on, so it can never also be returned.
        const { count } = await prisma.pendingGift.updateMany({ where: { id: row.id, status: "pending" }, data: { status: "claiming" } });
        if (count !== 1) continue;
      }
      done.push(await settle(row, "claim", user.id));
    }
    return done;
  } catch (error: any) {
    logger.warn("Could not hand over waiting gifts", { error: error?.message });
    return [];
  }
}

/**
 * Background pass: send back gifts nobody claimed in time, and finish any that a crash left half done.
 * Returns the gifts that went back, so their senders can be told.
 */
export async function sweepGifts(now = Date.now()): Promise<SettledGift[]> {
  const back: SettledGift[] = [];
  try {
    const stale = new Date(now - STUCK_MS);
    // Left half done: do the second half again (the credit is idempotent).
    for (const row of await prisma.pendingGift.findMany({ where: { status: "returning", updatedAt: { lt: stale } } })) back.push(await settle(row, "return", row.fromUserId));
    const expired = await prisma.pendingGift.findMany({ where: { status: "pending", expiresAt: { lt: new Date(now) } }, take: 50 });
    for (const row of expired) {
      const { count } = await prisma.pendingGift.updateMany({ where: { id: row.id, status: "pending" }, data: { status: "returning" } });
      if (count !== 1) continue;
      back.push(await settle(row, "return", row.fromUserId));
    }
  } catch (error: any) {
    logger.warn("Gift sweep failed", { error: error?.message });
  }
  return back;
}

/** A gift's message counts as the cause of a delivery failure only if the gift is this fresh. */
export const UNDELIVERABLE_WINDOW_MS = 30 * 60_000;

/**
 * WhatsApp told us it could not deliver to this number (not on WhatsApp). Any gift just held for it goes straight
 * back to the sender: there is nobody to claim it. Returns what went back, so the senders can be told.
 */
export async function returnUndeliverableGifts(toKey: string, now = Date.now()): Promise<SettledGift[]> {
  const back: SettledGift[] = [];
  try {
    const rows = await prisma.pendingGift.findMany({ where: { toKey, status: "pending", createdAt: { gte: new Date(now - UNDELIVERABLE_WINDOW_MS) } } });
    for (const row of rows) {
      const { count } = await prisma.pendingGift.updateMany({ where: { id: row.id, status: "pending" }, data: { status: "returning" } });
      if (count !== 1) continue;
      back.push(await settle(row, "return", row.fromUserId));
    }
  } catch (error: any) {
    logger.warn("Could not return an undeliverable gift", { error: error?.message });
  }
  return back;
}
