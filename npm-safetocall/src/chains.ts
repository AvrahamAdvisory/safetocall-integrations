/**
 * Chains the SafeToCall API answers for.
 * Same list as the API (safetocall/v0.2: 1, 8453, 42161, 10, 137, 56); any other chain id gets HTTP 400.
 */
export const SUPPORTED_CHAINS: Readonly<Record<number, string>> = Object.freeze({
  1: "Ethereum",
  8453: "Base",
  42161: "Arbitrum One",
  10: "Optimism",
  137: "Polygon",
  56: "BSC",
});

export const SUPPORTED_CHAIN_IDS: readonly number[] = Object.freeze(Object.keys(SUPPORTED_CHAINS).map(Number));

export function isSupportedChain(chainId: unknown): chainId is number {
  return typeof chainId === "number" && Number.isInteger(chainId) && chainId in SUPPORTED_CHAINS;
}

export const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

export function isAddress(value: unknown): value is string {
  return typeof value === "string" && ADDRESS_PATTERN.test(value);
}
