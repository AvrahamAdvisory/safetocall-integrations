"""SafeToCall for the OpenAI Agents SDK: a function tool and a tool input guardrail."""

from __future__ import annotations

from collections.abc import Callable, Iterable
from typing import Annotated, Any

from agents import (
    FunctionTool,
    ToolGuardrailFunctionOutput,
    ToolInputGuardrail,
    ToolInputGuardrailData,
    function_tool,
    tool_input_guardrail,
)
from pydantic import Field

from ._client import SafeToCallClient, result_to_json
from ._guard import Decision, Extractor, GuardConfig, aevaluate

TOOL_NAME = "check_contract_before_send"

DESCRIPTION = (
    "Checks an EVM token or contract with SafeToCall before a swap, token approval or deposit "
    "(read-only; sends no transaction). Tokens: simulated buy/sell (honeypot, taxes), owner powers, "
    "liquidity. Any contract: recent code change (for example a proxy upgrade), queued timelock "
    "change and when it can execute, and who can change it. Input: chain_id and the 0x address of "
    "the token, spender or contract (not a ticker). Output: JSON with verdict (no_flags_found, "
    "caution or stop), reason and not_checked. no_flags_found means no listed check raised a "
    "warning signal; it is not an audit or a safety guarantee. On stop: do not send. On caution: "
    "tell the user the reason and ask before sending."
)

ChainId = Annotated[
    int,
    Field(description="EVM chain id: 1 Ethereum, 8453 Base, 42161 Arbitrum, 10 Optimism, 137 Polygon, 56 BSC"),
]
Address = Annotated[
    str,
    Field(description="0x address (40 hex) of the token, spender or contract", pattern=r"^0x[0-9a-fA-F]{40}$"),
]


def safetocall_tool(client: SafeToCallClient | None = None, **client_kwargs: Any) -> FunctionTool:
    """Return the ``check_contract_before_send`` function tool.

    Free by default (public MCP endpoint, rate-limited, condensed answer). Pass ``api_key=...``
    (or set ``SAFETOCALL_API_KEY``) or an x402-paying ``async_http_client`` for the full signed
    answer. ``client_kwargs`` go to :class:`SafeToCallClient`.
    """
    api = client or SafeToCallClient(**client_kwargs)

    async def check_contract_before_send(chain_id: ChainId, address: Address) -> str:
        return result_to_json(await api.acheck(chain_id, address))

    return function_tool(
        check_contract_before_send,
        name_override=TOOL_NAME,
        description_override=DESCRIPTION,
        use_docstring_info=False,
    )


def safetocall_guardrail(
    *,
    mode: str = "block",
    fail_closed: bool = True,
    block_verdicts: Iterable[str] = ("stop",),
    default_chain_id: int | None = None,
    extract: Extractor | None = None,
    tool_names: Iterable[str] | None = None,
    client: SafeToCallClient | None = None,
    on_decision: Callable[[str, Decision], None] | None = None,
    **client_kwargs: Any,
) -> ToolInputGuardrail[Any]:
    """Tool input guardrail that checks the destination contract before a tool runs.

    Attach it to your transaction-sending tools:
    ``@function_tool(tool_input_guardrails=[safetocall_guardrail(default_chain_id=8453)])``.

    The destination is read from the tool arguments (``to``, ``contract_address``, ``spender``,
    ``router``, ``target``, ``address``... and ``chain_id`` / ``chain`` / ``network``) unless ``extract`` is given.
    ``block`` (default): a ``stop`` verdict rejects the call (the model gets the reason instead of
    the tool result); with ``fail_closed`` a check without a usable verdict also rejects it.
    ``warn``: the tool runs; the summary is kept in the guardrail's ``output_info``.
    ``tool_names``: only check these tools (default: every tool the guardrail is attached to).
    """
    api = client or SafeToCallClient(**client_kwargs)
    only = frozenset(tool_names) if tool_names is not None else None
    verdicts = tuple(block_verdicts)

    @tool_input_guardrail(name="safetocall_pre_send_check")
    async def safetocall_pre_send_check(data: ToolInputGuardrailData) -> ToolGuardrailFunctionOutput:
        name = data.context.tool_name
        if only is not None and name not in only:
            return ToolGuardrailFunctionOutput.allow(output_info={"checked": False})
        config = GuardConfig(
            tool_names=[name],
            mode=mode,
            fail_closed=fail_closed,
            block_verdicts=verdicts,
            default_chain_id=default_chain_id,
            extract=extract,
        )
        decision = await aevaluate(api, config, name, data.context.tool_arguments)
        if on_decision is not None:
            on_decision(name, decision)
        info = {"checked": decision.target is not None, "message": decision.message}
        if not decision.allow:
            return ToolGuardrailFunctionOutput.reject_content(
                message=decision.message or "SafeToCall guard: call rejected", output_info=info
            )
        return ToolGuardrailFunctionOutput.allow(output_info=info)

    return safetocall_pre_send_check
