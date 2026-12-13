import { explorerUrl, chainEnabled } from "@/services/purseOnChain";

/** The line about the Cardano side: a link when the transaction went through, a note when it is queued for retry. */
const chainNote = (tx?: string | null) => (tx ? `\nOn chain: ${explorerUrl(tx)}` : chainEnabled() ? "\n⏳ The on-chain step is queued and retries on its own." : "");
import { parsePurseRequest, parseProposalAnswer } from "@/utils/purseNlu";
import * as funds from "@/services/purseFunds";
import { OrderRefused } from "@/services/orderErrors";
import * as purses from "@/services/purse";
import { billsEnabled } from "@/services/bills";
import { createLogger } from "@/utils/logger";

const logger = createLogger("purse-bot");

export interface PurseBotDeps {
  send(phone: string, text: string): Promise<unknown>;
}

const TAG = "🧪 *Test mode*, not real money\n";
const HELP = [
  `${TAG}*Purses* 👛: a fund you share`,
  "• *create a purse called Trip with +2348012345678, +2348098765432, 5000 each*",
  "• *approve purse Trip* / *decline purse Trip*: answer an invite (approving puts your share in)",
  "• *my purses*: what you're in",
  "• *cancel purse Trip*: pull one that's still waiting",
  "• *send 2000 from purse Trip to +2348012345678* (or *to wallet addr1...*, or *cash out 2000 from purse Trip*): the others approve first",
  "• *borrow 2000 from purse Trip*: up to half your share, 12% a year",
  "• *approve P4821* / *reject P4821*: answer a request. *repay purse loan Trip* pays a loan back; *claim overdue loan from purse Trip* asks the others to take its collateral.",
].join("\n");

