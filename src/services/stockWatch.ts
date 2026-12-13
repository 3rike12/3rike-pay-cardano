import { prisma } from "@/db/prisma";
import { createLogger } from "@/utils/logger";

const logger = createLogger("stock-watch");

// ============================================
// Following a stock: a simple price alert.
//
// "watch tesla" follows it with a 5% move; "watch tesla 3%" picks the size. Every few minutes each followed stock is
// priced; when it has moved by the person's threshold from the price they were last told, they get one message and the
// reference price moves to the new price. One message per move, never a stream.
// ============================================

export const DEFAULT_THRESHOLD_PCT = 5;
export const MIN_THRESHOLD_PCT = 1;
export const MAX_THRESHOLD_PCT = 50;
export const MAX_WATCHES = 10;
/** A stock that keeps moving is not announced more than once an hour to the same person. */
export const COOLDOWN_MS = 60 * 60_000;

export interface Watch {
  id: string;
  userId: string;
  tokenAddress: string;
  ticker: string;
  thresholdPct: number;
  refPrice: number | null;
  lastAlertAt: Date | null;
}

export interface WatchStore {
  list(userId: string): Promise<Watch[]>;
  all(): Promise<Watch[]>;
  upsert(w: { userId: string; tokenAddress: string; ticker: string; thresholdPct: number; refPrice: number | null }): Promise<void>;
  remove(userId: string, tokenAddress?: string): Promise<number>;
  update(id: string, data: { refPrice: number; lastAlertAt?: Date }): Promise<void>;
}

export const prismaWatchStore: WatchStore = {
  async list(userId) {
    return (prisma as any).stockWatch.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
  },
  async all() {
    return (prisma as any).stockWatch.findMany({});
  },
  async upsert(w) {
    await (prisma as any).stockWatch.upsert({
      where: { userId_tokenAddress: { userId: w.userId, tokenAddress: w.tokenAddress } },
      create: w,
      update: { thresholdPct: w.thresholdPct, refPrice: w.refPrice, ticker: w.ticker },
    });
  },
  async remove(userId, tokenAddress) {
    const r = await (prisma as any).stockWatch.deleteMany({ where: { userId, ...(tokenAddress ? { tokenAddress } : {}) } });
    return r.count as number;
  },
  async update(id, data) {
    await (prisma as any).stockWatch.update({ where: { id }, data });
  },
};

export const validThreshold = (n: number) => Number.isFinite(n) && n >= MIN_THRESHOLD_PCT && n <= MAX_THRESHOLD_PCT;

export interface AlertMessage {
  ticker: string;
  from: number;
  to: number;
  changePercent: number;
}

export const alertText = (m: AlertMessage): string => {
  const up = m.changePercent > 0;
  return `*${m.ticker} is ${up ? "up" : "down"} ${Math.abs(m.changePercent).toFixed(1)}%* ${up ? "▲" : "▼"}\n\n$${m.from.toFixed(2)} → $${m.to.toFixed(2)} a share since I last told you.\n\nWant to know why? *why is ${m.ticker} ${up ? "up" : "down"}?*\nSee the chart: *price of ${m.ticker}*\nBuy some: *buy $10 of ${m.ticker}*\nStop following: *unwatch ${m.ticker}*`;
};

/**
 * One pass: price each followed stock once, tell anyone whose threshold was crossed. Returns how many messages were
 * sent. A stock that cannot be priced is skipped; a message that cannot be delivered is retried on the next pass
 * (the reference price only moves once it was sent).
 */
export async function runWatchPass(deps: {
  store: WatchStore;
  price(ticker: string): Promise<number | null>;
  notify(userId: string, text: string): Promise<void>;
  now?: () => number;
}): Promise<number> {
  const now = (deps.now ?? Date.now)();
  const watches = await deps.store.all();
  const prices = new Map<string, number | null>();
  let sent = 0;
  for (const w of watches) {
    if (!prices.has(w.ticker)) prices.set(w.ticker, await deps.price(w.ticker).catch(() => null));
    const price = prices.get(w.ticker);
    if (price == null || !(price > 0)) continue;
    // The first price seen becomes the reference: nobody is told about a move that happened before they followed.
    if (w.refPrice == null || !(w.refPrice > 0)) {
      await deps.store.update(w.id, { refPrice: price }).catch(() => undefined);
      continue;
    }
    const change = ((price - w.refPrice) / w.refPrice) * 100;
    if (Math.abs(change) < w.thresholdPct) continue;
    if (w.lastAlertAt && now - new Date(w.lastAlertAt).getTime() < COOLDOWN_MS) continue;
    try {
      await deps.notify(w.userId, alertText({ ticker: w.ticker, from: w.refPrice, to: price, changePercent: change }));
      await deps.store.update(w.id, { refPrice: price, lastAlertAt: new Date(now) });
      sent++;
    } catch (error: any) {
      logger.warn("Could not send a price alert; will try again", { userId: w.userId, error: error?.message });
    }
  }
  return sent;
}
