import { positions } from "@/services/positions";
import { prisma } from "@/db/prisma";
import { cleanPhone } from "@/utils/helpers";

/** The person on 3riKE who owns this phone number, in any of the usual spellings. Null when nobody does. */
export async function findUserByPhone(input: string) {
  const local = cleanPhone(input);
  const tail = local.replace(/^\+?(234)?0?/, "");
  const variants = Array.from(new Set([local, `0${tail}`, `234${tail}`, `+234${tail}`])).filter((v) => v.length > 6);
  return prisma.user.findFirst({ where: { phone: { in: variants } } });
}

/**
 * Move shares from one person to another. Two postings under keys made from one reference: a second
 * try of the same gift (a repeated YES, or a crash between the two) finishes the job and never doubles it.
 */
export async function giftShares(p: { reference: string; fromUserId: string; toUserId: string; tokenAddress: string; units: bigint }) {
  const key = `stock-gift:${p.reference}`;
  await positions.debit({
    userId: p.fromUserId, tokenAddress: p.tokenAddress, units: p.units, reference: p.reference,
    description: "Gift sent", metadata: { type: "stock_gift_out", to: p.toUserId }, idempotencyKey: `${key}:out`,
  });
  await positions.credit({
    userId: p.toUserId, tokenAddress: p.tokenAddress, units: p.units, reference: p.reference,
    description: "Gift received", metadata: { type: "stock_gift_in", from: p.fromUserId }, idempotencyKey: `${key}:in`,
  });
}