const kobo = (k: bigint) => `test ₦${(Number(k) / 100).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Purses over WhatsApp. `tryHandle` answers only messages that name a purse and returns false otherwise. */
export function createPurseBot(deps: PurseBotDeps) {
  const say = (phone: string, text: string) => deps.send(phone, `${TAG}${text}`);
  const who = (p: purses.PurseView, userId: string) => p.members.filter((m) => m.userId !== userId).length;

  /** The open purse someone means: by name, or their only one. `needLoan` is only used to word nothing differently; kept simple. */
  async function openPurse(userId: string, name?: string, _needLoan = false): Promise<purses.PurseView | string> {
    const mine = (await purses.myPurses(userId)).filter((p) => p.state === "active" && (!name || p.name.toLowerCase() === name.toLowerCase()));
    if (mine.length === 1) return mine[0];
    return mine.length ? "You're in more than one purse. Say which: *... from purse <name>*." : "You have no open purse. Create one with *create a purse called ...*.";
  }

  async function handleAnswer(phone: string, user: any, a: { code: string; approve: boolean }): Promise<boolean> {
    try {
      const r = await funds.vote({ code: a.code, userId: user.id, approve: a.approve });
      if (r.outcome === "ignored") { await say(phone, `*${a.code}* isn't waiting on you (already answered, closed, or not yours).`); return true; }
      const all = (await purses.myPurses(user.id)).find((p) => p.id === (r as any).proposal?.purseId);
      const others = (all?.members ?? []).filter((m) => m.userId !== user.id);
      if (r.outcome === "recorded") { await say(phone, `Recorded. ${r.approvals} of ${r.needed} approvals so far.`); return true; }
      if (r.outcome === "rejected") {
        await say(phone, `*${a.code}* is rejected.`);
        for (const m of others) await say(m.phone, `*${a.code}* was rejected.`).catch(() => undefined);
        return true;
      }
      const amt = kobo(r.proposal.amount);
      await say(phone, `✅ Approved and done: ${amt} (${a.code}).${chainNote(r.chainTx)}`);
      for (const m of others) await say(m.phone, `✅ *${a.code}* went through: ${amt}.`).catch(() => undefined);
      if (r.toPhone && r.proposal.kind === "spend") await say(r.toPhone, `You received ${amt} from a purse.`).catch(() => undefined);
      return true;
    } catch (error: any) {
      if (error instanceof OrderRefused) { await say(phone, error.message); return true; }
      logger.error("purse answer failed", { error: error?.message });
      await say(phone, "Something went wrong with that. Try again in a moment.");
      return true;
    }
  }

  async function tryHandle(phone: string, user: any, text: string): Promise<boolean> {
    if (!billsEnabled()) return false; // purses ride on the same test-money switch as the T-bills
    const answer = parseProposalAnswer(text);
    if (answer) return handleAnswer(phone, user, answer);
    const req = parsePurseRequest(text);
    if (!req) return false;
    try {
      switch (req.intent) {
        case "help":
          await deps.send(phone, HELP);
          return true;
        case "create": {
          const { purse, invited } = await purses.createPurse({ creatorId: user.id, name: req.name, memberPhones: req.phones, contributionNaira: req.naira });
          await say(phone, `👛 *${purse.name}* is waiting on ${invited.length} ${invited.length === 1 ? "person" : "people"}. Your share (${kobo(purse.contribution)}) is already in. When everyone approves, the purse opens.`);
          for (const i of invited) {
            await say(i.phone, `${user.name || phone} invited you to a purse: *${purse.name}*.\nYour share is ${kobo(purse.contribution)} (${purse.members.length} people). Approving puts it in.\n\nReply *approve purse ${purse.name}* or *decline purse ${purse.name}*.`).catch((e) => logger.warn("invite not delivered", { error: String(e) }));
          }
          return true;
        }
        case "approve":
        case "decline": {
          const target = await purses.resolveInvitation(user.id, req.name);
          if (target === "none") { await say(phone, "You have no purse waiting on you."); return true; }
          if (target === "many") { await say(phone, "You have more than one purse waiting. Say which: *approve purse <name>*."); return true; }
          const r = await purses.respond({ userId: user.id, purseId: target.id, approve: req.intent === "approve" });
          if (r.outcome === "ignored") { await say(phone, "That purse isn't waiting on you any more."); return true; }
          if (r.outcome === "declined") {
            await say(phone, `You declined *${r.purse.name}*. It's cancelled and everyone's share is back.`);
            for (const m of r.purse.members.filter((m) => m.userId !== user.id)) await say(m.phone, `*${r.purse.name}* was cancelled: someone declined. Your share is back in your test wallet.`).catch(() => undefined);
            return true;
          }
          if (r.activated) {
            await say(phone, `✅ You're in. Everyone approved, so *${r.purse.name}* is open with ${kobo(r.purse.total)} locked.${chainNote(r.chainTx)}`);
            for (const m of r.purse.members.filter((m) => m.userId !== user.id)) await say(m.phone, `✅ *${r.purse.name}* is open: everyone approved. ${kobo(r.purse.total)} is in the purse.`).catch(() => undefined);
          } else {
            const left = r.purse.members.filter((m) => m.status === "invited").length;
            await say(phone, `✅ You're in. Your ${kobo(r.purse.contribution)} is locked in *${r.purse.name}*. Waiting on ${left} more.`);
          }
          return true;
        }
        case "cancel": {
          const mine = (await purses.myPurses(user.id)).filter((p) => p.creatorId === user.id && p.state === "pending" && (!req.name || p.name.toLowerCase() === req.name.toLowerCase()));
          if (mine.length !== 1) { await say(phone, mine.length ? "Say which one: *cancel purse <name>*." : "You have no waiting purse to cancel."); return true; }
          await purses.cancelPurse({ userId: user.id, purseId: mine[0].id });
          await say(phone, `*${mine[0].name}* is cancelled and the shares are back.`);
          for (const m of mine[0].members.filter((m) => m.userId !== user.id)) await say(m.phone, `*${mine[0].name}* was cancelled by the person who started it.`).catch(() => undefined);
          return true;
        }
        case "send":
        case "borrow": {
          const target = await openPurse(user.id, req.name);
          if (typeof target === "string") { await say(phone, target); return true; }
          const dest = req.intent === "send" ? req.to : null;
          const { proposal, notify } = await funds.propose({
            purseId: target.id, proposerId: user.id, kind: req.intent === "send" ? "spend" : "loan", amount: BigInt(Math.round(req.naira * 100)),
            destination: dest?.kind, toPhone: dest?.kind === "member" ? dest.phone : undefined, toAddress: dest?.kind === "wallet" ? dest.address : undefined,
          });
          const what = req.intent === "borrow" ? `borrow ${kobo(proposal.amount)}` : `send ${kobo(proposal.amount)} ${dest?.kind === "member" ? `to ${dest.phone}` : dest?.kind === "wallet" ? "to a wallet" : "out to cash"}`;
          await say(phone, `Asked the others in *${target.name}* to approve: you want to ${what}. It needs ${target.threshold} yes (you're one). Code *${proposal.code}*.`);
          for (const n of notify) await say(n.phone, `${user.name || phone} wants to ${what} from *${target.name}*.\nReply *approve ${proposal.code}* or *reject ${proposal.code}*.`).catch(() => undefined);
          return true;
        }
        case "claim": {
          const target = await openPurse(user.id, req.name);
          if (typeof target === "string") { await say(phone, target); return true; }
          const { proposal, notify } = await funds.propose({ purseId: target.id, proposerId: user.id, kind: "claim", amount: 0n });
          await say(phone, `Asked the others in *${target.name}* to approve taking the collateral of the overdue loan. It needs ${target.threshold} yes (you're one). Code *${proposal.code}*.`);
          for (const n of notify) await say(n.phone, `${user.name || phone} wants *${target.name}* to take the collateral of an overdue loan.\nReply *approve ${proposal.code}* or *reject ${proposal.code}*.`).catch(() => undefined);
          return true;
        }
        case "repay": {
          const target = await openPurse(user.id, req.name, true);
          if (typeof target === "string") { await say(phone, target); return true; }
          const r = await funds.repayLoan({ purseId: target.id, userId: user.id });
          await say(phone, r ? `✅ Paid back ${kobo(r.paid)} to *${target.name}* (${kobo(r.interest)} of it interest, which stays in the purse).${chainNote(r.chainTx)}` : `You have no loan from *${target.name}*.`);
          return true;
        }
        case "list": {
          const list = await purses.myPurses(user.id);
          if (!list.length) { await say(phone, "You're not in any purse yet.\n\n" + HELP.split("\n").slice(1, 3).join("\n")); return true; }
          const lines: string[] = [];
          for (const p of list) {
            if (p.state !== "active") { lines.push(`👛 *${p.name}*: waiting on ${p.members.filter((m) => m.status === "invited").length} of ${p.members.length}, ${kobo(p.total)} in`); continue; }
            const s = await funds.standing(p.id, user.id);
            lines.push(`👛 *${p.name}*: open, ${p.members.length} people, ${kobo(s.total)} in (earning ${((p.rateBps ?? 0) / 100).toFixed(0)}% a year)\nYour share ${kobo(s.shareKobo)}${s.owedKobo > 0n ? `, you owe ${kobo(s.owedKobo)}` : ""}. You can borrow up to ${kobo(s.borrowLimitKobo)}.`);
          }
          await say(phone, lines.join("\n\n"));
          return true;
        }
      }
    } catch (error: any) {
      if (error instanceof OrderRefused) { await say(phone, error.message); return true; }
      logger.error("purse request failed", { error: error?.message });
      await say(phone, "Something went wrong with that. Try again in a moment.");
      return true;
    }
    return false;
  }
  return { tryHandle };
}
