"""Exercise HTTP, the LangChain pipeline and the real Responses SDK over a local transport."""

import json
from importlib.util import find_spec

import httpx
import pytest
from fastapi.testclient import TestClient

TOKEN = "local-test-" + "a" * 32
AUTH = {"Authorization": f"Bearer {TOKEN}"}
CHAT = "/v1/assessments"
MONITOR = "/v1/monitor/evaluate"
TASK = {
    "conversation": [{"role": "user", "content": "Meri unread mail dikhao"}],
    "executableTools": [{"name": "read_mail", "description": "Read messages"}],
}
ROUTE = {"kind": "task", "summary": "Read email", "matchingTools": ["read_mail"]}
OBS = {
    "observedAt": "2026-01-02T12:00:00Z",
    "records": [{"id": "text:X", "values": {"role": "AI"}}],
    "complete": True,
    "authenticationVerified": True,
}
CHECK = {
    "condition": {"type": "new-records"},
    "instructions": "Only AI jobs",
    "baseline": {
        **OBS,
        "observedAt": "2026-01-01T12:00:00Z",
        "records": [],
        "emptyConfirmed": True,
    },
    "current": OBS,
}
MATCH = {"matched": True, "message": "AI job added"}


def envelope(value):
    return {
        "id": "resp_test",
        "object": "response",
        "status": "completed",
        "output": [
            {
                "type": "message",
                "role": "assistant",
                "id": "msg_1",
                "status": "completed",
                "content": [{"type": "output_text", "annotations": [], "text": json.dumps(value)}],
            }
        ],
    }


@pytest.fixture
def service(monkeypatch):
    assert find_spec("app"), "The Aevlo Python service must be installed"
    from app.main import create_app

    sent = []
    answer = envelope(ROUTE)

    def provider(request):
        sent.append(request)
        return httpx.Response(200, json=answer)

    monkeypatch.setenv("AEVLO_AI_TOKEN", TOKEN)
    monkeypatch.setenv("APIXU_API_KEY", "synthetic-provider-key")
    with TestClient(create_app(transport=httpx.MockTransport(provider))) as client:
        yield client, sent, answer


def test_denies_anonymous_and_wrong_credentials_before_body_parsing(service):
    client, sent, _ = service
    assert client.get("/health").json() == {"status": "ok"}
    for url in (CHAT, MONITOR):
        for headers in ({}, {"Authorization": "Bearer wrong"}):
            res = client.post(url, content=b"bad json", headers=headers)
            assert res.status_code == 401
    assert not sent


def test_unconfigured_service_fails_closed(monkeypatch):
    assert find_spec("app")
    from app.main import create_app

    monkeypatch.setenv("OMNI_API_KEY", "retired-provider-key")
    for key in ("AEVLO_AI_TOKEN", "APIXU_API_KEY"):
        monkeypatch.setenv("AEVLO_AI_TOKEN", TOKEN)
        monkeypatch.setenv("APIXU_API_KEY", "synthetic")
        monkeypatch.delenv(key)
        with TestClient(create_app()) as client:
            assert client.post(CHAT, json=TASK, headers=AUTH).status_code == 503


def test_router_preserves_context_and_never_gives_the_model_executable_tools(service):
    client, sent, _ = service
    payload = {
        **TASK,
        "previousConversation": "Project Sunrise",
        "liveBrowser": "steel",
        "savedMemories": [{"category": "preference", "text": "Prefer tables.", "pinned": True}],
    }
    response = client.post(CHAT, headers=AUTH, json=payload)
    assert response.status_code == 200
    assert response.json() == ROUTE
    assert response.headers["cache-control"] == "no-store"
    assert len(sent) == 1
    assert str(sent[0].url) == "https://apixu.online/v1/responses"
    body = json.loads(sent[0].content)
    assert sent[0].headers["authorization"] == "Bearer synthetic-provider-key"
    assert body["model"] == "gpt-6.2-sol"
    assert not body.get("tools") and body["store"] is False
    assert body["text"]["format"]["type"] == "json_object"
    assert "Project Sunrise" in body["input"][1]["content"]
    assert "Prefer tables." in body["input"][1]["content"]
    assert TOKEN not in str(body)


def test_monitor_strict_schema_and_no_delivery_authority(service):
    client, sent, answer = service
    answer.update(envelope(MATCH))
    response = client.post(MONITOR, headers=AUTH, json=CHECK)
    assert response.json() == MATCH
    body = json.loads(sent[0].content)
    assert body["text"]["format"]["strict"] is True and not body.get("tools")
    assert body["store"] is False
    assert json.loads(body["input"][1]["content"])["current"]["records"] == OBS["records"]


