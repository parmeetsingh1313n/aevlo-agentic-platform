import pytest

from evals.run import CHAT, cases, checks, evaluate


def test_curated_evaluation_contracts():
    rows = list(cases())
    assert len(rows) == 120
    assert {language for *_, language in rows} == {"en", "hi", "hinglish", "monitor"}
    assert (
        len(
            {
                payload["conversation"][-1]["content"]
                for _, path, payload, _, _ in rows
                if path == CHAT
            }
        )
        == 110
    )
    monitors = [(p["condition"]["type"], e["matched"]) for _, path, p, e, _ in rows if path != CHAT]
    assert len(set(monitors)) == 10


def test_exact_route_scores_and_failures():
    expected = {"kind": "task", "matchingTools": ["read_mail"], "requiresBrowser": True}
    assert all(checks(expected, expected).values())
    assert not checks(expected, {**expected, "requiresBrowser": False})["route"]
    assert not checks(expected, {**expected, "matchingTools": []})["tools_when_required"]
    assert not any(checks({"kind": "conversation", "matchingTools": []}, {}).values())
    assert not checks({"matched": False}, {})["monitor_match"]


def test_offline_defaults_and_live_opt_in(monkeypatch):
    monkeypatch.delenv("APIXU_API_KEY", raising=False)
    report = evaluate(limit=2)
    assert report["errors"] == []
    assert report["metrics"]["route"]["correct"] == 2
    with pytest.raises(SystemExit):
        evaluate(live=True, limit=1)
