// Every transaction the bot builds carries this metadata, so all of 3riKE Pay's activity can be found and counted on chain.
// Label 674 is CIP-20 (a transaction message); explorers show it. Each string is at most 64 bytes, as the standard requires.
export const TAG_LABEL = 674;
export const tagMeta = (kind: string) => ({ msg: ["3riKE Pay", kind] });
