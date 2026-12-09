/** Extracts a contract address and chain from free text or action options. */

export const ADDRESS_RE = /0x[0-9a-fA-F]{40}/;

/** Chain names accepted in text (the API answers for chains 1, 8453, 42161, 10, 137, 56). */
export const CHAIN_IDS: Record<string, number> = {
  ethereum: 1,
  mainnet: 1,
  eth: 1,
  base: 8453,
  arbitrum: 42161,
  "arbitrum one": 42161,
  optimism: 10,
  polygon: 137,
  bsc: 56,
  "bnb chain": 56,
  "bnb smart chain": 56,
};

export interface Target {
  address: string;
  chainId?: number;
}

export function chainFromText(text: string): number | undefined {
  const lower = text.toLowerCase();
  const idMatch = lower.match(/chain(?:\s*id)?\s*[:=#]?\s*(\d{1,7})\b/);
  if (idMatch) return Number(idMatch[1]);
  // earliest mention wins ("base mainnet" -> base); on the same position the longer name wins
  let best: { index: number; length: number; id: number } | undefined;
  for (const [name, id] of Object.entries(CHAIN_IDS)) {
    const m = new RegExp(`\\b${name.replace(/ /g, "\\s+")}\\b`).exec(lower);
    if (!m) continue;
    if (!best || m.index < best.index || (m.index === best.index && name.length > best.length)) {
      best = { index: m.index, length: name.length, id };
    }
  }
  return best?.id;
}

export function targetFromText(text: string): Target | null {
  const m = text.match(ADDRESS_RE);
  if (!m) return null;
  return { address: m[0], chainId: chainFromText(text) };
}

function asChainId(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isInteger(v) && v > 0) return v;
  if (typeof v === "string") {
    if (/^\d+$/.test(v)) return Number(v);
    return CHAIN_IDS[v.trim().toLowerCase()];
  }
  return undefined;
}

/** Looks for the destination of a send in an action's options (common key names used by EVM plugins). */
export function targetFromOptions(options: Record<string, unknown> | undefined): Target | null {
  if (!options) return null;
  const pools: Record<string, unknown>[] = [options];
  for (const nested of ["parameters", "params", "content"]) {
    const v = options[nested];
    if (v && typeof v === "object") pools.push(v as Record<string, unknown>);
  }
  for (const o of pools) {
    const addr = [o.to, o.toAddress, o.contractAddress, o.contract, o.target, o.address].find(
      (a): a is string => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a),
    );
    if (addr) {
      return { address: addr, chainId: asChainId(o.chainId ?? o.chain_id ?? o.chain ?? o.network ?? o.fromChain) };
    }
  }
  return null;
}
