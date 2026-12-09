"""LangChain standard unit tests for SafeToCallCheckTool (HTTP mocked)."""

from __future__ import annotations

from typing import Any

from langchain_tests.unit_tests import ToolsUnitTests

from langchain_safetocall import SafeToCallCheckTool
from tests.fakes import ADDR, Recorder


class TestSafeToCallCheckToolUnit(ToolsUnitTests):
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

    @property
    def init_from_env_params(self) -> tuple[dict[str, str], dict[str, Any], dict[str, Any]]:
        return (
            {"SAFETOCALL_API_URL": "https://api.test"},
            {},
            {"api_base_url": "https://api.test"},
        )
