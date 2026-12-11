"""Apply editable orange slide styling and explicit high-contrast native tables.

Uses package XML only; no image rendering or capture is performed.
"""
from __future__ import annotations
import argparse
from collections import Counter
import hashlib
import io
import json
from pathlib import Path
import re
import xml.etree.ElementTree as ET
import zipfile

NS = {
    'p': 'http://schemas.openxmlformats.org/presentationml/2006/main',
    'a': 'http://schemas.openxmlformats.org/drawingml/2006/main',
    'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
}
for prefix, uri in NS.items():
    ET.register_namespace(prefix, uri)
def tag(prefix, name):
    return f'{{{NS[prefix]}}}{name}'

INK = '29251F'
MUTED = '62554A'
ORANGE = 'D86423'
ACCENT = 'AC471A'
HEADER = 'B64716'
BORDER = 'E7B894'
PREFIX = 'Aevlo orange decor: '
EMU = 9525
TABLE_SLIDES = {5, 6, 8, 17}
OPEN_SLIDES = {2, 3, 14, 15, 18}
TEXT_MAP = {
    '242B24': INK, '191C1A': INK, 'F3F3EC': INK,
    '606A5D': MUTED, 'AEB5AB': MUTED,
    '526541': ACCENT, 'BAC8AC': ACCENT, '6C7B5E': ACCENT,
    'A85F43': '8C3620', 'D58D71': '8C3620',
}
SHAPE_MAP = {'E7EADE': 'FFF1E1', '252C25': 'FFF1E1',
             'C8CEBF': BORDER, '465043': BORDER,
             '526541': ORANGE, 'BAC8AC': ORANGE,
             'A85F43': ORANGE, 'D58D71': ORANGE, 'AC471A': ORANGE}

def fill(parent, color, width=None, dash='solid'):
    position = None
    for child in list(parent):
        if child.tag in {tag('a', x) for x in ['solidFill', 'noFill', 'gradFill', 'pattFill', 'blipFill', 'grpFill']}:
            if position is None:
                position = list(parent).index(child)
            parent.remove(child)
    if color:
        solid = ET.Element(tag('a', 'solidFill'))
        ET.SubElement(solid, tag('a', 'srgbClr'), {'val': color})
    else:
        solid = ET.Element(tag('a', 'noFill'))
    if position is None:
        following = {tag('a', x) for x in ['ln', 'effectLst', 'effectDag', 'highlight', 'latin', 'ea', 'cs',
                     'sym', 'hlinkClick', 'hlinkMouseOver', 'rtl', 'prstDash', 'custDash', 'round', 'bevel',
                     'miter', 'headEnd', 'tailEnd', 'scene3d', 'sp3d', 'cell3D', 'extLst']}
        position = next((i for i, child in enumerate(parent) if child.tag in following), len(parent))
    parent.insert(position, solid)
    if width is not None:
        parent.set('w', str(round(width * 12700)))
        for node in parent.findall('a:prstDash', NS):
            parent.remove(node)
        ET.SubElement(parent, tag('a', 'prstDash'), {'val': dash})

def background(tree, number):
    csld = tree.find('p:cSld', NS)
    bg = csld.find('p:bg', NS)
    if bg is None:
        bg = ET.Element(tag('p', 'bg'))
        csld.insert(0, bg)
    bg.clear()
    props = ET.SubElement(bg, tag('p', 'bgPr'))
    if number == 1 or number == 16 or number in {4, 7, 9, 10, 11, 12, 13}:
        end = 'FFEAD6' if number == 1 else 'FFF0DF' if number == 16 else 'FFF7ED'
        start = 'FFFBF6' if number == 1 else 'FFFFFF'
        grad = ET.SubElement(props, tag('a', 'gradFill'), {'rotWithShape': '1'})
        stops = ET.SubElement(grad, tag('a', 'gsLst'))
        for pos, color in [('0', start), ('100000', end)]:
            stop = ET.SubElement(stops, tag('a', 'gs'), {'pos': pos})
            ET.SubElement(stop, tag('a', 'srgbClr'), {'val': color})
        ET.SubElement(grad, tag('a', 'lin'), {'ang': '0', 'scaled': '1'})
        kind = f'{start} to {end} gradient'
    else:
        color = 'FFF9F2' if number in OPEN_SLIDES else 'FFFBF6' if number in TABLE_SLIDES else 'FFFFFF'
        fill(props, color)
        kind = color
    ET.SubElement(props, tag('a', 'effectLst'))
    return kind

