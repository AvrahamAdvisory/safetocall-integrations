# SafeToCall in the AI apps people use daily - ready configs (2026-12-10)

Every block below uses the **free** route (no key, no account, rate-limited per IP) and keeps the same rules:
verdict `no_flags_found` / `caution` / `stop`, the `not_checked` list is always shown, nothing is ever called "safe".
Endpoints: MCP `https://safetocall.xyz/mcp` (streamable HTTP; clients must send `Accept: application/json`), A2A
`https://safetocall.xyz/a2a/v1` (JSON-RPC, accepts any Accept header). Everything here was built without an account;
publishing it inside each app needs the owner (see research/UBIQUITY_MAP_2026-12-10.md section 7).

| File | For | Tested |
|---|---|---|
| `openapi/safetocall-free.openapi.yaml` (+ `.json`) | GPT Actions, Open WebUI OpenAPI tool servers, Dify custom tool, Coze, Copilot Studio custom connector, LibreChat Actions - any OpenAPI importer | openapi-spec-validator 3.1 OK; the embedded example returns a live verdict |
| `openapi/GPT_ACTIONS.md` | "SafeToCall" custom GPT: name, instructions, starters, action setup | owner creates the GPT (GPT creation is closing for personal plans on 2026-12-11) |
| `open-webui/safetocall_tool.py` | Open WebUI Workspace -> Tools (stdlib only; optional API_KEY valve) | 5 unit tests + live check |
| `configs/librechat.yaml` | LibreChat `mcpServers` | YAML OK |
| `configs/continue.config.yaml` | Continue extension (local config; the hub is retired) | YAML OK |
| `configs/jan.mcp.json`, `windsurf.mcp_config.json`, `zed.settings.json` | Jan, Windsurf, Zed | JSON OK |
| `poe/safetocall_poe_bot.py` | DRAFT Poe server bot (needs Poe account + hosting) | parse/render tested; not deployed |

## One-line installs (put these on /docs as buttons / copy blocks)

- **Claude Code**: `claude mcp add --transport http safetocall https://safetocall.xyz/mcp`
- **Claude Desktop / claude.ai**: Settings -> Connectors -> Add custom connector -> URL `https://safetocall.xyz/mcp`
  (directory listing is in review).
- **ChatGPT** (developer mode / apps): app in review; until then Settings -> Apps -> Developer mode -> Create -> MCP URL.
- **Cursor**: `cursor://anysphere.cursor-deeplink/mcp/install?name=safetocall&config=eyJ1cmwiOiJodHRwczovL3NhZmV0b2NhbGwueHl6L21jcCJ9`
- **VS Code (Copilot agent mode)**: `code --add-mcp "{\"name\":\"safetocall\",\"type\":\"http\",\"url\":\"https://safetocall.xyz/mcp\"}"`
- **LM Studio**: `lmstudio://add_mcp?name=safetocall&config=eyJ1cmwiOiJodHRwczovL3NhZmV0b2NhbGwueHl6L21jcCJ9`
  (base64 of `{"url":"https://safetocall.xyz/mcp"}`)
- **Grok**: grok.com -> Connectors -> New -> Custom -> URL `https://safetocall.xyz/mcp`
- **Perplexity** (Pro/Max): Settings -> Connectors -> Add custom (remote MCP) -> URL `https://safetocall.xyz/mcp`
- **Mistral Le Chat**: Connectors -> Add MCP connector -> URL, authentication None
- **Open WebUI** (v0.6.31+): Admin -> Settings -> External Tools -> add MCP (Streamable HTTP) `https://safetocall.xyz/mcp`;
  or import `open-webui/safetocall_tool.py` as a Tool.
- **Msty**: Toolbox -> Add tool -> HTTP (Streamable) -> `https://safetocall.xyz/mcp`
- **Goose**: `goose configure` -> Add extension -> Remote (Streamable HTTP) -> `https://safetocall.xyz/mcp`
- **JetBrains Junie / AI Assistant**: install from the MCP registry (`xyz.safetocall/safetocall`) or add the URL.
- **Raycast AI**: MCP registry entry pending (raycast/extensions#34731); manual: Manage MCP servers -> add URL.
- **Dify / Flowise / n8n / Make**: native MCP client node with the URL (n8n: also `n8n-nodes-safetocall`).
- **Hugging Face Chat / HF MCP settings**: needs a Gradio MCP Space (owner HF account) or add the URL where custom MCP is allowed.

Notes
- Cloud apps (ChatGPT, Gemini, Grok, Le Chat, Perplexity, Zapier, Dify Cloud) call from shared servers. Only OpenAI
  and Anthropic egress get per-conversation free quotas on MCP today; others (and every A2A call) share the per-IP
  30/day limit. Team item before any big cloud listing: give each such platform its own pool.
- Grok, Perplexity, Le Chat, Msty, Jan field names were taken from their docs (research agent, 12-10) and not
  clicked through (no accounts); re-check the labels when a page is made.
