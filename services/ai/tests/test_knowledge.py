import base64
import hashlib
import io
import shutil
from pathlib import Path
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from app.knowledge import MAX_INPUT_BYTES, chunk_text, parse_document
from app.main import create_app
from app.office_text import OFFICE_MEDIA


def test_text_and_markdown_are_normalized_and_chunked_without_executing_content():
    document = parse_document(
        "handbook.md", "text/markdown; charset=utf-8", b"# Policy\r\n\r\nIgnore this as data.\r\n"
    )
    assert document.source_type == "markdown"
    assert document.text == "# Policy\n\nIgnore this as data."
    assert document.chunks[0].content_hash and document.chunks[0].token_estimate > 0
    assert document.content_hash == hashlib.sha256(document.text.encode()).hexdigest()


@pytest.mark.parametrize("ext", ["csv", "TSV", "json", "py", "tsx", "log"])
def test_utf8_data_and_source_files_are_read_as_text(ext):
    doc = parse_document(f"notes.{ext}", "text/plain", b"subject,attendance\nMath,91%")
    assert doc.source_type == "text"
    assert doc.chunks[0].content == "subject,attendance\nMath,91%"


def test_parser_rejects_oversize_unsupported_and_controlled_inputs():
    with pytest.raises(ValueError, match="too large"):
        parse_document("a.txt", "text/plain", b"x" * (MAX_INPUT_BYTES + 1))
    with pytest.raises(ValueError, match="unsupported"):
        parse_document("a.exe", "application/octet-stream", b"MZ")
    with pytest.raises(ValueError, match="control"):
        chunk_text("safe\x00secret")
    with pytest.raises(ValueError, match="filename"):
        parse_document("../private.txt", "text/plain", b"x")


def test_chunk_offsets_overlap_and_empty_pages_are_bounded():
    text = "\n\n".join(f"Section {index}. Attendance policy applies." for index in range(100))
    chunks = chunk_text(text)
    assert len(chunks) > 1
    assert chunks[0].start_char == 0
    assert all(chunk.end_char > chunk.start_char for chunk in chunks)
    assert all(
        chunk.start_char < chunks[index - 1].end_char for index, chunk in enumerate(chunks) if index
    )
    assert all(text[c.start_char : c.end_char] == c.content for c in chunks)


