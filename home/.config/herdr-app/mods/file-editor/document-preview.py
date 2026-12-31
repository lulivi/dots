"""Read-only local fallbacks. Read named XML parts in memory, never extract the archive."""
import json
import posixpath
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from zipfile import ZipFile

ROWS, COLS, SHEETS = 5000, 256, 64
LIMIT = 16 * 1024 * 1024
TEXT_LIMIT = 200000
CELL_LIMIT = 500
ODF_TEXT = "{urn:oasis:names:tc:opendocument:xmlns:text:1.0}"


class Workbook:
    def __init__(self, chars=500000):
        self.sheets = []
        self.remaining = 100000
        self.chars = chars
        self.clipped = False

    def add(self, name, records):
        if len(self.sheets) >= SHEETS or not self.remaining or not self.chars:
            self.clipped = True
            return False
        rows = []
        self.sheets.append(dict(name=name[:100], rows=rows))
        for record in records:
            if len(rows) == ROWS or not self.remaining or not self.chars:
                self.clipped = True
                break
            cells = []
            for value in record:
                if len(cells) == COLS or not self.remaining or not self.chars:
                    self.clipped = True
                    break
                value = "" if value is None else str(value)
                shown = value[:min(CELL_LIMIT, self.chars)]
                self.clipped |= len(value) != len(shown)
                self.remaining -= 1
                self.chars -= len(shown)
                cells.append(shown)
            rows.append(cells)
        return True

    def result(self):
        if not self.sheets:
            raise ValueError("No readable sheets")
        return dict(sheets=self.sheets, clipped=self.clipped)


def calamine(path):
    from python_calamine import CalamineWorkbook
    book = CalamineWorkbook.from_path(str(path))
    out = Workbook()
    for name in book.sheet_names:
        sheet = book.get_sheet_by_name(name)
        if sheet.end and (sheet.end[0] + 1) * (sheet.end[1] + 1) > 2000000:
            raise ValueError("Sheet too large")
        if not out.add(name, sheet.to_python(skip_empty_area=False)):
            break
    return out.result()


def local(name):
    return name.rsplit("}", 1)[-1]


def attr(node, name, default=""):
    return next((v for k, v in node.attrib.items() if local(k) == name), default)


def inline_text(node):
    # Expand only the separators the reader reaches. Never store runs on the XML tree.
    root = node
    stack = [(None, iter((root,)))]
    while stack:
        parent, children = stack[-1]
        node = next(children, None)
        if node is None:
            stack.pop()
            # A tail belongs after the whole subtree, outside its element.
            if parent is not None and parent is not root and parent.tail:
                yield parent.tail
            continue

        tag = local(node.tag)
        if node.tag == ODF_TEXT + "s":
            count = attr(node, "c", "1").lstrip("0") or "1"
            spaces = int(count[:4]) if count.isdecimal() else 1
            yield " " * min(CELL_LIMIT, spaces)
        elif tag == "tab" and not attr(node, "val"):  # Exclude Word tab-stop settings.
            yield "\t"
        elif tag in ("line-break", "br", "cr"):
            yield "\n"
        elif node.text:
            yield node.text
        stack.append((node, iter(node)))


def paragraphs(root):
    first = True
    for p in root.iter():
        if local(p.tag) in ("p", "h"):
            if not first:
                yield "\n"
            first = False
            yield from inline_text(p)


def bounded_text(chunks, remaining):
    pieces = []
    for chunk in chunks:
        if len(chunk) > remaining:
            pieces.append(chunk[:remaining])
            return "".join(pieces), True
        pieces.append(chunk)
        remaining -= len(chunk)
    return "".join(pieces), False


def slide_parts(xml, names):
    manifest = "ppt/presentation.xml"
    rels = "ppt/_rels/presentation.xml.rels"
    if manifest not in names or rels not in names:
        # Best effort for incomplete archives without a presentation index.
        return sorted((n for n in names if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)),
                      key=lambda n: int(re.search(r"\d+", n).group()))
    links = {r.get("Id"): r.get("Target") for r in xml(rels)
             if r.get("TargetMode") != "External" and r.get("Type", "").endswith("/slide")}
    parts = []
    for slide in xml(manifest).findall("{*}sldIdLst/{*}sldId"):
        # The plain id is numeric. The namespaced r:id points into the relationships.
        rid = next((v for k, v in slide.attrib.items() if k.endswith("}id")), None)
        target = links.get(rid)
        if target:
            part = posixpath.normpath(posixpath.join("ppt", target)).lstrip("/")
            if part.startswith("ppt/slides/") and part in names:
                parts.append(part)
    return parts


