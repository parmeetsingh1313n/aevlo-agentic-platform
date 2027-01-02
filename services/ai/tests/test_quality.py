import asyncio
import json
import time

import httpx
import pytest

from app.observability import Metrics, Span, current, usage
from app.provider import provider_client
from tests.test_api import envelope


def test_metrics_bound_retention_and_compute_configured_cost(monkeypatch):
    from types import SimpleNamespace

    metrics = Metrics()
    monkeypatch.setenv("AI_INPUT_USD_PER_M", "2")
    monkeypatch.setenv("AI_OUTPUT_USD_PER_M", "10")
    for _ in range(260):
        span = Span("/v1/workflows/run")
        token = current.set(span)
        try:
            usage(
                "test", SimpleNamespace(usage=SimpleNamespace(input_tokens=500, output_tokens=100))
            )
        finally:
            current.reset(token)
        metrics.record(span, time.perf_counter())
    assert len(metrics.report()["recent"]) == 256
    assert span.estimated_usd == "0.002000000"


def test_semantic_experiment_excludes_foreign_removed_and_stale_candidates():
    from evals.experiments import compare_memory

    report = compare_memory()
    assert report["count"] >= 8
    assert report["semantic"]["hit_at_1"] > report["lexical"]["hit_at_1"]
    for method in ("lexical", "semantic"):
        assert report[method]["forbidden_hits"] == 0
        assert report[method]["context_tokens_estimate"] > 0
        assert report[method]["deleted_hits"] == 0
        assert report[method]["stale_hits"] == 0
    assert report["semantic"]["recall_at_1"] == 1


def test_experiment_report_measures_review_without_external_authority():
    from evals.experiments import evaluate_review

    report = asyncio.run(evaluate_review())
    assert report["passed"] == report["cases"] == 4
    assert report["max_model_calls"] == 2
    assert report["unconfirmed_published"] == 0


@pytest.mark.parametrize("agree", [False, True])
def test_evidence_review_cannot_publish_an_unconfirmed_claim(monkeypatch, agree):
    from evals.experiments import review_graph

    monkeypatch.setenv("APIXU_API_KEY", "fixture")
    calls = []

    def fake(request):
        body = json.loads(request.content)
        calls.append(body)
        assert not body.get("tools")
        value = {"answer": "Closed Monday", "citations": [{"index": 0, "quote": "Closed Monday"}]}
        if len(calls) == 2:
            value = {"supported": agree, "index": 0, "quote": "Closed Monday"}
        return httpx.Response(200, json=envelope(value))

    async def run():
        async with provider_client(httpx.MockTransport(fake)) as client:
            return await review_graph(client, "Hours?", ["Closed Monday"])

    result = asyncio.run(run())
    assert len(calls) == 2
    assert result.answer == ("Closed Monday" if agree else "")


def test_release_gate_detects_changed_route_scores():
    from evals.quality import failures
    from evals.run import evaluate

    report = evaluate()
    assert failures(report) == []
    report["metrics"]["route"]["correct"] -= 1
    assert failures(report)
