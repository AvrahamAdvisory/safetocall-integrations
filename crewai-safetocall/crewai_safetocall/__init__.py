"""CrewAI integration for SafeToCall (contract upgrade / queued timelock / admin checks)."""

from ._client import VERDICT_MEANING, VERDICTS, SafeToCallClient, normalize_verdict
from ._guard import Decision, Target, default_extract
from .tool import SafeToCallCheckInput, SafeToCallCheckTool, make_before_tool_call_hook

__all__ = [
    "VERDICTS",
    "VERDICT_MEANING",
    "Decision",
    "SafeToCallCheckInput",
    "SafeToCallCheckTool",
    "SafeToCallClient",
    "Target",
    "default_extract",
    "make_before_tool_call_hook",
    "normalize_verdict",
]
