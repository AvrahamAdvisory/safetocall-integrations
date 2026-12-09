"""Mocked SafeToCall HTTP responses (no network)."""

from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Any

import httpx

ADDR = "0x1111111111111111111111111111111111111111"
EOA = "0x2222222222222222222222222222222222222222"

PAYMENT_REQUIRED = {
    "x402Version": 2,
    "accepts": [
        {
            "scheme": "exact",
            "network": "eip155:84532",
            "asset": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
            "amount": "20000",
            "payTo": "0xOWNER_PUBLIC_PAYTO_ADDRESS",
        }
    ],
}


# Final signed example answer (schema safetocall/v0.2, signed by the local test service key).
EXAMPLE_ANSWER_PATH = Path(__file__).parent / "fixtures" / "example_answer_v0_2.json"


def example_answer() -> dict[str, Any]:
    return json.loads(EXAMPLE_ANSWER_PATH.read_text(encoding="utf-8"))


def answer(verdict: str = "no_flags_found", **extra: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "schema": "safetocall/v0.2",
        "verdict": verdict,
        "reason": f"test reason for {verdict}",
        "checked_at_block": 123,
        "evidence": [{"label": "impl slot", "url": "https://example.test/tx"}],
        "account": {"type": "contract"},
        "verdict_signals": ["upgrade_queued_within_48h"] if verdict == "stop" else [],
        "unknowns": [],
        "not_checked": ["logic bugs", "phishing"],
    }
    body.update(extra)
    return body


class Recorder:
    """httpx handler that serves a fixed response and records requests."""

    def __init__(self, status: int = 200, body: Any = None, headers: dict[str, str] | None = None):
        self.status = status
        self.body = answer() if body is None else body
        self.headers = headers or {}
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        assert request.url.host == "api.test", "tests must never reach a real host"
        content = self.body if isinstance(self.body, str) else json.dumps(self.body)
        return httpx.Response(self.status, content=content, headers=self.headers)

    def sync(self) -> httpx.Client:
        return httpx.Client(transport=httpx.MockTransport(self))

    def async_(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(self))


def payment_required_recorder() -> Recorder:
    header = base64.b64encode(json.dumps(PAYMENT_REQUIRED).encode()).decode()
    return Recorder(402, {"error": "payment required"}, {"payment-required": header})


class TimeoutRecorder(Recorder):
    """httpx handler whose every request times out (no HTTP answer)."""

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        raise httpx.ReadTimeout("timed out", request=request)


TOKEN_CAUTION_TEXTS = [
    "token: not all token checks passed - deep check recommended: simulation",
    "liquidity owner not determined (ModifyLiquidity logs could not be read)",
    "liquidity is not locked - normal for large tokens",
]
