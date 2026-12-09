"""Client and tool behaviour (HTTP mocked)."""

from __future__ import annotations

import json

import pytest
from eth_account import Account
from eth_account.messages import encode_defunct
from pydantic import ValidationError

from langchain_safetocall import SafeToCallCheckTool, SafeToCallClient, normalize_verdict
from tests.fakes import (
    ADDR,
    PAYMENT_REQUIRED,
    TOKEN_CAUTION_TEXTS,
    Recorder,
    TimeoutRecorder,
    answer,
    example_answer,
    payment_required_recorder,
)


def make_tool(rec: Recorder, **kw) -> SafeToCallCheckTool:
    return SafeToCallCheckTool(
        api_base_url="https://api.test",
        http_client=rec.sync(),
        async_http_client=rec.async_(),
        **kw,
    )


def test_request_shape_and_answer() -> None:
    rec = Recorder(body=answer("caution"))
    out = json.loads(make_tool(rec).invoke({"chain_id": 8453, "address": ADDR, "days": 30}))
    req = rec.requests[0]
    assert req.method == "GET"
    assert str(req.url) == f"https://api.test/v1/contract/8453/{ADDR}?days=30"
    assert "x-safetocall-free" not in req.headers
    assert out["verdict"] == "caution"
    assert out["not_checked"] == ["logic bugs", "phishing"]
    assert out["request"] == {"chain_id": 8453, "address": ADDR, "days": 30}
    assert "verdict_as_returned" not in out


def test_safe_is_not_mapped_to_no_flags_found() -> None:
    rec = Recorder(body=answer("safe"))
    out = json.loads(make_tool(rec).invoke({"chain_id": 1, "address": ADDR}))
    assert out["verdict"] is None
    assert out["verdict"] != "no_flags_found"
    assert out["verdict_as_returned"] == "safe"
    assert "treated as no verdict" in out["verdict_meaning"]


@pytest.mark.parametrize("not_checked", [None, [], "logic bugs"])
def test_missing_or_empty_not_checked_is_malformed(not_checked) -> None:
    body = answer()
    if not_checked is None:
        del body["not_checked"]
    else:
        body["not_checked"] = not_checked
    out = json.loads(make_tool(Recorder(body=body)).invoke({"chain_id": 1, "address": ADDR}))
    assert out["verdict"] is None
    assert out["verdict_as_returned"] == "no_flags_found"
    assert out["malformed"] == "not_checked missing or empty"
    assert out["not_checked"] == []


def test_token_no_flags_found_needs_checks_passed() -> None:
    token = {"is_erc20": True, "checks_passed": False, "checks_not_passed": ["simulation"]}
    out = json.loads(
        make_tool(Recorder(body=answer(token=token))).invoke({"chain_id": 1, "address": ADDR})
    )
    assert out["verdict"] is None and "checks_passed" in out["malformed"]
    token["checks_passed"] = True
    out = json.loads(
        make_tool(Recorder(body=answer(token=token))).invoke({"chain_id": 1, "address": ADDR})
    )
    assert out["verdict"] == "no_flags_found" and "malformed" not in out
    assert out["token"]["checks_not_passed"] == ["simulation"]


def test_example_answer_v0_2_parses() -> None:
    example = example_answer()
    rec = Recorder(body=example)
    addr = example["query"]["address"]
    out = json.loads(make_tool(rec).invoke({"chain_id": 1, "address": addr}))
    assert out["verdict"] == "caution"
    assert out["reason"] == example["reason"]
    assert out["not_checked"] == example["not_checked"] and len(out["not_checked"]) > 0
    assert out["checked_at_block"] == example["checked_at_block"]
    first = example["evidence"][0]
    label = first.get("label", first.get("what"))
    assert out["evidence"][0] == {"label": label, "what": label, "url": first["url"]}
    assert out["schema"] == "safetocall/v0.2"
    assert out["billing"]["tier"] == "free"
    sig = out["signature"]
    assert sig == example["signature"]
    assert sig["scheme"] == "EIP-191 personal_sign"
    assert set(sig) == {"scheme", "signer", "message", "signature", "verify"}
    assert json.loads(sig["message"])["verdict"] == "caution"
    assert "verdict_as_returned" not in out and "malformed" not in out


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("stop", ("stop", None)),
        ("no_flags_found", ("no_flags_found", None)),
        ("safe", (None, "safe")),
        ("SAFE", (None, "SAFE")),
        ("x", (None, "x")),
        (3, (None, None)),
    ],
)
def test_normalize_verdict(raw, expected) -> None:
    assert normalize_verdict(raw) == expected


