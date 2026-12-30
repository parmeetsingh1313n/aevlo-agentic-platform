"""Optional fixed-model embeddings. Use a dedicated key for this provider."""

import math
import os
from typing import Annotated

import httpx
from fastapi import HTTPException
from openai import AsyncOpenAI
from pydantic import Field

from .contracts import StrictModel
from .guardrails import policy
from .observability import usage

MODEL = "text-embedding-3-small"
DIMENSIONS = 512


class EmbedRequest(StrictModel):
    texts: list[Annotated[str, Field(min_length=1, max_length=1800, pattern=r"\S")]] = Field(
        min_length=1, max_length=32
    )


async def embed(payload: EmbedRequest, transport: httpx.AsyncBaseTransport | None):
    if policy(*payload.texts).decision == "block":
        raise HTTPException(422, "Embedding input blocked")
    key = os.getenv("KNOWLEDGE_EMBEDDING_KEY", "").strip()
    if not key:
        raise HTTPException(503, "Embedding provider unavailable")
    try:
        async with AsyncOpenAI(
            api_key=key,
            base_url="https://api.openai.com/v1",
            max_retries=0,
            timeout=25,
            http_client=httpx.AsyncClient(transport=transport, follow_redirects=False),
        ) as client:
            response = await client.embeddings.create(
                model=MODEL, dimensions=DIMENSIONS, encoding_format="float", input=payload.texts
            )
            usage(MODEL, response)
            rows = sorted(response.data, key=lambda item: item.index)
            if response.model != MODEL or [r.index for r in rows] != list(
                range(len(payload.texts))
            ):
                raise ValueError("invalid embedding batch")
            for row in rows:
                if (
                    len(row.embedding) != DIMENSIONS
                    or not all(math.isfinite(x) and abs(x) <= 1 for x in row.embedding)
                    or not any(row.embedding)
                ):
                    raise ValueError("invalid embedding")
            return {"model": MODEL, "vectors": [row.embedding for row in rows]}
    except Exception:
        raise HTTPException(502, "Embedding request failed") from None
