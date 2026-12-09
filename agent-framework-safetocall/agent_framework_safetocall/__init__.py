"""Microsoft Agent Framework integration for SafeToCall (contract upgrade / timelock / admin)."""

from ._client import VERDICT_MEANING, VERDICTS, SafeToCallClient, normalize_verdict
from ._guard import Decision, GuardConfig, Target, default_extract
from ._middleware import SafeToCallBlocked, SafeToCallFunctionMiddleware
from ._tool import create_safetocall_tool

__all__ = [
    "VERDICTS",
    "VERDICT_MEANING",
    "Decision",
    "GuardConfig",
    "SafeToCallBlocked",
    "SafeToCallClient",
    "SafeToCallFunctionMiddleware",
    "Target",
    "create_safetocall_tool",
    "default_extract",
    "normalize_verdict",
]
