"""Authenticated FastAPI endpoints for isolated AI assessments."""

import asyncio
import base64
import hmac
import os
from contextlib import asynccontextmanager, suppress

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import Field

from .answers import Answer, Question, answer_question
from .contracts import (
    AssessmentRequest,
    AssessmentResult,
    MonitorRequest,
    MonitorResult,
    StrictModel,
)
from .embeddings import EmbedRequest, embed
from .knowledge import MAX_INPUT_BYTES, parse_document
from .provider import infer, provider_client

MAX_BODY_BYTES = 1_048_576
INGEST = "/v1/knowledge/ingest"


class Upload(StrictModel):
    filename: str = Field(min_length=1, max_length=240)
    mediaType: str = Field(min_length=1, max_length=100)
    data: str = Field(min_length=1, max_length=4 * ((MAX_INPUT_BYTES + 2) // 3))


def authorize(request: Request) -> None:
    expected = os.getenv("AEVLO_AI_TOKEN", "").strip()
    if len(expected) < 32:
        raise HTTPException(503, "Service authentication is not configured")
    header = request.headers.get("authorization", "")
    if not hmac.compare_digest(header.encode(), f"Bearer {expected}".encode()):
        raise HTTPException(401, "Unauthorized")


async def run_model(request: Request, payload: AssessmentRequest | MonitorRequest):
    client = request.app.state.client
    if client is None:
        raise HTTPException(503, "AI provider is not configured")
    # The caller may stop the run while a retry is sleeping.
    task = asyncio.create_task(infer(client, payload))
    try:
        while not task.done():
            await asyncio.wait({task}, timeout=0.25)
            if not task.done() and await request.is_disconnected():
                raise HTTPException(499, "Request stopped")
        return task.result()
    finally:
        if not task.done():
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task


def create_app(transport: httpx.AsyncBaseTransport | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(application: FastAPI):
        application.state.client = provider_client(transport)
        try:
            yield
        finally:
            if application.state.client is not None:
                await application.state.client.close()

    app = FastAPI(title="Aevlo AI Service", version="0.1.0", openapi_url=None, lifespan=lifespan)

    @app.exception_handler(RequestValidationError)
    async def safe_validation_error(_: Request, __: RequestValidationError) -> JSONResponse:
        return JSONResponse(status_code=422, content={"detail": "Request validation failed"})

    @app.middleware("http")
    async def private_requests(request: Request, call_next):
        try:
            if request.url.path != "/health":
                authorize(request)
            length = request.headers.get("content-length", "0")
            limit = (
                4 * ((MAX_INPUT_BYTES + 2) // 3) + 4096
                if request.url.path == INGEST
                else MAX_BODY_BYTES
            )
            if not length.isdecimal() or len(length) > 10 or int(length) > limit:
                raise HTTPException(413, "Request is too large")
            # Cap chunked bodies as well as declared sizes before JSON parsing.
            if request.method == "POST":
                body = bytearray()
                async for chunk in request.stream():
                    if len(body) + len(chunk) > limit:
                        raise HTTPException(413, "Request is too large")
                    body.extend(chunk)
                request._body = bytes(body)
            response = await call_next(request)
        except HTTPException as exc:
            response = JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})
        response.headers["cache-control"] = "no-store"
        return response

    @app.get("/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.post(INGEST)
    def ingest(payload: Upload):
        try:
            doc = parse_document(
                payload.filename, payload.mediaType, base64.b64decode(payload.data, validate=True)
            )
        except ValueError:
            raise HTTPException(422, "Could not read this document") from None
        return {
            "sourceType": doc.source_type,
            "contentHash": doc.content_hash,
            "pageCount": doc.page_count,
            "chunks": [
                {
                    "content": c.content,
                    "contentHash": c.content_hash,
                    "tokenEstimate": c.token_estimate,
                    "metadata": {
                        "startChar": c.start_char,
                        "endChar": c.end_char,
                        **({"page": c.page} if c.page else {}),
                    },
                }
                for c in doc.chunks
            ],
        }

    @app.post("/v1/knowledge/embed")
    async def embeddings(payload: EmbedRequest):
        return await embed(payload, transport)

    @app.post("/v1/knowledge/answer")
    async def answer(payload: Question, request: Request) -> Answer:
        return await answer_question(request.app.state.client, payload)

    @app.post("/v1/assessments", response_model_exclude_none=True)
    async def assess(payload: AssessmentRequest, request: Request) -> AssessmentResult:
        return await run_model(request, payload)

    @app.post("/v1/monitor/evaluate")
    async def evaluate(payload: MonitorRequest, request: Request) -> MonitorResult:
        if payload.baseline is None:
            return MonitorResult(
                matched=False, message="The first observation is a silent baseline."
            )
        return await run_model(request, payload)

    return app


app = create_app()
