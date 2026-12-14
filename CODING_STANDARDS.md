# Coding Standards

Review-stage judgement criteria for `navis`. Mechanical syntax, unused symbols, duplicate CSS, type checks, Go vet, and mock-tool bans are enforced deterministically by `npm run check` and do not need manual policing here.

## Streaming UI Lifecycle

- Bind `TurnStatus` / work-group active state to the **turn** lifecycle (`session.status`), not single-entry `streaming` or `running` flags, so gaps between consecutive tool calls never collapse/re-expand or flicker.
- Keep `PendingTurnStatus` and `TurnStatusGroup` mutually exclusive in the timeline (`lastBlock?.kind !== "work_group"`).

## Overlays & Popovers

- Scope outside-click dismissal strictly to the active popover and its trigger `ref` — never treat an enclosing toolbar or composer container as "inside" the popover.
- Match Claude Desktop compact popover density; avoid full-width or unrequested visual dividers.

## Preload & HMR Resilience

- Every new method added to `NavisPreloadApi` (`packages/ipc-contract`) must have a matching fallback implementation in `apps/desktop/src/renderer/src/lib/navisClient.ts` (`noopFallback`) so Vite HMR against an older Electron preload never throws synchronously during bootstrap.

## Cross-Layer Parity

- Changes to `packages/ipc-contract` channels or schemas must verify both `main`/`preload`/`renderer` consumers and any matching Go endpoints in `services/ops-daemon`.
- Any edit to `services/ops-daemon` or `services/pkg/vmproto` requires refreshing `services/bin/navis-ops-daemon(.exe)` via `npm run build:go`.

## Module Cohesion Checkpoint

- When adding features to or heavily modifying a file past ~600 lines (e.g., `SettingsModal.tsx`, `coworkManager.ts`, `TurnStatus.tsx`), evaluate extracting a focused module along responsibility boundaries rather than compounding an existing monolith.

## Security & ADR-0001 Boundaries

- Never scrape, extract, or proxy third-party OAuth tokens for subscription tracks; use official CLI login status directly.
- Production MCP tools (`services/ops-daemon/internal/mcp/` and `apps/desktop/src/main/internalMcp/`) must operate exclusively on real workspace/session state — zero mock tools or fabricated responses.
