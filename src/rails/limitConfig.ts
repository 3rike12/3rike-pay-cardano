import { config } from "@/config";

// Where each rail's minimum and maximum come from. Kept apart from the check
// itself so a rail can read its own limits without importing the registry.

export interface Limits {
  minUsd?: number;
  maxUsd?: number;
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/**
 * A rail's limits from config. `RAIL_<ID>_MIN_USD` / `_MAX_USD` win; otherwise
 * the defaults below. Read at call time, so a changed config applies at once.
 */
export function configuredLimits(railId: string): Limits {
  const c: any = config;
  const own = c.rails?.[railId] ?? {};
  const treasury = c.treasury ?? {};
  switch (railId) {
    case "relay":
      return {
        // A $1 bridge costs about 2 cents through Relay, so the floor is one dollar.
        minUsd: num(own.minUsd) ?? num(treasury.minTopUpUsd) ?? 1,
        maxUsd: num(own.maxUsd) ?? num(treasury.maxWithdrawUsd),
      };
    case "relay-payout":
    case "autoramp":
      return {
        minUsd: num(own.minUsd) ?? num(treasury.minWithdrawUsd),
        maxUsd: num(own.maxUsd) ?? num(treasury.maxWithdrawUsd),
      };
    default:
      return { minUsd: num(own.minUsd), maxUsd: num(own.maxUsd) };
  }
}
