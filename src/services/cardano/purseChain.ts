import { PURSE_SCRIPT_CODE } from "@/services/cardano/purseScript";
import { AsyncLocalStorage } from "node:async_hooks";
import { LOAN_SCRIPT_CODE } from "@/services/cardano/loanScript";
import { deriveUserKey, userAddress } from "@/services/cardano/keys";

// Purse money on Cardano: lock at the purse script address with the members in an inline datum, spend with the members'
// signatures. Lucid Evolution is ESM-only, so it is loaded at runtime. The operator wallet pays fees and collateral.

type Network = "Preprod" | "Mainnet";
export type Assets = Record<string, bigint>;
export interface Output { address: string; assets: Assets; /** inline datum (CBOR hex) */ datum?: string }
export interface LoanTerms { borrowerId: string; unit: string; principal: bigint; rateBps: number; startMs: bigint; dueMs: bigint }
/** A job runs inside this: the signed transaction is handed to `save` (and stored) before it is submitted. */
export const journalStore = new AsyncLocalStorage<{ save: (hash: string, cbor: string) => Promise<void> }>();
const YEAR_MS = 31_536_000_000n;
/** Principal plus simple interest, rounded up: the same arithmetic as the loan validator. */
export const owedUnits = (principal: bigint, rateBps: number, elapsedMs: bigint) => {
  const e = elapsedMs < 0n ? 0n : elapsedMs;
  const denom = 10_000n * YEAR_MS;
  return principal + (principal * BigInt(rateBps) * e + denom - 1n) / denom;
};
export interface ChainConfig {
  network: Network;
  koiosUrl: string;
  /** bech32 `ed25519_sk1…` of the operator wallet. */
  operatorSk: string;
  /** 32-byte hex master secret the member keys are derived from. */
  masterSecret: string;
}

const loadLucid = (): Promise<any> => new Function("m", "return import(m)")("@lucid-evolution/lucid");

// Koios returns empty fields in shapes Lucid's strict schema rejects; normalise them.
function koiosFetch(): typeof fetch {
  const real = globalThis.fetch;
  return (async (...a: Parameters<typeof fetch>) => {
    const res = await real(...a);
    const text = await res.text();
    const fixed = text
      .replace(/"inline_datum":\s*\{\s*"bytes":\s*null,\s*"value":\s*null\s*\}/g, '"inline_datum":null')
      .replace(/"asset_list":\s*"\[\]"/g, '"asset_list":[]')
      .replace(/"reference_script":\s*\{\s*"hash":\s*null[^}]*\}/g, '"reference_script":null');
    return new Response(fixed, { status: res.status, statusText: res.statusText, headers: res.headers });
  }) as typeof fetch;
}

