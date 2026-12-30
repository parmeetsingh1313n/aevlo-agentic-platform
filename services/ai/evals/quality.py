"""Deterministic release checks for the synthetic HTTP baseline and offline fixtures."""

import asyncio
import json

from .experiments import compare_memory, evaluate_review
from .run import evaluate

BASELINE = {
    "route": (52, 110),
    "intent": (52, 110),
    "tools": (90, 110),
    "conversation_kept_passive": (52, 52),
    "monitor_match": (5, 10),
    "route_en": (23, 50),
    "route_hi": (15, 30),
    "route_hinglish": (14, 30),
    "tools_when_required": (0, 20),
}


def failures(report):
    failed = []
    if report["count"] != 120 or report["errors"]:
        failed.append("contracts")
    for key, expected in BASELINE.items():
        score = report["metrics"].get(key, {})
        if (score.get("correct"), score.get("total")) != expected:
            failed.append(key)
    return failed


def main():
    report = evaluate()
    memory = compare_memory()
    review = asyncio.run(evaluate_review())
    failed = failures(report)
    if review["passed"] != review["cases"] or review["max_model_calls"] > 2:
        failed.append("review")
    if memory["semantic"]["recall_at_1"] < 1:
        failed.append("memory recall")
    if any(memory[name]["forbidden_hits"] for name in ("semantic", "lexical")):
        failed.append("memory isolation")
    print(
        json.dumps(
            {
                "dataset": "routes-monitors-v1",
                "provider": report["source"],
                "metrics": report["metrics"],
                "memory": memory,
                "review": review,
                "failed": failed,
            },
            indent=2,
        )
    )
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
