FROM node:22-bookworm-slim AS models
WORKDIR /srv
COPY setup-local-knowledge.mjs ./
RUN node setup-local-knowledge.mjs

FROM python:3.13-slim-bookworm AS dependencies
COPY --from=ghcr.io/astral-sh/uv:0.14.0 /uv /usr/local/bin/uv
WORKDIR /srv
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-cache --no-install-project --no-python-downloads

FROM python:3.13-slim-bookworm
WORKDIR /srv
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 tesseract-ocr tesseract-ocr-eng tesseract-ocr-hin && apt-get clean
COPY --from=models /srv/.local/minilm-v1 ./.local/minilm-v1
COPY --from=dependencies /srv/.venv ./.venv
COPY app ./app
ENV PATH="/srv/.venv/bin:$PATH" PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 KNOWLEDGE_LOCAL_SEARCH=1 KNOWLEDGE_OCR_LANGUAGES=eng+hin
USER 65532:65532
EXPOSE 8042
HEALTHCHECK --start-period=30s --interval=20s --timeout=5s --retries=3 \
    CMD ["python","-c","from urllib.request import urlopen; urlopen('http://127.0.0.1:8042/health',timeout=3).close()"]
CMD ["uvicorn","app.main:app","--host","0.0.0.0","--port","8042","--no-access-log","--limit-concurrency","64","--timeout-graceful-shutdown","310"]
