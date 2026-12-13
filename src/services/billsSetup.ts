import { config } from "@/config";
import { setBills } from "@/services/bills";
import { getReceipt } from "@/services/chainRpc";
import { createPrivyTradeSigner } from "@/services/privyTradeSigner";
import { prismaTradeStore } from "@/services/venues/prismaTradeStore";
import { chainNavReader, createTBillVenue } from "@/services/venues/tbill";
import { createLogger } from "@/utils/logger";

const logger = createLogger("bills-setup");
const ADDR = /^0x[a-fA-F0-9]{40}$/;
/** The only chain the proof of concept may run on. The tokens are mocks. */
const BASE_SEPOLIA = "eip155:84532";

/** Switch the naira T-bills on when configured. Never throws; anything missing leaves them off and says why. */
export function registerBills(): boolean {
  const b = config.bills;
  if (!b.contract && !b.cngn) return false;
  if (!ADDR.test(b.contract) || !ADDR.test(b.cngn)) {
    logger.error("Naira T-bills need both BILLS_CONTRACT and BILLS_CNGN_CONTRACT (addresses); they stay off");
    return false;
  }
  if (b.caip2 !== BASE_SEPOLIA) {
    logger.error("Naira T-bills are a testnet proof of concept: BILLS_CAIP2 must be Base Sepolia; they stay off", { caip2: b.caip2 });
    return false;
  }
  const missing = [!config.privy.enabled && "the Privy treasury wallet (PRIVY_*)", !config.treasury.address && "TREASURY_ADDRESS"].filter(Boolean);
  if (missing.length) {
    logger.error("Naira T-bills are not fully configured; they stay off", { missing });
    return false;
  }
  try {
    const venue = createTBillVenue({
      contract: b.contract,
      usdc: b.cngn, // the payment token: cNGN
      treasury: config.treasury.address,
      signer: createPrivyTradeSigner({ allowedTargets: [b.contract, b.cngn], caip2: b.caip2 }),
      store: prismaTradeStore,
      maxBuyUsdcUnits: 5_000_000n * 1_000_000n, // 5 million naira in one buy, a defensive cap
      readNav: chainNavReader(b.rpcUrl, b.contract),
      // Receipts must come from the bills' own chain (Base Sepolia), not the treasury's (mainnet) RPC.
      getReceipt: (txHash) => getReceipt(txHash, b.rpcUrl),
    });
    setBills({ venue, token: { address: b.contract.toLowerCase(), decimals: 6 } });
    logger.info("Naira T-bills registered (testnet proof of concept)", { contract: b.contract });
    return true;
  } catch (error: any) {
    logger.error("Could not set up the naira T-bills; they stay off", { error: error?.message });
    return false;
  }
}
