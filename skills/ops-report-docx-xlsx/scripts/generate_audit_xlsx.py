#!/usr/bin/env python3
"""Generate a formatted multi-sheet operational audit workbook (.xlsx) with live Excel formulas."""

import argparse
import json
from pathlib import Path
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

HEADER_FILL = PatternFill("solid", fgColor="1E293B")
HEADER_FONT = Font(name="Calibri", size=10.5, bold=True, color="FFFFFF")
TITLE_FONT = Font(name="Calibri", size=14, bold=True, color="1E293B")
SUBTITLE_FONT = Font(name="Calibri", size=10, color="64748B")
BODY_FONT = Font(name="Calibri", size=10, color="334155")
BOLD_FONT = Font(name="Calibri", size=10, bold=True, color="1E293B")
ZEBRA_FILL = PatternFill("solid", fgColor="F8FAFC")

THIN_BORDER = Border(
    left=Side(style="thin", color="CBD5E1"),
    right=Side(style="thin", color="CBD5E1"),
    top=Side(style="thin", color="CBD5E1"),
    bottom=Side(style="thin", color="CBD5E1"),
)

SEVERITY_STYLES = {
    "critical": (PatternFill("solid", fgColor="FEE2E2"), Font(name="Calibri", size=10, bold=True, color="991B1B")),
    "high": (PatternFill("solid", fgColor="FFEDD5"), Font(name="Calibri", size=10, bold=True, color="9A3412")),
    "medium": (PatternFill("solid", fgColor="FEF3C7"), Font(name="Calibri", size=10, bold=True, color="92400E")),
    "low": (PatternFill("solid", fgColor="DCFCE7"), Font(name="Calibri", size=10, bold=True, color="166534")),
}


def auto_fit_columns(ws: Any, min_width: int = 12, max_width: int = 48) -> None:
    for col_idx, column_cells in enumerate(ws.columns, start=1):
        longest = min_width
        for cell in column_cells:
            val = "" if cell.value is None else str(cell.value)
            if val.startswith("="):
                continue
            for line in val.splitlines():
                longest = max(longest, len(line) + 3)
        ws.column_dimensions[get_column_letter(col_idx)].width = min(longest, max_width)


def build_audit_workbook(spec: dict[str, Any], output_path: Path) -> None:
    wb = Workbook()

    # Sheet 1: Summary (formula-driven KPIs)
    ws_summary = wb.active
    ws_summary.title = "Summary"
    ws_summary["A1"] = spec.get("title", "Operational Audit Report")
    ws_summary["A1"].font = TITLE_FONT
    ws_summary["A2"] = f"Scope: {spec.get('scope', 'N/A')}  |  Generated: {spec.get('generated_at', 'N/A')}"
    ws_summary["A2"].font = SUBTITLE_FONT

    kpi_headers = ["Metric", "Count"]
    for c_idx, h in enumerate(kpi_headers, start=1):
        cell = ws_summary.cell(row=4, column=c_idx, value=h)
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.border = THIN_BORDER

    kpi_rows = [
        ("Total Findings", '=COUNTA(Findings!A2:A1000)'),
        ("Critical", '=COUNTIF(Findings!B2:B1000,"Critical")'),
        ("High", '=COUNTIF(Findings!B2:B1000,"High")'),
        ("Medium", '=COUNTIF(Findings!B2:B1000,"Medium")'),
        ("Low", '=COUNTIF(Findings!B2:B1000,"Low")'),
        ("Open Findings", '=COUNTIF(Findings!G2:G1000,"Open")'),
        ("Inventory Assets Audited", '=COUNTA(Inventory!A2:A1000)'),
    ]
    for offset, (label, formula) in enumerate(kpi_rows, start=5):
        lbl_cell = ws_summary.cell(row=offset, column=1, value=label)
        val_cell = ws_summary.cell(row=offset, column=2, value=formula)
        lbl_cell.font = BOLD_FONT
        val_cell.font = BODY_FONT
        val_cell.alignment = Alignment(horizontal="right")
        lbl_cell.border = THIN_BORDER
        val_cell.border = THIN_BORDER
        if offset % 2 == 0:
            lbl_cell.fill = ZEBRA_FILL
            val_cell.fill = ZEBRA_FILL

    ws_summary.column_dimensions["A"].width = 30
    ws_summary.column_dimensions["B"].width = 16

    # Sheet 2: Findings
    ws_findings = wb.create_sheet("Findings")
    finding_headers = ["ID", "Severity", "Category", "Target", "Summary", "Remediation", "Status"]
    for c_idx, h in enumerate(finding_headers, start=1):
        cell = ws_findings.cell(row=1, column=c_idx, value=h)
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.border = THIN_BORDER

    findings = spec.get("findings", [])
    for r_idx, item in enumerate(findings, start=2):
        vals = [
            item.get("id", f"AUD-{r_idx - 1:03d}"),
            item.get("severity", "Medium"),
            item.get("category", "General"),
            item.get("target", ""),
            item.get("summary", ""),
            item.get("remediation", ""),
            item.get("status", "Open"),
        ]
        for c_idx, val in enumerate(vals, start=1):
            cell = ws_findings.cell(row=r_idx, column=c_idx, value=val)
            cell.font = BODY_FONT
            cell.border = THIN_BORDER
            cell.alignment = Alignment(vertical="top", wrap_text=c_idx in (5, 6))
            if r_idx % 2 == 1:
                cell.fill = ZEBRA_FILL
            if c_idx == 2:
                sev_style = SEVERITY_STYLES.get(str(val).strip().lower())
                if sev_style:
                    cell.fill, cell.font = sev_style
                    cell.alignment = Alignment(horizontal="center", vertical="top")

    ws_findings.freeze_panes = "A2"
    ws_findings.auto_filter.ref = f"A1:G{max(2, len(findings) + 1)}"
    auto_fit_columns(ws_findings)

    # Sheet 3: Inventory
    ws_inv = wb.create_sheet("Inventory")
    inv_headers = ["Name", "Type", "Version", "Status", "Notes"]
    for c_idx, h in enumerate(inv_headers, start=1):
        cell = ws_inv.cell(row=1, column=c_idx, value=h)
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.border = THIN_BORDER

    inventory = spec.get("inventory", [])
    for r_idx, item in enumerate(inventory, start=2):
        vals = [
            item.get("name", ""),
            item.get("type", ""),
            item.get("version", ""),
            item.get("status", ""),
            item.get("notes", ""),
        ]
        for c_idx, val in enumerate(vals, start=1):
            cell = ws_inv.cell(row=r_idx, column=c_idx, value=val)
            cell.font = BODY_FONT
            cell.border = THIN_BORDER
            cell.alignment = Alignment(vertical="top", wrap_text=c_idx == 5)
            if r_idx % 2 == 1:
                cell.fill = ZEBRA_FILL

    ws_inv.freeze_panes = "A2"
    ws_inv.auto_filter.ref = f"A1:E{max(2, len(inventory) + 1)}"
    auto_fit_columns(ws_inv)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    wb.save(str(output_path))


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate formatted operational audit workbook (.xlsx)")
    parser.add_argument("--input", required=True, help="Path to audit JSON file")
    parser.add_argument("--output", required=True, help="Destination .xlsx path (e.g. outputs/audit.xlsx)")
    args = parser.parse_args()

    spec = json.loads(Path(args.input).read_text(encoding="utf-8"))
    out = Path(args.output)
    build_audit_workbook(spec, out)
    print(f"Generated audit workbook: {out}")


if __name__ == "__main__":
    main()
