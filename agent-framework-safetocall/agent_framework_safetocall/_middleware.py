"""SafeToCall function middleware for Microsoft Agent Framework (Python)."""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Iterable
from typing import Any

from agent_framework import (
    Content,
    FunctionInvocationContext,
    FunctionMiddleware,
    MiddlewareFailure,
)

from ._client import SafeToCallClient
from ._guard import Decision, Extractor, GuardConfig, aevaluate

METADATA_KEY = "safetocall"


class SafeToCallBlocked(MiddlewareFailure):
    """Raised in ``block`` mode when ``raise_on_block=True`` (aborts the run, fail-closed)."""


class SafeToCallFunctionMiddleware(FunctionMiddleware):
    """Check the destination contract of transaction-sending functions before they run.

    Only functions named in ``function_names`` are checked. The decision is stored in
    ``context.metadata["safetocall"]``.

    - ``warn`` (default): the function runs; on ``caution`` / ``stop`` / no verdict the SafeToCall
      summary is appended to the function result.
    - ``block``: on a ``stop`` verdict for a contract the function is not run. By default the
      function result is replaced by the summary (the model sees it and the loop continues);
      with ``raise_on_block=True`` a :class:`SafeToCallBlocked` (a ``MiddlewareFailure``) aborts
      the run. With ``fail_closed=True`` (default) a failed or unpaid check or an unknown chain
      also prevents the function from running.
    - ``off``: no check.

    Example:
        ```python
        from agent_framework import Agent
        from agent_framework_safetocall import SafeToCallFunctionMiddleware

        agent = Agent(
            client=client,
            tools=[send_transaction],
            middleware=[SafeToCallFunctionMiddleware(["send_transaction"], mode="block",
                                                     default_chain_id=8453)],
        )
        ```
    """

    def __init__(
        self,
        function_names: Iterable[str],
        *,
        mode: str = "warn",
        fail_closed: bool = True,
        block_verdicts: Iterable[str] = ("stop",),
        default_chain_id: int | None = None,
        extract: Extractor | None = None,
        client: SafeToCallClient | None = None,
        raise_on_block: bool = False,
        annotate_results: bool = True,
        on_decision: Callable[[str, Decision], None] | None = None,
        days: int | None = None,
    ) -> None:
        self.config = GuardConfig(
            tool_names=function_names,
            mode=mode,
            fail_closed=fail_closed,
            block_verdicts=block_verdicts,
            default_chain_id=default_chain_id,
            extract=extract,
            days=days,
        )
        self.client = client or SafeToCallClient()
        self.raise_on_block = raise_on_block
        self.annotate_results = annotate_results
        self.on_decision = on_decision

    async def process(
        self,
        context: FunctionInvocationContext,
        call_next: Callable[[], Awaitable[None]],
    ) -> None:
        name = context.function.name
        if not self.config.applies_to(name):
            await call_next()
            return
        decision = await aevaluate(self.client, self.config, name, context.arguments)
        context.metadata[METADATA_KEY] = {
            "allow": decision.allow,
            "message": decision.message,
            "result": decision.result,
        }
        if self.on_decision is not None:
            self.on_decision(name, decision)
        if not decision.allow:
            message = decision.message or "Blocked by SafeToCall guard."
            if self.raise_on_block:
                raise SafeToCallBlocked(message)
            context.result = message
            return
        await call_next()
        if self.annotate_results and decision.message:
            context.result = _append_text(context.result, f"[{decision.message}]")


def _append_text(result: Any, text: str) -> Any:
    if isinstance(result, str):
        return f"{result}\n\n{text}"
    if isinstance(result, list):
        return [*result, Content.from_text(text)]
    if result is None:
        return text
    return f"{result}\n\n{text}"
