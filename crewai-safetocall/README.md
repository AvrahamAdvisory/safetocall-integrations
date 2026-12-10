# crewai-safetocall

CrewAI tool for **SafeToCall**: before your agent sends a transaction, check whether the contract
was upgraded recently, has a queued timelock change (and when it executes), and who can change it.
Read-only. One call. Pay per call over x402.

Not an audit, not a phishing/scam/malware scanner, not financial advice; logic bugs are not
covered. `no_flags_found` means no listed check raised a warning signal. Answers carry
`not_checked[]` (what the answer did not check; mandatory and never empty).

## Install

```bash
pip install crewai-safetocall                 # Python 3.10-3.13 (same range as crewai 1.15)
pip install "crewai-safetocall[free-tier]"    # + eth-account for the daily free tier
```

## Tool

```python
from crewai import Agent
from crewai_safetocall import SafeToCallCheckTool

agent = Agent(role="...", goal="...", backstory="...", tools=[SafeToCallCheckTool()])
```

Arguments: `chain_id` (1, 8453, 42161, 10, 137, 56), `address`, optional `days` (1-365). Output is
JSON (`verdict` = `no_flags_found` | `caution` | `stop`, `reason`, `not_checked`, `unknowns`, ...).

- **Default: free.** No key and no wallet: the check goes to the free public MCP endpoint
  (`https://safetocall.xyz/mcp`, rate-limited per IP) and returns a condensed answer (verdict,
  reason, `not_checked[]`, `"source": "free_mcp"`). Over the limit: an error result, no verdict.
- **Full signed answer** (evidence links, block, signature): `SafeToCallCheckTool(api_key=...)` or
  env `SAFETOCALL_API_KEY` (prepaid checks), or pass an x402-paying `http_client` (e.g.
  `x402_requests(x402_client)` from the x402 Python SDK) / `async_http_client` (USDC on Base,
  $0.02 cached / $0.05 fresh). Signed daily free tier on the HTTP API:
  `SafeToCallCheckTool(free_tier_account=Account.from_key(...))`.
- `no_flags_found` is never "safe": it means no listed check raised a warning signal.

## Optional pre-send guard (CrewAI tool hooks)

```python
from crewai.hooks import register_before_tool_call_hook
from crewai_safetocall import make_before_tool_call_hook

register_before_tool_call_hook(
    make_before_tool_call_hook(["send_transaction", "swap"], mode="block", default_chain_id=8453)
)
```

`block`: the hook returns `False` (CrewAI does not run the tool) on a `stop` verdict for a contract,
and with `fail_closed=True` (default) when no usable verdict was obtained (error, timeout, HTTP 402,
unknown chain, unrecognized verdict such as `safe`, or an answer without a non-empty `not_checked[]`).
`warn` (default): logs the summary on logger `crewai_safetocall` and lets the tool run. `off`: no
check. The hook is global in CrewAI (applies to all crews); only the named tools are checked.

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

## Development

```bash
uv sync --group test --group lint && uv run pytest && uv run ruff check .
```

Tests run against the real `crewai==1.15.51` package (BaseTool, structured-tool conversion and the
hook dispatcher); HTTP is mocked. License: MIT.