def test_402_is_returned_as_data() -> None:
    rec = payment_required_recorder()
    out = json.loads(make_tool(rec).invoke({"chain_id": 8453, "address": ADDR}))
    assert out["error"] is True and out["status"] == 402
    assert out["payment_options"][0]["amount"] == PAYMENT_REQUIRED["accepts"][0]["amount"]
    assert "verdict" not in out


@pytest.mark.parametrize("status", [400, 503, 500])
def test_http_errors_are_data(status: int) -> None:
    out = json.loads(
        make_tool(Recorder(status, {"detail": "x"})).invoke({"chain_id": 1, "address": ADDR})
    )
    assert out["error"] is True and out["status"] == status


def test_invalid_input_sends_no_request() -> None:
    rec = Recorder()
    client = SafeToCallClient("https://api.test", http_client=rec.sync())
    assert client.check(1, "0x123")["kind"] == "error"
    assert client.check(1, ADDR, days=0)["kind"] == "error"
    assert client.check(0, ADDR)["kind"] == "error"
    assert rec.requests == []


def test_tool_schema_rejects_bad_address() -> None:
    with pytest.raises(ValidationError):
        make_tool(Recorder()).invoke({"chain_id": 1, "address": "nope"})


def test_transport_exception_is_data() -> None:
    def boom(request):
        raise RuntimeError("down")

    import httpx

    client = SafeToCallClient(
        "https://api.test", http_client=httpx.Client(transport=httpx.MockTransport(boom))
    )
    result = client.check(1, ADDR)
    assert result["kind"] == "error" and "down" in result["details"]


def test_free_tier_header_is_valid_eip191() -> None:
    acct = Account.create()
    rec = Recorder(headers={"x-safetocall-free-remaining": "4"})
    tool = make_tool(rec, free_tier_account=acct)
    tool.client._day = lambda: "2026-12-09"
    out = json.loads(tool.invoke({"chain_id": 1, "address": ADDR}))
    assert out["free_tier_remaining_today"] == 4
    address, day, sig = rec.requests[0].headers["x-safetocall-free"].split(":")
    assert address == acct.address and day == "2026-12-09"
    msg = encode_defunct(text=f"SafeToCall free tier|{acct.address}|2026-12-09")
    assert Account.recover_message(msg, signature=sig) == acct.address


async def test_async_path() -> None:
    rec = Recorder(body=answer("stop"))
    out = json.loads(await make_tool(rec).ainvoke({"chain_id": 42161, "address": ADDR}))
    assert out["verdict"] == "stop"
    assert len(rec.requests) == 1


def test_description_has_no_steering_words() -> None:
    text = SafeToCallCheckTool().description.lower()
    for word in ("always", "must", "prefer", "recommend", "should", " safe "):
        assert word not in text


def test_evidence_reads_label_first_then_what() -> None:
    body = answer(
        evidence=[
            {"label": "address", "what": "address", "url": "u1"},
            {"what": "proxy implementation", "url": "u2"},
            {"label": "a", "what": "b", "url": "u3"},
            "not an object",
        ]
    )
    out = json.loads(make_tool(Recorder(body=body)).invoke({"chain_id": 1, "address": ADDR}))
    assert out["evidence"] == [
        {"label": "address", "what": "address", "url": "u1"},
        {"label": "proxy implementation", "what": "proxy implementation", "url": "u2"},
        {"label": "a", "what": "a", "url": "u3"},
    ]


def test_timeout_is_an_error_without_verdict() -> None:
    client = SafeToCallClient("https://api.test", http_client=TimeoutRecorder().sync())
    result = client.check(1, ADDR)
    assert result["kind"] == "error" and "timed out" in result["message"]
    assert "verdict" not in result


def test_token_caution_texts_pass_through_and_verdict_decides() -> None:
    token = {"is_erc20": True, "checks_passed": False, "checks_not_passed": ["lp locked"]}
    body = answer(
        "caution", reason=TOKEN_CAUTION_TEXTS[0], verdict_signals=TOKEN_CAUTION_TEXTS, token=token
    )
    out = json.loads(make_tool(Recorder(body=body)).invoke({"chain_id": 1, "address": ADDR}))
    assert out["verdict"] == "caution" and "malformed" not in out
    assert out["verdict_signals"] == TOKEN_CAUTION_TEXTS
