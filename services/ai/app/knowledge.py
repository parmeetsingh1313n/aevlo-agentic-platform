"""Bounded document extraction for the knowledge ingestion worker.

This module only parses bytes and emits normalized chunks. It does not persist
documents, call tools, follow links or execute content from a file.
"""

from __future__ import annotations

import hashlib
import io
import re
import time
import unicodedata
from dataclasses import dataclass
from pathlib import Path

from pypdf import PdfReader

from .ocr import read_image_page, read_uploaded_image
from .office_text import OFFICE_MEDIA, read_office_text

MAX_INPUT_BYTES = 25 * 1024 * 1024
MAX_DOCUMENT_CHARS = 1_000_000
MAX_PAGES = 200
CHUNK_CHARS = 1_800
CHUNK_OVERLAP = 180


@dataclass(frozen=True)
class KnowledgeChunk:
    index: int
    content: str
    content_hash: str
    start_char: int
    end_char: int
    token_estimate: int
    page: int | None = None


@dataclass(frozen=True)
class ParsedDocument:
    title: str
    source_type: str
    content_hash: str
    text: str
    page_count: int | None
    chunks: tuple[KnowledgeChunk, ...]


def _clean(text: str) -> str:
    text = unicodedata.normalize("NFKC", text).replace("\r\n", "\n").replace("\r", "\n")
    if len(text) > MAX_DOCUMENT_CHARS:
        raise ValueError("document is too large")
    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", text):
        raise ValueError("document contains unsupported control characters")
    text = "\n".join(re.sub(r"[ \t]+", " ", line).strip() for line in text.split("\n"))
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    if not text:
        raise ValueError("document is empty")
    return text


def _hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def chunk_text(
    text: str, *, page: int | None = None, offset: int = 0, first: int = 0
) -> tuple[KnowledgeChunk, ...]:
    text = _clean(text)
    result: list[KnowledgeChunk] = []
    cursor = 0
    while cursor < len(text):
        hard_end = min(len(text), cursor + CHUNK_CHARS)
        end = hard_end
        if hard_end < len(text):
            boundary = text.rfind("\n\n", cursor, hard_end)
            sentence = max(
                text.rfind(". ", cursor, hard_end),
                text.rfind("? ", cursor, hard_end),
                text.rfind("! ", cursor, hard_end),
            )
            chosen = max(boundary, sentence)
            if chosen > cursor + CHUNK_CHARS // 2:
                end = chosen + (0 if chosen == boundary else 1)
        raw = text[cursor:end]
        content = raw.strip()
        if content:
            start = offset + cursor + len(raw) - len(raw.lstrip())
            result.append(
                KnowledgeChunk(
                    first + len(result),
                    content,
                    _hash(content),
                    start,
                    start + len(content),
                    max(1, (len(content) + 3) // 4),
                    page,
                )
            )
        if end >= len(text):
            break
        cursor = max(cursor + 1, end - CHUNK_OVERLAP)
    return tuple(result)


def parse_document(filename: str, media_type: str, content: bytes) -> ParsedDocument:
    if (
        not isinstance(filename, str)
        or not filename.strip()
        or len(filename) > 240
        or "\\" in filename
        or "/" in filename
    ):
        raise ValueError("document filename is invalid")
    if len(content) > MAX_INPUT_BYTES:
        raise ValueError("document upload is too large")
    media = media_type.split(";", 1)[0].strip().lower()
    suffix = Path(filename).suffix.lower()
    formats = {
        **dict.fromkeys(
            (
                ".txt .csv .tsv .json .jsonl .xml .yaml .yml .log .html .css .js .ts .jsx "
                ".tsx .py .sql .java .c .cpp .go .rs .rb .sh"
            ).split(),
            {"text/plain"},
        ),
        ".md": {"text/markdown", "text/plain"},
        ".markdown": {"text/markdown", "text/plain"},
        **{suffix: {media} for suffix, media in OFFICE_MEDIA.items()},
        ".pdf": {"application/pdf"},
        ".png": {"image/png"},
        ".jpg": {"image/jpeg"},
        ".jpeg": {"image/jpeg"},
        ".webp": {"image/webp"},
    }
    if media not in formats.get(suffix, set()) or content.startswith(b"%PDF-") != (
        suffix == ".pdf"
    ):
        raise ValueError("unsupported document type")
    if suffix != ".pdf":
        if suffix in OFFICE_MEDIA:
            text = _clean(read_office_text(content, suffix, MAX_DOCUMENT_CHARS))
        elif media.startswith("image/"):
            text = _clean(read_uploaded_image(content, media))
        else:
            text = _clean(content.decode("utf-8-sig"))
        source_type = (
            "markdown" if media == "text/markdown" or suffix in {".md", ".markdown"} else "text"
        )
        chunks = chunk_text(text)
        return ParsedDocument(filename, source_type, _hash(text), text, None, chunks)
    try:
        reader = PdfReader(io.BytesIO(content), strict=False)
        if reader.is_encrypted or len(reader.pages) > MAX_PAGES:
            raise ValueError("document has too many pages")
        pages = []
        pdf_chunks = []
        offset = 0
        deadline = time.monotonic() + 75
        for number, page in enumerate(reader.pages, 1):
            raw = page.extract_text() or ""
            if not raw.strip() and page.get("/Contents"):
                raw = read_image_page(content, number - 1, deadline)
            if raw.strip():
                clean = _clean(raw)
                if offset + len(clean) > MAX_DOCUMENT_CHARS:
                    raise ValueError("document is too large")
                pdf_chunks.extend(
                    chunk_text(clean, page=number, offset=offset, first=len(pdf_chunks))
                )
                pages.append(clean)
                offset += len(clean) + 2
        text = _clean("\n\n".join(pages))
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError("PDF could not be extracted") from exc
    return ParsedDocument(filename, "pdf", _hash(text), text, len(reader.pages), tuple(pdf_chunks))
