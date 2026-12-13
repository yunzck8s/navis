---
name: cowork-workspace
description: Navigate the Navis Cowork session workspace (uploads/, outputs/, mnt/), respect ro/rw/rwd folder mount guards, handle delete-block approvals, and produce clean user-viewable deliverables.
tier: core
category: workspace
version: "1.0.0"
---

# Cowork Workspace & Deliverables

Use this skill whenever operating inside a Navis Cowork session (Micro-VM or consented Local Sandbox mode) so files, mounted folders, and user-facing deliverables stay predictable and safe.

## Session Directory Layout

Every Cowork session provides a dedicated root directory (`/sessions/<session-id>` inside the Micro-VM, or the session root in Local Sandbox mode):

| Path | Purpose | Mutability |
| --- | --- | --- |
| `uploads/` | User-attached input files (logs, YAML, CSV, screenshots) | Treat as read-only input |
| `outputs/` | Final deliverables surfaced in the Cowork Outputs pane (`navis-file://`) | Read / write (put final artifacts here) |
| `mnt/<alias>/` | Host folders mounted via Plan9 (Windows) or VirtioFS (macOS) behind `navis-fsguard` | Enforced per mount: `ro`, `rw`, `rwd`, or `off` |
| `tmp/` | Scratch scripts, intermediate artifacts, caches | Read / write / delete (never surfaced as deliverables) |

See [references/workspace-contract.md](references/workspace-contract.md) for the full permission matrix, VM-to-host path translation rules, and `hidefs` masking behavior.

## Respecting Folder Mount Permissions (`ro` / `rw` / `rwd`)

Navis wraps every host folder mounted under `mnt/<alias>/` with `navis-fsguard`:

1. **`ro` (Read-Only)**: Read and analyze files only. If the user asks for edits or reports, write the new output into `outputs/` instead of attempting to modify `mnt/<alias>/`.
2. **`rw` (Write Without Delete — default writable mode)**: You may create new files and edit existing files, but **unlink, rmdir, and destructive overwrite-by-rename are blocked with `EACCES`** and emit `fs_delete_blocked`.
   - **When a delete is blocked**: Stop immediately. Do NOT try to work around it (e.g., do not truncate files to 0 bytes as a stealth delete).
   - Explain clearly which exact path(s) need removal and why, so the user can approve an explicit `rw -> rwd` upgrade in the Cowork HITL approval card.
3. **`rwd` (Read / Write / Delete)**: Explicitly granted by the user. Keep deletions surgical and list every deleted path in your summary.
4. **`off` (Unmounted)**: Folder is detached and inaccessible.

## Sensitive Path Masking (`hidefs`)

By default, `navis-fsguard` hides high-risk credential and repository-metadata paths inside mounted folders (such as `.env`, `*.pem`, `*.key`, `id_rsa`, and `.git/` unless explicitly exposed). Never ask the user to paste raw secrets into `outputs/` or logs; reference secret names/keys rather than values.

## Producing User-Viewable Deliverables in `outputs/`

1. **Always place final user artifacts in `outputs/`**, not `tmp/` or hidden dotfiles.
2. **Use clear, descriptive filenames** (e.g., `2026-12-13-api-outage-postmortem.docx`, `prod-cluster-audit.xlsx`, `triage-summary.md`). Avoid spaces and special characters.
3. **Prefer preview-friendly formats**: `.md`, `.html`, `.pdf`, `.docx`, `.xlsx`, `.csv`, `.json`, `.svg`, `.png`.
4. **Verify before announcing**: Confirm each file in `outputs/` exists, is non-empty, and parses cleanly (for JSON/CSV/DOCX/XLSX/PDF).
5. **Report clearly in chat**: Give a concise executive summary first, followed by the list of files created in `outputs/` with a one-line description of each artifact.
