"""SafeToCall Agent Framework middleware and tool (HTTP mocked)."""

from __future__ import annotations

import json
from typing import Any

import pytest
from agent_framework import (
    Agent,
    BaseChatClient,
    ChatResponse,
    Content,
    FunctionInvocationContext,
    Message,
    tool,
)
from agent_framework._middleware import FunctionMiddlewarePipeline
from agent_framework._tools import FunctionInvocationLayer

from agent_framework_safetocall import (
    SafeToCallBlocked,
    SafeToCallClient,
    SafeToCallFunctionMiddleware,
    Target,
    create_safetocall_tool,
)
from tests.fakes import (
    ADDR,
    EOA,
    TOKEN_CAUTION_TEXTS,
    Recorder,
    TimeoutRecorder,
    answer,
    example_answer,
    payment_required_recorder,
)

SENT: list[str] = []


@tool(approval_mode="never_require")
def send_transaction(to: str, chain_id: int, value: str) -> str:
    """Send a transaction (test double)."""
    SENT.append(to)
    return f"sent {value} to {to}"


@tool(approval_mode="never_require")
def get_balance(address: str) -> str:
    """Read a balance (test double)."""
    return "1 ETH"


@pytest.fixture(autouse=True)
def _clear() -> None:
    SENT.clear()


def client_for(rec: Recorder) -> SafeToCallClient:
    return SafeToCallClient("https://api.test", async_http_client=rec.async_())


def mw(rec: Recorder, **kw: Any) -> SafeToCallFunctionMiddleware:
    return SafeToCallFunctionMiddleware(["send_transaction"], client=client_for(rec), **kw)


async def run_pipeline(
    middleware: SafeToCallFunctionMiddleware, fn=send_transaction, args: dict | None = None
) -> tuple[Any, FunctionInvocationContext]:
    args = {"to": ADDR, "chain_id": 8453, "value": "1"} if args is None else args
    ctx = FunctionInvocationContext(function=fn, arguments=args)

    async def final(c: FunctionInvocationContext) -> Any:
        return await c.function.invoke(arguments=c.arguments)

    result = await FunctionMiddlewarePipeline(middleware).execute(ctx, final)
    return result, ctx


def text_of(result: Any) -> str:
    if isinstance(result, str):
        return result
    return "\n".join(c.text for c in result if getattr(c, "text", None))


async def test_block_mode_stop_does_not_run_function() -> None:
    rec = Recorder(body=answer("stop"))
    result, ctx = await run_pipeline(mw(rec, mode="block"))
    assert SENT == []
    assert "was not run" in text_of(result) and "stop" in text_of(result)
    assert ctx.metadata["safetocall"]["allow"] is False
    assert str(rec.requests[0].url) == f"https://api.test/v1/contract/8453/{ADDR}"


async def test_block_mode_raise_on_block() -> None:
    with pytest.raises(SafeToCallBlocked):
        await run_pipeline(mw(Recorder(body=answer("stop")), mode="block", raise_on_block=True))
    assert SENT == []


async def test_block_mode_no_flags_found_runs_without_annotation() -> None:
    result, _ = await run_pipeline(mw(Recorder(body=answer("no_flags_found")), mode="block"))
    assert SENT == [ADDR]
    assert "SafeToCall" not in text_of(result)


async def test_safe_is_not_mapped_to_no_flags_found() -> None:
    result, ctx = await run_pipeline(mw(Recorder(body=answer("safe")), mode="block"))
    assert SENT == [] and "no usable verdict" in text_of(result)
    assert ctx.metadata["safetocall"]["allow"] is False
    result, _ = await run_pipeline(mw(Recorder(body=answer("safe"))))  # warn mode
    assert SENT == [ADDR] and "no usable verdict" in text_of(result)
    t = create_safetocall_tool(client_for(Recorder(body=answer("safe"))))
    data = json.loads(text_of(await t.invoke(arguments={"chain_id": 1, "address": ADDR})))
    assert data["verdict"] is None and data["verdict_as_returned"] == "safe"


async def test_missing_or_empty_not_checked_fails_closed() -> None:
    for not_checked in (None, []):
        body = answer("no_flags_found")
        if not_checked is None:
            del body["not_checked"]
        else:
            body["not_checked"] = not_checked
        result, _ = await run_pipeline(mw(Recorder(body=body), mode="block"))
        assert SENT == [] and "not_checked missing or empty" in text_of(result)


async def test_block_fails_closed_on_402_and_503() -> None:
    for rec in (payment_required_recorder(), Recorder(503, {"detail": "x"})):
        result, _ = await run_pipeline(mw(rec, mode="block"))
        assert "was not run" in text_of(result)
    assert SENT == []


async def test_block_fail_open_when_configured() -> None:
    result, _ = await run_pipeline(mw(payment_required_recorder(), mode="block", fail_closed=False))
    assert SENT == [ADDR] and "HTTP 402" in text_of(result)


async def test_unknown_chain_and_default_chain() -> None:
    rec = Recorder()
    result, _ = await run_pipeline(
        mw(rec, mode="block"), args={"to": ADDR, "chain_id": 0, "value": "1"}
    )
    assert SENT == [] and "chain of" in text_of(result) and rec.requests == []
    await run_pipeline(
        mw(rec, mode="block", default_chain_id=137), args={"to": ADDR, "chain_id": 0, "value": "1"}
    )
    assert SENT == [ADDR] and "/v1/contract/137/" in str(rec.requests[0].url)