def xlsx_rows(root, strings):
    index = 0
    for row in root.findall(".//{*}sheetData/{*}row"):
        target = int(row.get("r", index + 1))
        while index < target - 1:
            yield []
            index += 1
        cells = []
        for cell in row.findall("{*}c"):
            col = 0
            for letter in re.match("[A-Z]*", cell.get("r", "")).group()[:4]:
                col = col * 26 + ord(letter) - 64
            if col > COLS:
                cells.extend([""] * (COLS + 1 - len(cells)))
                break
            cells.extend([""] * (col - 1 - len(cells)))
            fmt = cell.get("t")
            value = cell.findtext("{*}v", "")
            if fmt == "s" and value:
                value = strings[int(value)]
            elif fmt == "inlineStr":
                value = "".join(t.text or "" for t in cell.iterfind(".//{*}t"))
            elif fmt == "b":
                value = "TRUE" if value == "1" else "FALSE"
            cells.append(value)
            if len(cells) > COLS:
                break
        yield cells
        index += 1


def xlsx(xml, names):
    strings = []
    if "xl/sharedStrings.xml" in names:
        for item in xml("xl/sharedStrings.xml").findall("{*}si"):
            strings.append("".join(t.text or "" for t in item.iterfind(".//{*}t")))
    links = {r.get("Id"): r.get("Target") for r in xml("xl/_rels/workbook.xml.rels")
             if r.get("TargetMode") != "External"}
    out = Workbook()
    for sheet in xml("xl/workbook.xml").findall(".//{*}sheet"):
        target = links.get(attr(sheet, "id"), "")
        part = posixpath.normpath(posixpath.join("xl", target)).lstrip("/")
        if part.startswith("xl/worksheets/"):
            if not out.add(sheet.get("name", "Sheet"), xlsx_rows(xml(part), strings)):
                break
    return out.result()


def ods_rows(table, book):
    blanks = 0
    for row in table.iterfind(".//{*}table-row"):
        if not book.chars:
            book.clipped = True
            return
        repeat = max(1, int(attr(row, "number-rows-repeated", 1)))
        cells = []
        # Workbook.add charges the finished row, including repeated rows. While
        # building this one, reserve its repeated cells against the same budget.
        remaining = book.chars
        for cell in row:
            if local(cell.tag) not in ("table-cell", "covered-table-cell"):
                continue
            if remaining <= 0:
                book.clipped = True
                break
            count = max(1, int(attr(cell, "number-columns-repeated", 1)))
            limit = min(CELL_LIMIT, remaining)
            value, clipped = bounded_text(paragraphs(cell), limit)
            if not value:
                value, clipped = bounded_text([attr(cell, "value")], limit)
            book.clipped |= clipped
            copies = min(count, COLS + 1 - len(cells))
            cells.extend([value] * copies)
            remaining -= len(value) * copies
            if len(cells) > COLS:
                break
        while cells and not cells[-1]:
            cells.pop()
        if not cells:
            blanks += repeat
            continue
        for _ in range(blanks):
            yield []
        blanks = 0
        for _ in range(repeat):
            yield cells


def portable(path):
    with ZipFile(path) as archive:
        remaining = LIMIT

        def xml(name):
            nonlocal remaining
            if archive.getinfo(name).file_size > remaining:
                raise ValueError("XML too large")
            data = archive.read(name)
            remaining -= len(data)
            if b"<!DOCTYPE" in data or b"\0" in data:
                raise ValueError("Unsupported XML")
            return ET.fromstring(data)

        if path.suffix == ".xlsx":
            return xlsx(xml, archive.namelist())
        if path.suffix == ".ods":
            out = Workbook(chars=TEXT_LIMIT)
            for table in xml("content.xml").findall(".//{*}spreadsheet/{*}table"):
                if not out.add(attr(table, "name", "Sheet"), ods_rows(table, out)):
                    break
            return out.result()
        if path.suffix == ".pptx":
            parts = slide_parts(xml, set(archive.namelist()))
        else:
            parts = ["word/document.xml" if path.suffix == ".docx" else "content.xml"]

        def chunks():
            for index, name in enumerate(parts):
                if index:
                    yield "\n\n"
                yield from paragraphs(xml(name))

        text, clipped = bounded_text(chunks(), TEXT_LIMIT)
        if not clipped:
            text = text.strip()
        if not text:
            raise ValueError("No readable text")
        return dict(plain=text, clipped=clipped)


if __name__ == "__main__":
    reader = calamine if sys.argv[1] == "calamine" else portable
    print(json.dumps(reader(Path(sys.argv[2]))))