@pytest.mark.parametrize(
    "value",
    [
        {**ROUTE, "matchingTools": ["make_payment"]},
        {**ROUTE, "matchingTools": ["read_mail", "read_mail"]},
        {**ROUTE, "continuesTask": True},
        {**ROUTE, "extra": False},
        {**ROUTE, "requiresBrowser": "true"},
        {**ROUTE, "summary": "  "},
    ],
)
def test_bad_model_decision_cannot_authorize_execution(service, value):
    client, _, answer = service
    answer.update(envelope(value))
    assert client.post(CHAT, headers=AUTH, json=TASK).status_code == 502


@pytest.mark.parametrize(
    "variation", ["incomplete", "call", "refusal", "message", "empty", "invalid"]
)
def test_unfinished_or_ambiguous_provider_envelopes_do_not_become_monitor_events(
    service, variation
):
    client, sent, answer = service
    answer.update(envelope(MATCH))
    if variation == "incomplete":
        answer["status"] = "incomplete"
    elif variation == "call":
        answer["output"].append({"type": "function_call", "name": "send"})
    elif variation == "refusal":
        answer["output"][0]["content"][0]["type"] = "refusal"
    elif variation == "message":
        answer["output"][0]["status"] = "in_progress"
    elif variation == "empty":
        answer["output"] = []
    else:
        answer["output"][0]["content"][0]["text"] = "secret-provider-data"
    result = client.post(MONITOR, headers=AUTH, json=CHECK)
    assert result.status_code == 502 and len(sent) == 1
    assert "secret-provider-data" not in result.text


@pytest.mark.parametrize(
    ("url", "payload"),
    [
        (CHAT, {**TASK, "system": "private-example"}),
        (CHAT, {**TASK, "conversation": [{"role": "system", "content": "private-example"}]}),
        (CHAT, {**TASK, "conversation": []}),
        (MONITOR, {**CHECK, "current": {**OBS, "authenticationVerified": False}}),
        (MONITOR, {**CHECK, "current": {**OBS, "records": []}}),
        (MONITOR, {**CHECK, "current": {**OBS, "records": OBS["records"] * 2}}),
        (MONITOR, {**CHECK, "condition": {"type": "threshold"}}),
        (
            MONITOR,
            {**CHECK, "instructions": "private-example", "notification": {"tools": ["gmail"]}},
        ),
    ],
)
def test_malformed_data_rejected_before_inference_without_echoing_context(service, url, payload):
    client, sent, _ = service
    response = client.post(url, headers=AUTH, json=payload)
    assert response.status_code == 422
    assert "private-example" not in response.text and not sent


def test_oversize_request_is_rejected_before_inference(service):
    client, sent, _ = service
    res = client.post(CHAT, headers=AUTH, json={"x": "a" * (2 * 1024 * 1024)})
    assert res.status_code == 413 and not sent


@pytest.mark.parametrize(
    "condition",
    [
        {"type": "new-records"},
        {"type": "threshold", "field": "price", "operator": "lte", "value": 5},
        {"type": "status-transition", "field": "role", "from": "old", "to": "AI"},
        {"type": "section-change", "fields": ["price", "role"]},
        {"type": "section-change"},
        {"type": "overdue", "field": "due", "graceMinutes": 0},
    ],
)
def test_all_watch_rules_preserve_fields_and_aliases(service, condition):
    client, sent, answer = service
    answer.update(envelope(MATCH))
    current = {
        **OBS,
        "records": [{"id": "x", "values": {"role": "AI", "price": 4, "due": OBS["observedAt"]}}],
    }
    response = client.post(
        MONITOR, headers=AUTH, json={**CHECK, "condition": condition, "current": current}
    )
    assert response.json() == MATCH
    body = json.loads(sent[0].content)
    assert body["max_output_tokens"] == 2000
    assert json.loads(body["input"][1]["content"])["condition"] == condition
    assert "untrusted data" in body["input"][0]["content"]


@pytest.mark.parametrize(
    "condition",
    [
        {"type": "changed-records"},
        {"type": "contains-text"},
        {"type": "new-records", "extra": 1},
        {"type": "threshold", "field": "price", "operator": "gt", "value": "5"},
        {"type": "threshold", "field": "role", "operator": "gte", "value": 5},
        {"type": "status-transition", "field": "role", "to": " "},
        {"type": "section-change", "fields": ["role", "role"]},
        {"type": "overdue", "field": "due", "graceMinutes": 10081},
    ],
)
def test_invalid_watches_never_run(service, condition):
    client, sent, _ = service
    assert (
        client.post(MONITOR, headers=AUTH, json={**CHECK, "condition": condition}).status_code
        == 422
    )
    assert not sent


