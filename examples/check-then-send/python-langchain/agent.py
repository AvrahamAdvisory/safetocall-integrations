"""Minimal "check, then send" agent: LangChain + langchain-safetocall.

The send and swap tools are STUBS. They print what they would send. They never sign, never
broadcast and never need a private key.

    python agent.py send --to 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 --chain base --amount-usd 25
    python agent.py swap --token 0x4200000000000000000000000000000000000006 --chain base --amount-usd 25
    python agent.py send --offline stop        # see the other paths without using the network
    python agent.py send --offline caution --approve limit:50
    python agent.py send --offline timeout

By default no LLM key is needed: a scripted model issues the one tool call you asked for.
Pass --model (for example "openai:gpt-5-mini") to use a real model with the same middleware.
"""

from __future__ import annotations

import argparse
import json

import httpx
from langchain.agents import create_agent
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.tools import tool
from langchain_safetocall import SafeToCallClient, Target

from check_then_send import (
    CheckThenSendMiddleware,
    ask_in_terminal,
    deny_all,
    preset_limit,
)

SYSTEM_PROMPT = """You move funds only through the send_transaction and swap tools.
Each call is checked with SafeToCall before it runs.
- verdict stop: do not send. Tell the user the reason.
- verdict caution: do not send on your own. Show the user the reason and ask, or send only inside limits the user set in advance.
- verdict no_flags_found: you may continue. Read not_checked: it lists what was not checked.
- no verdict (error or timeout): do not send. Ask the user.
Never describe a contract as safe. Report the verdict and what was not checked."""


# ---- stub tools: replace the bodies with your wallet code --------------------------------------


@tool
def send_transaction(to: str, chain: str = "base", amount_usd: float = 0.0, data: str = "0x") -> str:
    """Send a transaction to a contract. `to` is the contract address."""
    line = f"STUB send_transaction: would send to={to} chain={chain} amount_usd={amount_usd} data={data}"
    print(line)
    return line + " (nothing was signed or sent)"


@tool
def swap(token: str, chain: str = "base", amount_usd: float = 0.0) -> str:
    """Swap into a token. `token` is the address of the token to buy."""
    line = f"STUB swap: would buy token={token} chain={chain} amount_usd={amount_usd}"
    print(line)
    return line + " (nothing was signed or sent)"


def extract_target(tool_name: str, args: dict) -> Target | None:
    """Tell the guard which argument holds the contract. `swap` uses a custom name (`token`)."""
    address = args.get("token") if tool_name == "swap" else args.get("to")
    chain = {"ethereum": 1, "base": 8453, "arbitrum": 42161, "optimism": 10, "polygon": 137, "bsc": 56}
    chain_id = chain.get(str(args.get("chain", "")).lower())
    return Target(address, chain_id) if isinstance(address, str) else None


# ---- scripted model: one tool call, then repeat the tool result (no LLM key needed) -------------


class ScriptedModel(BaseChatModel):
    tool_name: str
    tool_args: dict

    @property
    def _llm_type(self) -> str:
        return "scripted"

    def bind_tools(self, tools, **kwargs):
        return self

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        last = messages[-1]
        if isinstance(last, ToolMessage):
            reply = AIMessage(content=str(last.content))
        else:
            call = {"name": self.tool_name, "args": self.tool_args, "id": "call_1"}
            reply = AIMessage(content="", tool_calls=[call])
        return ChatResult(generations=[ChatGeneration(message=reply)])


# ---- offline answers, to see every path without the network -------------------------------------

OFFLINE = {
    "stop": {"verdict": "stop", "reason": "example: a code change on this address is queued and can run within 48 h",
             "verdict_signals": ["example: queued change, executable within 48 h"]},
    "caution": {"verdict": "caution", "reason": "example: one key can change this contract"},
    "no_flags_found": {"verdict": "no_flags_found", "reason": "example: no listed check raised a warning signal"},
}
NOT_CHECKED = ["business logic bugs (not an audit)", "the website or app that sent you here"]


def offline_client(kind: str) -> SafeToCallClient:
    def handler(request: httpx.Request) -> httpx.Response:
        if kind == "timeout":
            raise httpx.ReadTimeout("mocked timeout")
        if kind == "error":
            return httpx.Response(429, text='{"error": "rate limited"}')
        data = {**OFFLINE[kind], "not_checked": NOT_CHECKED}
        rpc = {"jsonrpc": "2.0", "id": 1,
               "result": {"content": [{"type": "text", "text": json.dumps(data)}], "isError": False}}
        return httpx.Response(200, json=rpc)

    return SafeToCallClient("https://offline.invalid",
                            mcp_http_client=httpx.Client(transport=httpx.MockTransport(handler)))


def build_agent(model, approve, client=None, on_human=None):
    guard = CheckThenSendMiddleware(
        ["send_transaction", "swap"],
        approve=approve,
        on_human=on_human,
        extract=extract_target,
        client=client,  # None = the free public endpoint, no key
    )
    return create_agent(model, tools=[send_transaction, swap], middleware=[guard],
                        system_prompt=SYSTEM_PROMPT)


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("action", choices=["send", "swap"])
    p.add_argument("--to", "--token", dest="address", default="0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913")
    p.add_argument("--chain", default="base")
    p.add_argument("--amount-usd", type=float, default=25.0)
    p.add_argument("--approve", default="ask", help="on caution: ask | deny | limit:<usd>")
    p.add_argument("--offline", choices=[*OFFLINE, "error", "timeout"], help="use a mocked answer")
    p.add_argument("--model", help='real model id, e.g. "openai:gpt-5-mini" (needs that provider package and key)')
    a = p.parse_args(argv)

    if a.approve.startswith("limit:"):
        approve = preset_limit(float(a.approve.split(":", 1)[1]))
    else:
        approve = {"ask": ask_in_terminal, "deny": deny_all}[a.approve]

    if a.action == "send":
        name, args = "send_transaction", {"to": a.address, "chain": a.chain, "amount_usd": a.amount_usd}
        prompt = f"Send ${a.amount_usd} to {a.address} on {a.chain}."
    else:
        name, args = "swap", {"token": a.address, "chain": a.chain, "amount_usd": a.amount_usd}
        prompt = f"Swap ${a.amount_usd} into {a.address} on {a.chain}."

    model = a.model or ScriptedModel(tool_name=name, tool_args=args)
    agent = build_agent(
        model,
        approve,
        client=offline_client(a.offline) if a.offline else None,
        on_human=lambda tool_name, text: print(f"[to human] {tool_name}: {text}"),
    )
    print(f"> {prompt}" + (f"   (offline answer: {a.offline})" if a.offline else "   (live check, free endpoint)"))
    out = agent.invoke({"messages": [("user", prompt)]})
    for m in out["messages"]:
        if isinstance(m, ToolMessage):
            print(f"[tool result, status={m.status}]\n{m.content}")
    print(f"[agent] {out['messages'][-1].content}" if a.model else "[agent] done")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
