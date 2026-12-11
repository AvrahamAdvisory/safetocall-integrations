# Check, then send (TypeScript, viem)

The same flow as the Python starter, around viem's `sendTransaction`, using the npm package `safetocall`.
The wallet in the demo is a stub: it prints what it would send. Nothing is signed. No private key and no API key are needed.

## Quickstart

```bash
npm install
npm start -- 0x4200000000000000000000000000000000000006 8453 0.01
npm start -- --offline stop
```

Arguments: `<contract address> <chain id> <value in ETH>`. The value is used for the limit example.
The check goes to the free public endpoint (`POST https://safetocall.xyz/mcp`), rate-limited per IP (10 per minute, 30 per day).
Over the limit you get no verdict, and nothing is sent.

Other paths, without the network:

```bash
npm start -- --offline caution --deny
npm start -- --offline caution --limit 0.05
npm start -- --offline no_flags_found
npm start -- --offline timeout
```

## What happens

| Check result | `checkThenSend` does |
|---|---|
| `stop` | Does not send. `status: "refused_stop"`, with the reason. |
| `caution` | Sends if `approve(...)` returns true: a person at the terminal, or a limit set in advance (`presetLimit`). Otherwise `status: "not_approved"`. |
| `no_flags_found` | Sends. Returns `notChecked`; show it. |
| no verdict | Does not send. `status: "no_verdict"`, `needsHuman: true`. This covers an error, a timeout, a rate limit, an unsupported chain, a malformed answer, an unrecognized verdict and `complete: false`. |

A missing verdict is never treated as `no_flags_found`.
`no_flags_found` means no listed check raised a warning signal. It is not a statement that the contract is free of risk. Read `notChecked`.

## Use it with a real wallet client

```ts
import { createWalletClient, http, parseEther } from "viem";
import { base } from "viem/chains";
import { checkThenSend, presetLimit } from "./src/checkThenSend.js";

const wallet = createWalletClient({ account, chain: base, transport: http() }); // your account
const outcome = await checkThenSend(
  { sendTransaction: (tx) => wallet.sendTransaction(tx) },
  { chainId: base.id, to: router, value: parseEther("0.01"), data },
  { approve: presetLimit(parseEther("0.05")), onHuman: (o) => notify(o) },
);
if (!outcome.sent) console.log(outcome.status, outcome.reason);
```

`to` is the contract you call: the token, router, vault or spender. For an approval, check the spender.

## Files

- `src/checkThenSend.ts`: the gate. Copy this file. It calls `preSendCheck` from `safetocall` in block mode.
- `src/main.ts`: the demo with the stub wallet.
- `test/offline.test.ts`: every path with mocked answers. Run `npm test`.

## Limits

- This checks the contract you are about to call. It is not an audit and it does not find logic bugs.
- It does not screen websites, links or counterparties. Keep your sanctions / KYT screening. See `../RECIPE.md`.
- A new contract can take up to about 25 s to check. Keep `timeoutMs` at 30000 or more.
- Chains: Ethereum, Base, Arbitrum One, Optimism, Polygon, BSC.
- For full signed answers without the free limit, pass `check: { apiKey }` or set `SAFETOCALL_API_KEY`.
