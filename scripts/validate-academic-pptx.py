"""Patch finite transitions/native navigation, then inspect PPTX without images.

This checker uses ZIP and XML only. It neither renders nor opens the deck.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET
import zipfile

NS = {
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "rel": "http://schemas.openxmlformats.org/package/2006/relationships",
}
for prefix, namespace in NS.items():
    ET.register_namespace(prefix if prefix != "rel" else "", namespace)

SLIDE_TYPE = f"{NS['r']}/slide"
FAMILIES = {"Manrope", "Bricolage Grotesque", "IBM Plex Mono"}
EXPECTED = ["cover", "introduction", "problem", "objectives", "literature", "gap", "solution", "dataset", "methodology", "architecture", "agent-workspace", "browser-system", "routine-system", "reliability", "evaluation", "results", "comparison", "conclusion", "references-1", "references-2"]


def xml_bytes(node):
    return ET.tostring(node, encoding="utf-8", xml_declaration=True)


def notes_font(root):
    for run in root.findall(".//a:r", NS):
        props = run.find("a:rPr", NS)
        if props is None:
            props = ET.Element(f"{{{NS['a']}}}rPr")
            run.insert(0, props)
        props.set("sz", "1200")
        latin = props.find("a:latin", NS)
        if latin is None:
            latin = ET.SubElement(props, f"{{{NS['a']}}}latin")
        latin.set("typeface", "Manrope")
    for props in root.findall(".//a:endParaRPr", NS):
        props.set("sz", "1200")
        latin = props.find("a:latin", NS)
        if latin is None:
            latin = ET.SubElement(props, f"{{{NS['a']}}}latin")
        latin.set("typeface", "Manrope")


def patch_package(data):
    with zipfile.ZipFile(io.BytesIO(data)) as source:
        files = {item.filename: (item, source.read(item.filename)) for item in source.infolist()}
    for n in range(1, 21):
        name = f"ppt/slides/slide{n}.xml"
        tree = ET.fromstring(files[name][1])
        for transition in tree.findall("p:transition", NS):
            tree.remove(transition)
        transition = ET.Element(f"{{{NS['p']}}}transition", {"spd": "med", "advClick": "1"})
        ET.SubElement(transition, f"{{{NS['p']}}}fade")
        children = list(tree)
        insert_at = next((i for i, child in enumerate(children) if child.tag in {f"{{{NS['p']}}}timing", f"{{{NS['p']}}}extLst"}), len(children))
        tree.insert(insert_at, transition)

        rel_name = f"ppt/slides/_rels/slide{n}.xml.rels"
        rel_tree = ET.fromstring(files[rel_name][1]) if rel_name in files else ET.Element(f"{{{NS['rel']}}}Relationships")
        for rel in list(rel_tree):
            if rel.attrib.get("Id", "").startswith("rIdAevloNav"):
                rel_tree.remove(rel)
        targets = {"Navigation: previous": n - 1, "Navigation: overview": 2, "Navigation: next": n + 1}
        for shape in tree.findall(".//p:sp", NS):
            props = shape.find("p:nvSpPr/p:cNvPr", NS)
            if props is None or props.attrib.get("name") not in targets:
                continue
            target = targets[props.attrib["name"]]
            if not 1 <= target <= 20:
                raise ValueError("Navigation target outside deck")
            for existing in props.findall("a:hlinkClick", NS):
                props.remove(existing)
            key = "rIdAevloNav" + props.attrib["name"].split(": ")[1].title()
            ET.SubElement(props, f"{{{NS['a']}}}hlinkClick", {f"{{{NS['r']}}}id": key, "action": "ppaction://hlinksldjump"})
            ET.SubElement(rel_tree, f"{{{NS['rel']}}}Relationship", {"Id": key, "Type": SLIDE_TYPE, "Target": f"slide{target}.xml"})
        files[name] = (files[name][0], xml_bytes(tree))
        if rel_name in files:
            files[rel_name] = (files[rel_name][0], xml_bytes(rel_tree))
        else:
            files[rel_name] = (zipfile.ZipInfo(rel_name), xml_bytes(rel_tree))
    for name, (info, raw) in list(files.items()):
        if name.startswith("ppt/notesSlides/") and re.fullmatch(r"ppt/notesSlides/notesSlide\d+\.xml", name):
            tree = ET.fromstring(raw)
            notes_font(tree)
            files[name] = (info, xml_bytes(tree))
        elif name.endswith(".xml") and name.startswith("ppt/"):
            tree = ET.fromstring(raw)
            changed = False
            for latin in tree.findall(".//a:latin", NS):
                if latin.attrib.get("typeface") in {"Arial", "Calibri", "Aptos", "Aptos Display"}:
                    latin.set("typeface", "Manrope")
                    changed = True
            if changed:
                files[name] = (info, xml_bytes(tree))
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as output:
        for name, (info, raw) in files.items():
            info.compress_type = zipfile.ZIP_DEFLATED
            output.writestr(info, raw)
    return result.getvalue()


def check(data, evidence):
    errors = []
    report = {"schema": "aevlo-academic-native.v1", "imageRenderingPerformed": False, "visualAppearanceVerified": False}
    slides = evidence["slides"]
    if len(slides) != 20 or [s["id"] for s in slides] != EXPECTED:
        errors.append("Unexpected shared outline")
    with zipfile.ZipFile(io.BytesIO(data)) as package:
        names = package.namelist()
        slide_files = sorted((n for n in names if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)), key=lambda n: int(re.search(r"slide(\d+)", n)[1]))
        if len(slide_files) != 20:
            errors.append("Slide count must be 20")
        pres = ET.fromstring(package.read("ppt/presentation.xml"))
        size = pres.find("p:sldSz", NS)
        if size is None or (size.attrib.get("cx"), size.attrib.get("cy")) != ("12192000", "6858000"):
            errors.append("Deck must use 16:9 1280 by 720 coordinates")
        media = [n for n in names if n.startswith("ppt/media/") and not n.endswith("/")]
        if media:
            errors.append("The deck must contain no raster media")
        tables, transitions, navigation, notes = [], 0, 0, 0
        font_names = set()
        refs = [r for s in slides[18:] for r in s.get("references", [])]
        if len(refs) != 8 or sorted(r["number"] for r in refs) != list(range(1, 9)):
            errors.append("Expected eight numbered references")
        for n, name in enumerate(slide_files, 1):
            tree = ET.fromstring(package.read(name))
            visible = " ".join(t.text or "" for t in tree.findall(".//a:t", NS))
            if n > 1 and slides[n - 1]["title"] not in visible:
                errors.append(f"Slide {n} title differs from shared content")
            if tree.findall(".//p:pic", NS):
                errors.append(f"Slide {n} has a picture")
            if tree.find("p:transition/p:fade", NS) is not None:
                transitions += 1
            if tree.find(".//a:tbl", NS) is not None:
                tables.append(n)
            for props in tree.findall(".//p:cNvPr", NS):
                if props.attrib.get("name", "").startswith("Navigation:"):
                    if props.find("a:hlinkClick", NS) is None:
                        errors.append(f"Slide {n} has an unlinked navigation item")
                    else:
                        navigation += 1
            for font in tree.findall(".//a:latin", NS):
                font_names.add(font.attrib.get("typeface"))
            # Native shape geometry can be read and tested without a screenshot.
            for transform in tree.findall(".//a:xfrm", NS):
                off, ext = transform.find("a:off", NS), transform.find("a:ext", NS)
                if off is None or ext is None:
                    continue
                x, y, w, h = (int(off.attrib.get("x", 0)), int(off.attrib.get("y", 0)), int(ext.attrib.get("cx", 0)), int(ext.attrib.get("cy", 0)))
                if min(x, y, w, h) < 0 or x + w > 12192000 + 9525 or y + h > 6858000 + 9525:
                    errors.append(f"Slide {n} native object extends outside canvas")
            note_name = f"ppt/notesSlides/notesSlide{n}.xml"
            if note_name not in names:
                errors.append(f"Slide {n} has no native speaker notes")
                continue
            note_tree = ET.fromstring(package.read(note_name))
            note_text = " ".join(t.text or "" for t in note_tree.findall(".//a:t", NS))
            if not all(word in note_text for word in ["Notes", "Sources", "preparation", "implementation contributions"]):
                errors.append(f"Slide {n} notes lack required sections or ownership qualifier")
            for cue in slides[n - 1]["notes"]:
                if cue not in note_text:
                    errors.append(f"Slide {n} omitted a shared talking point")
            notes += 1
        if transitions != 20:
            errors.append("Every slide needs a finite click-controlled fade transition")
        if not {5, 6, 8, 17}.issubset(tables):
            errors.append("Expected native literature, gap, data and comparison tables")
        if not FAMILIES.issubset(font_names):
            errors.append("All original font families must be encoded in editable slide text")
        # Confirm metrics are visible on Results, not only mentioned in notes.
        result_tree = ET.fromstring(package.read("ppt/slides/slide16.xml"))
        result_text = " ".join(t.text or "" for t in result_tree.findall(".//a:t", NS))
        if not all(value in result_text for value in ["234", "233", "failed", "dispatch", "live task success"]):
            errors.append("Results panel is incomplete")
        report.update(slides=len(slide_files), nativeTableSlides=tables, fadeTransitions=transitions, navigationLinks=navigation,
                      speakerNotes=notes, rasterMedia=len(media), encodedFontFamilies=sorted(font_names), references=len(refs))
    report.update(passed=not errors, errors=errors, sha256=hashlib.sha256(data).hexdigest(), bytes=len(data))
    return report


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("pptx", type=Path)
    parser.add_argument("--patch", action="store_true")
    parser.add_argument("--content", type=Path, required=True)
    args = parser.parse_args()
    evidence = json.loads(args.content.read_text(encoding="utf-8"))
    original = args.pptx.read_bytes()
    data = patch_package(original) if args.patch else original
    report = check(data, evidence)
    if report["passed"] and args.patch:
        staged = args.pptx.with_suffix(".patched.pptx")
        staged.write_bytes(data)
        staged.replace(args.pptx)
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
