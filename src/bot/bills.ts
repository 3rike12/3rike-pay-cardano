import { parseBillsRequest } from "@/utils/billsNlu";
import { OrderRefused } from "@/services/orderErrors";
import * as bills from "@/services/bills";
import { config } from "@/config";
import { createLogger } from "@/utils/logger";
import crypto from "node:crypto";

const logger = createLogger("bills-bot");

export interface BillsBotDeps {
  send(phone: string, text: string): Promise<unknown>;
}

/** Everything here is test money: every amount is written "test ₦" and every message says it is a test. */
const TAG = "🧪 *Test mode*, not real money\n";
const ref = (kind: string) => `${kind}-${crypto.randomUUID()}`;
const bills_ = (units: bigint) => (Number(units) / 1e6).toLocaleString("en-NG", { maximumFractionDigits: 4 });

const HELP = [
  `${TAG}*Naira T-bills* 🇳🇬`,
  "• *get test naira*: free test naira to play with",
  "• *buy ₦5000 of tbills*: put naira into T-bills",
  "• *my tbills*: what you hold and what it's worth",
  "• *my tngn wallet*: your Cardano address; *send 100 tngn to addr…* sends it to any Cardano wallet",
  "• *sell my tbills*: cash out to your naira wallet",
  "• *borrow ₦2000 against my tbills*: a loan, with your bills as security",
  "• *my loan* / *repay my loan*",
  "",
  "👛 Want a shared, locked wallet with friends? Say *create a purse*: everyone approves what leaves it, and it earns yield.",
].join("\n");

/** Naira T-bills over WhatsApp. `tryHandle` answers only messages that are clearly about them and returns false otherwise. */
export function createBillsBot(deps: BillsBotDeps) {
  const m = (n: number) => `test ₦${n.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const say = (phone: string, text: string) => deps.send(phone, `${TAG}${text}`);

  async function tryHandle(phone: string, user: any, text: string): Promise<boolean> {
    if (!bills.billsEnabled()) return false;
    const req = parseBillsRequest(text);
    if (!req) return false;
    try {
      switch (req.intent) {
        case "faucet": {
          const bal = await bills.faucet(user.id);
          await say(phone, bal === null ? `You've already taken today's test naira. Come back tomorrow, or use what you have: *my tbills*.` : `You have ${m(bal)} to play with. Try *buy ₦5000 of tbills*.`);
          return true;
        }
        case "help":
          await deps.send(phone, HELP);
          return true;
        case "holdings": {
          const [h, price, loans, cash] = await Promise.all([bills.holdings(user.id), bills.billPrice(), bills.openLoans(user.id), bills.testNaira(user.id)]);
          if (h.units <= 0n && !loans.length) {
            await say(phone, `You don't hold any naira T-bills yet (you have ${m(cash)}). Try *buy ₦5000 of tbills*.\n\nA bill is worth ${price.toFixed(4)} naira today and grows a little every day.`);
            return true;
          }
          const lines = [`*Your naira T-bills*`, `Test naira in your wallet: ${m(cash)}`, `${bills_(h.units)} bills, worth about *${m(h.value)}*`, `Price per bill: ${price.toFixed(4)} naira`];
          if (loans.length) lines.push("", ...loans.map((l) => `Loan: you owe ${m(l.owed)} (borrowed ${m(l.principal)}), ${bills_(l.collateralUnits)} bills held as security.`));
          const limit = await bills.borrowLimit(user.id);
          if (limit > 0) lines.push("", `You can borrow up to ${m(limit)} against them.`);
          await say(phone, lines.join("\n"));
          return true;
        }
        case "wallet": {
          const a = bills.walletAddress(user.id);
          await say(phone, a ? `Your tNGN lives at this Cardano address:\n\n${a}\n\nSend *send 100 tngn to addr…* to move it to any Cardano wallet.` : "tNGN on Cardano isn't switched on yet.");
          return true;
        }
        case "transfer": {
          const tx = await bills.sendOut({ reference: ref("bill-send"), userId: user.id, units: BigInt(Math.round(req.amount * 1e6)), to: req.address });
          await say(phone, `✅ Sent ${req.amount} tNGN to ${req.address.slice(0, 14)}…\n\nTransaction: ${tx}\nIt shows up in that wallet in a minute or so.`);
          return true;
        }
        case "buy": {
          const r = await bills.buyBills({ reference: ref("bill-buy"), userId: user.id, naira: req.naira });
          if (r.state === "filled") await say(phone, `✅ Bought ${bills_(r.units)} naira T-bills for ${m(r.naira)}.\n\nThey grow in value every day. Send *my tbills* to see them.`);
          else if (r.state === "refunded") await say(phone, `That didn't go through, so your test naira is back. (${r.failure ?? "the price moved"})`);
          else await say(phone, `⏳ Your ${m(r.naira)} is going into T-bills. It's taking a moment: we'll message you when it's done.`);
          return true;
        }
        case "sell": {
          let units: bigint | undefined;
          if (req.naira) {
            const price = await bills.billPrice();
            units = BigInt(Math.ceil((req.naira / price) * 1e6));
          }
          const r = await bills.sellBills({ reference: ref("bill-sell"), userId: user.id, units });
          if (r.state === "filled") await say(phone, `✅ Sold your T-bills. ${m(r.naira)} is now in your test wallet.`);
          else if (r.state === "refunded") await say(phone, `That didn't go through, so your bills are back with you. (${r.failure ?? "the price moved"})`);
          else await say(phone, `⏳ Cashing out your T-bills. It's taking a moment: we'll message you when it's done.`);
          return true;
        }
        case "borrow": {
          const loan = await bills.borrow({ reference: ref("bill-loan"), userId: user.id, naira: req.naira });
          await say(phone, `✅ ${m(loan.principal)} is in your naira wallet.\n\nYour T-bills (${bills_(loan.collateralUnits)}) are held as security until you repay. Interest is ${config.bills.loanRatePercent}% a year. Send *repay my loan* any time.`);
          return true;
        }
        case "loans": {
          const loans = await bills.openLoans(user.id);
          await say(phone, loans.length ? loans.map((l) => `You owe *${m(l.owed)}* (borrowed ${m(l.principal)} at ${l.rateBps / 100}% a year). Send *repay my loan* to pay it off and get your T-bills back.`).join("\n\n") : "You don't have a loan.");
          return true;
        }
        case "repay": {
          const l = await bills.repay({ userId: user.id });
          await say(phone, `✅ Loan repaid: ${m(l.owed)}. Your ${bills_(l.collateralUnits)} T-bills are back with you.`);
          return true;
        }
      }
    } catch (error: any) {
      if (error instanceof OrderRefused || error?.name === "OrderRefused") {
        await say(phone, error.message);
        return true;
      }
      logger.error("Bills request failed", { error: error?.message });
      await say(phone, "Something went wrong with that. Please try again in a moment.");
      return true;
    }
    return false;
  }

  return { tryHandle };
}
