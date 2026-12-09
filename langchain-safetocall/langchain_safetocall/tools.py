"""SafeToCall contract check as a LangChain tool."""

from __future__ import annotations

from typing import Any

from langchain_core.callbacks import AsyncCallbackManagerForToolRun, CallbackManagerForToolRun
from langchain_core.tools import BaseTool
from pydantic import BaseModel, ConfigDict, Field, PrivateAttr

from ._client import MAX_DAYS, SafeToCallClient, result_to_json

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
    """Check an EVM contract with SafeToCall: recent upgrades, queued timelock changes, admin power.

    Setup:
        ```bash
        pip install -U langchain-safetocall
        export SAFETOCALL_API_URL="https://safetocall.xyz"   # optional, this is the default
        ```

    Instantiate:
        ```python
        from langchain_safetocall import SafeToCallCheckTool

        tool = SafeToCallCheckTool()
        ```

    Invoke:
        ```python
        tool.invoke({"chain_id": 8453, "address": "0x..."})
        ```

    Payment: by default no payment is made; an unpaid call returns the HTTP 402 payment
    requirements as JSON. To pay, pass an x402-paying client (``http_client`` /
    ``async_http_client``, for example built with the x402 Python SDK), or pass
    ``free_tier_account`` (an ``eth_account`` LocalAccount) to use the daily free tier.
    """

    model_config = ConfigDict(arbitrary_types_allowed=True)

    name: str = "check_contract_before_send"
    description: str = DESCRIPTION
    args_schema: type[BaseModel] = SafeToCallCheckInput

    api_base_url: str | None = None
    """API base URL. Default: SAFETOCALL_API_URL env var, then https://safetocall.xyz."""
    http_client: Any | None = Field(default=None, exclude=True)
    """Optional sync HTTP client with ``.get(url, headers=..., timeout=...)``."""
    async_http_client: Any | None = Field(default=None, exclude=True)
    """Optional async HTTP client with ``await .get(url, headers=..., timeout=...)``."""
    free_tier_account: Any | None = Field(default=None, exclude=True)
    """Optional eth_account LocalAccount that signs the daily free-tier header."""
    timeout: float = 30.0

    _client: SafeToCallClient = PrivateAttr()

    def model_post_init(self, __context: Any) -> None:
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
        """The underlying API client."""
        return self._client

    def _run(
        self,
        chain_id: int,
        address: str,
        days: int | None = None,
        run_manager: CallbackManagerForToolRun | None = None,
    ) -> str:
        return result_to_json(self._client.check(chain_id, address, days))

    async def _arun(
        self,
        chain_id: int,
        address: str,
        days: int | None = None,
        run_manager: AsyncCallbackManagerForToolRun | None = None,
    ) -> str:
        return result_to_json(await self._client.acheck(chain_id, address, days))
