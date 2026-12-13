---
name: ops-report-docx-xlsx
description: Generate formatted incident postmortems (.docx), audit workbooks (.xlsx), and executive briefs (.pdf) in outputs/ using the Micro-VM Python document toolchain.
tier: core
category: reporting
version: "1.0.0"
---

# Operations Reports (`DOCX` / `XLSX` / `PDF`)

Use this skill to turn raw operational evidence (cluster states, host diagnostics, incident timelines, cost/capacity tables) into polished, stakeholder-ready documents saved inside `outputs/`.

## Pre-Installed Micro-VM Toolchain

The Navis Micro-VM `rootfs` ships with Python 3 and:
- `python-docx` — formatted Word documents (`.docx`)
- `openpyxl` — multi-sheet Excel workbooks (`.xlsx`) with live formulas & styling
- `reportlab` — crisp vector PDFs (`.pdf`)
- `pypdf` — PDF verification, page counts, text extraction, merging
- `pyyaml` — reading K8s manifests and structured configs

If `FULL_OFFICE=1` is enabled in the VM bundle, `libreoffice --headless --convert-to pdf` and `pdftoppm` (`poppler-utils`) are also available for visual layout inspection.

See [references/report-schemas.md](references/report-schemas.md) for JSON input schemas and visual style tokens.

## Deliverable 1: Incident Postmortem (`.docx`)

Use [scripts/generate_postmortem_docx.py](scripts/generate_postmortem_docx.py) (or adapt it in `tmp/`) to generate a consistent, executive-ready `.docx` in `outputs/`:

```bash
python3 skills/ops-report-docx-xlsx/scripts/generate_postmortem_docx.py \
  --input tmp/incident.json \
  --output outputs/2026-12-13-incident-postmortem.docx
```

Required sections for every incident postmortem:
1. **Header & Metadata Table**: Incident ID, Severity (`SEV-1`..`SEV-4`), Status, Start/End UTC, Duration, Affected Services, Incident Commander.
2. **Executive Summary**: 3-5 sentence plain-English impact, root cause, and current resolution status.
3. **Chronological Timeline Table**: UTC timestamp, Actor/System, Event/Action.
4. **Root Cause Analysis (5 Whys)**: Evidence-backed causal chain, never blameful.
5. **Remediation & Action Items Table**: Action, Priority (`P0`/`P1`/`P2`), Owner, Target Date, Status.

## Deliverable 2: Operational / Compliance Audit Workbook (`.xlsx`)

Use [scripts/generate_audit_xlsx.py](scripts/generate_audit_xlsx.py) to produce a clean multi-sheet `.xlsx` in `outputs/`:

```bash
python3 skills/ops-report-docx-xlsx/scripts/generate_audit_xlsx.py \
  --input tmp/audit.json \
  --output outputs/2026-12-13-ops-audit.xlsx
```

Excel quality standards:
- **Sheet 1 (`Summary`)**: Dynamic Excel formulas (`COUNTIF`, `COUNTA`) calculating total findings by severity (`Critical`, `High`, `Medium`, `Low`) and open vs resolved counts — never hardcode derived totals when formulas apply.
- **Sheet 2 (`Findings`)**: Frozen header row (`A2`), autofilter enabled, severity color badges, wrapped evidence/remediation cells, auto-fitted column widths.
- **Sheet 3 (`Inventory`)**: Audited hosts/clusters/namespaces with status and timestamps.

## Deliverable 3: Executive Brief (`.pdf`)

Generate vector PDFs with `reportlab.platypus` (`SimpleDocTemplate`, `Paragraph`, `Table`, `Spacer`):
- Standard Letter or A4 margins (`54pt` / `0.75 in`), clean sans-serif hierarchy (`Helvetica-Bold` headings, `Helvetica` 10pt body, muted slate header/footer with page numbers).
- Tables with repeated header rows (`repeatRows=1`), subtle gridlines, and alternating row fill (`#F8FAFC`).

## Mandatory Verification Before Presenting

Before telling the user a report is ready:
1. Confirm the output file is inside `outputs/` and non-empty.
2. Read the file back programmatically to verify zero corruption:
   - `.docx`: `python3 -c "import docx; d=docx.Document('outputs/...'); print(len(d.paragraphs), len(d.tables))"`
   - `.xlsx`: `python3 -c "import openpyxl; wb=openpyxl.load_workbook('outputs/...'); print(wb.sheetnames)"`
   - `.pdf`: `python3 -c "import pypdf; r=pypdf.PdfReader('outputs/...'); print(len(r.pages))"`
3. Confirm no raw credentials, API keys, or unredacted private keys leaked into the document.
