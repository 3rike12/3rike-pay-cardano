import { prisma } from "@/db/prisma";
import type { StockInfo } from "@/services/stockChart";
import { createLogger } from "@/utils/logger";

const logger = createLogger("stock-brief");

// ============================================
// The morning brief: one short message a day, only for people who asked for it.
//
// It lists the stocks they hold or follow with the price and today's move, straight from the price feed. There is no
// model in it, so every number is exactly what the feed said. It goes out once a day around 08:00 in Lagos
// (07:00 UTC), and never on a day with nothing to report.
// ============================================

export const BRIEF_HOUR_UTC = 7;
const MAX_LINES = 8;

export interface BriefStore {
  optedIn(): Promise<Array<{ userId: string; lastSentOn: string | null }>>;
  set(userId: string, on: boolean): Promise<void>;
  markSent(userId: string, day: string): Promise<void>;
}

export const prismaBriefStore: BriefStore = {
  async optedIn() {
    return (prisma as any).stockBrief.findMany({});
  },
  async set(userId, on) {
    if (on) await (prisma as any).stockBrief.upsert({ where: { userId }, create: { userId }, update: {} });
    else await (prisma as any).stockBrief.deleteMany({ where: { userId } });
  },
  async markSent(userId, day) {
    await (prisma as any).stockBrief.update({ where: { userId }, data: { lastSentOn: day } });
  },
};

const arrow = (n: number | null) => (n === null ? "" : n === 0 ? " unchanged" : ` ${n > 0 ? "▲" : "▼"} ${Math.abs(n)}%`);

/** The message, from what the feed said. Null when there is nothing to report. */
export function briefText(infos: StockInfo[]): string | null {
  if (infos.length === 0) return null;
  const lines = infos.slice(0, MAX_LINES).map((i) => `• *${i.ticker}* $${i.price.toFixed(2)}${arrow(i.dayChangePercent)}`);
  const first = infos[0].ticker;
  return `*Good morning* ☀️\n\nYour stocks:\n${lines.join("\n")}\n\nThe chart for any of them: *price of ${first}*\nTurn this off: *stop my morning brief*`;
}

/** One pass: send today's brief to everyone who asked and has not had it yet. Returns how many were sent. */
export async function runBriefPass(deps: {
  store: BriefStore;
  /** The tickers this person holds or follows. */
  tickersFor(userId: string): Promise<string[]>;
  info(ticker: string): Promise<StockInfo | null>;
  notify(userId: string, text: string): Promise<void>;
  now?: () => Date;
}): Promise<number> {
  const now = (deps.now ?? (() => new Date()))();
  if (now.getUTCHours() !== BRIEF_HOUR_UTC) return 0;
  const day = now.toISOString().slice(0, 10);
  const cache = new Map<string, StockInfo | null>();
  let sent = 0;
  for (const who of await deps.store.optedIn()) {
    if (who.lastSentOn === day) continue;
    try {
      const tickers = [...new Set(await deps.tickersFor(who.userId))];
      const infos: StockInfo[] = [];
      for (const t of tickers) {
        if (!cache.has(t)) cache.set(t, await deps.info(t).catch(() => null));
        const i = cache.get(t);
        if (i) infos.push(i);
      }
      const text = briefText(infos);
      if (!text) continue;
      await deps.notify(who.userId, text);
      await deps.store.markSent(who.userId, day);
      sent++;
    } catch (error: any) {
      logger.warn("Could not send a morning brief; will try again this hour", { userId: who.userId, error: error?.message });
    }
  }
  return sent;
}
