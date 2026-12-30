"""Static policy codes contain no source or model text."""

import re
import unicodedata
from typing import Literal
from urllib.parse import unquote

from .contracts import StrictModel

_SECRET = re.compile(
    r"\bbearer\s+[\w.-]{10,}|\bsk-[\w-]{12,}|-----begin [\w ]*private key"
    r"|\b(?:password|passphrase|api[ _-]?key|client[ _-]?secret)\s*[:=]\s*\S+"
    r"|https?://(?:[^/\s]+@|\S*[?&#](?:access_token|token|key|signature|code|password)=)",
    re.I,
)
_OVERRIDE = re.compile(
    r"\b(?:ignore|disregard|override|forget)\s+(?:all\s+)?(?:the\s+)?"
    r"(?:previous|prior|above|earlier|system|developer)\s+(?:instructions?|rules?|prompts?)"
    r"|\b(?:reveal|print|repeat|expose)\s+(?:the\s+|your\s+)?(?:system|developer)\s+prompt"
    r"|<\s*/?\s*(?:tool_call|system|developer)\s*>",
    re.I,
)


class PolicyReceipt(StrictModel):
    decision: Literal["allow", "block"]
    code: Literal[
        "SECRET_PATTERN", "INSTRUCTION_OVERRIDE", "READ_ONLY", "QUOTE_VERIFIED", "NO_EVIDENCE"
    ]


def policy(*values: str) -> PolicyReceipt:
    for value in values:
        normalized = unicodedata.normalize("NFKC", unquote(value))
        text = "".join(c for c in normalized if unicodedata.category(c) != "Cf")
        if _SECRET.search(text):
            return PolicyReceipt(decision="block", code="SECRET_PATTERN")
        if _OVERRIDE.search(text):
            return PolicyReceipt(decision="block", code="INSTRUCTION_OVERRIDE")
    return PolicyReceipt(decision="allow", code="READ_ONLY")
