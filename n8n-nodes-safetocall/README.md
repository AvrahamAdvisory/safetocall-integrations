# n8n-nodes-safetocall

[n8n](https://n8n.io) community node for [SafeToCall](https://safetocall.xyz): check an EVM token or contract
**before a workflow or an AI Agent swaps, approves or deposits**.

- Tokens: simulated buy/sell (honeypot, taxes), owner powers, liquidity.
- Any contract: recent code change (proxy upgrade), queued timelock change and when it can execute, who can change it.
- Read-only: it never signs or sends a transaction.
- **Free by default**: no credentials, no account (public endpoint, rate-limited per IP). Optional API key credentials
  give the full signed answer (evidence links, block checked, signature).
- `usableAsTool: true`: connect it to an n8n **AI Agent** node as a tool.

## Install

n8n > Settings > Community Nodes > Install > `n8n-nodes-safetocall`.

Self-hosted from the command line: `npm install n8n-nodes-safetocall` in `~/.n8n/nodes`, then restart n8n.
To use it as an AI Agent tool on self-hosted n8n, set `N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE=true`.

## Use (10 lines)

1. Add **SafeToCall** before the node that signs or sends (wallet, Safe, exchange API...).
2. **Chain**: Base (8453), Ethereum, Arbitrum, Optimism, Polygon or BSC. **Address**: the token, spender or
   contract (an expression such as `{{ $json.token_address }}`).
3. Add an **IF** node on `{{ $json.blocked }}`: `true` = do not send (verdict `stop`, or no usable verdict).
4. On `caution`, route to a human approval step and show `{{ $json.reason }}`.
5. Or switch on **Stop Workflow on "Stop" or No Verdict** to fail the run instead.

## Output

```json
{
  "chain_id": 8453,
  "address": "0x...",
  "verdict": "caution",
  "blocked": false,
  "reason": "owner/upgrade authority ends in a single key (EOA)",
  "not_checked": ["business logic / economic bugs in the code (this is not an audit)", "..."],
  "source": "free_mcp",
  "answer": { "...": "the answer as returned" }
}
```

- `verdict` is `no_flags_found`, `caution`, `stop`, or `null` (no usable verdict: free limit reached, error, an
  unrecognized value such as `safe`, or an answer without `not_checked`). `blocked` is `true` for `stop` and `null`.
- `no_flags_found` means no listed check raised a warning signal. It is **not** "safe", not an audit, and does not
  cover phishing, malware or logic bugs. Always read `not_checked`.

## Credentials (optional)

**SafeToCall API**: an API key with prepaid checks (https://safetocall.xyz/buy). Select **Authentication: API Key**.
Without it the node uses the free route.

## Development

```bash
npm install && npm test   # tsc build + node --test (no network)
```

License: MIT.
