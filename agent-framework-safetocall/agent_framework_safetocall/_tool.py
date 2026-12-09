"""SafeToCall contract check as an Agent Framework function tool."""

from __future__ import annotations

from typing import Annotated

from agent_framework import FunctionTool, tool
from pydantic import Field

from ._client import SafeToCallClient, result_to_json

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


def create_safetocall_tool(
    client: SafeToCallClient | None = None, *, name: str = "check_contract_before_send"
) -> FunctionTool:
    """Return a function tool that checks one contract with SafeToCall (async HTTP call)."""
    api = client or SafeToCallClient()

    async def check_contract_before_send(
        chain_id: Annotated[
            int,
            Field(
                gt=0,
                description=(
                    "EVM chain id: 1 (Ethereum), 8453 (Base), 42161 (Arbitrum One), "
                    "10 (Optimism), 137 (Polygon) or 56 (BSC)"
                ),
            ),
        ],
        address: Annotated[
            str,
            Field(
                pattern=r"^0x[0-9a-fA-F]{40}$",
                description="Contract address (0x followed by 40 hex characters)",
            ),
        ],
        days: Annotated[
            int | None,
            Field(ge=1, le=365, description="Look-back window in days (1-365, default 7)"),
        ] = None,
    ) -> str:
        return result_to_json(await api.acheck(chain_id, address, days))

    return tool(
        check_contract_before_send,
        name=name,
        description=DESCRIPTION,
        approval_mode="never_require",
    )