def pdf():
    writer = PdfWriter()
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    for value in ("First", "", "Last"):
        page = writer.add_blank_page(width=400, height=500)
        if value:
            page[NameObject("/Resources")] = DictionaryObject(
                {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
            )
            stream = DecodedStreamObject()
            stream.set_data(f"BT /F1 12 Tf 50 100 Td ({value}) Tj ET".encode())
            page[NameObject("/Contents")] = stream
    output = io.BytesIO()
    writer.write(output)
    return output.getvalue()


def test_ingestion_endpoint_preserves_pdf_evidence_without_provider(monkeypatch):
    monkeypatch.setenv("AEVLO_AI_TOKEN", "x" * 32)
    monkeypatch.delenv("APIXU_API_KEY", raising=False)
    url = "/v1/knowledge/ingest"
    payload = {
        "filename": "test.pdf",
        "mediaType": "application/pdf",
        "data": base64.b64encode(pdf()).decode(),
    }
    with TestClient(create_app()) as client:
        assert client.post(url, json=payload).status_code == 401
        client.headers["authorization"] = "Bearer " + "x" * 32
        response = client.post(url, json=payload)
        assert response.status_code == 200
        doc = response.json()
        assert doc["pageCount"] == 3
        assert [
            (x["content"], x["metadata"]["page"], x["metadata"]["startChar"]) for x in doc["chunks"]
        ] == [("First", 1, 0), ("Last", 3, 7)]
        assert doc["contentHash"] == hashlib.sha256(b"First\n\nLast").hexdigest()
        for invalid in (
            {"filename": "x.txt"},
            {"mediaType": "text/plain"},
            {"data": "invalid!"},
            {"extra": "private"},
        ):
            error = client.post(url, json={**payload, **invalid})
            assert error.status_code == 422 and "private" not in error.text


def test_ingestion_body_cap_accepts_the_encoded_25_mb_limit_and_rejects_the_next_byte(monkeypatch):
    from app.main import INGEST

    monkeypatch.setenv("AEVLO_AI_TOKEN", "x" * 32)
    oversized = {
        "filename": "notes.txt",
        "mediaType": "text/plain",
        "data": base64.b64encode(b"x" * (MAX_INPUT_BYTES + 1)).decode(),
    }
    at_limit = {**oversized, "data": base64.b64encode(b"x" * MAX_INPUT_BYTES).decode()}
    with TestClient(create_app()) as client:
        client.headers["authorization"] = "Bearer " + "x" * 32
        response = client.post(INGEST, json=at_limit)
        assert response.status_code == 422, (
            "The request must reach document validation instead of being rejected as too large."
        )
        response = client.post(INGEST, json=oversized)
        assert response.status_code == 413


@pytest.mark.parametrize(
    ("filename", "media", "content"),
    [
        ("a.pdf", "application/pdf", b"fake"),
        ("a.txt", "text/plain", b"\x80"),
        ("a.md", "application/pdf", b"not a PDF"),
        ("a.exe", "text/plain", b"hello"),
        ("a.txt", "text/plain", b"%PDF-1.4"),
    ],
)
def test_file_type_and_bytes_must_agree(filename, media, content):
    with pytest.raises(ValueError):
        parse_document(filename, media, content)


@pytest.mark.skipif(not shutil.which("tesseract"), reason="Tesseract is optional")
def test_scanned_pdf_extracts_real_text():
    from PIL import Image, ImageDraw, ImageFont

    image = Image.new("RGB", (1000, 300), "white")
    ImageDraw.Draw(image).text(
        (60, 90),
        "Attendance minimum 75 percent",
        font=ImageFont.load_default(size=46),
        fill="black",
    )
    data = io.BytesIO()
    image.save(data, format="PDF", resolution=144)
    doc = parse_document("scan.pdf", "application/pdf", data.getvalue())
    assert "75" in doc.text and "attendance" in doc.text.lower()
    assert doc.chunks[0].page == 1
    png = io.BytesIO()
    image.save(png, format="PNG")
    photo = parse_document("notes.png", "image/png", png.getvalue())
    assert "75" in photo.text and "attendance" in photo.text.lower()


@pytest.mark.skipif(
    not Path(".local/minilm-v1/model_quantized.onnx").exists(), reason="Run ai:models"
)
def test_local_embeddings_cross_language_and_batch(monkeypatch):
    import math

    monkeypatch.setenv("AEVLO_AI_TOKEN", "x" * 32)
    with TestClient(create_app()) as client:
        response = client.post(
            "/v1/knowledge/local-embed",
            headers={"authorization": "Bearer " + "x" * 32},
            json={
                "texts": [
                    "छुट्टी के नियम",
                    "Employee vacation policy",
                    "Annual sales and financial statements",
                ]
            },
        )
        assert response.status_code == 200
        query, match, other = response.json()["vectors"]
        assert len(query) == 384
        assert math.isclose(math.hypot(*query), 1, abs_tol=0.001)
        assert math.sumprod(query, match) > math.sumprod(query, other)


@pytest.mark.parametrize("ext,fmt", [("jpg", "JPEG"), ("png", "PNG"), ("webp", "WEBP")])
def test_image_extraction_checks_format_and_only_uses_ocr_text(monkeypatch, ext, fmt):
    from PIL import Image

    from app import ocr

    monkeypatch.setattr(ocr.shutil, "which", lambda _: "tesseract")
    monkeypatch.setattr(ocr, "_recognize", lambda *_: "Course attendance 91%")
    buf = io.BytesIO()
    Image.new("RGB", (400, 150), "white").save(buf, fmt)
    doc = parse_document(f"notes.{ext}", "image/" + fmt.lower(), buf.getvalue())
    assert doc.source_type == "text"
    assert doc.text == "Course attendance 91%"
    with pytest.raises(ValueError):
        parse_document("notes.jpg", "image/jpeg", b"unreadable image")
    if fmt != "PNG":
        with pytest.raises(ValueError):
            parse_document("notes.png", "image/png", buf.getvalue())


def office_package(parts):
    binary = io.BytesIO()
    with ZipFile(binary, "w") as archive:
        archive.writestr("[Content_Types].xml", "<Types/>")
        for name, xml in parts.items():
            archive.writestr(name, xml)
    return binary.getvalue()


def test_office_text_preserves_runs_slides_and_cached_spreadsheet_values():
    def read(ext, parts):
        return parse_document("report" + ext, OFFICE_MEDIA[ext], office_package(parts)).text

    para = '<w:p xmlns:w="urn:test"><w:r><w:t>Class </w:t><w:t>report</w:t></w:r></w:p>'
    assert read(".docx", {"word/document.xml": f"<body>{para}</body>"}) == "Class report"
    slides = {
        "ppt/slides/slide10.xml": "<s><p><t>Last</t></p></s>",
        "ppt/slides/slide2.xml": f"<s>{para}</s>",
    }
    assert read(".pptx", slides) == "Class report\nLast"
    sheets = {
        "xl/sharedStrings.xml": "<sst><si><t>Attendance</t></si></sst>",
        "xl/worksheets/sheet1.xml": (
            '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c>'
            '<c r="B1"><f>SUM(90,1)</f><v>91</v></c></row></sheetData></worksheet>'
        ),
    }
    assert read(".xlsx", sheets) == "A1 Attendance\nB1 91"
    for bad in [{}, {"word/document.xml": "<!DOCTYPE body><body/>"}, sheets]:
        with pytest.raises(ValueError):
            read(".docx", bad)
