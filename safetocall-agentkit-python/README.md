# safetocall-agentkit

A [Coinbase AgentKit](https://github.com/coinbase/agentkit) (Python) action provider.

This directory contains the **SafeToCallActionProvider** implementation, which checks an EVM smart contract with the [SafeToCall](https://safetocall.xyz) API before a transaction is sent to it.

The check is read-only. It reports whether the contract's code changed recently (for example a proxy upgrade), whether a timelock change is queued against it and when it can execute, and who can change it (a single key, a multisig with its threshold, or a timelock with its delay).

Each answer (schema `safetocall/v0.2`) has a `verdict` (`no_flags_found`, `caution` or `stop`), a short `reason`, the block checked (`checked_at_block`), `evidence` links (`{label, what, url}`, `label == what`), `verdict_signals`, `unknowns` (`{field, reason}`: facts that could not be determined) and `not_checked` (what the answer did not check; mandatory and never empty). `no_flags_found` means none of the listed checks raised a warning signal; it is not an audit, and SafeToCall is not a phishing, malware or scam scanner.

- Any other verdict value (for example the word `safe`), a missing verdict, or an answer without a non-empty `not_checked` list has no usable verdict: the action returns `verdict: null`, keeps the server value in `verdict_as_returned` and says why in `malformed`. It is never reported as `no_flags_found`.
- A token answer is `no_flags_found` only with `token.checks_passed: true` (`token.checks_not_passed` lists what did not run or pass).
- `signature` = `{scheme: "EIP-191 personal_sign", signer, message, signature, verify}`. Check it with `GET /v1/verify?message=..&signature=..` or `POST /v1/verify` with the whole answer (also detects an edited body); the service address is at `GET /v1/signer`. The provider passes the signature through and does not verify it.
- `billing.tier` is `x402`, `free` or `internal`. There is no `deep` option (not offered by the public API).
- Decide on `verdict` only. `reason` and `verdict_signals` are texts for people and can be reworded (for example the token texts "token: not all token checks passed - deep check recommended: ...", "liquidity owner not determined (...)" and "liquidity is not locked - normal for large tokens", all `caution`).

## Install

```bash
pip install safetocall-agentkit
```

## Use

```python
from coinbase_agentkit import AgentKit, AgentKitConfig
from safetocall_agentkit import safetocall_action_provider

agentkit = AgentKit(
    AgentKitConfig(
        wallet_provider=wallet_provider,
        action_providers=[
            # ...your other action providers
            safetocall_action_provider(),
        ],
    )
)
```

The action appears to the model as `SafeToCallActionProvider_check_contract_before_send` through the AgentKit
framework extensions (LangChain, OpenAI Agents SDK).

## Actions

- `check_contract_before_send`: Checks one contract.
  - `address` (required): the contract address
  - `chain_id` (optional): EVM chain id; when omitted, the chain id of the connected wallet's network is used. Chains supported by the API at the time of writing: 1, 8453, 42161, 10, 137, 56.
  - `days` (optional): look-back window for recent code changes, 1-365 (server default 7)

## Payment

The API is paid per call over x402 (USDC on Base; at the time of writing 0.02 USDC for a cached answer and 0.05 USDC for a fresh one). HTTP 400 and 503 answers are not charged. By default the provider does not pay: an HTTP 402 answer is returned as data (payment options, no verdict).

```python
from safetocall_agentkit import SafeToCallConfig, safetocall_action_provider

# Pay from the agent wallet over x402 (spend cap per payment, wallet's own network only)
safetocall_action_provider(SafeToCallConfig(pay_with_wallet=True, max_payment_usdc=0.05))

# Daily free tier: the wallet signs "SafeToCall free tier|<address>|<YYYY-MM-DD>" (EIP-191) once per UTC day
safetocall_action_provider(SafeToCallConfig(use_free_tier=True))
```

| Option | Default | Description |
| --- | --- | --- |
| `api_base_url` | `SAFETOCALL_API_URL` env var, then `https://safetocall.xyz` | API base URL |
| `pay_with_wallet` | `False` | Pay each call from the agent wallet over x402 |
| `max_payment_usdc` | `0.05` | Per-call payment cap |
| `use_free_tier` | `False` | Sign and send the daily free-tier header (needs an EOA-style signature) |
| `session` | `requests` | Custom requests-compatible session |
| `timeout_seconds` | `30` | Request timeout. A timeout returns an error without a verdict |

Response time: a contract the service has already seen or watches is answered with a warm p95 under 2 s; a brand-new contract or token can take up to ~25 s (cold p95 under 25 s). Keep `timeout_seconds` at 30 or more for full answers.

## Network Support

EVM networks. The checked chain can differ from the wallet's network (pass `chain_id`).

## x402 versions

`pay_with_wallet=True` uses the x402 v2 Python package (`pip install "safetocall-agentkit[x402]"`). coinbase-agentkit
releases up to 0.7.4 pin `x402<2`, so with those releases paying from the wallet is not available: the action then
returns an error (no verdict). The free tier (`use_free_tier=True`), your own x402-capable `session`, and the
unpaid HTTP 402 answer work with either version.

## Development

```bash
pytest -q          # offline; HTTP and x402 are mocked
ruff check . && ruff format --check .
```

Tested with coinbase-agentkit 0.7.4 (PyPI) + x402 1.0.0, and with coinbase-agentkit main (0d52c8d) + x402 2.29.0.

## Links

- API docs: https://safetocall.xyz/docs (OpenAPI: https://safetocall.xyz/openapi.json)
- Free remote MCP server (rate-limited): https://safetocall.xyz/mcp

## License

MIT
