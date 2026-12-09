"""LangChain standard integration tests for SafeToCallCheckTool.

The HTTP layer is mocked (httpx.MockTransport): no request leaves the process and nothing is paid.
"""

from __future__ import annotations

from typing import Any

from langchain_tests.integration_tests import ToolsIntegrationTests

from langchain_safetocall import SafeToCallCheckTool
from tests.fakes import ADDR, Recorder


class TestSafeToCallCheckToolIntegration(ToolsIntegrationTests):
    @property
    def tool_constructor(self) -> type[SafeToCallCheckTool]:
        return SafeToCallCheckTool

    @property
    def tool_constructor_params(self) -> dict[str, Any]:
        rec = Recorder()
        return {
            "api_base_url": "https://api.test",
            "http_client": rec.sync(),
            "async_http_client": rec.async_(),
        }

    @property
    def tool_invoke_params_example(self) -> dict[str, Any]:
        return {"chain_id": 8453, "address": ADDR}
