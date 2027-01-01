"""Read bounded text from Office Open XML without opening links or evaluating formulas."""

import io
import re
import xml.etree.ElementTree as ET
from collections.abc import Iterator
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

OFFICE_MEDIA = {
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}


def _part(archive: ZipFile, path: str) -> ET.Element:
    part = archive.getinfo(path)
    if part.compress_type not in (ZIP_STORED, ZIP_DEFLATED) or part.file_size > 8_000_000:
        raise ValueError("Unsupported Office part")
    xml = archive.read(part).decode("utf-8-sig")
    if "<!DOCTYPE" in xml or "<!ENTITY" in xml or "\0" in xml:
        raise ValueError("Unsupported XML")
    return ET.fromstring(xml)


def _text(element: ET.Element) -> str:
    return "".join(node.text or "" for node in element.findall(".//{*}t"))


def _numbered_parts(archive: ZipFile, prefix: str) -> list[str]:
    parts = [name for name in archive.namelist() if re.fullmatch(prefix + r"\d+\.xml", name)]
    if not 1 <= len(parts) <= 200:
        raise ValueError("Invalid slide or sheet count")
    return sorted(parts, key=lambda path: int(path[len(prefix) : -4]))


def _lines(archive: ZipFile, suffix: str) -> Iterator[str]:
    if suffix in (".docx", ".pptx"):
        paths = (
            ["word/document.xml"]
            if suffix == ".docx"
            else _numbered_parts(archive, "ppt/slides/slide")
        )
        for path in paths:
            root = _part(archive, path)
            for paragraph in root.findall(".//{*}p"):
                yield _text(paragraph)
        return

    strings = []
    if "xl/sharedStrings.xml" in archive.namelist():
        shared = _part(archive, "xl/sharedStrings.xml")
        strings = [_text(item) for item in shared.findall("{*}si")]
    for path in _numbered_parts(archive, "xl/worksheets/sheet"):
        sheet = _part(archive, path)
        for row in sheet.findall("./{*}sheetData/{*}row"):
            for cell in row.findall("{*}c"):
                value = cell.findtext("{*}v", "")
                if cell.get("t") == "s":
                    if not value.isdecimal():
                        raise ValueError("Invalid string index")
                    value = strings[int(value)]
                elif cell.get("t") == "inlineStr":
                    value = _text(cell)
                if value:
                    yield f"{cell.get('r', '')} {value}"


def read_office_text(data: bytes, suffix: str, max_chars: int) -> str:
    try:
        with ZipFile(io.BytesIO(data)) as archive:
            parts = archive.infolist()
            if (
                len(parts) > 2000
                or sum(part.file_size for part in parts) > 32_000_000
                or "[Content_Types].xml" not in archive.namelist()
            ):
                raise ValueError("Invalid Office package")
            lines = []
            remaining = max_chars
            for line in _lines(archive, suffix):
                remaining -= len(line) + 1
                if remaining < 0:
                    raise ValueError("Document too large")
                lines.append(line)
            return "\n".join(lines)
    except Exception as exc:
        raise ValueError("Could not extract Office document text") from exc
