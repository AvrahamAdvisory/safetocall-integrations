"""SafeToCall CrewAI tool and guard hook (HTTP mocked; real crewai package)."""

from __future__ import annotations

import json

import pytest
from crewai.hooks.tool_hooks import (
    ToolCallHookContext,
    clear_before_tool_call_hooks,
    register_before_tool_call_hook,
    run_before_tool_call_hooks,
)
from crewai.tools import BaseTool

from crewai_safetocall import SafeToCallCheckTool, SafeToCallClient, make_before_tool_call_hook
from tests.fakes import (
    ADDR,
    TOKEN_CAUTION_TEXTS,
    Recorder,
    TimeoutRecorder,
    answer,
    example_answer,
    payment_required_recorder,
)


def make_tool(rec: Recorder) -> SafeToCallCheckTool:
    return SafeToCallCheckTool(
        api_base_url="https://api.test", http_client=rec.sync(), async_http_client=rec.async_()
    )


def test_is_crewai_base_tool_with_schema() -> None:
    tool = make_tool(Recorder())
    assert isinstance(tool, BaseTool)
    assert tool.name == "check_contract_before_send"
    assert set(tool.args_schema.model_json_schema()["required"]) == {"chain_id", "address"}
    assert tool.env_vars[0].name == "SAFETOCALL_API_URL" and tool.env_vars[0].required is False
    for word in ("always", "must", "prefer", "recommend", "should", " safe "):
        assert word not in tool.description.lower()


def test_run_answer_and_not_checked() -> None:
    rec = Recorder(body=answer("no_flags_found"))
    out = json.loads(make_tool(rec).run(chain_id=8453, address=ADDR, days=3))
    assert out["verdict"] == "no_flags_found" and "verdict_as_returned" not in out
    assert out["not_checked"] == ["logic bugs", "phishing"]
    assert str(rec.requests[0].url) == f"https://api.test/v1/contract/8453/{ADDR}?days=3"


def test_safe_is_not_mapped_to_no_flags_found() -> None:
    out = json.loads(make_tool(Recorder(body=answer("safe"))).run(chain_id=1, address=ADDR))
    assert out["verdict"] is None and out["verdict_as_returned"] == "safe"
    hook = make_before_tool_call_hook(
        ["send_transaction"], mode="block", client=_client(Recorder(body=answer("safe")))
    )
    assert hook(_ctx()) is False  # blocked: no usable verdict


def test_missing_not_checked_is_malformed() -> None:
    body = answer("no_flags_found")
    del body["not_checked"]
    out = json.loads(make_tool(Recorder(body=body)).run(chain_id=1, address=ADDR))
    assert out["verdict"] is None and out["malformed"] == "not_checked missing or empty"
    body["not_checked"] = []
    hook = make_before_tool_call_hook(
        ["send_transaction"], mode="block", client=_client(Recorder(body=body))
    )
    assert hook(_ctx()) is False


def test_example_answer_v0_2_parses() -> None:
    example = example_answer()
    out = json.loads(
        make_tool(Recorder(body=example)).run(chain_id=1, address=example["query"]["address"])
    )
    assert out["verdict"] == "caution" and out["reason"] == example["reason"]
    assert out["not_checked"] == example["not_checked"] and out["not_checked"]
    assert (
        out["checked_at_block"] == example["checked_at_block"]
        and out["schema"] == "safetocall/v0.2"
    )
    assert out["billing"]["tier"] == "free"
    assert out["signature"] == example["signature"]
    assert set(out["signature"]) == {"scheme", "signer", "message", "signature", "verify"}
    assert out["signature"]["scheme"] == "EIP-191 personal_sign"
    assert "verdict_as_returned" not in out and "malformed" not in out


def test_run_402_as_data() -> None:
    out = json.loads(make_tool(payment_required_recorder()).run(chain_id=1, address=ADDR))
    assert out["status"] == 402 and out["payment_options"][0]["scheme"] == "exact"


def test_run_rejects_bad_input_before_http() -> None:
    rec = Recorder()
    with pytest.raises(ValueError):
        make_tool(rec).run(chain_id=1, address="0x12")
    assert rec.requests == []


async def test_arun() -> None:
    out = json.loads(await make_tool(Recorder(body=answer("stop"))).arun(chain_id=10, address=ADDR))
    assert out["verdict"] == "stop"


def test_structured_tool_conversion() -> None:
    structured = make_tool(Recorder(body=answer("caution"))).to_structured_tool()
    out = json.loads(structured.invoke({"chain_id": 1, "address": ADDR}))
    assert out["verdict"] == "caution"


def _ctx(name: str = "send_transaction", tool_input: dict | None = None) -> ToolCallHookContext:
    return ToolCallHookContext(
        tool_name=name,
        tool_input={"to": ADDR, "chain_id": 8453} if tool_input is None else tool_input,
        tool=None,  # type: ignore[arg-type]
    )


def _client(rec: Recorder) -> SafeToCallClient:
    return SafeToCallClient("https://api.test", http_client=rec.sync())


@pytest.fixture(autouse=True)
def _no_global_hooks():
    clear_before_tool_call_hooks()
    yield
    clear_before_tool_call_hooks()


def test_hook_blocks_stop_through_crewai_dispatch() -> None:
    hook = make_before_tool_call_hook(
        ["send_transaction"], mode="block", client=_client(Recorder(body=answer("stop")))
    )
    register_before_tool_call_hook(hook)
    assert run_before_tool_call_hooks(_ctx()) is True  # True = blocked


def test_hook_allows_no_flags_and_other_tools() -> None:
    rec = Recorder(body=answer("no_flags_found"))
    register_before_tool_call_hook(
        make_before_tool_call_hook(["send_transaction"], mode="block", client=_client(rec))
    )
    assert run_before_tool_call_hooks(_ctx()) is False
    assert run_before_tool_call_hooks(_ctx(name="search")) is False
    assert len(rec.requests) == 1


def test_hook_fail_closed_and_warn() -> None:
    seen = []
    blocked = make_before_tool_call_hook(
        ["send_transaction"], mode="block", client=_client(payment_required_recorder())
    )
    assert blocked(_ctx()) is False
    warn = make_before_tool_call_hook(
        ["send_transaction"],
        client=_client(Recorder(body=answer("stop"))),
        on_decision=lambda n, d: seen.append(d),
    )
    assert warn(_ctx()) is None and "stop" in seen[0].message
    unknown = make_before_tool_call_hook(
        ["send_transaction"], mode="block", client=_client(Recorder())
    )
    assert unknown(_ctx(tool_input={"to": ADDR})) is False


def test_hook_timeout_fails_closed_or_open_as_configured() -> None:
    closed = make_before_tool_call_hook(
        ["send_transaction"], mode="block", client=_client(TimeoutRecorder())
    )
    assert closed(_ctx()) is False
    seen = []
    open_ = make_before_tool_call_hook(
        ["send_transaction"],
        mode="block",
        fail_closed=False,
        client=_client(TimeoutRecorder()),
        on_decision=lambda n, d: seen.append(d),
    )
    assert open_(_ctx()) is None and "timed out" in seen[0].message


def test_hook_token_caution_texts_do_not_block() -> None:
    body = answer("caution", reason=TOKEN_CAUTION_TEXTS[0], verdict_signals=TOKEN_CAUTION_TEXTS)
    hook = make_before_tool_call_hook(
        ["send_transaction"], mode="block", client=_client(Recorder(body=body))
    )
    assert hook(_ctx()) is None
