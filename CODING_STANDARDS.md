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

## Security, Pi 1.10.0 Runtime & ADR-0001–0004 Boundaries

- **Zero real credentials in Agent Worker or Micro-VM (ADR-0001 / R03 / R04)**: `agentRuntimeWorker` must be forked with a minimal allowlisted `env` that strips host LLM credentials and any credentialed proxy URLs across case variants (`NO_PROXY` always preserves loopback). Worker and Linux Micro-VM must only receive 256-bit `ops-daemon` Lease Tokens (`navis-local-no-key` is permitted solely for keyless local model endpoints and must NEVER be sent to `/mcp`, which always requires a real `/api/mcp-leases` token after non-destructive `POST /api/sessions/identity` registration). Real API keys stay exclusively in host `ops-daemon` and OS vaults (DPAPI / Keychain); never reintroduce external black-box CLI harnesses (`claude`/`codex`) or OAuth token scraping/proxying.
- **Pi 1.10.0 worker runtime & preserved renderer boundary (ADR-0004)**: the Worker AI runtime runs exclusively on `@earendil-works/pi-{coding-agent,agent-core,ai,mcp}@1.10.0` (MIT) inside `apps/desktop/src/workers/pi/` (legacy `apps/desktop/src/workers/agent/`, transitional `NAVIS_AGENT_ENGINE`, and the 6 server-side `@ai-sdk/*` packages have been removed in Phase 4). Importing `ai` or `@ai-sdk/*` is strictly forbidden across all of `apps/desktop/src/main/` and `apps/desktop/src/workers/` (enforced by `npm run check:guards` in `npm run check`). `apps/desktop/src/renderer/` strictly retains `@ai-sdk/react` (`Chat`/`useChat`), browser-safe UI types from `ai` (`UIMessage`/`UIMessageChunk`/`ChatTransport`), and `Streamdown 2.x` exclusively behind `CoworkEvent` / `ElectronIpcChatTransport`; never import provider SDKs, `streamText`/`generateText`, or issue direct LLM calls from `apps/desktop/src/renderer/`.
- **Codemode & ASAR packaging discipline (Decision 3A / R08)**: do NOT directly declare `@earendil-works/pi-codemode` or `quickjs-wasi` in `apps/desktop/package.json`, keep Codemode logically disabled in GA (`disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"]`), and preserve `asar: { smartUnpack: false }` with an explicit `asarUnpack` allowlist (no broad `**/*.wasm` glob) in `apps/desktop/electron-builder.yml` so transitive `quickjs.wasm` is never unpacked. Load all Navis Pi extensions statically via `DefaultResourceLoader({ noExtensions: true, extensionFactories })` (zero runtime `jiti`).
- **Pi worker cancellation, R19 fail-closed approval guard & R06/R07 HITL invariants**:
  - Always call `AbortController.abort()` with no argument or `new DOMException(reason, "AbortError")` (never a raw string), and detach parent abort listeners on cleanup.
  - **R19 fail-closed approval guard**: every Pi main session, subagent session, and `session.reload()` path must assert `extensionsResult.errors` is empty and `<inline:navis-approval>` `tool_call` handler readiness via `assertRequiredNavisExtensionsReady()`, immediately disposing and throwing `ApprovalExtensionInitError` on failure (0 turns, 0 tool executions).
  - **R06 shared Channel B validator**: Main (`coworkManager.decideApproval`) and Worker (`navisApprovalExtension`) must both validate versioned Channel B decisions through the single shared `apps/desktop/src/shared/channelBApprovalValidation.ts` module (`action`-discriminated union, single canonical `decision` scope, mandatory `revision` + `confirmToken`, IPC-boundary-only legacy `allowAlways` normalization rejecting contradictions, Channel A/C rejecting `updatedInput`, and no optimistic Channel B card removal before authoritative `approval.resolved`).
  - Keep `mcp__navis__*` approvals exclusively on Go `ops-daemon` `ApprovalGate` (no duplicate client prompts; PROD and metadata-lookup-failure fail-closed; `session:target:tool` isolation; SQLite CAS winner check before cache/execution/broadcast), and protect `denied` tool timeline entries from being overwritten by error results.
- **Renderer Design System & Motion Hygiene (R12/R13/R15/R16/R17)**: enforce zero `--claude`, `--codex-purple`, `ClaudeStarburst`, `useToastStore`, `ToastViewport`, `id="navis-main-toaster"`, `data-transparency="opaque"`, or `transition-all` in `apps/desktop/src/renderer/src/`; keep `ApprovalCard.tsx` free of `window` `keydown` listeners and `isPrimary`; pair every `visualDuration` spring object with an explicit `bounce` key; and keep `components/k8s/` strictly opaque (zero `backdrop-filter` / `backdrop-blur`). All enforced statically by `npm run check:guards`.
- Production MCP tools (`services/ops-daemon/internal/mcp/` and `apps/desktop/src/main/internalMcp/`) must operate exclusively on real workspace/session state — zero mock tools or fabricated responses.
