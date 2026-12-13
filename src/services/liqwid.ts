import { utxoCbor, type KoiosUtxo } from "@/services/cardano/cbor";
import type { CardanoWallet } from "@/services/cardano/wallet";

// ============================================
// Liqwid: lend on Cardano. Supply an asset (USDCx, ADA, ...) to earn the market's supply rate; withdraw it later.
// Liqwid builds the transaction for us (its API returns unsigned CBOR); we sign it with the bot's wallet and send it back
// to be submitted. Preview is the testnet. Rates move with borrower demand, so we read them live and never promise one.
// ============================================

export type LiqwidNetwork = "preview" | "mainnet";

const ENDPOINT: Record<LiqwidNetwork, string> = {
  mainnet: "https://v2.api.liqwid.finance/graphql",
  preview: "https://v2.api.preview.liqwid.dev/graphql",
};
const KOIOS: Record<LiqwidNetwork, string> = {
  mainnet: "https://api.koios.rest/api/v1",
  preview: "https://preprod.koios.rest/api/v1",
};

export interface LiqwidMarket {
  id: string;
  name: string;
  /** Yearly supply rate as a percentage. */
  supplyApyPercent: number;
  borrowApyPercent: number;
  decimals: number;
  delisting: boolean;
  private: boolean;
}

type Fetch = typeof fetch;
export interface LiqwidOpts { network?: LiqwidNetwork; fetchImpl?: Fetch }

async function gql<T>(o: LiqwidOpts, query: string, variables: unknown): Promise<T> {
  const f = o.fetchImpl ?? fetch;
  const res = await f(ENDPOINT[o.network ?? "preview"], {
    method: "POST",
    headers: { "content-type": "application/json", "X-App-Source": "3rike-pay" },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`Liqwid answered ${res.status}`);
  const body: any = await res.json();
  if (body.errors?.length) throw new Error(`Liqwid: ${body.errors[0].message}`);
  return body.data as T;
}

const MARKETS = `query($input: MarketsInput){ liqwid { data { markets(input:$input){ results { id displayName supplyAPY borrowAPY delisting private asset { decimals } } } } } }`;

export async function listMarkets(o: LiqwidOpts = {}): Promise<LiqwidMarket[]> {
  const d: any = await gql(o, MARKETS, { input: { perPage: 100, page: 0 } });
  return (d.liqwid.data.markets.results as any[]).map((m) => ({
    id: m.id, name: m.displayName, supplyApyPercent: Number(m.supplyAPY) * 100, borrowApyPercent: Number(m.borrowAPY) * 100,
    decimals: Number(m.asset?.decimals ?? 6), delisting: !!m.delisting, private: !!m.private,
  }));
}

/** One market by id (case-insensitive), or null. Refuses nothing: callers decide whether a delisting market is acceptable. */
export async function getMarket(id: string, o: LiqwidOpts = {}): Promise<LiqwidMarket | null> {
  return (await listMarkets(o)).find((m) => m.id.toLowerCase() === id.toLowerCase()) ?? null;
}

/** The wallet's spendable outputs, as Liqwid wants them (CBOR hex). Plain key outputs only. */
export async function walletUtxos(address: string, o: LiqwidOpts = {}, addressBytes?: Uint8Array): Promise<string[]> {
  const f = o.fetchImpl ?? fetch;
  const res = await f(`${KOIOS[o.network ?? "preview"]}/address_info`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ _addresses: [address] }) });
  if (!res.ok) throw new Error(`Koios answered ${res.status}`);
  const rows = (await res.json()) as any[];
  const set: KoiosUtxo[] = rows[0]?.utxo_set ?? [];
  if (!addressBytes) throw new Error("addressBytes is required to encode the outputs");
  return set.filter((u: any) => !u.inline_datum && !u.datum_hash && !u.reference_script).map((u) => utxoCbor(u, addressBytes));
}

interface TxInput { marketId: string; amount: bigint; wallet: CardanoWallet; utxos: string[] }
const txInput = (i: TxInput) => ({ marketId: i.marketId, amount: Number(i.amount), address: i.wallet.address, changeAddress: i.wallet.address, otherAddresses: [i.wallet.address], utxos: i.utxos });

const SUPPLY = `query($input: SupplyTransactionInput!){ liqwid { transactions { supply(input:$input){ cbor } } } }`;
const WITHDRAW = `query($input: WithdrawTransactionInput!){ liqwid { transactions { withdraw(input:$input){ cbor } } } }`;
const SUBMIT = `mutation($input: SubmitTransactionInput!){ submitTransaction(input:$input) }`;

/** Supply `amount` (the asset's smallest unit) to a market. Returns what the submit call returned (the transaction id). */
export async function supply(p: { marketId: string; amount: bigint; wallet: CardanoWallet; utxos: string[] } & LiqwidOpts): Promise<unknown> {
  if (p.amount <= 0n) throw new Error("Amount must be more than zero");
  const d: any = await gql(p, SUPPLY, { input: txInput(p) });
  return signAndSubmit(p, d.liqwid.transactions.supply.cbor, p.wallet);
}

/** Withdraw `amount` (the asset's smallest unit) from a market. */
export async function withdraw(p: { marketId: string; amount: bigint; wallet: CardanoWallet; utxos: string[] } & LiqwidOpts): Promise<unknown> {
  if (p.amount <= 0n) throw new Error("Amount must be more than zero");
  const d: any = await gql(p, WITHDRAW, { input: txInput(p) });
  return signAndSubmit(p, d.liqwid.transactions.withdraw.cbor, p.wallet);
}

async function signAndSubmit(o: LiqwidOpts, cbor: string, wallet: CardanoWallet): Promise<unknown> {
  const witness = wallet.signTx(cbor);
  const d: any = await gql(o, SUBMIT, { input: { transaction: cbor, signature: witness } });
  return d.submitTransaction;
}
