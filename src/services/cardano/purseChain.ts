import { PURSE_SCRIPT_CODE } from "@/services/cardano/purseScript";
import { deriveUserKey } from "@/services/cardano/keys";

// Purse money on Cardano: lock at the purse script address with the members in an inline datum, spend with the members'
// signatures. Lucid Evolution is ESM-only, so it is loaded at runtime. The operator wallet pays fees and collateral.

type Network = "Preprod" | "Mainnet";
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
  const address: string = L.validatorToAddress(cfg.network, script);
  const operator: string = await lucid.wallet().address();
  const memberKeys = (ids: string[]) => ids.map((id) => deriveUserKey(cfg.masterSecret, id));
  const datumOf = (ids: string[], threshold: number) =>
    L.Data.to(new L.Constr(0, [memberKeys(ids).map((k) => k.keyHash), BigInt(threshold)]));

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

  return {
    address,
    operator,
    /** Put `lovelace` into a purse for these members (WhatsApp user ids). Returns the tx hash. */
    lock: (memberIds: string[], threshold: number, lovelace: bigint) =>
      withShim(async () => {
        const tx = await lucid.newTx().pay.ToContract(address, { kind: "inline", value: datumOf(memberIds, threshold) }, { lovelace }).complete();
        return (await tx.sign.withWallet().complete()).submit();
      }),
    /** The purse's UTxOs for this member set. */
    utxos: (memberIds: string[], threshold: number) =>
      withShim(async () => {
        const d = datumOf(memberIds, threshold);
        return (await lucid.utxosAt(address)).filter((u: any) => u.datum === d);
      }),
    /** Spend all of a purse's UTxOs, signed by the approving members, paying `lovelace` to `to`; the rest returns to the purse. */
    spend: (memberIds: string[], threshold: number, approvers: string[], to: string, lovelace: bigint) =>
      withShim(async () => {
        const utxos = await lucid.utxosAt(address).then((us: any[]) => us.filter((u) => u.datum === datumOf(memberIds, threshold)));
        if (!utxos.length) throw new Error("This purse has nothing on chain");
        const keys = memberKeys(approvers);
        let tx = lucid.newTx().collectFrom(utxos, L.Data.void()).attach.SpendingValidator(script).pay.ToAddress(to, { lovelace });
        const total = utxos.reduce((s: bigint, u: any) => s + u.assets.lovelace, 0n);
        if (total - lovelace >= 2_000_000n)
          tx = tx.pay.ToContract(address, { kind: "inline", value: datumOf(memberIds, threshold) }, { lovelace: total - lovelace - 500_000n });
        for (const k of keys) tx = tx.addSignerKey(k.keyHash);
        let s = (await tx.complete()).sign.withWallet();
        for (const k of keys) s = s.sign.withPrivateKey(k.sk);
        return (await s.complete()).submit();
      }),
    awaitTx: (hash: string) => withShim(() => lucid.awaitTx(hash, 3000)),
  };
}
