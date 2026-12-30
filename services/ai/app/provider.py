"""Tool-free Responses transport with a single deadline across assessment retries."""

import asyncio
import json
import logging
import os
import random
import re
import time
from email.utils import parsedate_to_datetime
from typing import Any

import httpx
from fastapi import HTTPException
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.runnables import RunnableLambda
from openai import APIConnectionError, APIStatusError, APITimeoutError, AsyncOpenAI

from .contracts import AssessmentRequest, AssessmentResult, MonitorRequest, MonitorResult
from .observability import current, usage
from .prompts import MONITOR_PROMPT, assessment_prompt

BASE_URL = "https://sub.omniai.cc/v1"
MODEL = "gpt-6.3-astra"
RETRYABLE = {401, 408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524}
logger = logging.getLogger(__name__)


def provider_client(transport: httpx.AsyncBaseTransport | None) -> AsyncOpenAI | None:
    key = os.getenv("OMNI_API_KEY", "").strip()
    if not key or os.getenv("AGENT_MODEL_API", "").strip() not in ("", "responses"):
        return None
    return AsyncOpenAI(
        api_key=key,
        base_url=BASE_URL,
        max_retries=0,
        http_client=httpx.AsyncClient(transport=transport, follow_redirects=False),
    )


def response_json(response: Any, *, allow_fence: bool) -> dict[str, Any]:
    # Invalid SDK fields can contain private output. Validate them here without logging values.
    data = response.model_dump(warnings=False)
    if (
        data.get("status") != "completed"
        or data.get("error") is not None
        or data.get("incomplete_details") is not None
    ):
        raise ValueError("incomplete response")
    items = [item for item in data["output"] if item.get("type") != "reasoning"]
    if len(items) != 1:
        raise ValueError("expected one assistant message")
    message = items[0]
    if (
        message.get("type") != "message"
        or message.get("role") != "assistant"
        or message.get("status") != "completed"
    ):
        raise ValueError("unexpected response item")
    if any(part.get("type") != "output_text" for part in message["content"]):
        raise ValueError("unexpected response content")
    text = "".join(part["text"] for part in message["content"])
    if len(text) > 10000:
        raise ValueError("excessive response")
    if allow_fence:
        fence = re.fullmatch(r"```(?:json)?\r?\n(.*?)\r?\n```", text.strip(), re.I | re.S)
        if fence and "```" not in fence[1]:
            text = fence[1]
    result = json.loads(text)
    if not isinstance(result, dict):
        raise ValueError("expected object")
    return result


def retry_delay(headers: httpx.Headers, attempt: int) -> float:
    delay = min(20, 2**attempt) * random.uniform(0.75, 1.25)
    for name, scale in (("retry-after-ms", 0.001), ("retry-after", 1)):
        raw = headers.get(name, "").strip()
        if re.fullmatch(r"\d+(?:\.\d+)?", raw):
            return max(delay, float(raw) * scale)
    if raw:
        try:
            return max(delay, parsedate_to_datetime(raw).timestamp() - time.time())
        except (ValueError, TypeError, OverflowError):
            pass
    return delay


async def respond(client: AsyncOpenAI, params: dict, assessment: bool, deadline: float):
    for attempt in range(1, 11):
        if span := current.get():
            span.model = MODEL
            span.retries = attempt - 1
        try:
            return await client.responses.create(**params)
        except APITimeoutError:
            raise
        except (APIStatusError, APIConnectionError) as exc:
            status = exc.status_code if isinstance(exc, APIStatusError) else None
            headers = exc.response.headers if isinstance(exc, APIStatusError) else httpx.Headers()
            if (
                not assessment
                or (status is not None and status not in RETRYABLE)
                or headers.get("x-should-retry") == "false"
                or attempt >= (10 if status == 429 else 8)
            ):
                raise
            delay = retry_delay(headers, attempt)
            if time.monotonic() + delay >= deadline:
                raise
            await asyncio.sleep(delay)
            if time.monotonic() >= deadline:
                raise


async def infer(client: AsyncOpenAI, payload: AssessmentRequest | MonitorRequest):
    assessment = isinstance(payload, AssessmentRequest)
    prompt: ChatPromptTemplate = (
        assessment_prompt(
            has_live_browser=bool(payload.liveBrowser),
            has_saved_memories=bool(payload.savedMemories),
        )
        if assessment
        else MONITOR_PROMPT
    )
    timeout = 300 if assessment else 60
    started = time.monotonic()

    async def invoke(prompt_value: Any):
        system, user = prompt_value.to_messages()
        params = dict(
            model=MODEL,
            store=False,
            max_output_tokens=4096 if assessment else 2000,
            timeout=timeout,
            text={
                "format": {"type": "json_object"}
                if assessment
                else {
                    "type": "json_schema",
                    "name": "monitor_evaluation",
                    "strict": True,
                    "schema": {
                        "type": "object",
                        "additionalProperties": False,
                        "properties": {
                            "matched": {"type": "boolean"},
                            "message": {"type": "string"},
                        },
                        "required": ["matched", "message"],
                    },
                }
            },
            input=[
                {"role": "system", "content": system.content},
                {"role": "user", "content": user.content},
            ],
        )
        response = await respond(client, params, assessment, started + timeout)
        usage(MODEL, response)
        raw = response_json(response, allow_fence=assessment)
        if isinstance(payload, AssessmentRequest):
            return AssessmentResult.model_validate(raw).checked(payload)
        return MonitorResult.model_validate(raw)

    try:
        async with asyncio.timeout(timeout):
            chain = prompt | RunnableLambda(invoke)
            return await chain.ainvoke(
                {"payload": payload.model_dump_json(by_alias=True, exclude_unset=True)}
            )
    except (TimeoutError, APITimeoutError):
        status, category = 504, "provider_timeout"
    except APIStatusError as exc:
        status = {401: 503, 403: 503, 429: 429, 408: 504, 504: 504}.get(exc.status_code, 502)
        category = "provider_http"
    except APIConnectionError:
        status, category = 502, "provider_transport"
    except Exception:
        status, category = 502, "invalid_result"
    logger.warning(
        "AI request failed category=%s status=%d elapsed_ms=%d",
        category,
        status,
        int(1000 * (time.monotonic() - started)),
    )
    raise HTTPException(status_code=status, detail="AI request failed")
