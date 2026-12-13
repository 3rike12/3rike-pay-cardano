import { config } from "@/config";
import { setStockVenue } from "@/services/stockVenue";
import { setStockCatalogueOverride } from "@/services/stocks";
import { createDemoVenue, demoStocks } from "@/services/venues/demo";
import { createLogger } from "@/utils/logger";

const logger = createLogger("stock-venue-setup");

/**
 * Register the configured trading venue. Only the demo venue exists on this branch (no chain trading): anything else
 * leaves stocks switched off. Never throws.
 */
export function registerConfiguredVenue(): boolean {
  const v = (config as any).stocks?.venue ?? {};
  if (!v.kind) {
    logger.info("No stock venue configured; buying and selling stocks stays off");
    return false;
  }
  if (v.kind === "demo") {
    // A pretend market for demos: nothing is traded on any chain.
    setStockVenue(createDemoVenue());
    setStockCatalogueOverride((now) => demoStocks(now));
    logger.warn("DEMO stock venue registered: trades are simulated, no real money moves");
    return true;
  }
  logger.error("Unknown STOCKS_VENUE; stocks stay off", { kind: v.kind });
  return false;
}
