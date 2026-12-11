"""Check, then send: a pre-send gate for LangChain agents that move funds on EVM chains.

It builds on ``SafeToCallMiddleware`` (package ``langchain-safetocall``) and adds the two parts a
real agent needs around it:

    verdict stop            -> the tool does not run. The reason goes to the model and the human.
    verdict caution         -> the tool runs only if ``approve(request)`` says yes
                               (a human prompt, or a limit the human set in advance).
    verdict no_flags_found  -> the tool runs. ``not_checked`` is attached to the result.
    no verdict              -> the tool does not run. The case goes to the human.
      (error, timeout, rate limit, unknown chain, no address found, malformed answer,
       unrecognized verdict, or ``complete: false``)

A missing verdict is never treated as ``no_flags_found``.

Copy this file into your project. It does not sign or send anything.
"""

from __future__ import annotations

import contextvars
import sys
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from langchain_core.messages import ToolMessage
from langchain_safetocall import Decision, SafeToCallMiddleware

HUMAN_NOTE = "Do not retry on your own. Tell the user what happened and ask what to do."


@dataclass
class ApprovalRequest:
    """What the human (or the pre-set limit) is asked to decide on."""

    tool_name: str
    args: dict[str, Any]
    verdict: str | None
    summary: str


Approver = Callable[[ApprovalRequest], bool]


def deny_all(request: ApprovalRequest) -> bool:
    """No human available: a caution verdict is not sent."""
    return False


def ask_in_terminal(request: ApprovalRequest) -> bool:
    """Ask the person at the keyboard. No terminal (CI, server) means no."""
    if not sys.stdin or not sys.stdin.isatty():
        return False
    print(f"\n[human check] {request.summary}")
    print(f"[human check] The agent wants to run {request.tool_name}({request.args}).")
    return input("[human check] Send anyway? Type yes to send: ").strip().lower() == "yes"


def preset_limit(max_usd: float, amount_key: str = "amount_usd") -> Approver:
    """Approve a caution verdict only when the amount is inside a limit set in advance.

    A missing or unreadable amount is not approved.
    """

    def approve(request: ApprovalRequest) -> bool:
        amount = request.args.get(amount_key)
        if isinstance(amount, bool) or not isinstance(amount, (int, float)):
            return False
        return 0 <= amount <= max_usd

    return approve


_current: contextvars.ContextVar[Decision | None] = contextvars.ContextVar("stc", default=None)


class CheckThenSendMiddleware(SafeToCallMiddleware):
    """``SafeToCallMiddleware`` in block mode, plus a human step for caution and for no verdict.

    Args:
        tool_names: Names of the tools that send transactions. Only these are checked.
        approve: Called on a caution verdict. Return True to send. Default: never send.
        on_human: Called with ``(tool_name, text)`` whenever a send was stopped and a person
            should look at it (page them, open a ticket, post to your approval queue).
        **kwargs: Passed to ``SafeToCallMiddleware`` (``default_chain_id``, ``extract``,
            ``client``, ``days``).
    """

    def __init__(
        self,
        tool_names,
        *,
        approve: Approver = deny_all,
        on_human: Callable[[str, str], None] | None = None,
        **kwargs: Any,
    ) -> None:
        for fixed in ("mode", "fail_closed", "block_verdicts", "on_decision"):
            if fixed in kwargs:
                raise TypeError(f"{fixed} is fixed by CheckThenSendMiddleware")
        super().__init__(
            tool_names,
            mode="block",  # stop -> the tool does not run
            fail_closed=True,  # no verdict -> the tool does not run
            annotate_results=False,  # this class attaches the notes itself (see _finish)
            on_decision=lambda _name, decision: _current.set(decision),
            **kwargs,
        )
        self.approve = approve
        self.on_human = on_human

    # -- the three outcomes that need more than the base middleware ------------------------

    def _to_human(self, request: Any, text: str, result: Any = None) -> ToolMessage:
        call = request.tool_call
        if self.on_human is not None:
            self.on_human(call["name"], text)
        return ToolMessage(
            content=f"{text}\n{HUMAN_NOTE}",
            tool_call_id=call["id"],
            name=call["name"],
            status="error",
            artifact={"safetocall": result},
        )

    def _gate(self, request: Any) -> ToolMessage | None:
        """Runs after the base check allowed the call. None means: go ahead."""
        decision = _current.get()
        name = request.tool_call["name"]
        if decision is None or decision.result is None:
            return self._to_human(request, f"SafeToCall: no check result; {name} was not run.")
        answer = decision.result.get("answer") or {}
        verdict = answer.get("verdict")
        if answer.get("complete") is False:
            return self._to_human(
                request,
                f"SafeToCall: the check is still running (complete is false); {name} was not "
                "run. Check the same address again before deciding.",
                decision.result,
            )
        if verdict == "no_flags_found":
            return None
        # caution (or stop on an address that is not a contract): a person or a pre-set limit decides.
        summary = decision.message or f"SafeToCall: {verdict}."
        ask = ApprovalRequest(name, dict(request.tool_call.get("args") or {}), verdict, summary)
        if self.approve(ask):
            return None
        return self._to_human(
            request, f"{summary}\n{name} was not run (not approved).", decision.result
        )

    def _finish(self, request: Any, result: Any, ran: bool) -> Any:
        decision = _current.get()
        if not isinstance(result, ToolMessage):
            return result
        if not ran and result.status == "error" and decision is not None and not decision.allow:
            # stop, or no verdict: the base middleware already refused. Add the human step.
            text = str(result.content)
            if self.on_human is not None:
                self.on_human(request.tool_call["name"], text)
            return result.model_copy(update={"content": f"{text}\n{HUMAN_NOTE}"})
        if ran and decision is not None and decision.result is not None:
            answer = decision.result.get("answer") or {}
            if answer.get("verdict") == "no_flags_found":
                not_checked = "; ".join(str(x) for x in answer.get("not_checked") or [])
                note = f"SafeToCall: no_flags_found. Not checked: {not_checked}"
            else:  # caution that a human or a pre-set limit approved
                note = f"Approved after: {decision.message}"
            return result.model_copy(update={"content": f"{result.content}\n\n[{note}]"})
        return result

    # -- LangChain hooks -------------------------------------------------------------------

    def wrap_tool_call(self, request, handler):
        if not self.config.applies_to(request.tool_call["name"]):
            return handler(request)
        _current.set(None)
        ran = False

        def gated(req):
            nonlocal ran
            refused = self._gate(req)
            if refused is not None:
                return refused
            ran = True
            return handler(req)

        return self._finish(request, super().wrap_tool_call(request, gated), ran)

    async def awrap_tool_call(self, request, handler):
        if not self.config.applies_to(request.tool_call["name"]):
            return await handler(request)
        _current.set(None)
        ran = False

        async def gated(req):
            nonlocal ran
            refused = self._gate(req)
            if refused is not None:
                return refused
            ran = True
            return await handler(req)

        return self._finish(request, await super().awrap_tool_call(request, gated), ran)
