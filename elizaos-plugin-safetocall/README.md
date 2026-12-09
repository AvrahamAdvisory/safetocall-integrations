# @safetocall/plugin-safetocall (ElizaOS)

SafeToCall: before your agent sends a transaction, check whether the contract was upgraded recently, has a queued timelock change (and when it executes), and who can change it. Read-only. One call. Pay per call over x402.

> Built and tested against `@elizaos/core` 1.7.2 (ElizaOS 1.x plugin conventions). `@elizaos/core` 2.x (npm `latest` is 2.0.5 at the time of writing) has not been tested.

## What it adds

1. **Action `CHECK_CONTRACT_BEFORE_SEND`**: checks one EVM contract and replies with the verdict (`no_flags_found`, `caution` or `stop`), the reason, the block checked, evidence links, what was not checked and what is unknown.
2. **Optional pre-send guard** (`guardPlugin` / `guardAction`): wraps the actions of another plugin (for example an EVM transfer or swap plugin) so the destination contract is checked before the wrapped action runs.
   - `warn` (default): the wrapped action always runs; a `caution` or `stop` verdict is posted first.
   - `block`: a `stop` verdict prevents the wrapped action from running. A failed check, an unknown chain or an unpaid check (HTTP 402) also prevents it (fail closed).
   - `off`: no check.

No provider or evaluator is included: every check is a paid API call, so it runs only when the action is chosen or the guard is used.

`no_flags_found` means none of the listed checks raised a warning signal. It is not an audit, and SafeToCall is not a phishing, malware or scam scanner; it complements those tools (they answer "is this address malicious", SafeToCall answers "did this contract change, is a change queued, and who can change it").

## Install (after publishing)

```bash
elizaos plugins add @safetocall/plugin-safetocall
# or
npm install @safetocall/plugin-safetocall
```

```ts
import safeToCallPlugin, { guardPlugin } from "@safetocall/plugin-safetocall";
import evmPlugin from "@elizaos/plugin-evm";

export const character = {
  // ...
  plugins: [safeToCallPlugin, guardPlugin(evmPlugin, { mode: "block" })],
};
```

## Configuration (character settings or environment)

| Setting | Default | Meaning |
| --- | --- | --- |
| `SAFETOCALL_API_URL` | `https://safetocall.xyz` | API base URL |
| `SAFETOCALL_PAYER_PRIVATE_KEY` | unset | Key of a dedicated low-balance account that pays per check over x402 (USDC) and/or signs the free-tier message. Without it, checks return the HTTP 402 payment requirements and no verdict. |
| `SAFETOCALL_PAY` | `true` when a key is set | Pay per check over x402 |
| `SAFETOCALL_MAX_PAYMENT_USDC` | `0.05` | Spend cap per check (price: from $0.02 per check ($0.02 cached, $0.05 fresh); 5 free checks/day per signing address) |
| `SAFETOCALL_PAYMENT_NETWORKS` | `eip155:8453` | Networks the payer may pay on (note: the service charges on Base Sepolia `eip155:84532` until the mainnet launch to `eip155:8453`) |
| `SAFETOCALL_USE_FREE_TIER` | `false` | Sign the daily free-tier message (EIP-191, no funds move; 5 calls per address per UTC day) |
| `SAFETOCALL_GUARD_MODE` | `warn` | `warn`, `block` or `off` |
| `SAFETOCALL_DEFAULT_CHAIN_ID` | unset | Chain used when a request names none |
| `SAFETOCALL_TIMEOUT_MS` | `30000` | Request timeout. A timeout gives no verdict: the guard in `block` mode does not run the wrapped action (fail closed); `warn` posts it and runs the action |

Response time: an already-seen or watched contract is answered with a warm p95 under 2 s; a brand-new contract or
token can take up to ~25 s (cold p95 under 25 s). Keep `SAFETOCALL_TIMEOUT_MS` at 30000 or more for full answers.

Chains supported by the API at the time of writing: 1 Ethereum, 8453 Base, 42161 Arbitrum One, 10 Optimism, 137 Polygon, 56 BSC. HTTP 400 (bad input) and 503 (data lookup failure) answers are not charged.

## Development

```bash
npm install --ignore-scripts
npm run typecheck
npm test        # vitest, fetch is mocked; no network
npm run build   # tsup -> dist/
```

No install scripts (`preinstall`/`postinstall`/`prepare`) are used; a test asserts this.

## Answer schema (`safetocall/v0.2`)

- Verdict is exactly `no_flags_found`, `caution` or `stop`. Any other value (including the old word `safe`) is
  unrecognized: `verdict` is `null`, the word is kept in `verdict_as_returned`, the reply says so, and the guard
  in `block` mode does not run the wrapped action (fail closed).
- `not_checked[]` is mandatory and never empty. An answer without it is malformed (`verdict: null`, `malformed`
  says why) and handled like an unrecognized verdict. A token answer counts as `no_flags_found` only with
  `token.checks_passed: true`.
- Fields read: `reason`, `checked_at_block`, `evidence[{label, what, url}]` (`label === what`; `label` read first), `not_checked[]`, `unknowns[{field, reason}]`,
  `verdict_signals[]`, `signature` (`{scheme: "EIP-191 personal_sign", signer, message, signature, verify}`); every
  other field (`flags`, `token`, `pending_changes`, `billing.tier` = `x402` / `free` / `internal`, ...) is passed
  through in the action's `data.result.answer`.
- The signature is passed through, not checked by the plugin. Check it with `GET /v1/verify?message=..&signature=..`
  or `POST /v1/verify` with the whole answer; the signer address is at `GET /v1/signer`.
- Decisions read only the verdict word. `reason` and `verdict_signals[]` are texts for people and can be reworded
  (for example "token: not all token checks passed - deep check recommended: ...", "liquidity owner not determined
  (...)", "liquidity is not locked - normal for large tokens", all `caution`).
- Remote MCP at `https://safetocall.xyz/mcp` (streamable HTTP, no auth, free and rate-limited: 10 calls/min and
  30/day per IP, 500/day in total; answers carry `billing.tier: "internal"`): not used by this plugin, which calls
  the HTTP API.

## Images

`images/logo.png`/`logo.jpg` (400x400) and `images/banner.jpg`/`banner.png` (1280x640): SafeToCall logo and banner.

## License

MIT
