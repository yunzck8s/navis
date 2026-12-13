#!/usr/bin/env python3
"""Generate a formatted incident postmortem .docx report from a JSON specification."""

import argparse
import json
from pathlib import Path
from typing import Any

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Inches, Pt, RGBColor

NAVY_HEX = "1E293B"
ZEBRA_HEX = "F8FAFC"
BORDER_HEX = "CBD5E1"
ACCENT_RGB = RGBColor(0x25, 0x63, 0xEB)
NAVY_RGB = RGBColor(0x1E, 0x29, 0x3B)
SLATE_RGB = RGBColor(0x33, 0x41, 0x55)
MUTED_RGB = RGBColor(0x64, 0x74, 0x8B)
WHITE_RGB = RGBColor(0xFF, 0xFF, 0xFF)


def shade_cell(cell: Any, fill_hex: str) -> None:
    shading = parse_xml(f'<w:shd {nsdecls("w")} w:fill="{fill_hex}"/>')
    cell._tc.get_or_add_tcPr().append(shading)


def set_cell_margins(cell: Any, top: int = 80, bottom: int = 80, left: int = 120, right: int = 120) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    tc_mar = OxmlElement("w:tcMar")
    for side, val in (("top", top), ("bottom", bottom), ("left", left), ("right", right)):
        node = OxmlElement(f"w:{side}")
        node.set(qn("w:w"), str(val))
        node.set(qn("w:type"), "dxa")
        tc_mar.append(node)
    tc_pr.append(tc_mar)


def style_table(table: Any, headers: list[str], rows: list[list[str]]) -> None:
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.style = "Table Grid"

    hdr_cells = table.rows[0].cells
    for idx, label in enumerate(headers):
        cell = hdr_cells[idx]
        shade_cell(cell, NAVY_HEX)
        set_cell_margins(cell)
        p = cell.paragraphs[0]
        run = p.add_run(label)
        run.bold = True
        run.font.size = Pt(9.5)
        run.font.color.rgb = WHITE_RGB

    for r_idx, row_vals in enumerate(rows):
        row_cells = table.add_row().cells
        fill = ZEBRA_HEX if r_idx % 2 == 1 else "FFFFFF"
        for c_idx, val in enumerate(row_vals):
            cell = row_cells[c_idx]
            shade_cell(cell, fill)
            set_cell_margins(cell)
            p = cell.paragraphs[0]
            run = p.add_run(str(val))
            run.font.size = Pt(9.5)
            run.font.color.rgb = SLATE_RGB


def add_section_heading(doc: Document, title: str) -> None:
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(14)
    p.paragraph_format.space_after = Pt(4)
    run = p.add_run(title)
    run.bold = True
    run.font.size = Pt(13)
    run.font.color.rgb = ACCENT_RGB


def build_postmortem(spec: dict[str, Any], output_path: Path) -> None:
    doc = Document()

    for section in doc.sections:
        section.top_margin = Inches(0.75)
        section.bottom_margin = Inches(0.75)
        section.left_margin = Inches(0.75)
        section.right_margin = Inches(0.75)

    normal = doc.styles["Normal"]
    normal.font.name = "Calibri"
    normal.font.size = Pt(10.5)
    normal.font.color.rgb = SLATE_RGB

    incident_id = spec.get("incident_id", "INC-UNKNOWN")
    title = spec.get("title", "Incident Postmortem")

    title_p = doc.add_paragraph()
    title_p.paragraph_format.space_after = Pt(2)
    t_run = title_p.add_run(f"{incident_id}: {title}")
    t_run.bold = True
    t_run.font.size = Pt(18)
    t_run.font.color.rgb = NAVY_RGB

    sub_p = doc.add_paragraph()
    sub_p.paragraph_format.space_after = Pt(10)
    sub_run = sub_p.add_run(
        f"Severity: {spec.get('severity', 'SEV-3')}  |  Status: {spec.get('status', 'Investigating')}  |  Owner: {spec.get('owner', 'SRE')}"
    )
    sub_run.font.size = Pt(10)
    sub_run.font.color.rgb = MUTED_RGB

    services = ", ".join(spec.get("affected_services", [])) or "N/A"
    meta_rows = [
        ["Started (UTC)", spec.get("started_at", "N/A"), "Resolved (UTC)", spec.get("resolved_at", "Ongoing")],
        ["Duration", spec.get("duration", "N/A"), "Affected Services", services],
    ]
    meta_table = doc.add_table(rows=1, cols=4)
    style_table(meta_table, ["Field", "Value", "Field", "Value"], meta_rows)

    add_section_heading(doc, "1. Executive Summary")
    doc.add_paragraph(spec.get("executive_summary", "No summary provided."))

    add_section_heading(doc, "2. Root Cause Analysis")
    doc.add_paragraph(spec.get("root_cause", "Root cause under investigation."))

    five_whys = spec.get("five_whys", [])
    if five_whys:
        p = doc.add_paragraph()
        p.paragraph_format.space_before = Pt(6)
        r = p.add_run("Causal Chain (5 Whys):")
        r.bold = True
        for idx, why in enumerate(five_whys, start=1):
            doc.add_paragraph(f"{idx}. {why}", style="List Number")

    add_section_heading(doc, "3. Incident Timeline (UTC)")
    timeline = spec.get("timeline", [])
    t_rows = [
        [item.get("time", ""), item.get("actor", ""), item.get("event", "")]
        for item in timeline
    ] or [["N/A", "N/A", "No timeline events recorded"]]
    timeline_table = doc.add_table(rows=1, cols=3)
    style_table(timeline_table, ["Timestamp (UTC)", "Actor / System", "Event"], t_rows)

    add_section_heading(doc, "4. Remediation & Follow-Up Action Items")
    actions = spec.get("action_items", [])
    a_rows = [
        [
            item.get("priority", "P2"),
            item.get("action", ""),
            item.get("owner", "Unassigned"),
            item.get("due", "TBD"),
            item.get("status", "Open"),
        ]
        for item in actions
    ] or [["P2", "Define follow-up preventive actions", "TBD", "TBD", "Open"]]
    actions_table = doc.add_table(rows=1, cols=5)
    style_table(actions_table, ["Priority", "Action Item", "Owner", "Target Date", "Status"], a_rows)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(output_path))


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate formatted incident postmortem .docx")
    parser.add_argument("--input", required=True, help="Path to incident JSON file")
    parser.add_argument("--output", required=True, help="Destination .docx path (e.g. outputs/postmortem.docx)")
    args = parser.parse_args()

    spec = json.loads(Path(args.input).read_text(encoding="utf-8"))
    out = Path(args.output)
    build_postmortem(spec, out)
    print(f"Generated postmortem report: {out}")


if __name__ == "__main__":
    main()