async def test_warn_mode_runs_and_annotates() -> None:
    seen: list[bool] = []
    result, _ = await run_pipeline(
        mw(Recorder(body=answer("stop")), on_decision=lambda n, d: seen.append(d.allow))
    )
    assert SENT == [ADDR]
    assert text_of(result).startswith("sent 1") and "stop" in text_of(result)
    assert seen == [True]


async def test_stop_on_eoa_does_not_block() -> None:
    rec = Recorder(body=answer("stop", account={"type": "eoa"}))
    await run_pipeline(mw(rec, mode="block"), args={"to": EOA, "chain_id": 1, "value": "1"})
    assert SENT == [EOA]


async def test_other_functions_and_off_mode_skip() -> None:
    rec = Recorder(body=answer("stop"))
    await run_pipeline(mw(rec, mode="block"), fn=get_balance, args={"address": ADDR})
    await run_pipeline(mw(rec, mode="off"))
    assert rec.requests == [] and SENT == [ADDR]


async def test_custom_extractor() -> None:
    rec = Recorder(body=answer("stop"))
    m = mw(rec, mode="block", extract=lambda name, args: Target(args["to"], 56))
    await run_pipeline(m)
    assert SENT == [] and "/v1/contract/56/" in str(rec.requests[0].url)


async def test_tool_returns_answer_and_402_as_data() -> None:
    t = create_safetocall_tool(client_for(Recorder(body=answer("caution"))))
    assert t.name == "check_contract_before_send"
    out = await t.invoke(arguments={"chain_id": 8453, "address": ADDR})
    data = json.loads(text_of(out))
    assert data["verdict"] == "caution" and data["not_checked"] == ["logic bugs", "phishing"]
    t402 = create_safetocall_tool(client_for(payment_required_recorder()))
    data = json.loads(text_of(await t402.invoke(arguments={"chain_id": 1, "address": ADDR})))
    assert data["status"] == 402 and data["error"] is True


async def test_example_answer_v0_2_parses() -> None:
    example = example_answer()
    t = create_safetocall_tool(client_for(Recorder(body=example)))
    out = await t.invoke(arguments={"chain_id": 1, "address": example["query"]["address"]})
    data = json.loads(text_of(out))
    assert data["verdict"] == "caution" and data["reason"] == example["reason"]
    assert data["not_checked"] == example["not_checked"] and data["not_checked"]
    assert (
        data["checked_at_block"] == example["checked_at_block"]
        and data["schema"] == "safetocall/v0.2"
    )
    assert data["billing"]["tier"] == "free"
    assert data["signature"] == example["signature"]
    assert data["signature"]["scheme"] == "EIP-191 personal_sign"
    assert set(data["signature"]) == {"scheme", "signer", "message", "signature", "verify"}
    assert "verdict_as_returned" not in data and "malformed" not in data
    result, _ = await run_pipeline(mw(Recorder(body=example), mode="block"))  # caution: runs
    assert SENT == [ADDR] and "caution" in text_of(result)


def test_tool_schema_and_description() -> None:
    t = create_safetocall_tool(SafeToCallClient("https://api.test"))
    params = t.parameters()
    assert set(params["required"]) == {"chain_id", "address"}
    for word in ("always", "must", "prefer", "recommend", "should", " safe "):
        assert word not in t.description.lower()


# -- end to end through Agent.run with a scripted chat client ---------------------------------


class ScriptedClient(FunctionInvocationLayer, BaseChatClient):
    """Chat client that asks for one send_transaction call, then answers 'done'."""

    def __init__(self, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.turn = 0

    async def _inner_get_response(self, *, messages, stream, options, **kwargs):  # type: ignore[override]
        self.turn += 1
        if self.turn == 1:
            call = Content.from_function_call(
                call_id="c1",
                name="send_transaction",
                arguments={"to": ADDR, "chain_id": 8453, "value": "1"},
            )
            return ChatResponse(messages=[Message(role="assistant", contents=[call])])
        return ChatResponse(messages=[Message(role="assistant", contents=["done"])])


@pytest.mark.parametrize(("verdict", "expect_sent"), [("stop", False), ("no_flags_found", True)])
async def test_agent_run_end_to_end(verdict: str, expect_sent: bool) -> None:
    rec = Recorder(body=answer(verdict))
    agent = Agent(
        client=ScriptedClient(),
        tools=[send_transaction],
        middleware=[mw(rec, mode="block")],
    )
    response = await agent.run("send 1 to the contract")
    assert (SENT == [ADDR]) is expect_sent
    assert len(rec.requests) == 1
    assert "done" in response.text


async def test_timeout_fails_closed_or_open_as_configured() -> None:
    result, _ = await run_pipeline(mw(TimeoutRecorder(), mode="block"))
    assert SENT == [] and "was not run" in text_of(result) and "timed out" in text_of(result)
    result, _ = await run_pipeline(mw(TimeoutRecorder(), mode="block", fail_closed=False))
    assert SENT == [ADDR] and "timed out" in text_of(result)


async def test_token_caution_texts_do_not_block() -> None:
    body = answer("caution", reason=TOKEN_CAUTION_TEXTS[0], verdict_signals=TOKEN_CAUTION_TEXTS)
    result, _ = await run_pipeline(mw(Recorder(body=body), mode="block"))
    assert SENT == [ADDR] and "caution" in text_of(result)
