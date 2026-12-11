"""Pre-send guard logic shared by the SafeToCall framework adapters.

Modes:
- ``warn`` (default): the wrapped tool runs; a ``caution`` or ``stop`` verdict (or a failed check)
  is reported next to its result.
- ``block``: a ``stop`` verdict on a contract stops the wrapped tool before it runs. With
  ``fail_closed=True`` (default) a check without a usable verdict also stops it: a failed or
  timed-out check, an unpaid check (HTTP 402), an unknown chain, an unrecognized or missing
  verdict (for example the word ``safe``) or a malformed answer (``not_checked`` missing or
  empty).

An answer without a usable verdict is never treated as ``no_flags_found``.
- ``off``: no check.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any

from ._client import ADDRESS_RE

GUARD_MODES = ("warn", "block", "off")

# Common argument names of transaction-sending tools (AgentKit, GOAT, web3 wallet tools).
DEFAULT_ADDRESS_KEYS = (
    "contract_address",
    "contractAddress",
    "to",
    "to_address",
    "toAddress",
    "destination",
    "target",
    "contract",
    "spender",
    "router",
    "address",
)
DEFAULT_CHAIN_KEYS = ("chain_id", "chainId", "chain", "network", "network_id", "networkId")

CHAIN_NAMES = {
    "1": 1,
    "ethereum": 1,
    "eth": 1,
    "mainnet": 1,
    "ethereum-mainnet": 1,
    "eip155:1": 1,
    "8453": 8453,
    "base": 8453,
    "base-mainnet": 8453,
    "eip155:8453": 8453,
    "42161": 42161,
    "arbitrum": 42161,
    "arbitrum-one": 42161,
    "arbitrum-mainnet": 42161,
    "eip155:42161": 42161,
    "10": 10,
    "optimism": 10,
    "op": 10,
    "optimism-mainnet": 10,
    "eip155:10": 10,
    "137": 137,
    "polygon": 137,
    "matic": 137,
    "polygon-mainnet": 137,
    "eip155:137": 137,
    "56": 56,
    "bsc": 56,
    "bnb": 56,
    "binance-smart-chain": 56,
    "eip155:56": 56,
}


@dataclass(frozen=True)
class Target:
    """Contract to check before a send."""

    address: str
    chain_id: int | None = None


def chain_id_from(value: Any) -> int | None:
    """Chain id from an int, a decimal string, a CAIP-2 id or a common chain name."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value > 0 else None
    if isinstance(value, str):
        return CHAIN_NAMES.get(value.strip().lower())
    return None


def _as_mapping(args: Any) -> Mapping[str, Any]:
    if isinstance(args, Mapping):
        return args
    if hasattr(args, "model_dump"):
        try:
            return args.model_dump()
        except Exception:
            return {}
    if isinstance(args, str):
        try:
            parsed = json.loads(args)
        except ValueError:
            return {}
        return parsed if isinstance(parsed, Mapping) else {}
    return {}


def default_extract(
    args: Any,
    address_keys: Iterable[str] = DEFAULT_ADDRESS_KEYS,
    chain_keys: Iterable[str] = DEFAULT_CHAIN_KEYS,
) -> Target | None:
    """Find the destination contract in a tool call's arguments (first matching key wins)."""
    mapping = _as_mapping(args)
    address = None
    for key in address_keys:
        value = mapping.get(key)
        if isinstance(value, str) and ADDRESS_RE.match(value.strip()):
            address = value.strip()
            break
    if address is None:
        return None
    chain_id = None
    for key in chain_keys:
        if key in mapping:
            chain_id = chain_id_from(mapping[key])
            if chain_id is not None:
                break
    return Target(address=address, chain_id=chain_id)


Extractor = Callable[[str, Any], "Target | None"]


@dataclass
class GuardConfig:
    """Settings of a pre-send guard.

    Args:
        tool_names: Names of the transaction-sending tools to check. Only these are checked.
        mode: ``warn`` | ``block`` | ``off``.
        fail_closed: In ``block`` mode, also stop the tool when the check produced no usable
            verdict (error, timeout, HTTP 402, unknown chain, unrecognized or missing verdict,
            malformed answer). ``False`` = fail open: the tool runs with the summary attached.
        block_verdicts: Verdicts that stop the tool in ``block`` mode (default: ``stop`` only).
        default_chain_id: Chain id used when the tool arguments carry none.
        extract: ``(tool_name, args) -> Target | None``. Default: :func:`default_extract`.
        days: Optional look-back window passed to the check.
    """

    tool_names: Iterable[str] = ()
    mode: str = "warn"
    fail_closed: bool = True
    block_verdicts: Iterable[str] = ("stop",)
    default_chain_id: int | None = None
    extract: Extractor | None = None
    days: int | None = None
    _names: frozenset[str] = field(init=False, repr=False)

    def __post_init__(self) -> None:
        if self.mode not in GUARD_MODES:
            raise ValueError(f"mode: expected one of {GUARD_MODES}, got {self.mode!r}")
        self._names = frozenset(self.tool_names)
        self.block_verdicts = tuple(self.block_verdicts)

    def applies_to(self, tool_name: str) -> bool:
        return self.mode != "off" and tool_name in self._names

    def target(self, tool_name: str, args: Any) -> Target | None:
        if self.extract is not None:
            return self.extract(tool_name, args)
        return default_extract(args)


