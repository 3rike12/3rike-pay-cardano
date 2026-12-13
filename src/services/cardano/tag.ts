// The tNGN (T-bill) transactions carry this metadata, so that activity can be found and counted on chain. Purses and loans do not.
// Label 674 is CIP-20 (a transaction message); explorers show it. Each string is at most 64 bytes, as the standard requires.
export const TAG_LABEL = 674;
export const tagMeta = (kind: string) => ({ msg: ["3riKE Pay", kind] });