export async function purseChain(cfg: ChainConfig) {
  const L = await loadLucid();
  const script = { type: "PlutusV3", script: PURSE_SCRIPT_CODE };
  const mk = async () => {
    const prev = globalThis.fetch;
    globalThis.fetch = koiosFetch();
    try {
      return await L.Lucid(new L.Koios(cfg.koiosUrl), cfg.network);
    } finally {
      globalThis.fetch = prev;
    }
  };
  const lucid = await mk();
  lucid.selectWallet.fromPrivateKey(cfg.operatorSk);
  const loanScript = { type: "PlutusV3", script: LOAN_SCRIPT_CODE };
  const address: string = L.validatorToAddress(cfg.network, script);
  const loanAddress: string = L.validatorToAddress(cfg.network, loanScript);
  const net = () => (cfg.network === "Mainnet" ? "mainnet" : "preprod") as "mainnet" | "preprod";
  const purseHash: string = L.getAddressDetails(address).paymentCredential.hash;
  const operator: string = await lucid.wallet().address();
  const memberKeys = (ids: string[]) => ids.map((id) => deriveUserKey(cfg.masterSecret, id));
  const datumOf = (ids: string[], threshold: number) =>
    L.Data.to(new L.Constr(0, [memberKeys(ids).map((k) => k.keyHash), BigInt(threshold)]));

  const loanDatumOf = (ids: string[], threshold: number, t: LoanTerms) => {
    const unit = t.unit;
    const lender = new L.Constr(0, [new L.Constr(1, [purseHash]), new L.Constr(1, [])]);
    const purse = new L.Constr(0, [memberKeys(ids).map((k) => k.keyHash), BigInt(threshold)]);
    return L.Data.to(new L.Constr(0, [deriveUserKey(cfg.masterSecret, t.borrowerId).keyHash, lender, purse, unit === "lovelace" ? "" : unit.slice(0, 56), unit === "lovelace" ? "" : unit.slice(56), t.principal, BigInt(t.rateBps), t.startMs, t.dueMs]));
  };

  /** Save the signed transaction (so a crash cannot lose track of it), then submit it. */
  const finish = async (signed: any): Promise<string> => {
    const j = journalStore.getStore();
    if (j) await j.save(signed.toHash(), signed.toCBOR());
    return signed.submit();
  };

  // The fetch shim must be active for every provider call, not only construction.
  const withShim = async <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = globalThis.fetch;
    globalThis.fetch = koiosFetch();
    try {
      return await fn();
    } finally {
      globalThis.fetch = prev;
    }
  };

  const self: any = {
    address,
    operator,
    /** Put `assets` (unit -> amount; "lovelace" for ADA) into a purse for these members. A USDCx purse needs ~2 ADA alongside. Returns the tx hash. */
    lock: (memberIds: string[], threshold: number, assets: Assets) =>
      withShim(async () => {
        const tx = await lucid.newTx().pay.ToContract(address, { kind: "inline", value: datumOf(memberIds, threshold) }, assets).complete();
        return finish(await tx.sign.withWallet().complete());
      }),
    /** The purse's UTxOs for this member set. */
    utxos: (memberIds: string[], threshold: number) =>
      withShim(async () => {
        const d = datumOf(memberIds, threshold);
        return (await lucid.utxosAt(address)).filter((u: any) => u.datum === d);
      }),
    /** What the purse holds on chain, summed per unit. */
    balance: async (memberIds: string[], threshold: number): Promise<Assets> => {
      const out: Assets = {};
      for (const u of await withShim(async () => (await lucid.utxosAt(address)).filter((x: any) => x.datum === datumOf(memberIds, threshold))))
        for (const [k, v] of Object.entries(u.assets as Assets)) out[k] = (out[k] ?? 0n) + v;
      return out;
    },
    /**
     * Spend the purse's UTxOs into `outputs`, signed by the approving members. Whatever is left goes back to the purse
     * exactly (the operator wallet pays the fee), so the purse is never charged for gas.
     */
    spendOutputs: (memberIds: string[], threshold: number, approvers: string[], outputs: Output[], extra?: (tx: any) => any) =>
      withShim(async () => {
        const d = datumOf(memberIds, threshold);
        const utxos = (await lucid.utxosAt(address)).filter((u: any) => u.datum === d);
        if (!utxos.length) throw new Error("This purse has nothing on chain");
        const total: Assets = {};
        for (const u of utxos) for (const [k, v] of Object.entries(u.assets as Assets)) total[k] = (total[k] ?? 0n) + v;
        const left: Assets = { ...total };
        for (const o of outputs)
          for (const [k, v] of Object.entries(o.assets)) {
            if ((left[k] ?? 0n) < v) throw new Error(`The purse holds less ${k === "lovelace" ? "ADA" : "of that token"} than that`);
            left[k] -= v;
            if (left[k] === 0n && k !== "lovelace") delete left[k];
          }
        let tx = lucid.newTx().collectFrom(utxos, L.Data.void()).attach.SpendingValidator(script);
        for (const o of outputs) tx = o.datum ? tx.pay.ToContract(o.address, { kind: "inline", value: o.datum }, o.assets) : tx.pay.ToAddress(o.address, o.assets);
        if (Object.values(left).some((v) => v > 0n)) tx = tx.pay.ToContract(address, { kind: "inline", value: d }, left);
        for (const k of memberKeys(approvers)) tx = tx.addSignerKey(k.keyHash);
        if (extra) tx = extra(tx);
        let sb = (await tx.complete()).sign.withWallet();
        for (const k of memberKeys(approvers)) sb = sb.sign.withPrivateKey(k.sk);
        return finish(await sb.complete());
      }),
    /** Pay `assets` from the purse to `to`. */
    spend: (memberIds: string[], threshold: number, approvers: string[], to: string, assets: Assets) =>
      self.spendOutputs(memberIds, threshold, approvers, [{ address: to, assets }]),

    // ---- loans: the principal goes to the borrower, the collateral is locked at the loan script ----
    loanAddress,
    loanDatum: (memberIds: string[], threshold: number, t: LoanTerms) => loanDatumOf(memberIds, threshold, t),
    /** Lend: principal to the borrower's address, collateral locked at the loan script. Both come out of the purse. */
    openLoan: (memberIds: string[], threshold: number, approvers: string[], t: LoanTerms, collateral: bigint) =>
      self.spendOutputs(memberIds, threshold, approvers, [
        { address: userAddress(cfg.masterSecret, t.borrowerId, net()), assets: { [t.unit]: t.principal } },
        { address: loanAddress, assets: { [t.unit]: collateral }, datum: loanDatumOf(memberIds, threshold, t) },
      ]),
    /** The borrower repays: principal plus interest to the purse, collateral released back to the purse. */
    repayLoan: (memberIds: string[], threshold: number, t: LoanTerms, now = Date.now()) =>
      withShim(async () => {
        const ld = loanDatumOf(memberIds, threshold, t);
        const loans = (await lucid.utxosAt(loanAddress)).filter((u: any) => u.datum === ld);
        if (!loans.length) throw new Error("That loan is not on chain");
        const upper = BigInt(now) + 600_000n;
        const due = owedUnits(t.principal, t.rateBps, upper - t.startMs);
        const bk = deriveUserKey(cfg.masterSecret, t.borrowerId);
        const borrowerAddr = userAddress(cfg.masterSecret, t.borrowerId, net());
        const mine = (await lucid.utxosAt(borrowerAddr)).filter((u: any) => !u.datum);
        const collateral: Assets = {};
        for (const u of loans) for (const [k, v] of Object.entries(u.assets as Assets)) collateral[k] = (collateral[k] ?? 0n) + v;
        const purseDatum = datumOf(memberIds, threshold);
        const heldMine: Assets = {};
        for (const u of mine) for (const [k, v] of Object.entries(u.assets as Assets)) heldMine[k] = (heldMine[k] ?? 0n) + v;
        if ((heldMine[t.unit] ?? 0n) < due) throw new Error("The borrower's address holds less than the loan is worth now");
        const back: Assets = { ...heldMine, [t.unit]: heldMine[t.unit] - due };
        if (back[t.unit] === 0n) delete back[t.unit];
        let tx = lucid.newTx().collectFrom(loans, L.Data.to(new L.Constr(0, []))).collectFrom(mine).attach.SpendingValidator(loanScript)
          .pay.ToContract(address, { kind: "inline", value: purseDatum }, { [t.unit]: due })
          .pay.ToContract(address, { kind: "inline", value: purseDatum }, collateral)
          .addSignerKey(bk.keyHash).validTo(Number(upper));
        if (Object.keys(back).length) tx = tx.pay.ToAddress(borrowerAddr, back); // the borrower keeps what is left
        return finish(await (await tx.complete()).sign.withWallet().sign.withPrivateKey(bk.sk).complete());
      }),
    /** After the due time the purse's members, by their threshold, take the collateral. */
    claimLoan: (memberIds: string[], threshold: number, approvers: string[], t: LoanTerms, now = Date.now()) =>
      withShim(async () => {
        const ld = loanDatumOf(memberIds, threshold, t);
        const loans = (await lucid.utxosAt(loanAddress)).filter((u: any) => u.datum === ld);
        if (!loans.length) throw new Error("That loan is not on chain");
        const collateral: Assets = {};
        for (const u of loans) for (const [k, v] of Object.entries(u.assets as Assets)) collateral[k] = (collateral[k] ?? 0n) + v;
        let tx = lucid.newTx().collectFrom(loans, L.Data.to(new L.Constr(1, []))).attach.SpendingValidator(loanScript)
          .pay.ToContract(address, { kind: "inline", value: datumOf(memberIds, threshold) }, collateral).validFrom(now);
        for (const k of memberKeys(approvers)) tx = tx.addSignerKey(k.keyHash);
        let sb = (await tx.complete()).sign.withWallet();
        for (const k of memberKeys(approvers)) sb = sb.sign.withPrivateKey(k.sk);
        return finish(await sb.complete());
      }),
    /** Send USDCx from the operator wallet to an address (used to fund a borrower's repayment in the demo). */
    topUp: (to: string, assets: Assets) =>
      withShim(async () => (await (await lucid.newTx().pay.ToAddress(to, assets).complete()).sign.withWallet().complete()).submit()),
    /** From a purse's yield wallet back into the purse (with the purse datum), signed by the yield key. */
    returnToPurse: (memberIds: string[], threshold: number, yieldSk: string, assets: Assets) =>
      withShim(async () => {
        const yl = await mk();
        yl.selectWallet.fromPrivateKey(yieldSk);
        const tx = await yl.newTx().pay.ToContract(address, { kind: "inline", value: datumOf(memberIds, threshold) }, assets).complete();
        return finish(await tx.sign.withWallet().complete());
      }),
    /** Submit a transaction that was signed earlier. Safe to repeat: the ledger refuses the same transaction twice. */
    submitSigned: (cbor: string): Promise<string> => withShim(() => lucid.config().provider.submitTx(cbor)),
    /** Has this transaction been confirmed on chain? */
    confirmed: async (hash: string): Promise<boolean> => {
      const r = await fetch(`${cfg.koiosUrl}/tx_status`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ _tx_hashes: [hash] }) });
      return Number(((await r.json()) as any[])[0]?.num_confirmations ?? 0) > 0;
    },
    /** What an address holds on chain. */
    held: (addr: string): Promise<Assets> =>
      withShim(async () => {
        const out: Assets = {};
        for (const u of await lucid.utxosAt(addr)) for (const [k, v] of Object.entries(u.assets as Assets)) out[k] = (out[k] ?? 0n) + v;
        return out;
      }),
    /** Wait until the transaction has a confirmation (Koios tx_status), up to `timeoutMs`. */
    awaitTx: async (hash: string, timeoutMs = 180_000) => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        try {
          const r = await fetch(`${cfg.koiosUrl}/tx_status`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ _tx_hashes: [hash] }) });
          const row = ((await r.json()) as any[])[0];
          if (row && Number(row.num_confirmations) > 0) return true;
        } catch { /* try again */ }
        await new Promise((res) => setTimeout(res, 4000));
      }
      return false;
    },
  };
  // Script transactions need an ADA-only UTxO of the operator as collateral. If there is none (the wallet holds tokens),
  // make one: 6 ADA sent to the operator itself.
  await withShim(async () => {
    const ok = (await lucid.wallet().getUtxos()).some((u: any) => Object.keys(u.assets).length === 1 && u.assets.lovelace >= 5_000_000n);
    if (ok) return;
    const tx = await lucid.newTx().pay.ToAddress(operator, { lovelace: 6_000_000n }).complete();
    const hash = await (await tx.sign.withWallet().complete()).submit();
    await self.awaitTx(hash);
  });
  return self as typeof self;
}