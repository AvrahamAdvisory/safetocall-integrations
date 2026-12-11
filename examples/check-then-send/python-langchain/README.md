# Check, then send (Python, LangChain)

A small agent that checks the destination contract with SafeToCall before a send or a swap.
The send and swap tools are stubs: they print what they would send. Nothing is signed.
No private key, no API key and no LLM key are needed to run it.

## Quickstart

```bash
python -m venv .venv && . .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python agent.py swap --token 0x4200000000000000000000000000000000000006 --chain base --amount-usd 25
```

The check goes to the free public endpoint (`POST https://safetocall.xyz/mcp`).
It is rate-limited per IP (10 per minute, 30 per day). Over the limit you get no verdict, and the tool does not run.

See the other paths without using the network:

```bash
python agent.py send --offline stop
python agent.py send --offline caution --approve deny
python agent.py send --offline caution --approve limit:50
python agent.py send --offline timeout
```

## What happens

| Check result | What the agent does |
|---|---|
| `stop` | The tool does not run. The reason goes to the model and to the human. |
| `caution` | The tool runs only if `approve(...)` says yes: a person at the terminal (`--approve ask`), or a limit set in advance (`--approve limit:50`). Otherwise it does not run. |
| `no_flags_found` | The tool runs. `not_checked` is attached to the result. |
| no verdict | The tool does not run. The case goes to the human. This covers an error, a timeout, a rate limit, an unknown chain, a missing address, a malformed answer, an unrecognized verdict and `complete: false`. |

A missing verdict is never treated as `no_flags_found`.
`no_flags_found` means no listed check raised a warning signal. It is not a statement that the contract is free of risk. Read `not_checked`.

## Files

- `check_then_send.py`: `CheckThenSendMiddleware`. It extends `SafeToCallMiddleware` from `langchain-safetocall` (block mode, fail closed) and adds the human step. Copy this file.
- `agent.py`: the demo agent, the stub tools and a scripted model.
- `tests/test_offline.py`: every path with mocked answers. Run `pytest -q`.

## Use it in your agent

```python
from langchain.agents import create_agent
from check_then_send import CheckThenSendMiddleware, preset_limit

agent = create_agent(
    "openai:gpt-5-mini",                      # any LangChain chat model
    tools=[send_transaction, swap],           # your real tools
    middleware=[
        CheckThenSendMiddleware(
            ["send_transaction", "swap"],     # only these are checked
            approve=preset_limit(50),         # caution: send only up to $50; or ask_in_terminal
            on_human=notify_me,               # called when a send was stopped
            default_chain_id=8453,
        )
    ],
)
```

The contract address is read from common argument names (`to`, `contract_address`, `spender`, `router`, ...).
For other names pass `extract=` (see `extract_target` in `agent.py`).

A real model: `python agent.py send --model openai:gpt-5-mini` (install that provider package and set its key).
The gate works the same way, because it sits in the middleware and not in the prompt.

## Limits

- This checks the contract you are about to call. It is not an audit and it does not find logic bugs.
- It does not screen websites, links or counterparties. Keep your sanctions / KYT screening. See `../RECIPE.md`.
- A new contract can take up to about 25 s to check. Keep the timeout at 30 s or more.
- Chains: Ethereum, Base, Arbitrum One, Optimism, Polygon, BSC.
- For full signed answers without the free limit, set `SAFETOCALL_API_KEY`.
