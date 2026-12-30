"""Exercise the real SDK without contacting the configured provider."""

import asyncio
import json

import httpx

from app.local import serve
from app.main import create_app
from tests.test_api import envelope


def provider(request: httpx.Request):
    body = json.loads(request.content)
    assert not body.get("tools") and body["store"] is False
    system, user = body["input"]
    payload = json.loads(user["content"])
    if "condition" in payload:
        assert "url" not in payload["current"] and "notification" not in payload
        result = {"matched": True, "message": payload["condition"]["type"]}
    elif "passages" in payload:
        result = {"answer": "Evidence found.", "citations": [
            {"index": 0, "quote": payload["passages"][0][:80]}]}
    else:
        assert "scroll down" in system["content"] and "steering true" in system["content"]
        assert payload["liveBrowser"] == "steel" and payload["activeTask"]["mode"] == "steel"
        assert payload["readyIntegrations"][0]["slug"] == "gmail"
        assert payload["savedMemories"][0]["text"] == "Use a table."
        result = {
            "kind": "task",
            "matchingTools": ["send_mail"],
            "summary": "Collect and send",
            "requestedMode": "steel",
            "requiresBrowser": True,
            "prefersConnectedTools": True,
            "continuesTask": True,
        }
    return httpx.Response(200, json=envelope(result))


if __name__ == "__main__":
    asyncio.run(serve(create_app(httpx.MockTransport(provider))))
