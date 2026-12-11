"""SafeToCallMiddleware behaviour (HTTP mocked)."""

from __future__ import annotations

from typing import Any

import pytest
from langchain.agents import create_agent
from langchain.agents.middleware.types import ToolCallRequest
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.tools import tool

from langchain_safetocall import SafeToCallClient, SafeToCallMiddleware, Target
from tests.fakes import (
    ADDR,
    EOA,
    TOKEN_CAUTION_TEXTS,
    Recorder,
    TimeoutRecorder,
    answer,
    payment_required_recorder,
)


def client_for(rec: Recorder) -> SafeToCallClient:
    return SafeToCallClient(
        "https://api.test", http_client=rec.sync(), async_http_client=rec.async_()
    )


def request(name: str = "send_transaction", args: dict[str, Any] | None = None) -> ToolCallRequest:
    args = {"to": ADDR, "chain_id": 8453, "value": "1"} if args is None else args
    return ToolCallRequest(
        tool_call={"name": name, "args": args, "id": "call-1", "type": "tool_call"},
        tool=None,
        state={},
        runtime=None,
    )


class Handler:
    def __init__(self) -> None:
        self.calls = 0

    def __call__(self, req: ToolCallRequest) -> ToolMessage:
        self.calls += 1
        return ToolMessage(
            content="tx sent", tool_call_id=req.tool_call["id"], name=req.tool_call["name"]
        )


def mw(rec: Recorder, **kw) -> SafeToCallMiddleware:
    return SafeToCallMiddleware(["send_transaction"], client=client_for(rec), **kw)


def test_block_mode_stops_on_stop() -> None:
    rec, h = Recorder(body=answer("stop")), Handler()
    out = mw(rec, mode="block").wrap_tool_call(request(), h)
    assert h.calls == 0
    assert out.status == "error" and "was not run" in out.content and "stop" in out.content
    assert out.artifact["safetocall"]["answer"]["verdict"] == "stop"
    assert str(rec.requests[0].url).endswith(f"/v1/contract/8453/{ADDR}")


def test_block_mode_runs_on_no_flags_found_without_annotation() -> None:
    rec, h = Recorder(body=answer("no_flags_found")), Handler()
    out = mw(rec, mode="block").wrap_tool_call(request(), h)
    assert h.calls == 1 and out.content == "tx sent"


def test_safe_verdict_fails_closed() -> None:
    rec, h = Recorder(body=answer("safe")), Handler()
    out = mw(rec, mode="block").wrap_tool_call(request(), h)
    assert h.calls == 0 and out.status == "error" and "no usable verdict" in out.content
    rec, h = Recorder(body=answer("safe")), Handler()
    out = mw(rec).wrap_tool_call(request(), h)
    assert h.calls == 1 and "no usable verdict" in out.content and "'safe'" in out.content


def test_missing_not_checked_fails_closed() -> None:
    body = answer("no_flags_found")
    del body["not_checked"]
    rec, h = Recorder(body=body), Handler()
    out = mw(rec, mode="block").wrap_tool_call(request(), h)
    assert h.calls == 0 and "not_checked missing or empty" in out.content


def test_block_mode_runs_on_caution_but_annotates() -> None:
    rec, h = Recorder(body=answer("caution")), Handler()
    out = mw(rec, mode="block").wrap_tool_call(request(), h)
    assert h.calls == 1 and "caution" in out.content


def test_block_verdicts_can_include_caution() -> None:
    rec, h = Recorder(body=answer("caution")), Handler()
    mw(rec, mode="block", block_verdicts=("stop", "caution")).wrap_tool_call(request(), h)
    assert h.calls == 0


def test_block_mode_fails_closed_on_402_and_errors() -> None:
    for rec in (payment_required_recorder(), Recorder(503, {"detail": "x"})):
        h = Handler()
        out = mw(rec, mode="block").wrap_tool_call(request(), h)
        assert h.calls == 0 and out.status == "error"


def test_block_mode_fail_open_when_configured() -> None:
    h = Handler()
    out = mw(payment_required_recorder(), mode="block", fail_closed=False).wrap_tool_call(
        request(), h
    )
    assert h.calls == 1 and "HTTP 402" in out.content


def test_block_mode_unknown_chain() -> None:
    rec, h = Recorder(), Handler()
    out = mw(rec, mode="block").wrap_tool_call(request(args={"to": ADDR}), h)
    assert h.calls == 0 and "chain of" in out.content and rec.requests == []
    h2 = Handler()
    mw(rec, mode="block", default_chain_id=1).wrap_tool_call(request(args={"to": ADDR}), h2)
    assert h2.calls == 1 and str(rec.requests[0].url).endswith(f"/v1/contract/1/{ADDR}")


def test_stop_on_eoa_does_not_block() -> None:
    rec, h = Recorder(body=answer("stop", account={"type": "eoa"})), Handler()
    mw(rec, mode="block").wrap_tool_call(request(args={"to": EOA, "chain_id": 1}), h)
    assert h.calls == 1


