# AGENTS.md

## Workspace Map

- **Active stack**: `apps/desktop/` (Electron + React 19), `packages/` (`ipc-contract`, `navis-native`), `services/` (Go daemon, Windows service, guestd, fsguard).
- **Retired archive**: root `frontend/`, `internal/`, `main.go`, `Taskfile.yml` belong to the old Wails v3 prototype. Scope searches (`rg` / `git grep`) to active paths unless investigating legacy code.

## Unwritten Conventions

- **Go sidecar freshness**: after editing `services/**/*.go`, run `npm run build:go` to refresh `services/bin/navis-ops-daemon(.exe)` (`npm run check` and pre-commit enforce this).
- **Windows PowerShell 5.1**: search with `rg` or `git grep` (use `rg --no-ignore` inside `.cache/`); pipe multi-line Node scripts via single-quoted here-string `@' ... '@ | node -`.
- **Runtime diagnostics**: dev logs tee to `.cache/logs/dev.log`; inspect the latest Cowork session with `npm run inspect:session`.

## Context Pointers

- Cross-process architecture & wire contracts → `docs/architecture.md`, `docs/adr/0001-electron-cowork-stack.md`
- Aligning UX/protocol with Claude Desktop or Codex → dispatch a read-only `research` subagent first; read `docs/references/claude-desktop-map.md` and search `.cache/claude-desktop-*/` (`npm run sync:claude-ref` + `rg --no-ignore`)
- Reviewing diffs → `CODING_STANDARDS.md`
- GitHub Issues or triage (`yunzck8s/navis`) → `docs/agents/issue-tracker.md`, `docs/agents/triage-labels.md`
- Domain vocabulary / ADR changes → `docs/agents/domain.md` (`GLOSSARY.md` does not exist yet; create lazily via `/domain-modeling`)
