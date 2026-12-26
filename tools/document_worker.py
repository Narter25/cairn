"""One bounded Office/PDF transformation. JSON on stdin, binary output on stdout."""
import base64
import io
import json
import re
import sys
import zipfile

data = json.load(sys.stdin)
source = base64.b64decode(data.get("original", ""), validate=True)
body, kind = data["body"], data["format"]
out = io.BytesIO()
base = io.BytesIO(source) if source else None
if source and kind != "pdf":
    with zipfile.ZipFile(base) as archive:
        if len(archive.infolist()) > 3000 or sum(x.file_size for x in archive.infolist()) > 40000000:
            raise ValueError("Oversized document")
        if any("vbaproject" in name.lower() or "/embeddings/" in name.lower() for name in archive.namelist()):
            raise ValueError("Unsupported embedded object")

if kind == "docx":
    from docx import Document
    doc = Document(base)
    for line in body.splitlines():
        match = re.fullmatch(r"(#{1,4}) (.+)", line)
        if match:
            doc.add_heading(match[2], level=len(match[1]))
        else:
            doc.add_paragraph(line)
    doc.save(out)
elif kind == "xlsx":
    from openpyxl import Workbook, load_workbook
    from openpyxl.utils import column_index_from_string
    book = load_workbook(base, keep_links=False) if base else Workbook()
    sheet = book.active
    for i, line in enumerate(body.splitlines(), 1):
        fields = line.split("\t")
        address = re.fullmatch(r"([A-Z]{1,3})([1-9]\d{0,6})",fields[0]) if base and len(fields)==2 else None
        if address:
            row, col = int(address[2]), column_index_from_string(address[1])
            fields = fields[1:]
        else:
            row, col = (sheet.max_row+1 if base else i), 1
        if row>1048576 or col+len(fields)-1>16384:
            raise ValueError("Outside sheet")
        for j, field in enumerate(fields, col):
            if len(field)>32767:
                raise ValueError("Cell text too long")
            cell = sheet.cell(row,j)
            cell.value = field
            cell.data_type = 's'  # model output never becomes a spreadsheet formula
    book.save(out)
elif kind == "pptx":
    from pptx import Presentation
    from pptx.util import Pt
    import textwrap
    slides = Presentation(base)
    for section in re.split(r"(?m)^---[ \t]*$",body):
        lines = section.strip().splitlines()
        if not lines:
            continue
        title = lines[0].lstrip("# ")
        text = ([] if len(title)<=58 else [title[58:]]) + lines[1:]
        rows = [part for line in text for part in textwrap.wrap(line,62) or ['']]
        for i in range(0,max(1,len(rows)),12):
            slide = slides.slides.add_slide(slides.slide_layouts[1])
            slide.shapes.title.text = title[:58]
            box = slide.placeholders[1].text_frame
            box.text = "\n".join(rows[i:i+12])
            for para in box.paragraphs:
                para.font.size = Pt(18)
    slides.save(out)
elif kind == "pdf":
    import fitz
    doc = fitz.open(stream=source,filetype="pdf") if base else fitz.open()
    if doc.needs_pass:
        raise ValueError("Password required")
    font = fitz.Font("helv")
    y = 830
    for line in body.splitlines():
        current, width = "", 0
        for char in line.expandtabs(4)+"\n":
            advance = font.glyph_advance(ord(char))*11
            if char=="\n" or width+advance>501:
                if y>790:
                    page=doc.new_page(width=595,height=842)
                    y=51
                if current:
                    writer=fitz.TextWriter(page.rect)
                    writer.append((47,y),current,font=font,fontsize=11)
                    writer.write_text(page)
                current, width = "", 0
                y+=16
            current+=char
            width+=advance
    out.write(doc.tobytes(garbage=3,deflate=True))
else:
    raise ValueError("Unknown format")
sys.stdout.buffer.write(out.getvalue())
