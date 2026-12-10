"""Minimal SafeToCall API client (one request per check).

Routes (2026-12-10):
  - default (no payment configured): the FREE public MCP endpoint ``POST {api}/mcp``
    (JSON-RPC ``tools/call`` of ``check_contract_before_send``; no key, no wallet, rate-limited,
    condensed answer: verdict + reason + not_checked[]).
  - ``api_key`` (or env ``SAFETOCALL_API_KEY``): ``GET /v1/contract/...`` with
    ``Authorization: Bearer <key>`` -> the full signed answer, paid from the key's prepaid checks.
  - an x402-paying ``http_client`` / ``async_http_client`` or a free-tier signer: the paid HTTP
    route as before (HTTP 402 is returned as data).
  ``mode="free"`` / ``mode="http"`` force a route.

Every HTTP outcome is returned as data (a dict with ``kind`` = ``answer``, ``payment_required``
or ``error``); the client does not raise for HTTP statuses. HTTP 402 is returned as
``payment_required`` with the parsed x402 payment options, not as an exception.

Shared by the SafeToCall Python integrations (LangChain, Microsoft Agent Framework, CrewAI,
Google ADK). Source of truth: integrations/_shared_py/_client.py in the SafeToCall launch kit.
"""

from __future__ import annotations

import base64
import json
import os
import re
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlencode

import httpx

DEFAULT_API_URL = "https://safetocall.xyz"
# A check of a contract the service has seen or watches answers in under 2 s (warm p95); a
# brand-new contract or token can take up to ~25 s (cold p95). Keep the timeout >= 30 s.
DEFAULT_TIMEOUT_SECONDS = 30.0
TIMEOUT_MESSAGE = (
    "SafeToCall request timed out: no verdict (a brand-new contract or token can take up to "
    "~25 s; use a timeout of at least 30 s)"
)
MAX_DAYS = 365
MAX_EVIDENCE = 8
SUPPORTED_CHAIN_IDS = (1, 8453, 42161, 10, 137, 56)

FREE_TIER_HEADER = "X-SafeToCall-Free"
MCP_PATH = "/mcp"
MCP_TOOL_NAME = "check_contract_before_send"
MCP_PROTOCOL_VERSION = "2025-06-18"
API_KEY_ENV = "SAFETOCALL_API_KEY"
MODES = ("auto", "free", "http")
FREE_TIER_MESSAGE_PREFIX = "SafeToCall free tier"
ADDRESS_RE = re.compile(r"^0x[0-9a-fA-F]{40}$")

SCHEMA = "safetocall/v0.2"
# The only verdict values. Anything else (including the word "safe") is unrecognized and is
# never treated as no_flags_found.
VERDICTS = ("no_flags_found", "caution", "stop")
BILLING_TIERS = ("x402", "free", "internal")
SIGNATURE_SCHEME = "EIP-191 personal_sign"
SIGNER_PATH = "/v1/signer"
VERIFY_PATH = "/v1/verify"

VERDICT_MEANING = {
    "no_flags_found": (
        "None of the listed checks raised a warning signal. This is not an audit and does not "
        "cover phishing, malware or logic bugs."
    ),
    "caution": (
        "At least one listed check raised a warning signal (see verdict_signals and reason)."
    ),
    "stop": (
        "A listed check found a strong warning signal: a code or control change queued to execute "
        "within 48 hours (or executable now), a code change in the last 24 hours, or unverified "
        "source code on an upgradeable contract (see verdict_signals and reason)."
    ),
}

STATUS_MESSAGES = {
    400: "Bad request: invalid address, chain, days or unknown parameter (not charged)",
    422: "Invalid parameter (not charged)",
    429: "Rate limited",
    503: "Chain data unavailable (not charged)",
}


def normalize_verdict(raw: Any) -> tuple[str | None, str | None]:
    """Return ``(verdict, verdict_as_returned)`` for an API verdict.

    Only ``no_flags_found``, ``caution`` and ``stop`` are recognized. Any other value (including
    ``safe``) gives ``(None, raw)``: the answer is treated as having no usable verdict (fail
    closed), never as ``no_flags_found``.
    """
    if not isinstance(raw, str):
        return None, None
    if raw in VERDICTS:
        return raw, None
    return None, raw


