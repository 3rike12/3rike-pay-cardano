import { prisma } from "@/db/prisma";
import { cleanPhone } from "@/utils/helpers";
import { createLogger } from "@/utils/logger";

const logger = createLogger("whatsapp-window");

// WhatsApp allows a free-form message only within 24 hours of the person's last message to us. A little less, so a
// message sent right at the edge is not refused.
export const WINDOW_MS = 23 * 60 * 60 * 1000;

/** Remember that this person just messaged us. Never throws: it must not get in the way of answering them. */
export async function markInbound(phone: string, now = new Date()): Promise<void> {
  try {
    const key = cleanPhone(phone);
    await prisma.whatsAppContact.upsert({ where: { phone: key }, create: { phone: key, lastInboundAt: now }, update: { lastInboundAt: now } });
  } catch (error: any) {
    logger.warn("Could not record an inbound message time", { error: error?.message });
  }
}

/** True when a free-form message can reach this person now. False for first-timers and anyone quiet for a day. */
export async function canSendFreeForm(phone: string, now = Date.now()): Promise<boolean> {
  try {
    const row = await prisma.whatsAppContact.findUnique({ where: { phone: cleanPhone(phone) } });
    return !!row && now - row.lastInboundAt.getTime() < WINDOW_MS;
  } catch (error: any) {
    logger.warn("Could not read the last inbound time; using the template", { error: error?.message });
    return false;
  }
}
