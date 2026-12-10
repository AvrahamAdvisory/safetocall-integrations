"""Free MCP default route of the shared client (no network: httpx.MockTransport)."""

from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from agent_framework_safetocall._client import SafeToCallClient, result_to_json

ADDR = "0x1111111111111111111111111111111111111111"


def condensed(verdict="caution", **extra):
    body = {
        "verdict": verdict,
        "reason": f"test {verdict}",
        "not_checked": ["business logic bugs (not an audit)"],
        "query": {"chain_id": 8453, "address": ADDR},
        "note": "Condensed free answer",
        "full_answer": "GET https://safetocall.xyz/v1/contract/8453/...",
    }
    body.update(extra)
    return body


class McpServer:
    def __init__(self, data, is_error=False, status=200, sse=False, rpc_error=None):
        self.data, self.is_error, self.status, self.sse, self.rpc_error = data, is_error, status, sse, rpc_error
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        assert request.url.host == "api.test"
        if self.rpc_error:
            msg = {"jsonrpc": "2.0", "id": 1, "error": self.rpc_error}
        else:
            msg = {"jsonrpc": "2.0", "id": 1, "result": {
                "content": [{"type": "text", "text": json.dumps(self.data)}], "isError": self.is_error}}
        text = json.dumps(msg)
        if self.sse:
            return httpx.Response(self.status, text=f"event: message\ndata: {text}\n\n",
                                  headers={"content-type": "text/event-stream"})
        return httpx.Response(self.status, text=text, headers={"content-type": "application/json"})

    def client(self) -> SafeToCallClient:
        return SafeToCallClient("https://api.test", mcp_http_client=httpx.Client(transport=httpx.MockTransport(self)),
                                async_mcp_http_client=httpx.AsyncClient(transport=httpx.MockTransport(self)))


def test_default_route_is_free_mcp(monkeypatch):
    monkeypatch.delenv("SAFETOCALL_API_KEY", raising=False)
    assert SafeToCallClient().uses_free_mcp()
    assert not SafeToCallClient(api_key="stc_live_x").uses_free_mcp()
    assert not SafeToCallClient(http_client=object()).uses_free_mcp()
    assert SafeToCallClient(http_client=object(), mode="free").uses_free_mcp()
    assert not SafeToCallClient(mode="http").uses_free_mcp()
    monkeypatch.setenv("SAFETOCALL_API_KEY", "stc_live_env")
    assert SafeToCallClient().api_key == "stc_live_env" and not SafeToCallClient().uses_free_mcp()
    with pytest.raises(ValueError):
        SafeToCallClient(mode="cheap")


def test_mcp_request_shape_and_answer():
    srv = McpServer(condensed("stop", verdict_signals=["upgrade queued within 48h"]))
    r = srv.client().check(8453, ADDR)
    req = srv.requests[0]
    assert req.method == "POST" and req.url.path == "/mcp"
    body = json.loads(req.content)
    assert body["method"] == "tools/call"
    assert body["params"] == {"name": "check_contract_before_send", "arguments": {"chain_id": 8453, "address": ADDR}}
    assert "text/event-stream" in req.headers["accept"]
    assert "authorization" not in req.headers
    assert r["kind"] == "answer"
    a = r["answer"]
    assert a["verdict"] == "stop" and a["source"] == "free_mcp"
    assert a["not_checked"] and a["verdict_signals"]
    assert "safe" not in json.loads(result_to_json(r))["verdict"]


def test_mcp_sse_body_and_async():
    srv = McpServer(condensed("no_flags_found"), sse=True)
    r = asyncio.run(srv.client().acheck(8453, ADDR, 30))
    assert r["answer"]["verdict"] == "no_flags_found"
    assert "days_note" in r["answer"]


def test_mcp_missing_not_checked_fails_closed():
    srv = McpServer({"verdict": "no_flags_found", "reason": "x", "not_checked": []})
    a = srv.client().check(8453, ADDR)["answer"]
    assert a["verdict"] is None and a["malformed"]


def test_mcp_unknown_verdict_safe_is_not_accepted():
    srv = McpServer(condensed("safe"))
    a = srv.client().check(8453, ADDR)["answer"]
    assert a["verdict"] is None and a["verdict_as_returned"] == "safe"


def test_mcp_tool_error_is_no_verdict():
    srv = McpServer({"error": "free limit reached for your IP (30 checks per UTC day)"}, is_error=True)
    r = srv.client().check(8453, ADDR)
    assert r["kind"] == "error" and "SAFETOCALL_API_KEY" in r["message"]
    assert r["details"]["error"].startswith("free limit")


def test_mcp_http_and_rpc_errors():
    assert McpServer({}, status=429).client().check(8453, ADDR)["kind"] == "error"
    r = McpServer({}, rpc_error={"code": -32602, "message": "bad"}).client().check(8453, ADDR)
    assert r["kind"] == "error" and r["details"]["code"] == -32602


def test_mcp_invalid_input_sends_nothing():
    srv = McpServer(condensed())
    r = srv.client().check(8453, "0x123")
    assert r["kind"] == "error" and not srv.requests


def test_api_key_goes_to_http_with_bearer():
    seen = []

    def handler(request):
        seen.append(request)
        return httpx.Response(200, json={"verdict": "caution", "reason": "r", "not_checked": ["x"]})

    c = SafeToCallClient("https://api.test", api_key="stc_live_abc",
                         http_client=None, mcp_http_client=None)
    c.http_client = httpx.Client(transport=httpx.MockTransport(handler))
    r = c.check(8453, ADDR)
    assert r["kind"] == "answer"
    assert seen[0].method == "GET" and seen[0].url.path.startswith("/v1/contract/8453/")
    assert seen[0].headers["authorization"] == "Bearer stc_live_abc"