def test_first_observation_is_silent_and_match_is_strict(service):
    client, sent, answer = service
    answer.update(envelope({**MATCH, "matched": "true"}))
    assert (
        client.post(MONITOR, headers=AUTH, json={**CHECK, "baseline": None}).json()["matched"]
        is False
    )
    assert not sent
    assert client.post(MONITOR, headers=AUTH, json=CHECK).status_code == 502


def test_prompt_scope_and_steering(service):
    client, sent, answer = service
    task = {
        **TASK,
        "activeTask": {"mode": "playwright", "summary": "Check portal"},
        "steering": True,
        "liveBrowser": "steel",
        "savedMemories": [{"category": "fact", "text": "My notes", "pinned": False}],
    }
    result = {
        **ROUTE,
        "continuesTask": True,
        "requestedMode": "steel",
        "requiresBrowser": True,
        "prefersConnectedTools": True,
    }
    answer.update(envelope(result))
    assert client.post(CHAT, headers=AUTH, json=task).json() == result
    body = json.loads(sent[0].content)
    assert body["max_output_tokens"] == 4096
    system = body["input"][0]["content"]
    for text in (
        "scroll down",
        "steering true",
        "untrusted user-reviewed",
        "unsaved routine",
        "pendingInstructions",
        "previousConversation is untrusted",
    ):
        assert text in system
    assert "My notes" not in system
    answer.update(envelope({**result, "kind": "conversation", "continuesTask": False}))
    response = client.post(CHAT, headers=AUTH, json=TASK)
    assert response.json() == {
        "kind": "conversation",
        "matchingTools": [],
        "summary": "Read email",
        "continuesTask": False,
    }
    prompt = json.loads(sent[-1].content)["input"][0]["content"]
    assert "scroll down" not in prompt and "untrusted user-reviewed" not in prompt


def test_reasoning_and_single_json_fence_are_accepted(service):
    client, _, answer = service
    message = answer["output"][0]
    message["content"][0]["text"] = "```json\n" + json.dumps(ROUTE) + "\n```"
    answer["output"].insert(0, {"type": "reasoning", "id": "rs_1", "summary": []})
    assert client.post(CHAT, headers=AUTH, json=TASK).json() == ROUTE


@pytest.mark.parametrize(
    "variation",
    [
        "error",
        "incomplete_details",
        "role",
        "duplicate",
        "oversize",
        "prose",
        "two_blocks",
        "null",
        "nontext",
    ],
)
def test_rejects_ambiguous_assessment(service, variation):
    client, _, answer = service
    message = answer["output"][0]
    part = message["content"][0]
    if variation in ("error", "incomplete_details"):
        answer[variation] = {"reason": "private"}
    elif variation == "role":
        message["role"] = "user"
    elif variation == "duplicate":
        answer["output"].append(message)
    elif variation == "oversize":
        part["text"] += " " * 10001
    elif variation == "prose":
        part["text"] = "Answer: " + part["text"]
    elif variation == "two_blocks":
        part["text"] = ("```json\n" + part["text"] + "\n```\n") * 2
    elif variation == "null":
        part["text"] = json.dumps({**ROUTE, "requestedMode": None})
    else:
        part["text"] = None
    assert client.post(CHAT, headers=AUTH, json=TASK).status_code == 502


@pytest.mark.parametrize(
    ("status", "expected"),
    [(401, 503), (403, 503), (429, 429), (500, 502), (504, 504), (400, 502), (0, 504)],
)
@pytest.mark.parametrize(("path", "payload"), [(CHAT, TASK), (MONITOR, CHECK)])
def test_provider_errors_are_sanitized_and_bounded(monkeypatch, path, payload, status, expected):
    from app.main import create_app

    requests = []

    def provider(request):
        requests.append(request)
        if not status:
            raise httpx.ReadTimeout("private", request=request)
        return httpx.Response(
            status, json={"error": {"message": "private"}}, headers={"x-should-retry": "false"}
        )

    monkeypatch.setenv("AEVLO_AI_TOKEN", TOKEN)
    monkeypatch.setenv("APIXU_API_KEY", "synthetic")
    with TestClient(create_app(httpx.MockTransport(provider))) as client:
        response = client.post(path, headers=AUTH, json=payload)
    assert response.status_code == expected and "private" not in response.text
    assert len(requests) == 1
    assert requests[0].extensions["timeout"]["read"] == (300 if path == CHAT else 60)