@dataclass
class Decision:
    """Outcome of the guard for one tool call."""

    allow: bool
    message: str | None
    result: dict[str, Any] | None = None
    target: Target | None = None


def summarize(result: dict[str, Any], target: Target) -> str:
    """One-paragraph text of a check result."""
    where = f"{target.address} on chain {target.chain_id}"
    kind = result.get("kind")
    if kind == "answer":
        a = result["answer"]
        verdict = a.get("verdict")
        if verdict is None:
            returned = a.get("verdict_as_returned")
            verdict = "no usable verdict" + (f" (server sent {returned!r})" if returned else "")
            if a.get("malformed"):
                verdict += f", answer malformed: {a['malformed']}"
        parts = [f"SafeToCall: {verdict} for {where}"]
        if a.get("checked_at_block"):
            parts[0] += f" (block {a['checked_at_block']})"
        if a.get("reason"):
            parts.append(f"Reason: {a['reason']}")
        signals = a.get("verdict_signals")
        if isinstance(signals, list) and signals:
            parts.append("Signals: " + "; ".join(str(s) for s in signals[:5]))
        if isinstance(a.get("not_checked"), list) and a["not_checked"]:
            parts.append("Not checked: " + "; ".join(str(s) for s in a["not_checked"][:5]))
        return ". ".join(parts) + "."
    if kind == "payment_required":
        return f"SafeToCall: no verdict for {where} (HTTP 402, check not paid)."
    return f"SafeToCall: no verdict for {where} ({result.get('message')})."


def _stop_on_contract(result: dict[str, Any], block_verdicts: tuple[str, ...]) -> bool:
    if result.get("kind") != "answer":
        return False
    answer = result["answer"]
    account = answer.get("account") if isinstance(answer.get("account"), dict) else {}
    is_contract = account.get("type") in (None, "contract")
    return answer.get("verdict") in block_verdicts and is_contract


def _decide(
    config: GuardConfig, tool_name: str, target: Target, result: dict[str, Any]
) -> Decision:
    summary = summarize(result, target)
    no_verdict = result.get("kind") != "answer" or result["answer"].get("verdict") is None
    if config.mode == "block" and (
        _stop_on_contract(result, tuple(config.block_verdicts))
        or (no_verdict and config.fail_closed)
    ):
        return Decision(
            allow=False,
            message=f"{summary}\n{tool_name} was not run (SafeToCall guard mode block).",
            result=result,
            target=target,
        )
    verdict = result["answer"].get("verdict") if not no_verdict else None
    message = None if verdict == "no_flags_found" else summary
    return Decision(allow=True, message=message, result=result, target=target)


def _pre(config: GuardConfig, tool_name: str, args: Any) -> tuple[Decision | None, Target | None]:
    if not config.applies_to(tool_name):
        return Decision(allow=True, message=None), None
    target = config.target(tool_name, args)
    if target is None:
        # 0.2.1: a guarded tool whose arguments carry no recognised address was let through silently (fail open
        # even in block + fail_closed). Now it is never silent: block mode + fail_closed stops it; otherwise the
        # tool runs with a note saying it was NOT checked. Pass ``extract=`` for custom argument names.
        text = (f"SafeToCall guard: no contract address found in the arguments of {tool_name}; not checked. "
                "Pass extract= to GuardConfig/middleware for custom argument names.")
        if config.mode == "block" and config.fail_closed:
            return Decision(False, f"{text} {tool_name} was not run (guard mode block).", None, None), None
        return Decision(True, text, None, None), None
    chain_id = target.chain_id or config.default_chain_id
    if chain_id is None:
        text = f"SafeToCall guard: chain of {target.address} unknown; not checked."
        if config.mode == "block" and config.fail_closed:
            return Decision(
                False, f"{text} {tool_name} was not run (guard mode block).", None, target
            ), None
        return Decision(True, text, None, target), None
    return None, Target(target.address, chain_id)


def evaluate(client: Any, config: GuardConfig, tool_name: str, args: Any) -> Decision:
    """Run the guard for one tool call (sync)."""
    early, target = _pre(config, tool_name, args)
    if early is not None:
        return early
    result = client.check(target.chain_id, target.address, config.days)
    return _decide(config, tool_name, target, result)


async def aevaluate(client: Any, config: GuardConfig, tool_name: str, args: Any) -> Decision:
    """Run the guard for one tool call (async)."""
    early, target = _pre(config, tool_name, args)
    if early is not None:
        return early
    result = await client.acheck(target.chain_id, target.address, config.days)
    return _decide(config, tool_name, target, result)
