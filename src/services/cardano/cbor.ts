// A small CBOR toolkit for what we need to do with Cardano transactions: find the body of a transaction (to hash and
// sign it), build the witness a signature goes in, and encode a wallet UTxO. No dependency: this is the whole format.

const hexToBytes = (h: string) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ""), "hex"));
export const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const concat = (...p: Uint8Array[]) => Uint8Array.from(Buffer.concat(p));

function head(major: number, n: bigint | number): Uint8Array {
  const v = BigInt(n);
  if (v < 24n) return Uint8Array.of((major << 5) | Number(v));
  if (v < 0x100n) return Uint8Array.of((major << 5) | 24, Number(v));
  if (v < 0x10000n) return Uint8Array.of((major << 5) | 25, Number(v >> 8n), Number(v & 0xffn));
  if (v < 0x100000000n) return Uint8Array.of((major << 5) | 26, ...[24, 16, 8, 0].map((s) => Number((v >> BigInt(s)) & 0xffn)));
  return Uint8Array.of((major << 5) | 27, ...[56, 48, 40, 32, 24, 16, 8, 0].map((s) => Number((v >> BigInt(s)) & 0xffn)));
}

export const cUint = (n: bigint | number) => head(0, n);
export const cBytes = (b: Uint8Array) => concat(head(2, b.length), b);
export const cArray = (items: Uint8Array[]) => concat(head(4, items.length), ...items);
export const cMap = (entries: [Uint8Array, Uint8Array][]) => concat(head(5, entries.length), ...entries.flat());

/** The offset just past the CBOR item that starts at `off`. Handles indefinite-length items. */
export function itemEnd(buf: Uint8Array, off: number): number {
  const first = buf[off];
  if (first === undefined) throw new Error("CBOR ended early");
  const major = first >> 5;
  const info = first & 31;
  let p = off + 1;
  let arg = 0n;
  if (info < 24) arg = BigInt(info);
  else if (info <= 27) {
    const n = 1 << (info - 24);
    for (let i = 0; i < n; i++) arg = (arg << 8n) | BigInt(buf[p + i]);
    p += n;
  } else if (info === 31) {
    if (major === 7) throw new Error("Unexpected CBOR break");
    // indefinite length: items until a 0xff break
    while (buf[p] !== 0xff) {
      p = itemEnd(buf, p);
      if (major === 5) p = itemEnd(buf, p);
    }
    return p + 1;
  } else throw new Error("Bad CBOR");
  switch (major) {
    case 0: case 1: case 7: return p;
    case 2: case 3: return p + Number(arg);
    case 4: for (let i = 0n; i < arg; i++) p = itemEnd(buf, p); return p;
    case 5: for (let i = 0n; i < arg * 2n; i++) p = itemEnd(buf, p); return p;
    case 6: return itemEnd(buf, p);
  }
  throw new Error("Bad CBOR");
}

/** The exact bytes of a transaction's body (the first element of [body, witnesses, valid, auxiliary]). The hash of these is what gets signed. */
export function txBodyBytes(txCbor: string): Uint8Array {
  const buf = hexToBytes(txCbor);
  if (buf[0] >> 5 !== 4) throw new Error("A transaction is a CBOR array");
  // skip the array head to the first element
  const info = buf[0] & 31;
  const start = info === 31 ? 1 : info < 24 ? 1 : 1 + (1 << (info - 24));
  return buf.slice(start, itemEnd(buf, start));
}

/** A witness set holding one key witness: {0: [[vkey, signature]]}. */
export function witnessSet(vkey: Uint8Array, signature: Uint8Array): string {
  return toHex(cMap([[cUint(0), cArray([cArray([cBytes(vkey), cBytes(signature)])])]]));
}

export interface KoiosUtxo { tx_hash: string; tx_index: number; value: string; asset_list?: { policy_id: string; asset_name: string | null; quantity: string }[] }

/** A wallet UTxO as a CBOR TransactionUnspentOutput [[txhash, index], output]. Plain key-address outputs only (no datum or script). */
export function utxoCbor(u: KoiosUtxo, addressBytes: Uint8Array): string {
  const assets = u.asset_list ?? [];
  let value: Uint8Array;
  if (!assets.length) value = cUint(BigInt(u.value));
  else {
    const byPolicy = new Map<string, [Uint8Array, Uint8Array][]>();
    for (const a of assets) {
      const list = byPolicy.get(a.policy_id) ?? [];
      list.push([cBytes(hexToBytes(a.asset_name ?? "")), cUint(BigInt(a.quantity))]);
      byPolicy.set(a.policy_id, list);
    }
    value = cArray([cUint(BigInt(u.value)), cMap([...byPolicy].map(([p, l]) => [cBytes(hexToBytes(p)), cMap(l)] as [Uint8Array, Uint8Array]))]);
  }
  const output = cMap([[cUint(0), cBytes(addressBytes)], [cUint(1), value]]);
  return toHex(cArray([cArray([cBytes(hexToBytes(u.tx_hash)), cUint(u.tx_index)]), output]));
}