def test_warn_mode_runs_and_annotates_stop() -> None:
    rec, h = Recorder(body=answer("stop")), Handler()
    seen = []
    out = mw(rec, on_decision=lambda n, d: seen.append((n, d.allow))).wrap_tool_call(request(), h)
    assert h.calls == 1 and out.content.startswith("tx sent") and "stop" in out.content
    assert seen == [("send_transaction", True)]


def test_off_mode_and_other_tools_skip_the_check() -> None:
    rec = Recorder(body=answer("stop"))
    h = Handler()
    mw(rec, mode="off").wrap_tool_call(request(), h)
    mw(rec, mode="block").wrap_tool_call(request(name="get_balance"), h)
    assert h.calls == 2 and rec.requests == []


def test_guarded_tool_without_address_is_never_silent() -> None:
    """0.2.1: an unrecognised address argument used to pass silently, even in block + fail_closed."""
    rec, h = Recorder(body=answer("stop")), Handler()
    out = mw(rec, mode="block").wrap_tool_call(request(args={"amount": "1", "token_out": ADDR}), h)
    assert h.calls == 0 and rec.requests == [] and "not checked" in out.content and "was not run" in out.content
    out = mw(rec, mode="block", fail_closed=False).wrap_tool_call(request(args={"amount": "1"}), h)
    assert h.calls == 1 and "not checked" in out.content
    out = mw(rec, mode="warn").wrap_tool_call(request(args={"amount": "1"}), h)
    assert h.calls == 2 and "not checked" in out.content and rec.requests == []


def test_custom_extractor_and_chain_names() -> None:
    rec, h = Recorder(body=answer("stop")), Handler()
    m = SafeToCallMiddleware(
        ["swap"],
        mode="block",
        client=client_for(rec),
        extract=lambda name, args: Target(args["router_addr"], 10),
    )
    m.wrap_tool_call(request(name="swap", args={"router_addr": ADDR}), h)
    assert h.calls == 0 and "/v1/contract/10/" in str(rec.requests[0].url)
    rec2 = Recorder()
    mw(rec2, mode="block").wrap_tool_call(
        request(args={"contract_address": ADDR, "network": "base-mainnet"}), Handler()
    )
    assert "/v1/contract/8453/" in str(rec2.requests[0].url)


def test_invalid_mode_rejected() -> None:
    with pytest.raises(ValueError):
        SafeToCallMiddleware(["x"], mode="strict")


async def test_async_block() -> None:
    rec = Recorder(body=answer("stop"))
    calls = 0

    async def handler(req):
        nonlocal calls
        calls += 1
        return ToolMessage(content="tx sent", tool_call_id="call-1")

    out = await mw(rec, mode="block").awrap_tool_call(request(), handler)
    assert calls == 0 and out.status == "error"


class FakeToolModel(GenericFakeChatModel):
    def bind_tools(self, tools, **kwargs):  # tools are only executed by the agent loop
        return self


def _agent(rec: Recorder, sent: list[str], mode: str):
    @tool
    def send_transaction(to: str, chain_id: int, value: str) -> str:
        """Send a transaction (test double)."""
        sent.append(to)
        return f"sent {value} to {to}"

    model = FakeToolModel(
        messages=iter(
            [
                AIMessage(
                    content="",
                    tool_calls=[
                        {
                            "name": "send_transaction",
                            "args": {"to": ADDR, "chain_id": 8453, "value": "1"},
                            "id": "c1",
                            "type": "tool_call",
                        }
                    ],
                ),
                AIMessage(content="done"),
            ]
        )
    )
    return create_agent(
        model=model,
        tools=[send_transaction],
        middleware=[SafeToCallMiddleware(["send_transaction"], mode=mode, client=client_for(rec))],
    )


def test_create_agent_end_to_end_block() -> None:
    sent: list[str] = []
    result = _agent(Recorder(body=answer("stop")), sent, "block").invoke(
        {"messages": [("user", "send")]}
    )
    tool_msgs = [m for m in result["messages"] if isinstance(m, ToolMessage)]
    assert sent == []
    assert tool_msgs[0].status == "error" and "was not run" in tool_msgs[0].content


def test_create_agent_end_to_end_no_flags() -> None:
    sent: list[str] = []
    result = _agent(Recorder(body=answer("no_flags_found")), sent, "block").invoke(
        {"messages": [("user", "send")]}
    )
    assert sent == [ADDR]
    assert result["messages"][-1].content == "done"


def test_timeout_fails_closed_or_open_as_configured() -> None:
    h = Handler()
    out = mw(TimeoutRecorder(), mode="block").wrap_tool_call(request(), h)
    assert h.calls == 0 and out.status == "error" and "timed out" in out.content
    h = Handler()
    out = mw(TimeoutRecorder(), mode="block", fail_closed=False).wrap_tool_call(request(), h)
    assert h.calls == 1 and "timed out" in out.content


def test_token_caution_texts_do_not_block() -> None:
    body = answer("caution", reason=TOKEN_CAUTION_TEXTS[0], verdict_signals=TOKEN_CAUTION_TEXTS)
    rec, h = Recorder(body=body), Handler()
    out = mw(rec, mode="block").wrap_tool_call(request(), h)
    assert h.calls == 1 and "caution" in out.content