class Decorations:
    def __init__(self, tree):
        self.tree = tree
        self.sp_tree = tree.find('p:cSld/p:spTree', NS)
        for child in list(self.sp_tree):
            props = child.find('p:nvSpPr/p:cNvPr', NS)
            if props is not None and props.get('name', '').startswith(PREFIX):
                self.sp_tree.remove(child)
        self.next_id = max(int(x.get('id', '0')) for x in tree.findall('.//p:cNvPr', NS)) + 1
        self.underlays = []
        self.overlays = []

    def add(self, name, x, y, w, h, color=None, stroke=None, line_width=1, geom='rect', dash='solid', front=False):
        assert x >= 0 and y >= 0 and w >= 0 and h >= 0 and x + w <= 1280 and y + h <= 720
        sp = ET.Element(tag('p', 'sp'))
        nv = ET.SubElement(sp, tag('p', 'nvSpPr'))
        ET.SubElement(nv, tag('p', 'cNvPr'), {'id': str(self.next_id), 'name': PREFIX + name})
        self.next_id += 1
        ET.SubElement(nv, tag('p', 'cNvSpPr'))
        ET.SubElement(nv, tag('p', 'nvPr'))
        props = ET.SubElement(sp, tag('p', 'spPr'))
        transform = ET.SubElement(props, tag('a', 'xfrm'))
        ET.SubElement(transform, tag('a', 'off'), {'x': str(round(x * EMU)), 'y': str(round(y * EMU))})
        ET.SubElement(transform, tag('a', 'ext'), {'cx': str(round(w * EMU)), 'cy': str(round(h * EMU))})
        geometry = ET.SubElement(props, tag('a', 'prstGeom'), {'prst': geom})
        adjustments = ET.SubElement(geometry, tag('a', 'avLst'))
        if geom == 'roundRect':
            ET.SubElement(adjustments, tag('a', 'gd'), {'name': 'adj', 'fmla': 'val 6500'})
        fill(props, color)
        outline = ET.SubElement(props, tag('a', 'ln'))
        fill(outline, stroke, line_width if stroke else 0, dash)
        (self.overlays if front else self.underlays).append(sp)

    def finish(self):
        insert = 2  # p:nvGrpSpPr and p:grpSpPr precede drawable shapes.
        for shape in self.underlays:
            self.sp_tree.insert(insert, shape)
            insert += 1
        for shape in self.overlays:
            ext = self.sp_tree.find('p:extLst', NS)
            self.sp_tree.insert(list(self.sp_tree).index(ext) if ext is not None else len(self.sp_tree), shape)
        return len(self.underlays) + len(self.overlays)

    def cover_logo(self):
        originals = [shape for shape in self.sp_tree.findall('p:sp', NS)
                     if shape.find('p:nvSpPr/p:cNvPr', NS).get('name', '').startswith('Aevlo original brand mark ')]
        assert len(originals) == 3, 'The cover must retain the three original editable Aevlo logo paths'
        for index, original in enumerate(originals, 1):
            clone = ET.fromstring(ET.tostring(original))
            props = clone.find('p:nvSpPr/p:cNvPr', NS)
            props.set('id', str(self.next_id))
            props.set('name', PREFIX + f'cover Aevlo logo part {index}')
            self.next_id += 1
            for child in list(props):
                props.remove(child)  # Keep creation IDs unique to the original shapes.
            transform = clone.find('p:spPr/a:xfrm', NS)
            # Center the visible path bounds, including its original SVG padding.
            transform.find('a:off', NS).set('x', str(round(1068.2375 * EMU)))
            transform.find('a:off', NS).set('y', str(round(235.75 * EMU)))
            transform.find('a:ext', NS).set('cx', str(88 * EMU))
            transform.find('a:ext', NS).set('cy', str(88 * EMU))
            self.underlays.append(clone)

