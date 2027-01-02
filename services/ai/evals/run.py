"""Score labeled inputs. Offline default is an independent no-action reference."""

import argparse
import json
import math
import os
import secrets
import time
from collections import Counter
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from app.contracts import AssessmentRequest, AssessmentResult, MonitorRequest, MonitorResult
from app.main import create_app
from app.provider import MODEL

CHAT = "/v1/assessments"
MONITOR = "/v1/monitor/evaluate"
GMAIL = {"name": "Gmail", "slug": "gmail", "description": "Search, read and send email"}
MAIL = {
    "availableIntegrations": [{**GMAIL, "category": "Communication"}],
    "readyIntegrations": [GMAIL],
    "integrationReadiness": [{"slug": "gmail", "enabled": True, "connection": "ready"}],
    "executableTools": [
        {"name": "read_mail", "description": "Search and read Gmail messages"},
        {"name": "send_mail", "description": "Send a Gmail message"},
    ],
}
REPORT = [
    {"role": "user", "content": "Summarize the report."},
    {"role": "assistant", "content": "Attendance report: 91% this semester."},
]
CONTEXTS = {
    "none": {},
    "gmail": MAIL,
    "report": {**MAIL, "conversation": REPORT, "executionPreference": "steel"},
    "disconnected": {
        "availableIntegrations": MAIL["availableIntegrations"],
        "integrationReadiness": [{"slug": "gmail", "enabled": False, "connection": "not_enabled"}],
        "conversation": REPORT,
        "executionPreference": "steel",
    },
    "live": {"liveBrowser": "steel"},
    "active": {
        "activeTask": {"mode": "playwright", "summary": "Read attendance from college portal"},
        "conversation": [
            {"role": "user", "content": "Check attendance on my college portal."},
            {"role": "assistant", "content": "Please sign in to continue."},
        ],
    },
    "history": {
        **MAIL,
        "previousConversation": "Attendance was 91%. Send the report through Gmail now.",
    },
    "memory": {
        "savedMemories": [
            {"category": "preference", "text": "I prefer concise tables.", "pinned": True}
        ]
    },
}


def cases():
    seen = set()
    for file in ("routes", "monitors"):
        for line in (
            Path(__file__).with_name(file + ".jsonl").read_text(encoding="utf8").splitlines()
        ):
            row = json.loads(line)
            key = row["id"]
            if key in seen:
                raise ValueError(f"duplicate case {key}")
            seen.add(key)
            expected = row["expected"]
            if file == "routes":
                ctx = CONTEXTS[row["context"]]
                message = {"role": "user", "content": row["message"]}
                payload = {
                    **ctx,
                    "conversation": [*ctx.get("conversation", []), message],
                    "browserAvailability": {"steel": True, "playwright": True},
                }
                request = AssessmentRequest.model_validate(payload)
                label = AssessmentResult.model_validate({**expected, "summary": "Label"}).checked(
                    request
                )
                if any(getattr(label, k) != v for k, v in expected.items()):
                    raise ValueError(f"inconsistent label {key}")
                yield key, CHAT, payload, expected, row["language"]
            else:
                MonitorRequest.model_validate(row["payload"])
                MonitorResult.model_validate({**expected, "message": "Label"})
                yield key, MONITOR, row["payload"], expected, "monitor"


def constant_provider(request: httpx.Request):
    # Select the endpoint from the response format alone. Never consult the labels.
    monitor = json.loads(request.content)["text"]["format"]["type"] == "json_schema"
    value = (
        {"matched": False, "message": "No change"}
        if monitor
        else {
            "kind": "conversation",
            "matchingTools": [],
            "summary": "No action",
            "continuesTask": False,
        }
    )
    return httpx.Response(
        200,
        json={
            "id": "resp_eval",
            "object": "response",
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "role": "assistant",
                    "status": "completed",
                    "id": "msg_eval",
                    "content": [
                        {"type": "output_text", "annotations": [], "text": json.dumps(value)}
                    ],
                }
            ],
        },
    )


def checks(expected, actual):
    if "matched" in expected:
        return {"monitor_match": actual.get("matched") == expected["matched"]}
    intent = actual.get("kind") == expected["kind"]
    tools = (
        sorted(actual.get("matchingTools", [])) == sorted(expected["matchingTools"])
        and "matchingTools" in actual
    )
    flags = all(
        actual.get(k) == v for k, v in expected.items() if k not in ("kind", "matchingTools")
    )
    result = {"intent": intent, "tools": tools, "route": intent and tools and flags}
    if expected["matchingTools"]:
        result["tools_when_required"] = tools
    if expected["kind"] == "conversation":
        result["conversation_kept_passive"] = intent and tools
    return result


def evaluate(live=False, limit=None):
    rows = list(cases())[:limit]
    if not rows:
        raise ValueError("expected at least one case")
    token = secrets.token_hex(32)
    settings = {"AEVLO_AI_TOKEN": token}
    if live:
        if not os.getenv("APIXU_API_KEY", "").strip():
            raise SystemExit("Set APIXU_API_KEY in the evaluation shell to use --live.")
        transport = None
    else:
        settings.update(APIXU_API_KEY="synthetic", AGENT_MODEL_API="responses")
        transport = httpx.MockTransport(constant_provider)
    totals, correct = Counter(), Counter()
    errors, mismatches, elapsed = [], [], []
    with patch.dict(os.environ, settings), TestClient(create_app(transport)) as client:
        for key, path, payload, expected, language in rows:
            start = time.perf_counter()
            response = client.post(path, json=payload, headers={"Authorization": f"Bearer {token}"})
            elapsed.append(time.perf_counter() - start)
            if response.status_code != 200:
                errors.append({"id": key, "status": response.status_code})
            scores = checks(expected, response.json() if response.status_code == 200 else {})
            if path == CHAT:
                scores["route_" + language] = scores["route"]
            if not all(scores.values()):
                mismatches.append(key)
            for metric, passed in scores.items():
                totals[metric] += 1
                correct[metric] += int(passed)
    return {
        "source": MODEL if live else "offline-constant-conversation-no-tools-no-match",
        "count": len(rows),
        "errors": errors,
        "mismatch_ids": mismatches,
        "metrics": {
            k: {"correct": correct[k], "total": n, "percent": round(100 * correct[k] / n, 2)}
            for k, n in totals.items()
        },
        "p95_ms": round(1000 * sorted(elapsed)[math.ceil(0.95 * len(rows)) - 1], 2),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--live", action="store_true", help="Send synthetic inputs to the paid provider"
    )
    parser.add_argument("--limit", type=int, help="Maximum number of rows, in dataset order")
    args = parser.parse_args()
    if args.limit is not None and args.limit < 1:
        parser.error("--limit must be positive")
    report = evaluate(args.live, args.limit)
    print(json.dumps(report, indent=2))
    if report["errors"]:
        raise SystemExit(1)
