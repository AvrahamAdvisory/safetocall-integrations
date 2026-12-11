# <img src="https://safetocall.xyz/logo.png" alt="SafeToCall logo" width="32" height="32"> SafeToCall integrations

Framework packages for [SafeToCall](https://safetocall.xyz): token and contract risk check for AI agents before a
swap, approval or deposit on EVM chains: honeypot and rug-pull signals (simulated buy/sell, taxes, owner powers),
recent proxy upgrades, queued timelock changes (and when they execute), who can change the contract. Read-only.
Not an audit; every answer lists `not_checked[]`.

**Free by default** (2026-12-10 releases): with no key and no wallet, the Python and TypeScript packages call the free
public MCP endpoint `https://safetocall.xyz/mcp` (rate-limited per IP, condensed answer). An API key
(`SAFETOCALL_API_KEY`) or an x402 client gives the full signed answer.

## Use it for

- **Check a token before a swap** - simulated buy and sell, buy/sell tax, owner powers: [safetocall.xyz/check/before-swap](https://safetocall.xyz/check/before-swap)
- **Is this token a honeypot?** - if the simulated sell reverts, the verdict is `stop`: [safetocall.xyz/check/honeypot](https://safetocall.xyz/check/honeypot)
- **Rug pull check** - what the owner can still do (mint, pause, blacklist, change fees) and the liquidity: [safetocall.xyz/check/rug-pull](https://safetocall.xyz/check/rug-pull)
- **Token risk check for an AI agent**: [safetocall.xyz/check/token-risk](https://safetocall.xyz/check/token-risk)
- **Check the spender before an approve** - recent upgrade, queued timelock change, single key / multisig / timelock: [safetocall.xyz/check/before-approve](https://safetocall.xyz/check/before-approve)
- **Contract upgrade check** - was the code changed recently (proxy upgrade), who can upgrade it: [safetocall.xyz/check/contract-upgrade](https://safetocall.xyz/check/contract-upgrade)
- **Timelock check** - queued changes and when they can execute: [safetocall.xyz/check/timelock](https://safetocall.xyz/check/timelock)
- **Any contract before a transaction**: [safetocall.xyz/check/before-transaction](https://safetocall.xyz/check/before-transaction)

## Packages

| Folder | Package | What |
|---|---|---|
| [`npm-safetocall/`](npm-safetocall/) | npm `safetocall` (+ `safetocall/ai-sdk`) | TypeScript client, Vercel AI SDK / Mastra tool, pre-send guard |
| [`elizaos-plugin-safetocall/`](elizaos-plugin-safetocall/) | npm `@safetocall/plugin-safetocall` | ElizaOS 1.x plugin: check action + warn/block guard |
| [`langchain-safetocall/`](langchain-safetocall/) | PyPI `langchain-safetocall` | LangChain tool + agent middleware |
| [`agent-framework-safetocall/`](agent-framework-safetocall/) | PyPI `agent-framework-safetocall` | Microsoft Agent Framework function middleware + tool |
| [`crewai-safetocall/`](crewai-safetocall/) | PyPI `crewai-safetocall` | CrewAI tool + before-tool-call hook |
| [`openai-agents-safetocall/`](openai-agents-safetocall/) | PyPI `openai-agents-safetocall` | OpenAI Agents SDK function tool + tool input guardrail |
| [`pydantic-ai-safetocall/`](pydantic-ai-safetocall/) | PyPI `pydantic-ai-safetocall` | Pydantic AI tool + pre-send guard toolset |
| [`ai-apps/`](ai-apps/) | - | Ready configs for AI apps: OpenAPI 3.1 (GPT Actions, Open WebUI, Dify, Coze, Copilot Studio), Open WebUI tool, LibreChat / Continue / Jan / Windsurf / Zed configs, Cursor / VS Code / LM Studio deep links |
| [`n8n-nodes-safetocall/`](n8n-nodes-safetocall/) | npm `n8n-nodes-safetocall` | n8n community node (usable as an AI Agent tool), no credentials needed |
| [`safetocall-agentkit/`](safetocall-agentkit/) | npm `safetocall-agentkit` | Coinbase AgentKit action provider (TypeScript) |
| [`safetocall-agentkit-python/`](safetocall-agentkit-python/) | PyPI `safetocall-agentkit` | Coinbase AgentKit action provider (Python) |
| [`safetocall-goat-plugin/`](safetocall-goat-plugin/) | npm `safetocall-goat-plugin` | GOAT SDK plugin (`@goat-sdk/core` 0.5) |

All packages call the same service (free: `POST https://safetocall.xyz/mcp`; full answer:
`GET https://safetocall.xyz/v1/contract/{chain_id}/{address}`) and share the same rules:

- The verdict is one of `no_flags_found`, `caution`, `stop`. `no_flags_found` means none of the checks that ran
  raised a flag - it is not a safety guarantee. Any other value (including the word `safe`), a missing or empty
  `not_checked[]`, or a malformed answer is treated as no verdict (fail closed).
- HTTP 402 is returned as data. A package pays only if you pass it an x402 client, a payer key or an API key
  yourself; set a spend cap. Price: from $0.02 per check ($0.02 cached, $0.05 fresh); 5 free checks/day per signing address.
  Payments settle in USDC on Base.
- No install scripts. Packages never ask for or store seed phrases.

The MCP server lives in [AvrahamAdvisory/safetocall-mcp](https://github.com/AvrahamAdvisory/safetocall-mcp); the
Claude Code plugin and the agent skill in
[AvrahamAdvisory/safetocall-plugins](https://github.com/AvrahamAdvisory/safetocall-plugins).

Docs: https://safetocall.xyz/docs - Security: see [SECURITY.md](SECURITY.md) - License: MIT (each package has its own
`LICENSE`).

## Example: check, then send

[`examples/check-then-send`](examples/check-then-send) is a small runnable agent (Python + LangChain, and TypeScript + viem) that checks the contract before a stubbed send: `stop` is refused, `caution` goes to a person or a preset limit, `no_flags_found` proceeds and prints `not_checked`, and any failure or timeout goes to a person, never a silent pass. [`RECIPE.md`](examples/check-then-send/RECIPE.md) is a one-page pre-send recipe for wallet and agent platforms. No private key is used.
