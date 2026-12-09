# SafeToCall integrations

Framework packages for [SafeToCall](https://safetocall.xyz): a read-only check of an EVM contract before an agent
sends a transaction to it - recent upgrade, queued timelock change (and when it executes), who can change it. Not an
audit; every answer lists `not_checked[]`.

| Folder | Package | What |
|---|---|---|
| [`npm-safetocall/`](npm-safetocall/) | npm `safetocall` (+ `safetocall/ai-sdk`) | TypeScript client, Vercel AI SDK tool, pre-send guard |
| [`elizaos-plugin-safetocall/`](elizaos-plugin-safetocall/) | npm `@safetocall/plugin-safetocall` | ElizaOS 1.x plugin: check action + warn/block guard |
| [`langchain-safetocall/`](langchain-safetocall/) | PyPI `langchain-safetocall` | LangChain tool + agent middleware |
| [`agent-framework-safetocall/`](agent-framework-safetocall/) | PyPI `agent-framework-safetocall` | Microsoft Agent Framework function middleware + tool |
| [`crewai-safetocall/`](crewai-safetocall/) | PyPI `crewai-safetocall` | CrewAI tool + before-tool-call hook |
| [`safetocall-agentkit/`](safetocall-agentkit/) | npm `safetocall-agentkit` | Coinbase AgentKit action provider (TypeScript) |
| [`safetocall-agentkit-python/`](safetocall-agentkit-python/) | PyPI `safetocall-agentkit` | Coinbase AgentKit action provider (Python) |
| [`safetocall-goat-plugin/`](safetocall-goat-plugin/) | npm `safetocall-goat-plugin` | GOAT SDK plugin (`@goat-sdk/core` 0.5) |

All packages call the same HTTP API (`GET https://safetocall.xyz/v1/contract/{chain_id}/{address}`) and share
the same rules:

- The verdict is one of `no_flags_found`, `caution`, `stop`. `no_flags_found` means none of the checks that ran
  raised a flag - it is not a safety guarantee. Any other value (including the word `safe`), a missing or empty
  `not_checked[]`, or a malformed answer is treated as no verdict (fail closed).
- HTTP 402 is returned as data. A package pays only if you pass it an x402 client or a payer key yourself, with a
  spend cap. Price: from $0.02 per check ($0.02 cached, $0.05 fresh); 5 free checks/day per signing address.
  Payments settle in USDC on Base.
- No install scripts. Packages never ask for or store seed phrases.

The MCP server lives in [AvrahamAdvisory/safetocall-mcp](https://github.com/AvrahamAdvisory/safetocall-mcp); the
Claude Code plugin and the agent skill in
[AvrahamAdvisory/safetocall-plugins](https://github.com/AvrahamAdvisory/safetocall-plugins).

Docs: https://safetocall.xyz/docs - Security: see [SECURITY.md](SECURITY.md) - License: MIT (each package has its own
`LICENSE`).
