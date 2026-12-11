"""Offline tests: every path of the gate, with mocked SafeToCall answers (no network)."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import httpx
import pytest
from langchain_core.messages import ToolMessage
from langchain_safetocall import SafeToCallClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import agent as demo  # noqa: E402
from check_then_send import deny_all, preset_limit  # noqa: E402

ADDR = "0x1111111111111111111111111111111111111111"


def client_for(data=None, *, status=200, is_error=False, raises=None) -> SafeToCallClient:
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        assert request.url.host == "api.test", "tests must not reach a real host"
        if raises is not None:
            raise raises
        rpc = {"jsonrpc": "2.0", "id": 1,
               "result": {"content": [{"type": "text", "text": json.dumps(data)}], "isError": is_error}}
        return httpx.Response(status, json=rpc)

    c = SafeToCallClient("https://api.test",
                         mcp_http_client=httpx.Client(transport=httpx.MockTransport(handler)))
    c.calls = calls
    return c


def answer(verdict, **extra):
    return {"verdict": verdict, "reason": f"test {verdict}",
            "not_checked": ["business logic bugs (not an audit)"], **extra}


def run(client, approve=deny_all, action="send_transaction", amount=25.0, args=None):
    human = []
    if args is None:
        key = "to" if action == "send_transaction" else "token"
        args = {key: ADDR, "chain": "base", "amount_usd": amount}
    model = demo.ScriptedModel(tool_name=action, tool_args=args)
    agent = demo.build_agent(model, approve, client=client,
                             on_human=lambda name, text: human.append((name, text)))
    out = agent.invoke({"messages": [("user", "go")]})
    tool_msg = next(m for m in out["messages"] if isinstance(m, ToolMessage))
    return tool_msg, human


def sent(msg) -> bool:
    return "STUB" in str(msg.content) and msg.status != "error"


def test_stop_is_refused_with_reason():
    msg, human = run(client_for(answer("stop", verdict_signals=["queued change"])))
    assert not sent(msg) and msg.status == "error"
    assert "stop" in msg.content and "test stop" in msg.content
    assert "was not run" in msg.content
    assert human, "a stop must reach the human"


def test_stop_cannot_be_approved():
    msg, _ = run(client_for(answer("stop")), approve=lambda r: True)
    assert not sent(msg)


def test_caution_denied_without_a_human():
    msg, human = run(client_for(answer("caution")))
    assert not sent(msg) and msg.status == "error"
    assert "caution" in msg.content and "not approved" in msg.content
    assert human


def test_caution_asks_the_human_and_sends_on_yes():
    asked = []
    msg, _ = run(client_for(answer("caution")), approve=lambda r: asked.append(r) or True)
    assert sent(msg)
    assert asked[0].verdict == "caution" and "test caution" in asked[0].summary
    assert "Approved after: SafeToCall: caution" in msg.content


def test_caution_inside_and_outside_a_preset_limit():
    inside, _ = run(client_for(answer("caution")), approve=preset_limit(50), amount=25)
    outside, _ = run(client_for(answer("caution")), approve=preset_limit(50), amount=500)
    assert sent(inside) and not sent(outside)


def test_no_flags_found_proceeds_and_prints_not_checked():
    msg, human = run(client_for(answer("no_flags_found")), action="swap")
    assert sent(msg)
    assert "no_flags_found" in msg.content
    assert "Not checked: business logic bugs (not an audit)" in msg.content
    assert not human


@pytest.mark.parametrize(
    "client",
    [
        client_for(raises=httpx.ReadTimeout("mocked timeout")),
        client_for(raises=httpx.ConnectError("mocked network failure")),
        client_for(answer("no_flags_found"), status=429),
        client_for({"error": "limit reached"}, is_error=True),
        client_for(answer("safe")),  # unrecognized verdict
        client_for({"verdict": "no_flags_found", "reason": "x", "not_checked": []}),  # malformed
        client_for(answer("no_flags_found", complete=False)),  # check still running
    ],
    ids=["timeout", "network", "http429", "tool_error", "verdict_safe", "empty_not_checked",
         "complete_false"],
)
def test_no_verdict_goes_to_the_human_never_a_silent_pass(client):
    msg, human = run(client, approve=lambda r: True)  # even an approver that says yes
    assert not sent(msg) and msg.status == "error"
    assert "Tell the user" in msg.content
    assert human


def test_missing_address_or_unknown_chain_is_not_sent():
    c = client_for(answer("no_flags_found"))
    no_addr, _ = run(c, args={"chain": "base", "amount_usd": 1})
    bad_chain, _ = run(c, args={"to": ADDR, "chain": "some-testnet", "amount_usd": 1})
    assert not sent(no_addr) and not sent(bad_chain)
    assert c.calls == [], "no request is made without a usable target"


def test_one_check_per_send():
    c = client_for(answer("no_flags_found"))
    run(c)
    assert len(c.calls) == 1
    body = json.loads(c.calls[0].content)
    assert body["params"]["arguments"] == {"chain_id": 8453, "address": ADDR}