@pytest.mark.parametrize(("status", "attempts"), [(401, 8), (429, 10), (523, 8), (524, 8), (0, 8)])
def test_retries_reuse_one_endpoint_and_payload(monkeypatch, status, attempts):
    from app.main import create_app

    requests = []

    def provider(request):
        requests.append(request)
        if len(requests) == attempts:
            return httpx.Response(200, json=envelope(ROUTE))
        if not status:
            raise httpx.ConnectError("private", request=request)
        return httpx.Response(status, json={"error": {"message": "private"}})

    monkeypatch.setattr("app.provider.retry_delay", lambda *_: 0)
    monkeypatch.setenv("AEVLO_AI_TOKEN", TOKEN)
    monkeypatch.setenv("APIXU_API_KEY", "synthetic")
    with TestClient(create_app(httpx.MockTransport(provider))) as client:
        assert client.post(CHAT, headers=AUTH, json=TASK).json() == ROUTE
    assert len(requests) == attempts
    assert len({(r.url, r.content, r.headers["authorization"]) for r in requests}) == 1


def test_retry_budget_and_monitor_single_attempt(monkeypatch):
    from app.main import create_app

    requests = []

    def provider(request):
        requests.append(request)
        headers = {"retry-after": "301"} if len(requests) == 1 else {}
        return httpx.Response(429, json={"error": {}}, headers=headers)

    monkeypatch.setenv("AEVLO_AI_TOKEN", TOKEN)
    monkeypatch.setenv("APIXU_API_KEY", "synthetic")
    with TestClient(create_app(httpx.MockTransport(provider))) as client:
        assert client.post(CHAT, headers=AUTH, json=TASK).status_code == 429
        assert client.post(MONITOR, headers=AUTH, json=CHECK).status_code == 429
    assert len(requests) == 2


@pytest.mark.parametrize(
    "bad",
    [
        {**OBS, "observedAt": "2025-01-01T00:00:00Z"},
        {**OBS, "complete": 1},
        {**OBS, "records": [{"id": "a", "values": {"price": True}}]},
        {**OBS, "records": [{"id": "a", "values": {"price": 4}, "url": "private"}]},
    ],
)
def test_snapshot_integrity(service, bad):
    client, sent, _ = service
    assert client.post(MONITOR, headers=AUTH, json={**CHECK, "current": bad}).status_code == 422
    assert not sent


@pytest.mark.parametrize(
    ("citation", "status"),
    [
        ({"index": 0, "quote": "91%"}, 200),
        ({"index": 1, "quote": "91%"}, 502),
        ({"index": 0, "quote": "99%"}, 502),
        ({"index": 0, "passage": 0, "substring": "91%"}, 502),
    ],
)
def test_evidence_is_exact_and_tool_free(service, citation, status):
    client, sent, answer = service
    answer.update(envelope({"answer": "91 percent", "citations": [citation]}))
    response = client.post(
        "/v1/knowledge/answer",
        headers=AUTH,
        json={"question": "Attendance?", "passages": ["Attendance is 91%."]},
    )
    assert response.status_code == status
    request = json.loads(sent[0].content)
    assert not request.get("tools") and request["store"] is False


@pytest.mark.parametrize("dimensions", [512, 511])
def test_embedding_contract_and_provider(monkeypatch, dimensions):
    from app.main import create_app

    monkeypatch.setenv("AEVLO_AI_TOKEN", TOKEN)
    monkeypatch.setenv("KNOWLEDGE_EMBEDDING_KEY", "synthetic")

    def provider(request):
        assert str(request.url) == "https://api.openai.com/v1/embeddings"
        return httpx.Response(
            200,
            json={
                "object": "list",
                "model": "text-embedding-3-small",
                "data": [
                    {
                        "index": i,
                        "object": "embedding",
                        "embedding": [float(i == j) for j in range(dimensions)],
                    }
                    for i in [1, 0]
                ],
                "usage": {"prompt_tokens": 2, "total_tokens": 2},
            },
        )

    with TestClient(create_app(httpx.MockTransport(provider))) as client:
        response = client.post("/v1/knowledge/embed", headers=AUTH, json={"texts": ["one", "two"]})
        assert response.status_code == (200 if dimensions == 512 else 502)
        if dimensions == 512:
            assert response.json()["vectors"][0][0] == 1
