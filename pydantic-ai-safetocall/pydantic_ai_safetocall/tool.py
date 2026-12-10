"""SafeToCall for Pydantic AI: a tool and a pre-send guard toolset."""

from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from typing import Annotated, Any

from pydantic import Field
from pydantic_ai import RunContext, Tool
from pydantic_ai.toolsets import AbstractToolset, WrapperToolset
from pydantic_ai.toolsets.abstract import ToolsetTool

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


def safetocall_tool(client: SafeToCallClient | None = None, **client_kwargs: Any) -> Tool[Any]:
    """Return the ``check_contract_before_send`` tool.

    Free by default (public MCP endpoint, rate-limited, condensed answer). Pass ``api_key=...``
    (or set ``SAFETOCALL_API_KEY``) or an x402-paying ``async_http_client`` for the full signed
    answer. ``client_kwargs`` go to :class:`SafeToCallClient`.
    """
    api = client or SafeToCallClient(**client_kwargs)

    async def check_contract_before_send(chain_id: ChainId, address: Address) -> str:
        return result_to_json(await api.acheck(chain_id, address))

    return Tool(check_contract_before_send, takes_ctx=False, name=TOOL_NAME, description=DESCRIPTION)


@dataclass
class SafeToCallGuard(WrapperToolset[Any]):
    """Toolset wrapper that checks the destination contract before the named tools run.

    ``block`` (default): a ``stop`` verdict on a contract means the tool is NOT run; the model gets
    the SafeToCall summary as the tool result instead. With ``fail_closed`` a check without a usable
    verdict (free limit reached, timeout, unknown chain, malformed answer) also stops the tool.
    ``warn``: the tool runs and the summary is returned next to its result.
    """

    tool_names: Iterable[str] = ()
    mode: str = "block"
    fail_closed: bool = True
    block_verdicts: Iterable[str] = ("stop",)
    default_chain_id: int | None = None
    extract: Extractor | None = None
    client: SafeToCallClient | None = None
    on_decision: Callable[[str, Decision], None] | None = None
    _config: GuardConfig = field(init=False, repr=False)

    def __post_init__(self) -> None:
        self._config = GuardConfig(
            tool_names=self.tool_names,
            mode=self.mode,
            fail_closed=self.fail_closed,
            block_verdicts=self.block_verdicts,
            default_chain_id=self.default_chain_id,
            extract=self.extract,
        )
        if self.client is None:
            self.client = SafeToCallClient()

    async def call_tool(
        self, name: str, tool_args: dict[str, Any], ctx: RunContext[Any], tool: ToolsetTool[Any]
    ) -> Any:
        if not self._config.applies_to(name):
            return await super().call_tool(name, tool_args, ctx, tool)
        decision = await aevaluate(self.client, self._config, name, tool_args)
        if self.on_decision is not None:
            self.on_decision(name, decision)
        if not decision.allow:
            return decision.message
        result = await super().call_tool(name, tool_args, ctx, tool)
        if decision.message:
            return {"result": result, "safetocall": decision.message}
        return result


def safetocall_guard(toolset: AbstractToolset[Any], tool_names: Iterable[str], **kwargs: Any) -> SafeToCallGuard:
    """Wrap ``toolset`` so that ``tool_names`` are checked with SafeToCall before they run."""
    return SafeToCallGuard(wrapped=toolset, tool_names=tool_names, **kwargs)
