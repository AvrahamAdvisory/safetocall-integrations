# pydantic-ai-safetocall

[SafeToCall](https://safetocall.xyz) for [Pydantic AI](https://ai.pydantic.dev): check an EVM token or contract
**before your agent swaps, approves or deposits**.

- `safetocall_tool()` - a tool `check_contract_before_send(chain_id, address)`.
- `safetocall_guard(toolset, ["send_tx", ...])` - wraps your wallet toolset: before a named tool runs, the
  destination contract is checked; on `stop` the tool is **not run** and the model gets the reason instead.

Tokens: simulated buy/sell (honeypot, taxes), owner powers, liquidity. Any contract: recent code change (proxy
upgrade), queued timelock change and when it can execute, who can change it. Read-only: it never signs or sends.

**Free by default**: no key, no wallet, no account. Checks go to the public MCP endpoint
`https://safetocall.xyz/mcp` (rate-limited per IP) and return a condensed answer.

## 10-line example

```python
from pydantic_ai import Agent
from pydantic_ai.toolsets import FunctionToolset
from pydantic_ai_safetocall import safetocall_guard, safetocall_tool

wallet = FunctionToolset()
@wallet.tool_plain
def approve(spender: str, amount: int, chain_id: int = 8453) -> str:
    return my_wallet.approve(spender, amount)  # your own signing code

agent = Agent("openai:gpt-5-mini", tools=[safetocall_tool()], toolsets=[safetocall_guard(wallet, ["approve"], default_chain_id=8453)])
print(agent.run_sync("Approve 0x6fF5693b99212Da76ad316178A184AB56D299b43 for 10 USDC on Base").output)
```

## What you get

JSON with `verdict` = `no_flags_found` | `caution` | `stop`, `reason`, `not_checked[]` (always present, never
empty), `verdict_signals[]` on a `stop`, `unknowns[]`, and `"source": "free_mcp"` on the free route.

- `no_flags_found` means no listed check raised a warning signal. It is **not** "safe", not an audit, and does not
  cover phishing, malware or logic bugs. Read `not_checked[]`.
- Any other verdict value (including the word `safe`), a missing verdict, or an answer without `not_checked[]` is
  treated as **no verdict**; the guard then does not run the tool when `fail_closed=True` (default).

## Guard options

`mode` (`"block"` default, `"warn"`, `"off"`), `fail_closed` (`True`), `block_verdicts` (`("stop",)`),
`default_chain_id`, `extract` (`(tool_name, args) -> Target`; default reads `contract_address`, `to`,
`destination`, `target`, `contract`, `spender`, `router`, `address` and `chain_id`/`chain`/`network`), `client`,
`on_decision`.

## Full signed answer (optional)

- API key with prepaid checks: `safetocall_tool(api_key="stc_live_...")` or env `SAFETOCALL_API_KEY`.
- Pay per call over x402 (USDC on Base, $0.02 cached / $0.05 fresh): pass an x402-paying `httpx.AsyncClient`
  (x402 Python SDK) as `async_http_client=...`; set a spend cap in the x402 client.

## Or connect the MCP server directly

```python
from pydantic_ai.mcp import MCPServerStreamableHTTP
agent = Agent("openai:gpt-5-mini", toolsets=[MCPServerStreamableHTTP("https://safetocall.xyz/mcp")])
```

## Development

```bash
pip install -e . pytest pytest-asyncio && pytest
```

Tests mock HTTP (no network) and run real `Agent.run_sync` loops with a scripted `FunctionModel`. License: MIT.
