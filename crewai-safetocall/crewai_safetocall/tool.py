"""SafeToCall contract check as a CrewAI tool, plus an optional before-tool-call guard hook."""

from __future__ import annotations

import logging
from collections.abc import Callable, Iterable
from typing import Any

from crewai.tools import BaseTool, EnvVar
from pydantic import BaseModel, ConfigDict, Field, PrivateAttr

from ._client import MAX_DAYS, SafeToCallClient, result_to_json
from ._guard import Decision, Extractor, GuardConfig, evaluate

logger = logging.getLogger("crewai_safetocall")

DESCRIPTION = (
    "Checks an EVM smart contract with the SafeToCall API (read-only; sends no transaction): "
    "whether its code changed recently (for example a proxy upgrade), whether a timelock change "
    "is queued against it and when it can execute, and who can change it (single key, multisig "
    "with threshold, or timelock with delay). Useful before sending a transaction to a contract. "
    "Output: JSON with verdict (no_flags_found, caution or stop), reason, block checked, evidence "
    "links, not_checked and unknowns. no_flags_found means no listed check raised a warning "
    "signal; it is not an audit and does not cover phishing, malware or logic bugs. Paid per call "
    "over x402 (USDC) or via a daily free tier; without either, the output holds the HTTP 402 "
    "payment requirements instead of a verdict."
)


class SafeToCallCheckInput(BaseModel):
    """Input of the SafeToCall contract check."""

    chain_id: int = Field(
        ...,
        gt=0,
        description=(
            "EVM chain id of the contract: 1 (Ethereum), 8453 (Base), 42161 (Arbitrum One), "
            "10 (Optimism), 137 (Polygon) or 56 (BSC)"
        ),
    )
    address: str = Field(
        ...,
        pattern=r"^0x[0-9a-fA-F]{40}$",
        description="Contract address (0x followed by 40 hex characters)",
    )
    days: int | None = Field(
        default=None,
        ge=1,
        le=MAX_DAYS,
        description="Look-back window in days for recent code changes (1-365, server default 7)",
    )


class SafeToCallCheckTool(BaseTool):
    """CrewAI tool: SafeToCall contract check (recent upgrades, queued timelock changes, admins)."""

    model_config = ConfigDict(arbitrary_types_allowed=True)

    name: str = "check_contract_before_send"
    description: str = DESCRIPTION
    args_schema: type[BaseModel] = SafeToCallCheckInput
    env_vars: list[EnvVar] = Field(
        default_factory=lambda: [
            EnvVar(
                name="SAFETOCALL_API_URL",
                description="SafeToCall API base URL (default https://safetocall.xyz)",
                required=False,
            )
        ]
    )

    api_base_url: str | None = None
    http_client: Any | None = Field(default=None, exclude=True)
    async_http_client: Any | None = Field(default=None, exclude=True)
    free_tier_account: Any | None = Field(default=None, exclude=True)
    timeout: float = 30.0

    _client: SafeToCallClient = PrivateAttr()

    def model_post_init(self, __context: Any) -> None:
        super().model_post_init(__context)
        self._client = SafeToCallClient(
            self.api_base_url,
            http_client=self.http_client,
            async_http_client=self.async_http_client,
            free_tier_account=self.free_tier_account,
            timeout=self.timeout,
        )
        self.api_base_url = self._client.api_base_url

    @property
    def client(self) -> SafeToCallClient:
        return self._client

    def _run(self, chain_id: int, address: str, days: int | None = None) -> str:
        return result_to_json(self._client.check(chain_id, address, days))

    async def _arun(self, chain_id: int, address: str, days: int | None = None) -> str:
        return result_to_json(await self._client.acheck(chain_id, address, days))


def make_before_tool_call_hook(
    tool_names: Iterable[str],
    *,
    mode: str = "warn",
    fail_closed: bool = True,
    block_verdicts: Iterable[str] = ("stop",),
    default_chain_id: int | None = None,
    extract: Extractor | None = None,
    client: SafeToCallClient | None = None,
    on_decision: Callable[[str, Decision], None] | None = None,
    days: int | None = None,
) -> Callable[[Any], bool | None]:
    """Return a CrewAI ``before_tool_call`` hook that checks the destination contract.

    Register it with ``crewai.hooks.register_before_tool_call_hook(hook)``. In ``block`` mode the
    hook returns ``False`` (CrewAI then does not run the tool) on a ``stop`` verdict for a contract,
    and, with ``fail_closed``, when no usable verdict was obtained (error, timeout, HTTP 402,
    unknown chain, unrecognized verdict, malformed answer). In ``warn`` mode it logs the summary
    (logger ``crewai_safetocall``) and lets the tool run. ``on_decision`` receives each decision.
    """
    config = GuardConfig(
        tool_names=tool_names,
        mode=mode,
        fail_closed=fail_closed,
        block_verdicts=block_verdicts,
        default_chain_id=default_chain_id,
        extract=extract,
        days=days,
    )
    api = client or SafeToCallClient()

    def safetocall_before_tool_call(context: Any) -> bool | None:
        name = context.tool_name
        if not config.applies_to(name):
            return None
        decision = evaluate(api, config, name, context.tool_input)
        if on_decision is not None:
            on_decision(name, decision)
        if decision.message:
            logger.warning(decision.message)
        return False if not decision.allow else None

    return safetocall_before_tool_call