def malformed_reason(answer: dict[str, Any]) -> str | None:
    """Why an answer cannot be used as a verdict, or None when it is well formed.

    ``not_checked`` is mandatory and never empty; a token answer is ``no_flags_found`` only when
    ``token.checks_passed`` is true.
    """
    not_checked = answer.get("not_checked")
    if not isinstance(not_checked, list) or not not_checked:
        return "not_checked missing or empty"
    token = answer.get("token")
    if (
        answer.get("verdict") == "no_flags_found"
        and isinstance(token, dict)
        and token.get("checks_passed") is not True
    ):
        return "verdict no_flags_found on a token answer without token.checks_passed true"
    return None


def normalize_evidence(raw: Any) -> list[dict[str, str]]:
    """Evidence links as ``{label, what, url}`` (``label == what``, as the server sends them).

    ``label`` is read first, then ``what`` (answers made before 2026-12-09 carry only ``what``).
    Entries that are not objects are dropped.
    """
    if not isinstance(raw, list):
        return []
    out: list[dict[str, str]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        label = item.get("label")
        if not isinstance(label, str):
            label = item.get("what") if isinstance(item.get("what"), str) else ""
        url = item.get("url") if isinstance(item.get("url"), str) else ""
        out.append({"label": label, "what": label, "url": url})
    return out


def verify_url(api_base_url: str, message: str, signature: str) -> str:
    """``GET /v1/verify`` URL that checks the ``signature`` block of an answer.

    ``POST /v1/verify`` with the whole answer also detects an edited body.
    """
    query = urlencode({"message": message, "signature": signature})
    return f"{api_base_url.rstrip('/')}{VERIFY_PATH}?{query}"


def utc_day(now: datetime | None = None) -> str:
    """UTC day (YYYY-MM-DD) used by the free tier."""
    return (now or datetime.now(timezone.utc)).astimezone(timezone.utc).strftime("%Y-%m-%d")


def free_tier_message(checksummed_address: str, day: str) -> str:
    """Message signed with EIP-191 personal_sign for the daily free tier."""
    return f"{FREE_TIER_MESSAGE_PREFIX}|{checksummed_address}|{day}"


def build_check_url(api_base_url: str, chain_id: int, address: str, days: int | None) -> str:
    """URL of one contract check."""
    url = f"{api_base_url.rstrip('/')}/v1/contract/{chain_id}/{address}"
    return url if days is None else f"{url}?days={days}"


def parse_payment_required(header_value: str | None, body_text: str) -> dict[str, Any] | None:
    """x402 payment requirements from a 402 response (header first, then body)."""
    if header_value:
        try:
            return json.loads(base64.b64decode(header_value).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            pass
    try:
        body = json.loads(body_text)
    except ValueError:
        return None
    if isinstance(body, dict) and ("accepts" in body or "x402Version" in body):
        return body
    return None


def summarize_payment_options(required: dict[str, Any] | None) -> list[dict[str, Any]]:
    """Readable fields of each x402 payment option."""
    if not required or not isinstance(required.get("accepts"), list):
        return []
    return [
        {
            "scheme": option.get("scheme"),
            "network": option.get("network"),
            "asset": option.get("asset"),
            "amount": option.get("amount", option.get("maxAmountRequired")),
            "payTo": option.get("payTo"),
        }
        for option in required["accepts"]
        if isinstance(option, dict)
    ]


def parse_body(text: str) -> Any:
    """JSON body, or the raw text when it is not JSON."""
    try:
        return json.loads(text)
    except ValueError:
        return text


def format_answer(
    answer: dict[str, Any], chain_id: int, address: str, days: int | None
) -> dict[str, Any]:
    """Normalize a SafeToCall answer: verdict check (fail closed), evidence ``{label, what, url}``
    (capped), pass-through.

    The verdict is ``None`` (no usable verdict) when the server value is not one of
    ``no_flags_found | caution | stop`` or when the answer is malformed (see
    :func:`malformed_reason`); the server value is then kept as ``verdict_as_returned``.
    """
    verdict, as_returned = normalize_verdict(answer.get("verdict"))
    malformed = malformed_reason(answer)
    if malformed is not None and verdict is not None:
        verdict, as_returned = None, verdict
    evidence = normalize_evidence(answer.get("evidence"))
    rest = {
        k: v for k, v in answer.items() if k not in ("verdict", "reason", "evidence", "not_checked")
    }
    out: dict[str, Any] = {"verdict": verdict}
    if as_returned is not None:
        out["verdict_as_returned"] = as_returned
    if malformed is not None:
        out["malformed"] = malformed
    if verdict:
        out["verdict_meaning"] = VERDICT_MEANING[verdict]
    elif malformed is not None:
        out["verdict_meaning"] = f"answer malformed ({malformed}); treated as no verdict"
    else:
        out["verdict_meaning"] = "verdict missing or not recognized; treated as no verdict"
    out["reason"] = answer.get("reason")
    out["request"] = {"chain_id": chain_id, "address": address, "days": days}
    not_checked = answer.get("not_checked")
    out["not_checked"] = not_checked if isinstance(not_checked, list) else []
    out["evidence"] = evidence[:MAX_EVIDENCE]
    if len(evidence) > MAX_EVIDENCE:
        out["evidence_truncated"] = len(evidence) - MAX_EVIDENCE
    # Everything else (checked_at_block, verdict_signals, unknowns, token, pending_changes,
    # billing, signature, ...) is passed through unchanged under its SCHEMA.md name.
    out.update(rest)
    return out


def validate_request(chain_id: Any, address: Any, days: Any) -> str | None:
    """Return an error text for invalid input (checked locally, before any HTTP call)."""
    if isinstance(chain_id, bool) or not isinstance(chain_id, int) or chain_id <= 0:
        return f"chain_id: expected a positive integer, got {chain_id!r}"
    if not isinstance(address, str) or not ADDRESS_RE.match(address):
        return f"address: expected 0x followed by 40 hex characters, got {address!r}"
    if days is not None and (
        isinstance(days, bool) or not isinstance(days, int) or not 1 <= days <= MAX_DAYS
    ):
        return f"days: expected an integer from 1 to {MAX_DAYS}, got {days!r}"
    return None


def _failure_message(error: BaseException) -> str:
    """Message of a request that produced no HTTP answer (a timeout is named as such)."""
    if isinstance(error, (httpx.TimeoutException, TimeoutError)):
        return TIMEOUT_MESSAGE
    return "SafeToCall request failed"


class SafeToCallClient:
    """Client for ``GET /v1/contract/{chain_id}/{address}``.

    Args:
        api_base_url: API base URL. Default: ``SAFETOCALL_API_URL`` env var, then
            ``https://safetocall.xyz``.
        http_client: Optional sync client with ``.get(url, headers=..., timeout=...)`` (for example
            an ``httpx.Client`` or a ``requests.Session`` wrapped for x402 payment by the x402
            Python SDK). Default: a new ``httpx.Client`` per call.
        async_http_client: Optional async client with ``await .get(url, headers=..., timeout=...)``
            (for example the ``httpx.AsyncClient`` returned by the x402 SDK's
            ``wrapHttpxWithPayment``). Default: a new ``httpx.AsyncClient`` per call.
        free_tier_account: Optional account with ``.address`` and ``.sign_message(signable)``
            (an ``eth_account`` LocalAccount). When set, the daily free-tier header is signed
            (EIP-191, no funds move) and sent. Needs the ``eth-account`` package.
        free_tier_header: Optional callable returning a ready ``X-SafeToCall-Free`` header value
            (for wallets that sign elsewhere). Used instead of ``free_tier_account``.
        api_key: Optional SafeToCall API key (prepaid checks). Default: ``SAFETOCALL_API_KEY`` env
            var. When set, the full signed answer is fetched with ``Authorization: Bearer``.
        mode: ``"auto"`` (default): free MCP endpoint unless an API key, an HTTP client or a
            free-tier signer is configured; ``"free"``: always the free MCP endpoint;
            ``"http"``: always the HTTP API.
        mcp_http_client / async_mcp_http_client: Optional clients with ``.post(url, json=...,
            headers=..., timeout=...)`` used for the free MCP route (tests).
        timeout: Request timeout in seconds (default 30). A timeout is returned as an ``error``
            result without a verdict, which the guard handles like any other missing verdict
            (``fail_closed``).
        day: Optional clock override returning the UTC day (tests).
    """

    def __init__(
        self,
        api_base_url: str | None = None,
        *,
        http_client: Any | None = None,
        async_http_client: Any | None = None,
        free_tier_account: Any | None = None,
        free_tier_header: Callable[[], str] | None = None,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
        day: Callable[[], str] | None = None,
        api_key: str | None = None,
        mode: str = "auto",
        mcp_http_client: Any | None = None,
        async_mcp_http_client: Any | None = None,
    ) -> None:
        if mode not in MODES:
            raise ValueError(f"mode must be one of {MODES}, got {mode!r}")
        self.api_base_url = api_base_url or os.getenv("SAFETOCALL_API_URL") or DEFAULT_API_URL
        self.api_key = api_key or os.getenv(API_KEY_ENV) or None
        self.mode = mode
        self.mcp_http_client = mcp_http_client
        self.async_mcp_http_client = async_mcp_http_client
        self.http_client = http_client
        self.async_http_client = async_http_client
        self.free_tier_account = free_tier_account
        self.free_tier_header = free_tier_header
        self.timeout = timeout
        self._day = day or utc_day
        self._free_tier_cache: tuple[str, str] | None = None

    # -- headers -----------------------------------------------------------------------------

    def uses_free_mcp(self) -> bool:
        """True when checks go to the free MCP endpoint (see ``mode``)."""
        if self.mode != "auto":
            return self.mode == "free"
        return not (
            self.api_key
            or self.http_client is not None
            or self.async_http_client is not None
            or self.free_tier_account is not None
            or self.free_tier_header is not None
        )

    def _headers(self) -> tuple[dict[str, str], str | None]:
        headers = {"accept": "application/json"}
        if self.api_key:
            headers["authorization"] = f"Bearer {self.api_key}"
            return headers, None
        try:
            if self.free_tier_header is not None:
                headers[FREE_TIER_HEADER] = self.free_tier_header()
            elif self.free_tier_account is not None:
                headers[FREE_TIER_HEADER] = self._sign_free_tier()
        except Exception as e:  # signing problems are reported, the request still goes out
            return headers, f"free-tier header not sent: {e}"
        return headers, None

    def _sign_free_tier(self) -> str:
        from eth_account.messages import encode_defunct  # optional dependency
        from eth_utils import to_checksum_address

        address = to_checksum_address(self.free_tier_account.address)
        day = self._day()
        key = f"{address}|{day}"
        if self._free_tier_cache and self._free_tier_cache[0] == key:
            return self._free_tier_cache[1]
        signed = self.free_tier_account.sign_message(
            encode_defunct(text=free_tier_message(address, day))
        )
        signature = signed.signature.hex() if hasattr(signed, "signature") else str(signed)
        if not signature.startswith("0x"):
            signature = "0x" + signature
        header = f"{address}:{day}:{signature}"
        self._free_tier_cache = (key, header)
        return header

    # -- responses ---------------------------------------------------------------------------

    @staticmethod
    def _interpret(
        status: int,
        headers: Any,
        body_text: str,
        chain_id: int,
        address: str,
        days: int | None,
        free_tier_error: str | None,
    ) -> dict[str, Any]:
        if status == 402:
            required = parse_payment_required(
                headers.get("payment-required") or headers.get("x-payment-required"), body_text
            )
            return {
                "kind": "payment_required",
                "status": 402,
                "message": (
                    "SafeToCall answered HTTP 402: this check is paid per call over x402. "
                    "No verdict was returned and nothing was charged."
                ),
                "payment_options": summarize_payment_options(required),
                "free_tier": headers.get("x-safetocall-free-tier"),
                "free_tier_rejected": headers.get("x-safetocall-free-rejected") or free_tier_error,
                "request": {"chain_id": chain_id, "address": address, "days": days},
            }
        if not 200 <= status < 300:
            return {
                "kind": "error",
                "status": status,
                "message": STATUS_MESSAGES.get(status, f"SafeToCall API error (HTTP {status})"),
                "details": parse_body(body_text),
                "request": {"chain_id": chain_id, "address": address, "days": days},
            }
        try:
            answer = json.loads(body_text)
        except ValueError:
            return {
                "kind": "error",
                "status": status,
                "message": "SafeToCall answer was not JSON",
                "details": body_text[:500],
                "request": {"chain_id": chain_id, "address": address, "days": days},
            }
        if not isinstance(answer, dict):
            return {
                "kind": "error",
                "status": status,
                "message": "SafeToCall answer was not a JSON object",
                "request": {"chain_id": chain_id, "address": address, "days": days},
            }
        formatted = format_answer(answer, chain_id, address, days)
        remaining = headers.get("x-safetocall-free-remaining")
        if remaining is not None and str(remaining).isdigit():
            formatted["free_tier_remaining_today"] = int(remaining)
        return {"kind": "answer", "answer": formatted}

    @staticmethod
    def _invalid(message: str, chain_id: Any, address: Any, days: Any) -> dict[str, Any]:
        return {
            "kind": "error",
            "status": None,
            "message": "Invalid input (no request sent, not charged)",
            "details": message,
            "request": {"chain_id": chain_id, "address": address, "days": days},
        }

    # -- free MCP route ---------------------------------------------------------------------

    def _mcp_request(self, chain_id: int, address: str) -> tuple[str, dict[str, Any], dict[str, str]]:
        url = self.api_base_url.rstrip("/") + MCP_PATH
        body = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": MCP_TOOL_NAME, "arguments": {"chain_id": chain_id, "address": address}},
        }
        headers = {
            "content-type": "application/json",
            "accept": "application/json, text/event-stream",
            "mcp-protocol-version": MCP_PROTOCOL_VERSION,
        }
        return url, body, headers

    @staticmethod
    def _interpret_mcp(
        status: int, body_text: str, chain_id: int, address: str, days: int | None
    ) -> dict[str, Any]:
        request = {"chain_id": chain_id, "address": address, "days": days}
        if not 200 <= status < 300:
            return {
                "kind": "error",
                "status": status,
                "message": STATUS_MESSAGES.get(
                    status, f"SafeToCall free MCP endpoint error (HTTP {status})"
                ),
                "details": parse_body(body_text),
                "request": request,
            }
        message = _parse_jsonrpc(body_text)
        if message is None:
            return {
                "kind": "error",
                "status": status,
                "message": "SafeToCall free MCP answer was not JSON-RPC",
                "details": body_text[:500],
                "request": request,
            }
        if "error" in message:
            return {
                "kind": "error",
                "status": status,
                "message": "SafeToCall free MCP endpoint returned a JSON-RPC error (no verdict)",
                "details": message.get("error"),
                "request": request,
            }
        result = message.get("result") if isinstance(message.get("result"), dict) else {}
        data: Any = None
        for item in result.get("content") or []:
            if isinstance(item, dict) and item.get("type") == "text":
                try:
                    data = json.loads(item.get("text") or "")
                except ValueError:
                    data = {"error": str(item.get("text"))[:500]}
                break
        if not isinstance(data, dict) and isinstance(result.get("structuredContent"), dict):
            data = result["structuredContent"]
        if not isinstance(data, dict):
            return {
                "kind": "error",
                "status": status,
                "message": "SafeToCall free MCP answer had no JSON content (no verdict)",
                "request": request,
            }
        if result.get("isError"):
            return {
                "kind": "error",
                "status": status,
                "message": (
                    "SafeToCall free check refused or failed (no verdict). For full answers "
                    f"without the free limit set {API_KEY_ENV} or pay per call over x402."
                ),
                "details": data,
                "request": request,
            }
        formatted = format_answer(data, chain_id, address, days)
        formatted["source"] = "free_mcp"
        if days is not None:
            formatted["days_note"] = "days is not used by the free check (server default window)"
        return {"kind": "answer", "answer": formatted}

    def _check_mcp(self, chain_id: int, address: str, days: int | None) -> dict[str, Any]:
        url, body, headers = self._mcp_request(chain_id, address)
        try:
            if self.mcp_http_client is not None:
                response = self.mcp_http_client.post(
                    url, json=body, headers=headers, timeout=self.timeout
                )
            else:
                with httpx.Client(follow_redirects=False) as client:
                    response = client.post(url, json=body, headers=headers, timeout=self.timeout)
            return self._interpret_mcp(
                response.status_code, response.text, chain_id, address, days
            )
        except Exception as e:
            return {
                "kind": "error",
                "status": None,
                "message": _failure_message(e),
                "details": f"{type(e).__name__}: {e}",
                "request": {"chain_id": chain_id, "address": address, "days": days},
            }

    async def _acheck_mcp(self, chain_id: int, address: str, days: int | None) -> dict[str, Any]:
        url, body, headers = self._mcp_request(chain_id, address)
        try:
            if self.async_mcp_http_client is not None:
                response = await self.async_mcp_http_client.post(
                    url, json=body, headers=headers, timeout=self.timeout
                )
            else:
                async with httpx.AsyncClient(follow_redirects=False) as client:
                    response = await client.post(
                        url, json=body, headers=headers, timeout=self.timeout
                    )
            return self._interpret_mcp(
                response.status_code, response.text, chain_id, address, days
            )
        except Exception as e:
            return {
                "kind": "error",
                "status": None,
                "message": _failure_message(e),
                "details": f"{type(e).__name__}: {e}",
                "request": {"chain_id": chain_id, "address": address, "days": days},
            }

    # -- public API --------------------------------------------------------------------------

    def check(self, chain_id: int, address: str, days: int | None = None) -> dict[str, Any]:
        """Check one contract (sync). Returns a tagged dict; does not raise for HTTP outcomes."""
        problem = validate_request(chain_id, address, days)
        if problem:
            return self._invalid(problem, chain_id, address, days)
        if self.uses_free_mcp():
            return self._check_mcp(chain_id, address, days)
        url = build_check_url(self.api_base_url, chain_id, address, days)
        headers, free_tier_error = self._headers()
        try:
            if self.http_client is not None:
                response = self.http_client.get(url, headers=headers, timeout=self.timeout)
            else:
                with httpx.Client(follow_redirects=False) as client:
                    response = client.get(url, headers=headers, timeout=self.timeout)
            return self._interpret(
                response.status_code,
                response.headers,
                response.text,
                chain_id,
                address,
                days,
                free_tier_error,
            )
        except Exception as e:
            return {
                "kind": "error",
                "status": None,
                "message": _failure_message(e),
                "details": f"{type(e).__name__}: {e}",
                "request": {"chain_id": chain_id, "address": address, "days": days},
            }

    async def acheck(self, chain_id: int, address: str, days: int | None = None) -> dict[str, Any]:
        """Check one contract (async). Returns a tagged dict; does not raise for HTTP outcomes."""
        problem = validate_request(chain_id, address, days)
        if problem:
            return self._invalid(problem, chain_id, address, days)
        if self.uses_free_mcp():
            return await self._acheck_mcp(chain_id, address, days)
        url = build_check_url(self.api_base_url, chain_id, address, days)
        headers, free_tier_error = self._headers()
        try:
            if self.async_http_client is not None:
                response = await self.async_http_client.get(
                    url, headers=headers, timeout=self.timeout
                )
            else:
                async with httpx.AsyncClient(follow_redirects=False) as client:
                    response = await client.get(url, headers=headers, timeout=self.timeout)
            return self._interpret(
                response.status_code,
                response.headers,
                response.text,
                chain_id,
                address,
                days,
                free_tier_error,
            )
        except Exception as e:
            return {
                "kind": "error",
                "status": None,
                "message": _failure_message(e),
                "details": f"{type(e).__name__}: {e}",
                "request": {"chain_id": chain_id, "address": address, "days": days},
            }


def _parse_jsonrpc(body_text: str) -> dict[str, Any] | None:
    """JSON-RPC message from a JSON body or from the last ``data:`` line of an SSE body."""
    text = body_text.strip()
    candidates = [text]
    if not text.startswith("{"):
        candidates = [
            line[5:].strip() for line in text.splitlines() if line.startswith("data:")
        ][::-1]
    for candidate in candidates:
        try:
            parsed = json.loads(candidate)
        except ValueError:
            continue
        if isinstance(parsed, dict):
            return parsed
    return None


def result_to_json(result: dict[str, Any]) -> str:
    """Tool output: the answer itself, or the error / 402 description, as JSON text."""
    if result.get("kind") == "answer":
        return json.dumps(result["answer"], indent=2, default=str)
    out = {k: v for k, v in result.items() if k != "kind"}
    out["error"] = True
    return json.dumps(out, indent=2, default=str)
