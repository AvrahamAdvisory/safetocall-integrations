# agent-framework-safetocall

Microsoft Agent Framework (Python) integration for **SafeToCall**: before your agent sends a
transaction, check whether the contract was upgraded recently, has a queued timelock change (and
when it executes), and who can change it. Read-only. One call. Pay per call over x402.

- `SafeToCallFunctionMiddleware` - a `FunctionMiddleware` that runs before the functions you name as
  transaction-sending, reads the destination contract from the call arguments and checks it.
- `create_safetocall_tool()` - a plain `FunctionTool` (`check_contract_before_send(chain_id, address,
  days)`) the model can call itself.

Not an audit, not a phishing/scam/malware scanner, not financial advice; logic bugs are not
covered. `no_flags_found` means no listed check raised a warning signal. Answers carry
`not_checked[]` (what the answer did not check; mandatory and never empty).

## Install

```bash
pip install agent-framework-safetocall
pip install "agent-framework-safetocall[free-tier]"   # + eth-account for the daily free tier
```

## Middleware

```python
from agent_framework import Agent
from agent_framework_safetocall import SafeToCallFunctionMiddleware, create_safetocall_tool

agent = Agent(
    client=chat_client,
    tools=[send_transaction, swap, create_safetocall_tool()],
    middleware=[
        SafeToCallFunctionMiddleware(
            ["send_transaction", "swap"],  # only these functions are checked
            mode="block",  # warn | block | off
            fail_closed=True,  # block also when no usable verdict was obtained
            default_chain_id=8453,
        )
    ],
)
```

| mode | `stop` on a contract | `caution` | no verdict (error / timeout / HTTP 402 / unknown chain / unrecognized verdict / malformed answer) |
| --- | --- | --- | --- |
| `warn` (default) | function runs; summary appended to its result | same | same |
| `block` | function not run; result = summary (`raise_on_block=True`: `SafeToCallBlocked`, a `MiddlewareFailure`, aborts the run) | runs, summary appended | `fail_closed=True`: not run; `False`: runs, summary appended |
| `off` | no check | no check | no check |

The decision is stored in `context.metadata["safetocall"]`. `block_verdicts=("stop", "caution")`
also blocks on caution. A `stop` on a non-contract account does not block. Target extraction reads
`contract_address`, `to`, `to_address`, `target`, `spender`, `router`, `address`, ... and chain from
`chain_id`, `chainId`, `chain`, `network` (ids, `eip155:<id>`, names); pass
`extract=lambda name, args: Target(address, chain_id)` for other shapes.

Note on Agent Framework semantics: an ordinary exception in function middleware becomes a tool-error
result and the loop continues; `MiddlewareFailure` aborts the run fail-closed. That is why blocking
either sets the result (model sees it) or raises `SafeToCallBlocked` (run aborted).

## Answer fields

Answers follow the SafeToCall answer schema `safetocall/v0.2`: `verdict` (`no_flags_found` |
`caution` | `stop`), `reason`, `checked_at_block`, `evidence[]` (`{label, what, url}`, `label == what`),
`verdict_signals[]`, `unknowns[]` (`{field, reason}`), `not_checked[]` (mandatory, never empty),
`pending_changes.operations[]`, `token` (`checks_passed`, `checks_not_passed[]`), `billing.tier`
(`x402` | `free` | `internal`) and `signature`; the client adds `verdict_meaning` and passes every
other field through unchanged.

- Any other verdict value (for example the word `safe`), a missing verdict, or an answer without a
  non-empty `not_checked[]` is not usable: `verdict` is `null`, the server value is kept in
  `verdict_as_returned` (and `malformed` says why), and the guard treats it as "no verdict"
  (fail closed). It is never reported as `no_flags_found`.
- A token answer is `no_flags_found` only with `token.checks_passed: true`.
- `signature` = `{scheme: "EIP-191 personal_sign", signer, message, signature, verify}`. Check it
  with `GET /v1/verify?message=..&signature=..` or `POST /v1/verify` with the whole answer (also
  detects an edited body); the service address is at `GET /v1/signer`.
- Decide on `verdict` only. `reason` and `verdict_signals[]` are texts for people and can be
  reworded (for example "token: not all token checks passed - deep check recommended: ...",
  "liquidity owner not determined (...)", "liquidity is not locked - normal for large tokens", all
  `caution`). The machine-readable token result is `token.checks_passed` +
  `token.checks_not_passed[]`.
- There is no `deep` option (not offered by the public API; unknown query parameters get HTTP 400).

## Response time and timeouts

A contract the service has already seen or watches answers with a warm p95 under 2 s; a brand-new
contract or token can take up to ~25 s (cold p95 under 25 s). The client's default timeout is 30 s;
keep any timeout you set at 30 s or more to get full answers. A timeout returns no verdict (an
`error` result whose message names the timeout), and the guard handles it like any other missing
verdict: `block` with `fail_closed=True` does not run the tool, `fail_closed=False` (or `warn`)
runs it with the summary attached.

## Paying / free tier

Free by default: with no key, client or signer, checks go to the free public MCP endpoint
(`https://safetocall.xyz/mcp`, no account, rate-limited per IP) and return a condensed answer
(verdict, reason, `not_checked[]`, `"source": "free_mcp"`). Over the free limit: no verdict (in
block mode with `fail_closed`, the function is not run).
- Full signed answer with prepaid checks: `SafeToCallClient(api_key=...)` or env `SAFETOCALL_API_KEY`.
- x402 (USDC on Base; $0.02 cached / $0.05 fresh): `SafeToCallClient(async_http_client=wrapHttpxWithPayment(x402_client))`
  from the x402 Python SDK, with a spend cap set in the x402 client.
- Signed daily free tier on the HTTP API (5 calls / signing address / UTC day):
  `SafeToCallClient(free_tier_account=Account.from_key(...))`.

Pass the client: `SafeToCallFunctionMiddleware([...], client=client)`,
`create_safetocall_tool(client)`.

## Development

```bash
uv sync --group test --group lint && uv run pytest && uv run ruff check .
```

Tests mock HTTP (httpx.MockTransport) and include an end-to-end `Agent.run` with a scripted chat
client. License: MIT.
