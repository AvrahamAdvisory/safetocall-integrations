"""SafeToCall pre-send middleware for LangChain v1 agents (``create_agent``).

Before a configured transaction-sending tool runs, the middleware reads the destination contract
from the tool call arguments, checks it with SafeToCall and, depending on the mode:

- ``warn`` (default): runs the tool and appends the SafeToCall summary to the tool result when the
  verdict is ``caution`` / ``stop`` or no verdict was obtained.
- ``block``: on a ``stop`` verdict for a contract, does not run the tool and returns an error
  ``ToolMessage`` with the summary. With ``fail_closed=True`` (default) a failed or unpaid check
  or an unknown chain also prevents the tool from running.
- ``off``: no check.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Iterable
from typing import Any

from langchain.agents.middleware import AgentMiddleware
from langchain.agents.middleware.types import ToolCallRequest
from langchain_core.messages import ToolMessage
from langgraph.types import Command

from ._client import SafeToCallClient
from ._guard import Decision, Extractor, GuardConfig, aevaluate, evaluate


class SafeToCallMiddleware(AgentMiddleware):
    """Check the destination contract of transaction-sending tools before they run.

    Example:
        ```python
        from langchain.agents import create_agent
        from langchain_safetocall import SafeToCallMiddleware

        agent = create_agent(
            model="...",
            tools=[send_transaction, swap],
            middleware=[
                SafeToCallMiddleware(
                    tool_names=["send_transaction", "swap"],
                    mode="block",
                    default_chain_id=8453,
                )
            ],
        )
        ```

    Args:
        tool_names: Names of the tools that send transactions. Only these are checked.
        mode: ``warn`` | ``block`` | ``off``.
        fail_closed: In ``block`` mode, also stop the tool when no verdict was obtained.
        block_verdicts: Verdicts that stop the tool in ``block`` mode (default ``("stop",)``).
        default_chain_id: Chain id used when the tool arguments carry none.
        extract: ``(tool_name, args) -> Target | None``; default reads common argument names
            (``contract_address``, ``to``, ``to_address``, ``target``, ``spender``, ...) and chain
            names/ids (``chain_id``, ``chainId``, ``chain``, ``network``).
        client: A configured :class:`SafeToCallClient` (payment / free tier / base URL).
        annotate_results: In ``warn`` mode, append the summary to the tool's ``ToolMessage``.
        on_decision: Optional callback ``(tool_name, Decision) -> None`` (logging, metrics).
        days: Optional look-back window passed to the check.
    """

    def __init__(
        self,
        tool_names: Iterable[str],
        *,
        mode: str = "warn",
        fail_closed: bool = True,
        block_verdicts: Iterable[str] = ("stop",),
        default_chain_id: int | None = None,
        extract: Extractor | None = None,
        client: SafeToCallClient | None = None,
        annotate_results: bool = True,
        on_decision: Callable[[str, Decision], None] | None = None,
        days: int | None = None,
    ) -> None:
        super().__init__()
        self.config = GuardConfig(
            tool_names=tool_names,
            mode=mode,
            fail_closed=fail_closed,
            block_verdicts=block_verdicts,
            default_chain_id=default_chain_id,
            extract=extract,
            days=days,
        )
        self.client = client or SafeToCallClient()
        self.annotate_results = annotate_results
        self.on_decision = on_decision

    @property
    def name(self) -> str:
        return "SafeToCallMiddleware"

    def _blocked(self, request: ToolCallRequest, decision: Decision) -> ToolMessage:
        call = request.tool_call
        return ToolMessage(
            content=decision.message or "Blocked by SafeToCall guard.",
            tool_call_id=call["id"],
            name=call["name"],
            status="error",
            artifact={"safetocall": decision.result},
        )

    def _annotate(
        self, result: ToolMessage | Command[Any], decision: Decision
    ) -> ToolMessage | Command[Any]:
        if not (self.annotate_results and decision.message and isinstance(result, ToolMessage)):
            return result
        if isinstance(result.content, str):
            content: Any = f"{result.content}\n\n[{decision.message}]"
        else:
            content = [*result.content, {"type": "text", "text": f"[{decision.message}]"}]
        return result.model_copy(update={"content": content})

    def _notify(self, tool_name: str, decision: Decision) -> None:
        if self.on_decision is not None:
            self.on_decision(tool_name, decision)

    def wrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], ToolMessage | Command[Any]],
    ) -> ToolMessage | Command[Any]:
        tool_name = request.tool_call["name"]
        if not self.config.applies_to(tool_name):
            return handler(request)
        decision = evaluate(self.client, self.config, tool_name, request.tool_call.get("args"))
        self._notify(tool_name, decision)
        if not decision.allow:
            return self._blocked(request, decision)
        return self._annotate(handler(request), decision)

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command[Any]]],
    ) -> ToolMessage | Command[Any]:
        tool_name = request.tool_call["name"]
        if not self.config.applies_to(tool_name):
            return await handler(request)
        decision = await aevaluate(
            self.client, self.config, tool_name, request.tool_call.get("args")
        )
        self._notify(tool_name, decision)
        if not decision.allow:
            return self._blocked(request, decision)
        return self._annotate(await handler(request), decision)
