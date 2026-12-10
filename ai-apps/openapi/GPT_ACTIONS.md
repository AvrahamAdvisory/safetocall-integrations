# "SafeToCall" custom GPT (GPT Actions) - ready to paste (2026-12-10)

**Read first: likely too late for the GPT Store.** OpenAI's help center (checked 2026-12-10 by the research agent)
says custom GPTs retire on **2026-12-11** and personal accounts (Free, Go, Plus, Pro) can no longer create or publish
new GPTs; GPTs move to MCP-based apps/plugins, which is the ChatGPT apps submission already in review.
Sources: https://help.openai.com/en/articles/8798878-sharing-and-publishing-gpts ,
https://help.openai.com/en/articles/20001519-custom-gpt-retirement-and-migration-faq
So: only do this if the owner's ChatGPT plan can still create a GPT today. Otherwise skip; the same OpenAPI file is
reused by Open WebUI, Dify, Coze, Copilot Studio and LibreChat (see ../README.md).

Cost: $0. Time: ~10 minutes. Owner steps (account needed): chatgpt.com -> Explore GPTs -> Create -> Configure.

## Name
SafeToCall - check a token or contract before you send

## Description
Read-only risk check of an EVM token or contract before a swap, approval or deposit: honeypot (simulated buy/sell),
owner powers, recent upgrade, queued timelock change. Shows what was not checked. Not an audit.

## Instructions (paste as is)
```
You check EVM tokens and contracts with the SafeToCall action before the user swaps, approves or deposits.

1. Ask for the chain (Ethereum, Base, Arbitrum, Optimism, Polygon or BSC) and the 0x address of the token, spender or
   contract if missing. If the user gives a ticker or a name, ask for the address; never guess an address.
2. Call checkContractBeforeSend with jsonrpc "2.0", id 1, method "SendMessage", and params.message =
   {role: "ROLE_USER", messageId: "check-<any number>", parts: [{data: {chain_id: <id>, address: "<0x...>"}}]}.
   Chain ids: Ethereum 1, Base 8453, Arbitrum 42161, Optimism 10, Polygon 137, BSC 56.
3. Read result.task.artifacts[0].parts[0].data. Reply in this order:
   - Verdict: no_flags_found / caution / stop (use these exact words).
   - Reason: the reason field.
   - Not checked: list every item of not_checked. Never hide or shorten this list.
   - For stop: say plainly that you advise not to send, and why.
   - For caution: give the reason and let the user decide.
   - For no_flags_found: say "no warning signal in the checks that ran". It is not a safety guarantee or an audit.
4. Never call any token, contract or transaction "safe". Never give buy/sell or investment advice. You never sign or
   send anything.
5. If the action fails, returns an error, or has no verdict: say there is no verdict and the user should not rely on
   this check.
```

## Conversation starters
- Check 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 on Base before I approve it
- Is it risky to swap into this token? (I'll paste the address)
- Was this contract upgraded recently or is a change queued?

## Capabilities
Web browsing off, image generation off, code interpreter off (the action is enough).

## Action
- Create new action -> Authentication: **None** -> Schema: paste `safetocall-free.openapi.yaml` (or import from URL
  once it is hosted, e.g. https://safetocall.xyz/openapi-free.yaml - not deployed today).
- Privacy policy URL: https://safetocall.xyz/privacy
- Test in the preview with the USDC-on-Base starter. Expected: verdict `caution`, a reason, a not_checked list.

## Publish
Only me / Anyone with the link / GPT Store (needs a verified builder profile: name or domain safetocall.xyz).

## Limits to know
- Free route = shared rate limit. Checked in deploy/mcp_remote/remote_mcp.py (a2a_handle -> quota_identity(ip)):
  A2A calls get NO per-conversation identity, so every GPT user behind one OpenAI egress IP shares that IP's 30 free
  checks per day (plus the 200/day OpenAI platform pool). Before a public GPT, the team should key A2A quota on a
  per-conversation value (e.g. the A2A contextId, or an `openai-conversation-id`-style header if OpenAI sends one) -
  a server change, not done here (another agent owns deploys).
- Verified live 2026-12-10: the request example in the spec returns HTTP 200 with a verdict and a 12-item not_checked.
