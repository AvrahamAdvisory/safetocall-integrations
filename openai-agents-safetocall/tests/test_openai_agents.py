"""openai-agents-safetocall: tool + guardrail, no network (httpx.MockTransport)."""

from __future__ import annotations

import json
import re
from typing import Any

import httpx
import pytest
from agents import Agent, FunctionTool, Runner, ToolInputGuardrailData, Usage, function_tool
from agents.items import ModelResponse
from agents.models.interface import Model
from agents.tool_context import ToolContext
from openai.types.responses import ResponseFunctionToolCall, ResponseOutputMessage, ResponseOutputText

from openai_agents_safetocall import SafeToCallClient, safetocall_guardrail, safetocall_tool

ADDR = "0x1111111111111111111111111111111111111111"


class Mcp:
    """Free MCP endpoint stub: serves one condensed answer (or a tool error)."""

    def __init__(self, verdict: str | None = "caution", is_error: bool = False, not_checked=("logic bugs",)):
        self.verdict, self.is_error, self.not_checked = verdict, is_error, list(not_checked)
        self.calls: list[dict[str, Any]] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert request.url.host == "api.test" and request.url.path == "/mcp"
        body = json.loads(request.content)
        self.calls.append(body["params"]["arguments"])
        data = (
            {"error": "free limit reached"}
            if self.is_error
            else {"verdict": self.verdict, "reason": f"r-{self.verdict}", "not_checked": self.not_checked}
        )
        msg = {"jsonrpc": "2.0", "id": 1,
               "result": {"content": [{"type": "text", "text": json.dumps(data)}], "isError": self.is_error}}
        return httpx.Response(200, json=msg)

    def client(self) -> SafeToCallClient:
        return SafeToCallClient(
            "https://api.test",
            async_mcp_http_client=httpx.AsyncClient(transport=httpx.MockTransport(self)),
            mcp_http_client=httpx.Client(transport=httpx.MockTransport(self)),
        )


def ctx(name: str, args: dict[str, Any]) -> ToolContext:
    return ToolContext(context=None, tool_name=name, tool_call_id="c1", tool_arguments=json.dumps(args))


def test_tool_schema_and_name():
    tool = safetocall_tool(Mcp().client())
    assert isinstance(tool, FunctionTool)
    assert tool.name == "check_contract_before_send"
    props = tool.params_json_schema["properties"]
    assert set(props) == {"chain_id", "address"}
    assert not re.search(r"safe", tool.description.lower())  # never claims "safe"


async def test_tool_invoke_free_route():
    srv = Mcp("stop")
    tool = safetocall_tool(srv.client())
    out = json.loads(await tool.on_invoke_tool(ctx(tool.name, {"chain_id": 8453, "address": ADDR}),
                                               json.dumps({"chain_id": 8453, "address": ADDR})))
    assert out["verdict"] == "stop" and out["source"] == "free_mcp" and out["not_checked"]
    assert srv.calls == [{"chain_id": 8453, "address": ADDR}]


async def run_guard(guard, name, args):
    data = ToolInputGuardrailData(context=ctx(name, args), agent=Agent(name="a"))
    return await guard.run(data)


@pytest.mark.parametrize(
    "verdict,blocked",
    [("stop", True), ("caution", False), ("no_flags_found", False), ("safe", True)],
)
async def test_guardrail_block_mode(verdict, blocked):
    guard = safetocall_guardrail(client=Mcp(verdict).client())
    res = await run_guard(guard, "send_tx", {"to": ADDR, "chain_id": 8453, "value": 1})
    assert (res.behavior["type"] == "reject_content") is blocked


async def test_guardrail_fail_closed_on_free_limit_and_unknown_chain():
    guard = safetocall_guardrail(client=Mcp(is_error=True).client())
    res = await run_guard(guard, "send_tx", {"to": ADDR, "chain_id": 8453})
    assert res.behavior["type"] == "reject_content"
    res = await run_guard(safetocall_guardrail(client=Mcp().client()), "send_tx", {"to": ADDR})
    assert res.behavior["type"] == "reject_content"  # chain unknown, fail closed


async def test_guardrail_warn_and_scoping():
    srv = Mcp("stop")
    warn = safetocall_guardrail(client=srv.client(), mode="warn", default_chain_id=8453)
    res = await run_guard(warn, "send_tx", {"to": ADDR})
    assert res.behavior["type"] == "allow" and "stop" in res.output_info["message"]
    only = safetocall_guardrail(client=srv.client(), tool_names=["other"])
    res = await run_guard(only, "send_tx", {"to": ADDR, "chain_id": 8453})
    assert res.behavior["type"] == "allow" and res.output_info == {"checked": False}
    # 0.1.1: a guarded tool with no recognised address is never let through silently (block mode fails closed)
    no_addr = await run_guard(safetocall_guardrail(client=srv.client()), "send_tx", {"amount": 3})
    assert no_addr.behavior["type"] == "reject_content"
    no_addr = await run_guard(safetocall_guardrail(client=srv.client(), mode="warn"), "send_tx", {"amount": 3})
    assert no_addr.behavior["type"] == "allow"


class ScriptedModel(Model):
    """Calls send_tx once, then answers with text."""

    def __init__(self):
        self.turn = 0
        self.seen_tool_output: str | None = None

    async def get_response(self, system_instructions, input, model_settings, tools, output_schema, handoffs,
                           tracing, *, previous_response_id=None, conversation_id=None, prompt=None, **kw):
        self.turn += 1
        if self.turn == 1:
            out = [ResponseFunctionToolCall(type="function_call", call_id="call_1", name="send_tx",
                                            arguments=json.dumps({"to": ADDR, "chain_id": 8453}))]
        else:
            for item in input if isinstance(input, list) else []:
                if isinstance(item, dict) and item.get("type") == "function_call_output":
                    self.seen_tool_output = str(item.get("output"))
            out = [ResponseOutputMessage(id="m1", type="message", role="assistant", status="completed",
                                         content=[ResponseOutputText(type="output_text", text="done",
                                                                     annotations=[])])]
        return ModelResponse(output=out, usage=Usage(), response_id=None)

    def stream_response(self, *a, **k):  # pragma: no cover
        raise NotImplementedError


async def test_end_to_end_runner_blocks_send_on_stop():
    sent: list[str] = []
    guard = safetocall_guardrail(client=Mcp("stop").client())

    @function_tool(tool_input_guardrails=[guard])
    def send_tx(to: str, chain_id: int) -> str:
        """Send a transaction."""
        sent.append(to)
        return "sent"

    model = ScriptedModel()
    agent = Agent(name="wallet", instructions="x", tools=[send_tx], model=model)
    result = await Runner.run(agent, "send it")
    assert result.final_output == "done"
    assert sent == []  # the guardrail rejected the call before it ran
    assert model.seen_tool_output and "stop" in model.seen_tool_output


async def test_end_to_end_runner_allows_on_no_flags():
    sent: list[str] = []
    guard = safetocall_guardrail(client=Mcp("no_flags_found").client())

    @function_tool(tool_input_guardrails=[guard])
    def send_tx(to: str, chain_id: int) -> str:
        """Send a transaction."""
        sent.append(to)
        return "sent"

    agent = Agent(name="wallet", instructions="x", tools=[send_tx], model=ScriptedModel())
    await Runner.run(agent, "send it")
    assert sent == [ADDR]
