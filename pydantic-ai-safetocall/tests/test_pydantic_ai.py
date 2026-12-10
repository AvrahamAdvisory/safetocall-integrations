"""pydantic-ai-safetocall: tool + guard toolset, no network (httpx.MockTransport + FunctionModel)."""

from __future__ import annotations

import json
import re
from typing import Any

import httpx
import pytest
from pydantic_ai import Agent
from pydantic_ai.messages import ModelMessage, ModelResponse, TextPart, ToolCallPart, ToolReturnPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.toolsets import FunctionToolset

from pydantic_ai_safetocall import SafeToCallClient, safetocall_guard, safetocall_tool

ADDR = "0x1111111111111111111111111111111111111111"


class Mcp:
    def __init__(self, verdict: str | None = "caution", is_error: bool = False):
        self.verdict, self.is_error = verdict, is_error
        self.calls: list[dict[str, Any]] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert request.url.host == "api.test" and request.url.path == "/mcp"
        self.calls.append(json.loads(request.content)["params"]["arguments"])
        data = {"error": "free limit reached"} if self.is_error else {
            "verdict": self.verdict, "reason": f"r-{self.verdict}", "not_checked": ["logic bugs"]}
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": 1, "result": {
            "content": [{"type": "text", "text": json.dumps(data)}], "isError": self.is_error}})

    def client(self) -> SafeToCallClient:
        return SafeToCallClient("https://api.test",
                                async_mcp_http_client=httpx.AsyncClient(transport=httpx.MockTransport(self)))


def scripted(tool: str, args: dict[str, Any], seen: list[str]):
    def model(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        returns = [p for m in messages for p in getattr(m, "parts", []) if isinstance(p, ToolReturnPart)]
        if not returns:
            return ModelResponse(parts=[ToolCallPart(tool, args)])
        seen.append(str(returns[-1].content))
        return ModelResponse(parts=[TextPart("done")])
    return FunctionModel(model)


def test_tool_definition():
    tool = safetocall_tool(Mcp().client())
    assert tool.name == "check_contract_before_send"
    assert not re.search(r"\bsafe\b", tool.description.lower())


def test_tool_free_route_in_agent():
    srv, seen = Mcp("stop"), []
    agent = Agent(scripted("check_contract_before_send", {"chain_id": 8453, "address": ADDR}, seen),
                  tools=[safetocall_tool(srv.client())])
    assert agent.run_sync("check").output == "done"
    out = json.loads(seen[0])
    assert out["verdict"] == "stop" and out["source"] == "free_mcp" and out["not_checked"]
    assert srv.calls == [{"chain_id": 8453, "address": ADDR}]


def wallet(sent: list[str]) -> FunctionToolset:
    ts = FunctionToolset()

    @ts.tool_plain
    def send_tx(to: str, chain_id: int) -> str:
        """Send a transaction."""
        sent.append(to)
        return "sent"

    return ts


@pytest.mark.parametrize("verdict,runs", [("stop", False), ("caution", True), ("no_flags_found", True),
                                          ("safe", False)])
def test_guard_block_mode(verdict, runs):
    sent, seen = [], []
    guarded = safetocall_guard(wallet(sent), ["send_tx"], client=Mcp(verdict).client())
    agent = Agent(scripted("send_tx", {"to": ADDR, "chain_id": 8453}, seen), toolsets=[guarded])
    agent.run_sync("go")
    assert (sent == [ADDR]) is runs
    if not runs:
        assert "was not run" in seen[0]
    if verdict == "caution":
        assert "caution" in seen[0]  # summary returned next to the result


def test_guard_fail_closed_and_open():
    sent, seen = [], []
    guarded = safetocall_guard(wallet(sent), ["send_tx"], client=Mcp(is_error=True).client())
    Agent(scripted("send_tx", {"to": ADDR, "chain_id": 8453}, seen), toolsets=[guarded]).run_sync("go")
    assert sent == []
    guarded = safetocall_guard(wallet(sent), ["send_tx"], client=Mcp(is_error=True).client(), fail_closed=False)
    Agent(scripted("send_tx", {"to": ADDR, "chain_id": 8453}, seen), toolsets=[guarded]).run_sync("go")
    assert sent == [ADDR]


def test_guard_unlisted_tool_and_default_chain():
    sent, seen = [], []
    srv = Mcp("stop")
    guarded = safetocall_guard(wallet(sent), ["other_tool"], client=srv.client())
    Agent(scripted("send_tx", {"to": ADDR, "chain_id": 8453}, seen), toolsets=[guarded]).run_sync("go")
    assert sent == [ADDR] and srv.calls == []
    guarded = safetocall_guard(wallet(sent), ["send_tx"], client=srv.client(), default_chain_id=8453)
    Agent(scripted("send_tx", {"to": ADDR, "chain_id": 0}, seen), toolsets=[guarded]).run_sync("go")
    assert srv.calls == [{"chain_id": 8453, "address": ADDR}]
