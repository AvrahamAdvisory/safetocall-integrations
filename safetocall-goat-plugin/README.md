# safetocall-goat-plugin

SafeToCall: before your agent sends a transaction, check whether the contract was upgraded recently, has a queued timelock change (and when it executes), and who can change it. Read-only. One call. Pay per call over x402.

> Third-party package (not part of the GOAT repository, which is archived) following the [GOAT plugin structure](https://github.com/goat-sdk/goat/tree/main/typescript/packages/plugins) (`PluginBase` + `@Tool` service + `createToolParameters`), built with tsup like the in-repo plugins. Built and tested against `@goat-sdk/core` 0.5.0.

## Tool

`safetocall_check_contract_before_send`
- `address` (required): contract address
- `chainId` (optional): EVM chain id; defaults to the wallet's chain. API chains at the time of writing: 1, 8453, 42161, 10, 137, 56
- `days` (optional): look-back window for recent code changes, 1-365 (server default 7)

Returns JSON (schema `safetocall/v0.2`): `verdict` (`no_flags_found` | `caution` | `stop`), `verdict_meaning`, `reason`, `checked_at_block`, `request`, `not_checked` (never empty), `verdict_signals`, `unknowns` (`{field, reason}`), `evidence` (`{label, what, url}` with `label === what`, max 8), `signature` (`{scheme: "EIP-191 personal_sign", signer, message, signature, verify}`; check with `GET /v1/verify?message=..&signature=..` or `POST /v1/verify` with the whole answer), and the rest of the SafeToCall answer (`flags`, `proxy`, `control`, `code_history`, `pending_changes`, `token`, `billing`, ...). `no_flags_found` means no listed check raised a warning signal; it is not an audit and does not cover phishing, malware or logic bugs.

Any other verdict value (including the old word `safe`) gives `verdict: null` with the word in `verdict_as_returned`; an answer with a missing or empty `not_checked[]` (or a token `no_flags_found` without `token.checks_passed: true`) gives `verdict: null` with a `malformed` reason. Treat `null` as caution or worse.

Without payment configured, the tool returns the HTTP 402 payment requirements (no verdict, nothing charged). HTTP 400/503 answers are not charged.

## Install

```bash
npm install safetocall-goat-plugin
```

## Usage

```ts
import { getOnChainTools } from "@goat-sdk/adapter-vercel-ai";
import { viem } from "@goat-sdk/wallet-viem";
import { safetocall } from "safetocall-goat-plugin";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";

// Optional: pay per call over x402 with a dedicated low-balance account, capped per payment
const payer = new x402Client();
payer.setSpendControls({ maxAmountPerPayment: 0.05 });
registerExactEvmScheme(payer, { signer: payerAccount });
const payingFetch = wrapFetchWithPayment(fetch, payer);

const tools = await getOnChainTools({
  wallet: viem(walletClient),
  plugins: [safetocall({ fetch: payingFetch /* or: useFreeTier: true */ })],
});
```

Options: `apiUrl` (default `SAFETOCALL_API_URL` env, then `https://safetocall.xyz`), `fetch` (x402-capable fetch to pay), `useFreeTier` (wallet signs `SafeToCall free tier|<address>|<YYYY-MM-DD>` with EIP-191 once per UTC day; 5 calls/day; needs an EOA-style signature), `timeoutMs` (default 30000).

Response time: an already-seen or watched contract is answered with a warm p95 under 2 s; a brand-new contract or
token can take up to ~25 s (cold p95 under 25 s). Keep `timeoutMs` at 30000 or more; a timeout returns
`{ error: true, timedOut: true }` with no verdict. Decide on `verdict` only; `reason` and `verdict_signals` are texts
for people and can be reworded.

## Development

```bash
npm install --ignore-scripts
npm run typecheck
npm test     # builds with tsup (+swc for decorator metadata), then vitest against dist/; fetch mocked, no network
```

Remote MCP: `https://safetocall.xyz/mcp` (streamable HTTP, no auth, free and rate-limited: 10 calls/min and 30/day per IP, 500/day in total; answers carry `billing.tier: "internal"`). This plugin does not use it; it calls the HTTP API.

## Links

- API docs: https://safetocall.xyz/docs (OpenAPI: https://safetocall.xyz/openapi.json)

## License
MIT
