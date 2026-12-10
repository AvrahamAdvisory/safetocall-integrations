# langchain-safetocall

LangChain integration for **SafeToCall**: before your agent sends a transaction, check whether the
token or contract is a honeypot, was upgraded recently, has a queued timelock change (and when it
executes), and who can change it. Read-only. One call. Free by default (public MCP endpoint, no key);
full signed answer with an API key or x402.

It contains:

- `SafeToCallCheckTool` - a LangChain tool (`BaseTool`) with arguments `chain_id`, `address`, `days`.
- `SafeToCallMiddleware` - LangChain v1 agent middleware (`create_agent(..., middleware=[...])`,
  hook `wrap_tool_call` / `awrap_tool_call`) that checks the destination contract of the tools you
  name as transaction-sending, before they run.

What it is not: not an audit, not a phishing/scam/malware scanner, not financial advice. Logic bugs
are not covered. A `no_flags_found` verdict means no listed check raised a warning signal, nothing
more. Each answer carries `not_checked[]` (what the answer did not check; mandatory and never
empty) and `unknowns[]`.

## Install

```bash
pip install langchain-safetocall              # tool + middleware
pip install "langchain-safetocall[free-tier]" # + eth-account, to sign the daily free-tier header
```

## Tool

```python
from langchain_safetocall import SafeToCallCheckTool

tool = SafeToCallCheckTool()  # free by default: no key, no wallet
out = tool.invoke({"chain_id": 8453, "address": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"})
print(out)  # JSON: verdict no_flags_found | caution | stop, reason, not_checked[]
```

10-line agent (LangChain v1):

```python
from langchain.agents import create_agent
from langchain_safetocall import SafeToCallCheckTool

agent = create_agent(
    "openai:gpt-5-mini",
    tools=[SafeToCallCheckTool()],
    system_prompt="Before any swap, approval or deposit, call check_contract_before_send on the "
    "token/spender address. On stop: refuse. On caution: ask the user. Never call anything 'safe'.",
)
print(agent.invoke({"messages": [("user", "Can I approve 0x8335...2913 on Base?")]}))
```

Output is JSON in the `safetocall/v0.2` answer schema: `verdict` (`no_flags_found` | `caution` |
`stop`), `verdict_meaning`, `reason`, `checked_at_block`, `evidence[]` (`{label, what, url}`, `label == what`),
`verdict_signals[]`, `unknowns[]` (`{field, reason}`), `not_checked[]` and the remaining answer
fields (`proxy`, `control`, `pending_changes.operations[]`, `code_history`, `token`, `billing.tier`,
`signature`, ...) unchanged.

- Any other verdict value (for example the word `safe`), a missing verdict, or an answer without a
  non-empty `not_checked[]` is not usable: `verdict` is `null`, the server value is kept in
  `verdict_as_returned` (and `malformed` says why), and the middleware treats it as "no verdict"
  (fail closed). It is never reported as `no_flags_found`.
- A token answer (`token` present) is `no_flags_found` only with `token.checks_passed: true`;
  `token.checks_not_passed[]` lists what did not run or pass.
- `signature` = `{scheme: "EIP-191 personal_sign", signer, message, signature, verify}`. Check it
  with `GET /v1/verify?message=..&signature=..` or `POST /v1/verify` with the whole answer (also
  detects an edited body); the service address is at `GET /v1/signer`.
- Decide on `verdict` only. `reason` and `verdict_signals[]` are texts for people and can be
  reworded (for example "token: not all token checks passed - deep check recommended: ...",
  "liquidity owner not determined (...)", "liquidity is not locked - normal for large tokens", all
  `caution`). The machine-readable token result is `token.checks_passed` +
  `token.checks_not_passed[]`.
- There is no `deep` option (not offered by the public API; unknown query parameters get HTTP 400).

### Free by default, full answer with a key or x402

- **No configuration (default)**: the check goes to the free public MCP endpoint
  (`POST https://safetocall.xyz/mcp`, no account, no wallet, rate-limited per IP). The answer is
  condensed: `verdict`, `reason`, `not_checked[]` (always), `verdict_signals[]` on a `stop`,
  `unknowns[]` when short, and `"source": "free_mcp"`. Over the free limit you get an `error`
  result (no verdict); the middleware treats it as "no verdict" (fail closed in `block` mode).
