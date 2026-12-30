"""A process-local, content-free window of private service requests."""

import math
import os
import time
from collections import Counter, deque
from contextvars import ContextVar
from dataclasses import asdict, dataclass, field
from decimal import Decimal, InvalidOperation
from uuid import uuid4


@dataclass
class Span:
    route: str
    id: str = field(default_factory=lambda: uuid4().hex)
    status: int = 500
    outcome: str = ""
    model: str | None = None
    version: str | None = None
    retries: int = 0
    input_tokens: int | None = None
    output_tokens: int | None = None
    estimated_usd: str | None = None
    duration_ms: float = 0
    steps: list[str] = field(default_factory=list)


current = ContextVar[Span | None]("ai_span", default=None)


def usage(model: str, response):
    if not (span := current.get()):
        return
    span.model = model
    tokens = getattr(response, "usage", None)
    embedding = model == "text-embedding-3-small"
    prompt = getattr(tokens, "prompt_tokens" if embedding else "input_tokens", None)
    output = 0 if embedding else getattr(tokens, "output_tokens", None)
    if not all(type(n) is int and 0 <= n <= 100_000_000 for n in (prompt, output)):
        return
    span.input_tokens, span.output_tokens = prompt, output
    try:
        rates = [
            Decimal(os.getenv(k, ""))
            for k in (
                ("AI_EMBED_USD_PER_M",)
                if embedding
                else ("AI_INPUT_USD_PER_M", "AI_OUTPUT_USD_PER_M")
            )
        ]
        if all(r.is_finite() and 0 <= r <= 1_000_000 for r in rates):
            cost = prompt * rates[0] + output * rates[-1]
            span.estimated_usd = format(cost / 1_000_000, ".9f")
    except (InvalidOperation, ValueError, OverflowError):
        pass


class Metrics:
    def __init__(self):
        self.recent = deque(maxlen=256)

    def record(self, span: Span, started: float):
        span.duration_ms = round((time.perf_counter() - started) * 1000, 3)
        if not span.outcome:
            span.outcome = "ok" if span.status < 400 else "error"
        self.recent.append(asdict(span))

    def report(self):
        recent = list(self.recent)
        routes = {}
        for key in sorted({r["route"] for r in recent}):
            rows = [r for r in recent if r["route"] == key]
            latencies = sorted(r["duration_ms"] for r in rows)
            routes[key] = {
                "count": len(rows),
                "outcomes": dict(Counter(r["outcome"] for r in rows)),
                "p95_ms": latencies[math.ceil(len(rows) * 0.95) - 1],
                "retries": sum(r["retries"] for r in rows),
            }
        return {"routes": routes, "recent": recent}
