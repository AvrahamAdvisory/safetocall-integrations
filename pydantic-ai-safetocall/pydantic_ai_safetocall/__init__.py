"""SafeToCall for Pydantic AI: token/contract risk check before an agent sends."""

from ._client import SafeToCallClient, result_to_json
from ._guard import Decision, GuardConfig, Target, default_extract
from .tool import DESCRIPTION, TOOL_NAME, SafeToCallGuard, safetocall_guard, safetocall_tool

__all__ = [
    "DESCRIPTION",
    "TOOL_NAME",
    "Decision",
    "GuardConfig",
    "SafeToCallClient",
    "SafeToCallGuard",
    "Target",
    "default_extract",
    "result_to_json",
    "safetocall_guard",
    "safetocall_tool",
]
