"""DRAFT Poe server bot "SafeToCall" (fastapi_poe). Not deployed; needs a Poe creator account + hosting (owner).

User sends: "<chain> <0x address>" (e.g. "base 0x8335...2913"). The bot calls the free SafeToCall MCP endpoint
and replies with verdict, reason and EVERY not_checked item. It never says "safe" and never gives trade advice.
Run:  pip install fastapi-poe==0.0.* httpx  ;  POE_ACCESS_KEY=... python safetocall_poe_bot.py
"""
from __future__ import annotations

import json
import os
import re

import fastapi_poe as fp
import httpx

CHAINS = {"ethereum": 1, "eth": 1, "base": 8453, "arbitrum": 42161, "arb": 42161, "optimism": 10, "op": 10,
          "polygon": 137, "matic": 137, "bsc": 56, "bnb": 56}
ADDR = re.compile(r"0x[0-9a-fA-F]{40}")
HELP = ("Send a chain and the 0x address of a token, spender or contract, e.g. `base 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`. "
        "Chains: Ethereum, Base, Arbitrum, Optimism, Polygon, BSC. Read-only check; not an audit.")


def parse(text: str) -> tuple[int | None, str | None]:
    m = ADDR.search(text)
    chain = next((cid for name, cid in CHAINS.items() if re.search(rf"\b{name}\b", text.lower())), None)
    return chain, (m.group(0) if m else None)


def render(data: dict) -> str:
    v = data.get("verdict")
    nc = data.get("not_checked") if isinstance(data.get("not_checked"), list) else []
    if v not in ("no_flags_found", "caution", "stop") or not nc:
        return "No usable verdict for this address. Do not rely on this check."
    head = {"stop": "STOP - I advise not to send.", "caution": "CAUTION - read the reason and decide.",
            "no_flags_found": "No warning signal in the checks that ran (not a safety guarantee)."}[v]
    return "\n".join([f"**Verdict: {v}** - {head}", f"Reason: {data.get('reason', '')}", "", "**Not checked:**",
                      *[f"- {x}" for x in nc]])


class SafeToCallBot(fp.PoeBot):
    async def get_response(self, request: fp.QueryRequest):
        text = request.query[-1].content
        chain, addr = parse(text)
        if not chain or not addr:
            yield fp.PartialResponse(text=HELP)
            return
        body = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": "check_contract_before_send", "arguments": {"chain_id": chain, "address": addr}}}
        try:
            async with httpx.AsyncClient(timeout=40) as c:
                r = await c.post("https://safetocall.xyz/mcp", json=body,
                                 headers={"accept": "application/json, text/event-stream"})
            res = r.json().get("result", {})
            data = json.loads(next(x["text"] for x in res.get("content", []) if x.get("type") == "text"))
            out = "No usable verdict (free limit or error). Do not rely on this check." if res.get("isError") else render(data)
        except Exception:  # noqa: BLE001
            out = "No usable verdict (request failed). Do not rely on this check."
        yield fp.PartialResponse(text=out)


if __name__ == "__main__":
    fp.run(SafeToCallBot(), access_key=os.environ.get("POE_ACCESS_KEY", ""))