def apply_slide(tree, number):
    bg = background(tree, number)
    decor = Decorations(tree)
    decor.add('top orange rail', 0, 0, 1280, 5, ORANGE)
    decor.add('left editorial rule', 24, 90 if number > 1 else 64, 3, 554 if number > 1 else 575, ORANGE)
    decor.add('pale angled corner', 1060, 6, 220, 64, 'FFE6CD', geom='parallelogram')
    decor.add('footer orange segment', 1080, 712, 200, 8, ORANGE)
    decor.add('footer peach segment', 980, 712, 100, 8, 'FFCE9D')
    decor.add('bottom left corner horizontal', 24, 702, 42, 0, stroke=ORANGE, line_width=1.5, geom='line')
    decor.add('bottom left corner vertical', 24, 680, 0, 22, stroke=ORANGE, line_width=1.5, geom='line')
    if number == 1:
        decor.add('cover orbit field', 1008, 174, 206, 206, 'FFE3C4', geom='ellipse')
        decor.add('cover outer orbit', 1025, 191, 172, 172, stroke='EFA668', line_width=1.5, geom='ellipse')
        decor.add('cover middle orbit', 1050, 216, 122, 122, stroke=ORANGE, line_width=1.75, geom='ellipse')
        decor.add('cover inner orbit', 1063, 229, 96, 96, 'FFF8EF', stroke='EFAD78', geom='ellipse')
        for i, (x, y) in enumerate([(1050, 224), (1159, 268), (1092, 345)]):
            decor.add(f'cover orbit node {i + 1}', x, y, 12, 12, ORANGE, geom='ellipse')
        decor.cover_logo()
    elif number in OPEN_SLIDES:
        decor.add('analytical board', 52, 268, 1176, 323, 'FFFFFF', stroke='EBC6A9', geom='roundRect')
        decor.add('board top left tab', 64, 263, 78, 5, ORANGE)
    elif number == 16:
        decor.add('results field', 52, 269, 1176, 185, 'FFF3E4', stroke='E7B894', geom='roundRect')
        decor.add('results top accent', 68, 260, 82, 5, ORANGE)

    panels = 0
    for shape in tree.findall('.//p:sp', NS):
        nv = shape.find('p:nvSpPr/p:cNvPr', NS)
        name = nv.get('name', '') if nv is not None else ''
        props = shape.find('p:spPr', NS)
        if not name.startswith('Panel:') or props is None:
            continue
        panels += 1
        fill(props, ['FFF1E1', 'FFFFFF', 'EFF3EE'][((panels - 1) % 3)])
        geometry = props.find('a:prstGeom', NS)
        if geometry is not None:
            geometry.set('prst', 'roundRect')
            geometry.clear()
            geometry.set('prst', 'roundRect')
            av = ET.SubElement(geometry, tag('a', 'avLst'))
            ET.SubElement(av, tag('a', 'gd'), {'name': 'adj', 'fmla': 'val 6500'})
        outline = props.find('a:ln', NS)
        if outline is None:
            outline = ET.SubElement(props, tag('a', 'ln'))
        fill(outline, BORDER, 1.25)
        transform = props.find('a:xfrm', NS)
        off, ext = transform.find('a:off', NS), transform.find('a:ext', NS)
        x, y = int(off.get('x')) / EMU, int(off.get('y')) / EMU
        w = int(ext.get('cx')) / EMU
        decor.add(f'panel {panels} orange tab', x + 18, y + 8, 42, 3, ORANGE, front=True)
        decor.add(f'panel {panels} corner dot', x + w - 15, y + 10, 5, 5, ORANGE, geom='ellipse', front=True)

    cells = 0
    for table in tree.findall('.//a:tbl', NS):
        for row_index, row in enumerate(table.findall('a:tr', NS)):
            for column_index, cell in enumerate(row.findall('a:tc', NS)):
                cells += 1
                props = cell.find('a:tcPr', NS)
                if props is None:
                    props = ET.SubElement(cell, tag('a', 'tcPr'))
                color = HEADER if row_index == 0 else 'FFEBD8' if column_index == 0 else 'FFF8F0' if row_index % 2 else 'FFFFFF'
                fill(props, color)
                for edge in ['lnL', 'lnR', 'lnT', 'lnB']:
                    line = props.find(f'a:{edge}', NS)
                    if line is None:
                        line = ET.SubElement(props, tag('a', edge))
                    fill(line, 'D98653' if row_index == 0 else BORDER, 0.75)
                # CT_TableCellProperties requires borders before the fill.
                order = ['lnL', 'lnR', 'lnT', 'lnB', 'lnTlToBr', 'lnBlToTr', 'cell3D',
                         'noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill', 'headers', 'extLst']
                rank = {tag('a', name): index for index, name in enumerate(order)}
                props[:] = sorted(props, key=lambda child: rank.get(child.tag, len(rank)))
                for text_props in cell.findall('.//a:rPr', NS) + cell.findall('.//a:defRPr', NS) + cell.findall('.//a:endParaRPr', NS):
                    fill(text_props, 'FFFFFF' if row_index == 0 else INK)
        table_props = table.find('a:tblPr', NS)
        if table_props is not None:
            table_props.set('firstRow', '1')
        frame = next(x for x in tree.findall('.//p:graphicFrame', NS) if table in list(x.iter()))
        transform = frame.find('p:xfrm', NS)
        off, ext = transform.find('a:off', NS), transform.find('a:ext', NS)
        x, y = int(off.get('x')) / EMU, int(off.get('y')) / EMU
        w, h = int(ext.get('cx')) / EMU, int(ext.get('cy')) / EMU
        decor.add('table outer fine frame', x - 8, y - 8, w + 16, h + 16, stroke='EBC6A9', line_width=0.75, geom='roundRect')
        decor.add('table orange corner top', x - 9, y - 9, 64, 0, stroke=ORANGE, line_width=2, geom='line')
        decor.add('table orange corner left', x - 9, y - 9, 0, 36, stroke=ORANGE, line_width=2, geom='line')

    if number in {6, 10, 16, 18}:
        decor.add('takeaway warm band', 52, 619, 1176, 42, 'FFEBD8', geom='roundRect')
        decor.add('takeaway left orange edge', 52, 626, 3, 27, ORANGE)
    return {'slide': number, 'background': bg, 'tableCells': cells, 'roundedPanels': panels, 'decorations': decor.finish()}

