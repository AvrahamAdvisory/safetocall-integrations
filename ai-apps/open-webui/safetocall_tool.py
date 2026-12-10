"""
title: SafeToCall - check a token or contract before you send
author: The Seam Sage (SafeToCall)
author_url: https://safetocall.xyz
funding_url: https://safetocall.xyz
version: 0.1.0
license: MIT
description: Read-only EVM token/contract risk check before a swap, approval or deposit (honeypot simulation, owner powers, recent upgrade, queued timelock change). Free by default; shows what was NOT checked; never says "safe".
"""

# Open WebUI Tool (Workspace -> Tools -> + -> paste this file). No extra packages: standard library only.
# Free by default (public MCP endpoint, rate-limited per IP). Optional valve API_KEY = full signed answer.

import asyncio
import json
import re
import urllib.error
import urllib.request

from pydantic import BaseModel, Field

BASE = "https://safetocall.xyz"
CHAINS = {1: "Ethereum", 8453: "Base", 42161: "Arbitrum", 10: "Optimism", 137: "Polygon", 56: "BSC"}
VERDICTS = ("no_flags_found", "caution", "stop")
ADDRESS = re.compile(r"^0x[0-9a-fA-F]{40}$")


def _post_json(url: str, body: dict, headers: dict, timeout: float) -> dict:
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())


def _get_json(url: str, headers: dict, timeout: float) -> dict:
    req = urllib.request.Request(url, headers=headers, method="GET")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())


def format_answer(data: dict, chain_id: int, address: str) -> str:
    """Text for the model. Fails closed: any other verdict (e.g. 'safe') or no not_checked = NO VERDICT."""
    verdict = data.get("verdict")
    not_checked = data.get("not_checked") if isinstance(data.get("not_checked"), list) else []
    where = f"{address} on {CHAINS.get(chain_id, chain_id)}"
    if verdict not in VERDICTS or not not_checked:
        return (f"SafeToCall: NO VERDICT for {where} (answer unusable: verdict={verdict!r}, "
                f"not_checked={'present' if not_checked else 'missing'}). Do not rely on this check.")
    lines = [f"SafeToCall verdict for {where}: {verdict}", f"Reason: {data.get('reason', '')}"]
    sig = data.get("verdict_signals")
    if isinstance(sig, list) and sig:
        lines.append("Signals: " + "; ".join(str(s) for s in sig[:10]))
    lines.append("NOT checked (show this list to the user):")
    lines += [f"- {x}" for x in not_checked]
    lines.append(
        "Rules: on stop advise not to send; on caution give the reason and let the user decide; "
        "no_flags_found = no warning signal in the checks that ran, NOT a safety guarantee. Never call it 'safe'."
    )
    return "\n".join(lines)


class Tools:
    class Valves(BaseModel):
        API_KEY: str = Field(default="", description="Optional SafeToCall API key (stc_live_...): full signed answer. Empty = free route.")
        TIMEOUT_SECONDS: float = Field(default=30.0, description="A brand-new token can take ~25 s.")

    def __init__(self):
        self.valves = self.Valves()

    async def check_contract_before_send(self, chain_id: int, address: str, __event_emitter__=None) -> str:
        """
        Check an EVM token, spender or contract before a swap, token approval or deposit (read-only; sends nothing).
        :param chain_id: EVM chain id: 1 Ethereum, 8453 Base, 42161 Arbitrum, 10 Optimism, 137 Polygon, 56 BSC.
        :param address: 0x address (40 hex) of the token, spender or contract - not a ticker symbol.
        :return: verdict (no_flags_found, caution or stop), reason and the list of what was not checked.
        """
        try:
            chain_id = int(chain_id)
        except (TypeError, ValueError):
            return "SafeToCall: chain_id must be one of 1, 8453, 42161, 10, 137, 56."
        address = (address or "").strip()
        if chain_id not in CHAINS:
            return "SafeToCall: chain_id must be one of 1, 8453, 42161, 10, 137, 56."
        if not ADDRESS.match(address):
            return "SafeToCall: address must be 0x followed by 40 hex characters (ask the user for the address, not a ticker)."
        if __event_emitter__:
            await __event_emitter__({"type": "status", "data": {"description": f"SafeToCall: checking {address}", "done": False}})
        ua = {"user-agent": "safetocall-open-webui-tool/0.1.0"}
        try:
            if self.valves.API_KEY:
                data = await asyncio.to_thread(
                    _get_json, f"{BASE}/v1/check?chain_id={chain_id}&address={address}",
                    {**ua, "accept": "application/json", "authorization": f"Bearer {self.valves.API_KEY}"},
                    self.valves.TIMEOUT_SECONDS)
            else:
                msg = await asyncio.to_thread(
                    _post_json, f"{BASE}/mcp",
                    {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                     "params": {"name": "check_contract_before_send", "arguments": {"chain_id": chain_id, "address": address}}},
                    {**ua, "content-type": "application/json", "accept": "application/json, text/event-stream"},
                    self.valves.TIMEOUT_SECONDS)
                result = msg.get("result") or {}
                text = next((c.get("text") for c in result.get("content", []) if c.get("type") == "text"), "{}")
                data = json.loads(text)
                if result.get("isError") or "error" in msg:
                    return f"SafeToCall: NO VERDICT for {address} ({data.get('error') or msg.get('error')}). Do not rely on this check."
            out = format_answer(data, chain_id, address)
        except (urllib.error.URLError, TimeoutError, ValueError) as e:
            out = f"SafeToCall: NO VERDICT for {address} (request failed: {type(e).__name__}). Do not rely on this check."
        if __event_emitter__:
            await __event_emitter__({"type": "status", "data": {"description": "SafeToCall: done", "done": True}})
        return out
