import { registerRail } from "@/rails/registry";
import { relayPayoutRail, relayRail } from "@/rails/relay";
import { autoRampOfframpRail } from "@/rails/autoRamp";

export * from "@/rails/types";
export * from "@/rails/state";
export * from "@/rails/registry";
export { mapBridgeStatus, summariseQuoteStatuses, bridgeEvent, relayRail, relayPayoutRail } from "@/rails/relay";
export * from "@/rails/limits";
export * from "@/rails/router";
export { mapOfframpEvent, autoRampOfframpRail } from "@/rails/autoRamp";

/** Register the built-in rails. Safe to call more than once. */
export function registerBuiltInRails(): void {
  registerRail(relayRail);
  registerRail(relayPayoutRail);
  registerRail(autoRampOfframpRail);
}
