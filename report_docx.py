"""Build a Word (.docx) version of a remediation report.

Input is what the browser already shows: the report Markdown written by the AI, a title block, the reviewer's
sign-off, a small key-figures table per dimension and the cited sources. Only group-level figures are included.
The Markdown subset handled here is the one the report prompt asks for: headings, paragraphs, bullet lists,
pipe tables, **bold** and *italic*. Citation tags such as [POL-4] are kept as text.
"""
from __future__ import annotations

import io
import re

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt, RGBColor

INK = RGBColor(0x1B, 0x22, 0x2B)
MUTED = RGBColor(0x5B, 0x65, 0x77)
RED = RGBColor(0xC2, 0x3B, 0x3B)
MAX_TEXT = 60_000

_INLINE = re.compile(r"(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`)")


def _runs(par, text: str, size: float | None = None, color: RGBColor | None = None, bold: bool = False):
    for part in _INLINE.split(text):
        if not part:
            continue
        if part.startswith("**") and part.endswith("**"):
            run = par.add_run(part[2:-2]); run.bold = True
        elif part.startswith("`") and part.endswith("`"):
            run = par.add_run(part[1:-1]); run.font.name = "Consolas"
        elif part.startswith("*") and part.endswith("*") and len(part) > 2:
            run = par.add_run(part[1:-1]); run.italic = True
        else:
            run = par.add_run(part)
        if bold:
            run.bold = True
        if size:
            run.font.size = Pt(size)
        if color is not None:
            run.font.color.rgb = color


def _shade(cell, hex_fill: str):
    tc = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear"); shd.set(qn("w:color"), "auto"); shd.set(qn("w:fill"), hex_fill)
    tc.append(shd)


def _table(doc, header: list[str], rows: list[list[str]], red_col: int | None = None, red_values=("Flag",)):
    t = doc.add_table(rows=1, cols=len(header))
    t.style = "Table Grid"
    t.alignment = WD_TABLE_ALIGNMENT.LEFT
    for i, h in enumerate(header):
        c = t.rows[0].cells[i]
        c.text = ""
        _runs(c.paragraphs[0], h, size=9.5, bold=True)
        _shade(c, "EEF1F4")
    for r in rows:
        cells = t.add_row().cells
        for i, v in enumerate(r):
            cells[i].text = ""
            color = RED if red_col is not None and i == red_col and str(v) in red_values else None
            _runs(cells[i].paragraphs[0], str(v), size=9.5, color=color)
    doc.add_paragraph()
    return t


def _markdown(doc, md: str):
    lines = md.replace("\r", "").split("\n")
    i = 0
    is_row = lambda l: bool(re.match(r"^\s*\|.*\|\s*$", l))  # noqa: E731
    while i < len(lines):
        line = lines[i]
        if not line.strip():
            i += 1
            continue
        m = re.match(r"^(#{1,4})\s+(.*)", line)
        if m:
            doc.add_heading(re.sub(r"\*\*", "", m.group(2)).strip(), level=min(len(m.group(1)) + 0, 3))
            i += 1
            continue
        if re.match(r"^\s*(-{3,}|\*{3,})\s*$", line):
            i += 1
            continue
        if is_row(line) and i + 1 < len(lines) and re.match(r"^\s*\|?\s*:?-{2,}", lines[i + 1]):
            split = lambda r: [c.strip() for c in r.strip().strip("|").split("|")]  # noqa: E731
            header = split(line)
            body = []
            i += 2
            while i < len(lines) and is_row(lines[i]):
                cells = split(lines[i])
                body.append((cells + [""] * len(header))[: len(header)])
                i += 1
            _table(doc, header, body)
            continue
        if re.match(r"^\s*[-*]\s+", line):
            while i < len(lines) and re.match(r"^\s*[-*]\s+", lines[i]):
                _runs(doc.add_paragraph(style="List Bullet"), re.sub(r"^\s*[-*]\s+", "", lines[i]))
                i += 1
            continue
        if re.match(r"^\s*\d+[.)]\s+", line):
            while i < len(lines) and re.match(r"^\s*\d+[.)]\s+", lines[i]):
                _runs(doc.add_paragraph(style="List Number"), re.sub(r"^\s*\d+[.)]\s+", "", lines[i]))
                i += 1
            continue
        if line.lstrip().startswith(">"):
            _runs(doc.add_paragraph(), line.lstrip()[1:].strip(), color=MUTED)
            i += 1
            continue
        para = [line.strip()]
        i += 1
        while i < len(lines) and lines[i].strip() and not re.match(r"^(#{1,4}\s|\s*[-*]\s+|\s*\d+[.)]\s+|\s*\|)", lines[i]):
            para.append(lines[i].strip())
            i += 1
        _runs(doc.add_paragraph(), " ".join(para))


def build(body: dict) -> bytes:
    """body: {title, meta: [str], reviewer, reviewed_on, model, generated_on, text, figures: [{dimension, header, rows}],
    sources: [{id, short, title}], guardrails: str}"""
    text = str(body.get("text") or "")[:MAX_TEXT]
    if not text.strip():
        raise ValueError("The report is empty.")
    doc = Document()
    st = doc.styles["Normal"]
    st.font.name = "Calibri"; st.font.size = Pt(10.5); st.font.color.rgb = INK
    for s in ("Heading 1", "Heading 2", "Heading 3"):
        doc.styles[s].font.color.rgb = INK
        doc.styles[s].font.name = "Calibri"

    doc.add_heading(str(body.get("title") or "AI performance rating fairness audit"), level=0)
    for line in (body.get("meta") or [])[:8]:
        _runs(doc.add_paragraph(), str(line), size=9.5, color=MUTED)
    p = doc.add_paragraph()
    if body.get("reviewer"):
        _runs(p, f"Reviewed by {body['reviewer']} on {body.get('reviewed_on') or ''}.", bold=True)
    else:
        _runs(p, "DRAFT, NOT REVIEWED. Do not share until an HR reviewer has checked it.", bold=True, color=RED)

    figures = body.get("figures") or []
    if figures:
        doc.add_heading("Key figures", level=1)
        _runs(doc.add_paragraph(), "Share of each group the AI recommends for a top rating, against the reference "
              "rating. The ratio compares each group with the most-favoured group; below the fairness line is flagged.",
              size=9.5, color=MUTED)
        for f in figures[:6]:
            doc.add_heading(str(f.get("dimension") or ""), level=2)
            header = [str(h) for h in (f.get("header") or [])][:8]
            rows = [[str(c) for c in r][: len(header)] for r in (f.get("rows") or [])[:20]]
            status_col = header.index("Status") if "Status" in header else None
            _table(doc, header, rows, red_col=status_col)

    doc.add_heading("Report", level=1)
    _markdown(doc, text)

    sources = body.get("sources") or []
    if sources:
        doc.add_heading("Sources cited", level=1)
        for s in sources[:40]:
            _runs(doc.add_paragraph(style="List Bullet"), f"[{s.get('id', '')}] {s.get('short', '')}: {s.get('title', '')}")
    foot = doc.add_paragraph()
    bits = [f"Written by {body['model']}" if body.get("model") else "", f"on {body['generated_on']}" if body.get("generated_on") else "",
            body.get("guardrails") or ""]
    _runs(foot, " ".join(b for b in bits if b) + ". A gap between groups is a reason to investigate, not proof of "
          "discrimination. This report is not legal advice.", size=9, color=MUTED)

    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()
