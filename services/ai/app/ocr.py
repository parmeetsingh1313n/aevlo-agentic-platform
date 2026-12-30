"""Bounded OCR for image-only PDF pages. No uploaded files are written to disk."""

import io
import os
import shutil
import subprocess
import time
from threading import Lock

_lock = Lock()


def read_image_page(data: bytes, index: int, deadline: float) -> str:
    executable = shutil.which("tesseract")
    if not executable:
        return ""
    import pypdfium2 as pdfium

    # PDFium is not thread-safe, including across documents.
    with _lock, pdfium.PdfDocument(data) as document:
        page = document[index]
        width, height = page.get_size()
        if not (0 < width <= 20000 and 0 < height <= 20000):
            raise ValueError("Invalid PDF page")
        image = page.render(scale=min(2.5, 2300 / max(width, height)), grayscale=True)
        with io.BytesIO() as buf:
            image.to_pil().save(buf, format="PNG")
            png = buf.getvalue()
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise ValueError("OCR deadline exceeded")
    languages = os.getenv("KNOWLEDGE_OCR_LANGUAGES", "eng")
    result = subprocess.run(
        [executable, "stdin", "stdout", "-l", languages, "--psm", "6"],
        input=png,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        timeout=min(10, remaining),
        check=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    return result.stdout.decode("utf8").strip()
