# openai-agents-safetocall

[SafeToCall](https://safetocall.xyz) for the [OpenAI Agents SDK](https://github.com/openai/openai-agents-python):
check an EVM token or contract **before your agent swaps, approves or deposits**.

- `safetocall_tool()` - a function tool `check_contract_before_send(chain_id, address)`.
- `safetocall_guardrail()` - a **tool input guardrail**: attach it to your transaction-sending tools and a `stop`
  verdict rejects the call before it runs (the model gets the reason instead of the tool result).

Tokens: simulated buy/sell (honeypot, taxes), owner powers, liquidity. Any contract: recent code change (proxy
upgrade), queued timelock change and when it can execute, who can change it. Read-only: it never signs or sends.

**Free by default**: no key, no wallet, no account. Checks go to the public MCP endpoint
`https://safetocall.xyz/mcp` (rate-limited per IP) and return a condensed answer.

## 10-line example

```python
from agents import Agent, Runner, function_tool
from openai_agents_safetocall import safetocall_guardrail, safetocall_tool

@function_tool(tool_input_guardrails=[safetocall_guardrail(default_chain_id=8453)])
def approve(spender: str, amount: int) -> str:
    """Approve a spender for USDC on Base."""
    return my_wallet.approve(spender, amount)  # your own signing code

agent = Agent(name="wallet", instructions="Check unfamiliar contracts first.", tools=[safetocall_tool(), approve])
print(Runner.run_sync(agent, "Approve 0x6fF5693b99212Da76ad316178A184AB56D299b43 for 10 USDC").final_output)
```

## What you get

JSON with `verdict` = `no_flags_found` | `caution` | `stop`, `reason`, `not_checked[]` (always present, never
empty), `verdict_signals[]` on a `stop`, `unknowns[]`, and `"source": "free_mcp"` on the free route.

- `no_flags_found` means no listed check raised a warning signal. It is **not** "safe", not an audit, and does not
  cover phishing, malware or logic bugs. Read `not_checked[]`.
- Any other verdict value (including the word `safe`), a missing verdict, or an answer without `not_checked[]` is
  treated as **no verdict** (`verdict: null`); the guardrail then rejects the call when `fail_closed=True` (default).

## Guardrail options

| Option | Default | Meaning |
|---|---|---|
| `mode` | `"block"` | `block`: reject on `stop` (and on no verdict with `fail_closed`). `warn`: run the tool, keep the summary in `output_info`. `off`: no check. |
| `fail_closed` | `True` | In block mode, also reject when no usable verdict (free limit reached, timeout, unknown chain, malformed answer). |
| `default_chain_id` | `None` | Chain used when the tool arguments carry none (else the call is rejected, fail closed). |
| `extract` | built in | `(tool_name, args) -> Target`. Default reads `contract_address`, `to`, `destination`, `target`, `contract`, `spender`, `router`, `address` and `chain_id`/`chain`/`network`. |
| `tool_names` | all attached | Only check these tools. |

## Full signed answer (optional)

- API key with prepaid checks: `safetocall_tool(api_key="stc_live_...")` or env `SAFETOCALL_API_KEY`.
- Pay per call over x402 (USDC on Base, $0.02 cached / $0.05 fresh): pass an x402-paying `httpx.AsyncClient`
  (x402 Python SDK) as `async_http_client=...`; set a spend cap in the x402 client.

Both return evidence links, the block checked and an EIP-191 signature (`GET https://safetocall.xyz/v1/verify`).

## Or connect the MCP server directly

```python
from agents.mcp import MCPServerStreamableHttp
server = MCPServerStreamableHttp(params={"url": "https://safetocall.xyz/mcp"}, name="safetocall")
```

## Development

```bash
pip install -e . pytest pytest-asyncio && pytest
```

Tests mock HTTP (no network) and include an end-to-end `Runner.run` with a scripted model. License: MIT.