def recolor(tree):
    parents = {child: parent for parent in tree.iter() for child in parent}
    text_tags = {tag('a', x) for x in ['rPr', 'defRPr', 'endParaRPr']}
    for color in tree.findall('.//a:srgbClr', NS):
        current = color
        is_text = False
        while current in parents:
            current = parents[current]
            if current.tag in text_tags:
                is_text = True
        value = color.get('val', '').upper()
        color.set('val', (TEXT_MAP if is_text else SHAPE_MAP).get(value, value))
    for scheme in tree.findall('.//a:clrScheme', NS):
        values = {'dk1': INK, 'dk2': INK, 'lt1': 'FFFFFF', 'lt2': 'FFF1E1', 'accent1': ORANGE,
                  'accent2': 'D8E3D9', 'accent3': 'FFEBD8', 'accent4': MUTED,
                  'accent5': 'FFFFFF', 'accent6': BORDER, 'hlink': ACCENT, 'folHlink': '8C3620'}
        for item in scheme:
            key = item.tag.split('}')[-1]
            if key in values:
                item.clear()
                ET.SubElement(item, tag('a', 'srgbClr'), {'val': values[key]})

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--report', type=Path)
    args = parser.parse_args()
    original = args.source.read_bytes()
    output = io.BytesIO()
    summaries = []
    with zipfile.ZipFile(io.BytesIO(original)) as source, zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED) as target:
        for entry in source.infolist():
            raw = source.read(entry.filename)
            if entry.filename.startswith('ppt/') and entry.filename.endswith('.xml'):
                tree = ET.fromstring(raw)
                original_text = [t.text for t in tree.findall('.//a:t', NS)]
                recolor(tree)
                match = re.fullmatch(r'ppt/slides/slide(\d+)\.xml', entry.filename)
                if match:
                    summaries.append(apply_slide(tree, int(match[1])))
                assert original_text == [t.text for t in tree.findall('.//a:t', NS)], entry.filename
                raw = ET.tostring(tree, encoding='utf-8', xml_declaration=True)
            target.writestr(entry, raw)
    data = output.getvalue()
    with zipfile.ZipFile(io.BytesIO(data)) as package:
        assert package.testzip() is None
    assert len(summaries) == 20
    report = {
        'sourceSha256': hashlib.sha256(original).hexdigest(),
        'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data),
        'slides': sorted(summaries, key=lambda x: x['slide']),
        'tableCellsStyled': sum(x['tableCells'] for x in summaries),
        'editableDecorations': sum(x['decorations'] for x in summaries),
        'textPreserved': True, 'imageReviewPerformed': False,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    staged = args.output.with_suffix('.style-staged.pptx')
    staged.write_bytes(data)
    staged.replace(args.output)
    if args.report:
        args.report.write_text(json.dumps(report, indent=2), encoding='utf-8')
    print(json.dumps(report, indent=2))

if __name__ == '__main__':
    main()
