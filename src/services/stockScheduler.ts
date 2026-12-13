import { sweepGifts } from "@/services/pendingGifts";
import { resumeStuckBillOrders } from "@/services/bills";
import { acquireLock } from "@/utils/idempotency";
import { getStockVenue } from "@/services/stockVenue";
import { reconcileStuckOrders } from "@/services/stockOrders";
import { getStocks } from "@/services/stocks";
import { recordPrices, prismaPriceStore } from "@/services/priceHistory";
import { prismaWatchStore, runWatchPass } from "@/services/stockWatch";
import { prismaBriefStore, runBriefPass } from "@/services/stockBrief";
import { positions } from "@/services/positions";
import { fetchStockInfo } from "@/services/stockChart";
import { createLogger } from "@/utils/logger";

const logger = createLogger("stock-scheduler");

/** How long an order may sit unfinished before the background pass resolves it. Longer than any normal venue call. */
export const STUCK_AFTER_MS = 5 * 60_000;

/**
 * One pass of the background work: record new prices, then resolve any order left unfinished.
 * Safe to run from several instances at once (every step is idempotent); the lock only avoids doing it twice.
 */
/** Price alerts are checked this often. Prices are fetched once per followed ticker, not per person. */
export const WATCH_EVERY_MS = 10 * 60_000;
let lastWatchRun = 0;

export interface SchedulerDeps {
  /** Send a message to a person. Without it, price alerts are not run. */
  notifyUser?(userId: string, text: string): Promise<void>;
}

export async function runStockJobs(deps: SchedulerDeps = {}): Promise<{ stuck: number } | null> {
  if (deps.notifyUser) {
    try {
      await runBriefPass({
        store: prismaBriefStore,
        info: (t) => fetchStockInfo(t),
        notify: deps.notifyUser,
        // What they hold plus what they follow.
        tickersFor: async (userId) => {
          const [held, stocks, followed] = await Promise.all([positions.list(userId), getStocks(), prismaWatchStore.list(userId)]);
          const heldTickers = held.map((h) => stocks.find((s) => s.address === h.tokenAddress)?.ticker).filter((t): t is string => !!t);
          return [...heldTickers, ...followed.map((w) => w.ticker)];
        },
      });
    } catch (error: any) {
      logger.warn("Morning brief failed", { error: error?.message });
    }
  }
  if (deps.notifyUser && Date.now() - lastWatchRun >= WATCH_EVERY_MS) {
    lastWatchRun = Date.now();
    try {
      await runWatchPass({ store: prismaWatchStore, price: async (t) => (await fetchStockInfo(t))?.price ?? null, notify: deps.notifyUser });
    } catch (error: any) {
      logger.warn("Price alerts failed", { error: error?.message });
    }
  }
  try {
    await recordPrices(await getStocks(), prismaPriceStore);
  } catch (error: any) {
    logger.warn("Could not record prices", { error: error?.message });
  }
  // Gifts nobody claimed in time go back to the sender, and any a crash left half done are finished.
  try {
    for (const g of await sweepGifts()) {
      await deps.notifyUser?.(g.fromUserId, "A gift you sent to someone new wasn't claimed in 30 days, so the shares are back with you. Send *my stocks* to see them.").catch(() => undefined);
    }
  } catch (error: any) {
    logger.warn("Gift sweep failed", { error: error?.message });
  }
  // Naira T-bill orders that were paid for but not settled are finished (a no-op when bills are off).
  try {
    await resumeStuckBillOrders();
  } catch (error: any) {
    logger.warn("Bill order pass failed", { error: error?.message });
  }
  if (!getStockVenue()) return null;
  const stuck = await reconcileStuckOrders(STUCK_AFTER_MS);
  if (stuck) logger.info("Stock jobs ran", { stuck });
  return { stuck };
}

/** Start the background pass on a timer. Returns a function that stops it. */
export function startStockScheduler(deps: SchedulerDeps = {}, intervalMs = 60_000): () => void {
  const tick = async () => {
    const lock = await acquireLock("stock-scheduler", Math.max(1, Math.floor(intervalMs / 1000) - 5));
    if (!lock) return;
    try {
      await runStockJobs(deps);
    } catch (error: any) {
      logger.error("Stock jobs failed", { error: error?.message });
    } finally {
      await lock.release();
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  logger.info("Stock scheduler started", { everyMs: intervalMs });
  return () => clearInterval(timer);
}