- **API key (prepaid checks, full signed answer)**: `SafeToCallCheckTool(api_key=...)` or set
  `SAFETOCALL_API_KEY`. The key is sent as `Authorization: Bearer` to the HTTP API.
- **x402 payment (USDC on Base; $0.02 cached / $0.05 fresh)**: pass a client that pays 402
  responses, for example from the x402 Python SDK (`wrapHttpxWithPayment(x402_client)` gives an
  `httpx.AsyncClient`; use `ainvoke`). Set a spend cap in the x402 client.

  ```python
  tool = SafeToCallCheckTool(async_http_client=wrapHttpxWithPayment(x402_client))
  ```
- **Signed daily free tier on the HTTP API** (5 calls / signing address / UTC day, full answer):
  `SafeToCallCheckTool(free_tier_account=Account.from_key(KEY_FROM_YOUR_SECRET_STORE))`
  (EIP-191 message, no funds move; needs the `free-tier` extra).
- `mode="free"` / `mode="http"` force a route. With an HTTP route and no payment, an unpaid call
  returns the HTTP 402 payment requirements as data (`"status": 402`), not an exception.

Bad input is rejected locally (no request). The API answers 400 before any 402 for bad input and
503 (not charged) when chain data is unavailable.

## Response time and timeouts

A contract the service has already seen or watches answers with a warm p95 under 2 s; a brand-new
contract or token can take up to ~25 s (cold p95 under 25 s). The client's default timeout is 30 s;
keep any timeout you set at 30 s or more to get full answers. A timeout returns no verdict (an
`error` result whose message names the timeout), and the guard handles it like any other missing
verdict: `block` with `fail_closed=True` does not run the tool, `fail_closed=False` (or `warn`)
runs it with the summary attached.

## Middleware

```python
from langchain.agents import create_agent
from langchain_safetocall import SafeToCallMiddleware

agent = create_agent(
    model="...",
    tools=[send_transaction, swap, get_balance],
    middleware=[
        SafeToCallMiddleware(
            tool_names=["send_transaction", "swap"],  # only these are checked
            mode="block",  # warn | block | off
            fail_closed=True,  # block also when no verdict was obtained
            default_chain_id=8453,
        )
    ],
)
```

| mode | `stop` on a contract | `caution` | no verdict (error / timeout / 402 / unknown chain / unrecognized verdict / malformed answer) |
| --- | --- | --- | --- |
| `warn` (default) | tool runs, summary appended to its result | same | same |
| `block` | tool does not run; error `ToolMessage` with the summary | tool runs, summary appended | `fail_closed=True`: tool does not run; `False`: runs, summary appended |
| `off` | no check | no check | no check |

`block_verdicts=("stop", "caution")` also blocks on `caution`. A `stop` verdict on a non-contract
account (EOA) does not block.

The target contract is read from the tool call arguments: first of `contract_address`,
`contractAddress`, `to`, `to_address`, `toAddress`, `destination`, `target`, `contract`, `spender`,
`router`, `address` that holds a 0x address; chain from `chain_id`, `chainId`, `chain`, `network`
(ids, CAIP-2 `eip155:<id>` or names such as `base`, `base-mainnet`, `arbitrum`). Pass
`extract=lambda tool_name, args: Target(address, chain_id)` for other shapes. Testnets are not
supported by the API, so a testnet chain is "unknown" (blocked in `block` + `fail_closed`).

`on_decision=(tool_name, decision) -> None` receives every decision (logging, metrics).

## Supported chains

1 Ethereum, 8453 Base, 42161 Arbitrum One, 10 Optimism, 137 Polygon, 56 BSC.

## Development

```bash
uv sync --group test --group lint
uv run pytest            # unit + LangChain standard tests, HTTP mocked
uv run ruff check . && uv run ruff format --check .
```

License: MIT. API docs: https://safetocall.xyz/docs. Issues and
security reports: https://github.com/AvrahamAdvisory/safetocall-integrations (private reports via the Security tab).
