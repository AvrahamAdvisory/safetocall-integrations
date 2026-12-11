# Pre-send recipe: check the contract, then send

For wallet and agent platforms that let software move funds on EVM chains.

## Where this step sits

Most platforms already screen the **counterparty**: sanctions lists and KYT on the address that receives the funds.
That answers "who is on the other side?".

This recipe adds a second, separate question about the **contract being called**:
"what can this code do to the funds, and can someone change it soon?"

| Step | Question | Tool | Replaces the other? |
|---|---|---|---|
| Sanctions / KYT screening | Is this counterparty allowed? | Your screening provider | No |
| Contract-level check (this recipe) | Can the token be sold? Was the code changed recently? Is a change queued? Who can change it? | SafeToCall | No |
| Transaction simulation (if you have it) | What will this exact transaction do right now? | Your simulator | No |

Run them side by side. A send goes out when each step you run allows it.
The contract check does not look at websites, links or the identity of people. It is not an audit.

## The recipe

1. **Find the contract.** Take the address your transaction calls: the token for a swap, the spender for an approval, the vault or router for a deposit. Take the chain id.
2. **Check it once, right before the send.** Call `check_contract_before_send` with `chain_id` and `address`.
   - Free: `POST https://safetocall.xyz/mcp` (MCP tool call, no key, rate-limited per IP).
   - Full signed answer: HTTP API with an API key or x402.
   - Timeout: 30 s or more. A new contract can take up to about 25 s.
3. **Decide on `verdict`.** Use the table below. Do not parse `reason`; it is text for people.
4. **Show `not_checked`.** Each answer lists what was not checked. Show it or log it with the decision.
5. **Log** the address, chain, verdict, reason, block and who approved. With the paid answer, keep the signature too.

## Decision table

| Check result | Agent acting alone | With a human or a pre-set limit |
|---|---|---|
| `stop` | Do not send. Report the reason. | Do not send from the agent flow. The human sees the reason. |
| `caution` | Do not send. | Send if the human approves after reading the reason, or if the send is inside limits the human set in advance (amount, allowlist). |
| `no_flags_found` | Send. Attach `not_checked`. | Send. Attach `not_checked`. |
| `complete: false` | Do not send yet. Check the same address again. | Same. |
| No verdict: error, timeout, rate limit, HTTP 402, unsupported chain, malformed answer, unknown verdict value | Do not send. Hand over to the human. | The human decides. The agent does not retry in a loop and does not continue on its own. |

## The fail-to-human rule

**If the check did not return one of the three verdicts, the agent does not send. A person decides.**

- A missing answer is not a pass. Never map an error, a timeout or an unknown value to `no_flags_found`.
- Never show a verdict as "safe". `no_flags_found` means no listed check raised a warning signal, and nothing more.
- Limits are set by the human before the run, not by the agent during it.
- A `stop` is not something an in-run approval can override.

## Text to paste into the agent's instructions

```
Before you send any transaction that swaps into, approves, deposits into or calls a token or contract, call check_contract_before_send with the chain and the address.
- verdict stop: do not send. Tell the user the reason.
- verdict caution: do not send on your own. Show the user the reason and ask, or send only inside limits the user set in advance.
- verdict no_flags_found: you may continue. Read not_checked: it lists what was not checked.
- complete is false: the check is still running. Call it again with the same address before deciding.
- no verdict (error or timeout): do not send. Ask the user.
```

An instruction can be ignored by a model. Put the gate in code as well:
`python-langchain/` (LangChain middleware) and `typescript-viem/` (wrapper around `sendTransaction`) in this folder do that.

## What the check covers and what it does not

Covers: for tokens, a simulated buy and sell with taxes, and owner powers such as mint, pause and blacklist.
For any contract: recent code upgrades, queued timelock changes with their ETA, and who can change the contract.

Does not cover: logic bugs, the keys behind an owner, contracts called further down, websites and links, and the identity or legal status of a counterparty.
Chains: Ethereum, Base, Arbitrum One, Optimism, Polygon, BSC. Read-only: the check never signs or sends.
