import asyncio
import json

import httpx

from app.answers import Question, answer_question, format_answer
from app.provider import provider_client
from tests.test_api import envelope


def test_compact_inline_fact_bullets_render_as_one_labeled_fact_per_line():
    raw = (
        "The PDF contains a registration confirmation. It includes:\n\n"
        "• Application Number: 1271170 • Full Name: Parmeet Singh • Email ID: "
        "parmeet@example.test • Mobile Number: 7983055180"
    )
    formatted = format_answer(raw)
    assert "• " not in formatted
    assert "Application Number:** 1271170\n- **Full Name:** Parmeet Singh" in formatted
    assert "- **Email ID:** parmeet@example.test" in formatted
    assert "- **Mobile Number:** 7983055180" in formatted


def test_answer_formatter_preserves_existing_markdown_and_paragraphs():
    raw = "## Registration details\n\n- **Name:** Parmeet Singh\n- **Status:** Confirmed"
    assert format_answer(raw) == raw


def test_provider_bullet_response_is_formatted_before_citation_checked_result(monkeypatch):
    passage = (
        "Application Number 1271170 Full Name Parmeet Singh Email ID "
        "parmeet@example.test Mobile Number 7983055180"
    )
    text = (
        "The PDF is a course registration confirmation. It includes:\n\n"
        "• Application Number: 1271170 • Full Name: Parmeet Singh • "
        "Email ID: parmeet@example.test • Mobile Number: 7983055180"
    )
    sent = []

    def respond(request):
        body = json.loads(request.content)
        sent.append(body)
        return httpx.Response(
            200,
            json=envelope(
                {
                    "answer": text,
                    "citations": [{"index": 0, "quote": passage[:120]}],
                }
            ),
        )

    async def run():
        async with provider_client(httpx.MockTransport(respond)) as client:
            return await answer_question(client, Question(question="Summarize", passages=[passage]))

    monkeypatch.setenv("APIXU_API_KEY", "synthetic")
    monkeypatch.setenv("AGENT_MODEL_API", "responses")
    answer = asyncio.run(run())
    assert answer.answer.startswith("The PDF is a course registration confirmation.")
    assert "- **Application Number:** 1271170\n- **Full Name:** Parmeet Singh" in answer.answer
    assert "- **Email ID:** parmeet@example.test\n- **Mobile Number:** 7983055180" in answer.answer
    assert answer.citations[0].quote == passage[:120]
    assert "one fact per line" in sent[0]["input"][0]["content"]
    output = sent[0]["text"]["format"]
    assert output["type"] == "json_schema" and output["strict"] is True
    schema = output["schema"]
    assert set(schema["required"]) == {"answer", "citations"}
    citation = schema["$defs"]["Citation"]
    assert set(citation["required"]) == {"index", "quote"}
    assert citation["additionalProperties"] is False
