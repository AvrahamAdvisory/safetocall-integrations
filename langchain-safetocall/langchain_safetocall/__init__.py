"""LangChain integration for SafeToCall: contract change / queued timelock / admin-power checks."""

from importlib import metadata

from ._client import VERDICT_MEANING, VERDICTS, SafeToCallClient, normalize_verdict
from ._guard import Decision, GuardConfig, Target, default_extract
from .middleware import SafeToCallMiddleware
from .tools import SafeToCallCheckInput, SafeToCallCheckTool

try:
    __version__ = metadata.version(__package__)
except metadata.PackageNotFoundError:
    __version__ = ""

__all__ = [
    "VERDICTS",
    "VERDICT_MEANING",
    "Decision",
    "GuardConfig",
    "SafeToCallCheckInput",
    "SafeToCallCheckTool",
    "SafeToCallClient",
    "SafeToCallMiddleware",
    "Target",
    "default_extract",
    "normalize_verdict",
]
