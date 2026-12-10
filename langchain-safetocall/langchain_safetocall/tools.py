"""SafeToCall contract check as a LangChain tool."""

from __future__ import annotations

from typing import Any

from langchain_core.callbacks import AsyncCallbackManagerForToolRun, CallbackManagerForToolRun
from langchain_core.tools import BaseTool
from pydantic import BaseModel, ConfigDict, Field, PrivateAttr

from ._client import MAX_DAYS, SafeToCallClient, result_to_json

DESCRIPTION = (
    "Checks an EVM token or contract with SafeToCall before a swap, token approval or deposit "
    "(read-only; sends no transaction). Tokens: simulated buy/sell (honeypot, taxes), owner powers, "
    "liquidity. Any contract: recent code change (for example a proxy upgrade), queued timelock "
    "change and when it can execute, and who can change it (single key, multisig, timelock). "
    "Input: chain_id and the 0x address of the token, spender or contract (not a ticker). Output: "
    "JSON with verdict (no_flags_found, caution or stop), reason and not_checked (the full answer "
    "adds evidence links, block checked and a signature). no_flags_found means no listed check "
    "raised a warning signal; it is not an audit or a safety guarantee and does not cover "
    "phishing, malware or logic bugs. Free by default (rate-limited condensed answer from the "
    "public MCP endpoint); full signed answer with SAFETOCALL_API_KEY or x402 payment."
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

    Payment: by default nothing is paid: the check goes to the free, rate-limited public MCP
    endpoint and returns a condensed answer (verdict, reason, not_checked). For the full signed
    answer pass ``api_key`` (or set ``SAFETOCALL_API_KEY``), or pass an x402-paying client
    (``http_client`` / ``async_http_client``, for example built with the x402 Python SDK).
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
    api_key: str | None = Field(default=None, exclude=True, repr=False)
    """Optional SafeToCall API key (prepaid checks; default env SAFETOCALL_API_KEY): full answer."""
    mode: str = "auto"
    """"auto" (free MCP unless a key/client/signer is set), "free" or "http"."""
    timeout: float = 30.0

    _client: SafeToCallClient = PrivateAttr()

    def model_post_init(self, __context: Any) -> None:
        self._client = SafeToCallClient(
            self.api_base_url,
            http_client=self.http_client,
            async_http_client=self.async_http_client,
            free_tier_account=self.free_tier_account,
            timeout=self.timeout,
            api_key=self.api_key,
            mode=self.mode,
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
