# safetocall

SafeToCall: before your agent sends a transaction, check whether the contract was upgraded recently, has a queued
timelock change (and when it executes), and who can change it. Read-only. One call. Pay per call over x402.

This package is a small client for the SafeToCall API with no runtime dependencies, plus:

- `safetocall/ai-sdk`: a [Vercel AI SDK](https://ai-sdk.dev) tool (`ai@7`, built with `tool({ inputSchema })`) and a
  wrapper that checks the destination of your own transaction-sending tool before it runs.
- a pre-send guard helper (`preSendCheck`) for any other framework.

## What an answer contains

| Field | Meaning |
|---|---|
| `verdict` | `no_flags_found`, `caution` or `stop`. `no_flags_found` means none of the listed checks raised a warning signal, nothing more. `null` when the server sent any other value or a malformed answer: treat it as caution or worse (the guard fails closed). |
| `verdict_as_returned` | Present only when the server sent an unrecognized verdict value (it is never mapped to `no_flags_found`). |
| `malformed` | Present when the answer was rejected as malformed (missing or empty `not_checked[]`, or a token `no_flags_found` without `token.checks_passed: true`). |
| `reason` | The first verdict signal (or the no_flags_found text). |
| `checked_at_block` | Block all chain reads were pinned to. |
| `highlights.code_changes` | Is it upgradeable, current implementation, last code change (upgrade or creation) and its age. |
| `highlights.queued_changes` | Timelock / governance operations queued against the contract: call, class, ETA, hours left, timelock. |
| `highlights.who_can_change_it` | Final holders of owner/upgrade power: EOA, Safe (with threshold), timelock (with delay). |
| `not_checked` | What this answer did not check. Mandatory and never empty; an answer without it is treated as malformed. |
| `verdict_signals` | Every stop reason first, then caution reasons. |
| `unknowns` | `{field, reason}` for each fact that could not be determined (that field is `null`). |
| `evidence` | `{label, what, url}` explorer links (`label === what`; the server sends both keys, `label` is read first). |
| `signature` | `{scheme: "EIP-191 personal_sign", signer, message, signature, verify}` from the service key (signer also at `GET /v1/signer`). |

Every other field of the `safetocall/v0.2` answer (`flags`, `token` with `checks_passed` / `checks_not_passed[]`,
`pending_changes`, `billing.tier` = `x402` / `free` / `internal`, ...) is passed through unchanged. A token answer is
`no_flags_found` only if `token.checks_passed` is true.

Decide on `verdict` only. `reason` and `verdict_signals` are texts for people and can be reworded (for example
"token: not all token checks passed - deep check recommended: ...", "liquidity owner not determined (...)" and
"liquidity is not locked - normal for large tokens", all `caution`).

Not an audit. Not a phishing, scam or malware scanner. Not financial advice. Logic bugs are not covered.

## Install

```sh
npm install safetocall            # core client only
npm install safetocall ai zod     # with the AI SDK tool (ai >= 7)
```

No install scripts. Published tarball hashes are listed in the release notes (`HASHES.txt`).

## Core client

```ts
import { check } from "safetocall";

const result = await check(8453, "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", { days: 7 });

switch (result.status) {
  case "answer":            console.log(result.answer.verdict, result.answer.highlights); break;
  case "payment_required":  console.log("HTTP 402, nothing charged", result.paymentOptions); break;
  case "error":             console.log(result.message, "charged:", result.charged); break;
}
```

`check(chainId, address, { days, fetch, freeTierSigner, apiUrl, timeoutMs, signal })` never throws for HTTP outcomes.

- Response time: an already-seen or watched contract is answered with a warm p95 under 2 s; a brand-new contract or
  token can take up to ~25 s (cold p95 under 25 s). `timeoutMs` defaults to 30000; keep it at 30000 or more for full
  answers. A timeout returns `{ status: "error", timedOut: true }` (no verdict).

- Chains: 1 Ethereum, 8453 Base, 42161 Arbitrum One, 10 Optimism, 137 Polygon, 56 BSC. Other ids and malformed
  addresses are rejected locally, before any request.
- **Paying per call (x402, USDC; from $0.02 per check ($0.02 cached, $0.05 fresh); 5 free checks/day per signing address):** pass a fetch wrapped with an x402 client. This package never sees a key.
  Note: payments run on Base Sepolia testnet (`eip155:84532`) until the mainnet launch (`eip155:8453`).

  ```ts
  import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
  import { registerExactEvmScheme } from "@x402/evm/exact/client";
  import { privateKeyToAccount } from "viem/accounts";

  const client = new x402Client();
  client.setSpendControls({ maxAmountPerPayment: 0.05 });           // cap per call
  registerExactEvmScheme(client, { signer: privateKeyToAccount(process.env.PAYER_KEY as `0x${string}`) });
  const result = await check(1, address, { fetch: wrapFetchWithPayment(fetch, client) });
  ```
  Use a dedicated low-balance account for the payer key.
- **Free tier (5 calls per signing address per UTC day):** pass `freeTierSigner` (any object with an EIP-55
  `address` and `signMessage`, for example a viem account). It signs
  `SafeToCall free tier|<address>|<YYYY-MM-DD>` (EIP-191); no funds move.
- Without either, the result is `{ status: "payment_required", charged: false, paymentOptions }`.
- Signature checks (free): `verifyAnswer(result.raw)` POSTs the answer as returned to `/v1/verify` (signature AND
  unedited body); `verifySignature(message, signature)` calls `GET /v1/verify?message=..&signature=..` (signature
  only); `getSigner()` reads `GET /v1/signer`.

## Vercel AI SDK

```ts
import { generateText, isStepCount } from "ai";
import { safeToCallTools } from "safetocall/ai-sdk";

const { text } = await generateText({
  model: "openai/gpt-5-mini",
  prompt: "Before I deposit into 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 on Base: was it upgraded recently, is a change queued, and who can change it?",
  tools: safeToCallTools({ freeTierSigner }),   // or { fetch: x402Fetch }
  stopWhen: isStepCount(3),
});
```

See [docs/ai-sdk.md](docs/ai-sdk.md) for the tool output, `guardSendTool`, and an offline example
(`examples/ai-sdk-basic`, mocked model and mocked fetch).

## Pre-send guard (any framework)

```ts
import { preSendCheck } from "safetocall";

const decision = await preSendCheck({ chainId: tx.chainId, to: tx.to }, { mode: "block", fetch: x402Fetch });
if (!decision.allow) throw new Error(decision.reason);
```

| mode | behaviour |
|---|---|
| `warn` (default) | `allow` is always `true`; `reason` carries the summary. |
| `block` | `allow` is `false` for a verdict in `blockOn` (default `["stop"]`) on a contract, and when no usable verdict was obtained (unsupported chain, failed or timed-out check, unpaid 402, unrecognized verdict such as `safe`, malformed answer): fail closed. |
| `off` | no request. |

The helper does not send, sign or change any transaction.

## Module formats

ESM and CommonJS builds with types. The `safetocall/ai-sdk` subpath imports `ai`, which is ESM-only and needs
Node 22 or later; from CommonJS this relies on Node's `require(esm)` support. The core client runs on Node 20+.

## License

MIT
