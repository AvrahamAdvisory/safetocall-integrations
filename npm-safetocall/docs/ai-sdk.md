# SafeToCall with the Vercel AI SDK

Planned public URL of this page: `https://safetocall.xyz/docs/ai-sdk` (the domain is live; this page is not on the site yet).

Tested offline with `ai@7.1.3` and `zod@4.6.7` (mocked model and mocked fetch). Tools in `ai@7` are declared with
`tool({ description, inputSchema, execute })`; this package uses `inputSchema` (the `ai@4` name `parameters` is not used).

## 1. The tool

```ts
import { safeToCallTools, checkContractTool } from "safetocall/ai-sdk";

tools: safeToCallTools(opts)                                  // { check_contract_before_send: Tool }
tools: { contractCheck: checkContractTool(opts) }             // same tool, your own key
```

Input (`inputSchema`, zod):

| field | type | notes |
|---|---|---|
| `chainId` | integer | 1, 8453, 42161, 10, 137, 56 (others return `status: "error"`, no request sent) |
| `address` | string | `0x` + 40 hex characters |
| `days` | integer 1..365, optional | look-back window for recent code changes (server default 7) |

Options (`opts`): `apiKey` (prepaid checks, full answer), `route` (`"auto"` default = free MCP endpoint unless a key,
`fetch` or signer is given; `"free"`; `"http"`), `fetch` (x402-paying fetch or a mock), `freeTierSigner`, `apiUrl`, `timeoutMs` (default 30000;
an already-seen or watched contract is answered with a warm p95 under 2 s, a brand-new contract or token can take up
to ~25 s, so keep it at 30000 or more), `fullAnswer` (return every answer field instead of the compact view).

Output (compact view, keys in this order):

```jsonc
{
  "status": "answer",                    // or "payment_required" | "error"
  "request": { "chain_id": 8453, "address": "0x..." },
  "verdict": "caution",                  // no_flags_found | caution | stop; null = unrecognized/malformed (fail closed)
  "verdict_meaning": "...",
  "reason": "queued change setFee(uint256) executes in 30.0 h",
  "checked_at_block": 21000000,
  "recent_code_changes": { "upgradeable": true, "implementation": "0x...", "last_code_change": {...}, "code_age_days": 41.5, "upgraded_last_7d": false, ... },
  "queued_changes": { "operations": [{ "call": "setFee(uint256)", "eta": "...", "eta_in_hours": 30, "timelock": "0x...", ... }], "timelock_radar_covers_chain": true },
  "who_can_change_it": [{ "address": "0x...", "kind": "safe-multisig", "safe_threshold": "3/5" }],
  "verdict_signals": [],
  "not_checked": ["..."],                // never empty; an answer without it is treated as malformed
  "unknowns": [{ "field": "...", "reason": "..." }],
  "evidence": [{ "label": "address", "what": "address", "url": "https://basescan.org/address/0x..." }],
  "signature": { "scheme": "EIP-191 personal_sign", "signer": "0x...", "message": "{...}", "signature": "0x...", "verify": "..." }
}
```

When the server sends an unrecognized verdict value (for example `safe`), `verdict` is `null` and
`verdict_as_returned` carries the word; it is never mapped to `no_flags_found`. A missing or empty `not_checked[]`
gives `verdict: null` with a `malformed` reason. Check the signature with `verifyAnswer(result.raw)`
(`POST /v1/verify`) or `verifySignature(message, signature)` (`GET /v1/verify`).

HTTP 402 is returned as `{ "status": "payment_required", "charged": false, "paymentOptions": [...] }`, so the model
can report that payment is not configured instead of failing.

## 2. Free by default, paying for the full answer

- No options: the free public MCP endpoint (`https://safetocall.xyz/mcp`, rate-limited per IP). Condensed answer
  (`verdict`, `reason`, `not_checked`, `verdict_signals` on a stop, `unknowns`, `"source": "free_mcp"`); fields that
  only the full answer has (`checked_at_block`, `evidence`, `signature`, highlights) are empty.
- API key with prepaid checks: `safeToCallTools({ apiKey })` or env `SAFETOCALL_API_KEY`.

- Per call over x402 (USDC, from $0.02 per check ($0.02 cached, $0.05 fresh); 5 free checks/day per signing address): `safeToCallTools({ fetch: wrapFetchWithPayment(fetch, x402Client) })`, see the
  README for a spend-capped x402 client. Note: payments settle in USDC on Base mainnet (eip155:8453).
- Free tier, 5 calls per signing address per UTC day: `safeToCallTools({ freeTierSigner: privateKeyToAccount(key) })`.
  The key only signs a daily EIP-191 message; use a key that holds no funds.

## 3. Checking your own send tool before it runs

```ts
import { tool } from "ai";
import { z } from "zod";
import { guardSendTool } from "safetocall/ai-sdk";

const sendTransaction = tool({
  description: "Send a transaction",
  inputSchema: z.object({ chainId: z.number(), to: z.string(), data: z.string(), value: z.string() }),
  execute: async (tx) => wallet.sendTransaction(tx),
});

const guarded = guardSendTool(sendTransaction, {
  mode: "block",                               // "warn" (default) | "block" | "off"
  blockOn: ["stop"],                           // add "caution" to block on caution too
  extract: (tx) => ({ chainId: tx.chainId, to: tx.to }),
  fetch: x402Fetch,
  onDecision: (d) => console.log(d.reason),
});

tools: { sendTransaction: guarded }
```

In `block` mode a blocked call returns `{ status: "blocked_by_safetocall", reason, safetocall }` and the wrapped
`execute` is not called. A missing or unusable verdict (unsupported chain, failed or timed-out check, unpaid 402,
unrecognized verdict, malformed answer) also blocks (fail closed). The decision reads only `verdict`; `reason` and
`verdict_signals` are texts for people and can be reworded.
In `warn` mode the wrapped tool runs and its output is unchanged; `onDecision` receives the summary.

## 4. Offline example

```sh
npm run build
node examples/ai-sdk-basic/index.mjs
```

Uses `MockLanguageModelV4` from `ai/test` and a mocked fetch; nothing leaves the machine.

## What it does not do

Not an audit; does not detect phishing, scams, malware or logic bugs; not financial advice. Facts that could not be
determined are `null` with a reason in `unknowns`. SafeToCall answers "did this contract change, is a change queued,
who can change it"; it complements transaction-simulation and malicious-address services.
