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

## Security, AI SDK v7 & ADR-0001 / ADR-0002 / ADR-0003 Boundaries

- **Zero real credentials in Agent Worker or Micro-VM**: `agentRuntimeWorker` and Linux Micro-VM must only receive 256-bit `ops-daemon` Lease Tokens (or `navis-local-no-key` for keyless local models); real API keys stay exclusively in host `ops-daemon` and OS vaults (DPAPI / Keychain). Never reintroduce external black-box CLI harnesses (`claude`/`codex`) or OAuth token scraping/proxying.
- **AI SDK v7 lock & revised renderer boundary (ADR-0003)**: keep `apps/desktop` on the `ai@^7` (`@ai-sdk/provider@4.x`, `zod@^3.25.76`) line unless approved by a new ADR. `apps/desktop/src/renderer/` may import ONLY UI-layer primitives (`@ai-sdk/react` `Chat`/`useChat`, and browser-safe `UIMessage`/`UIMessageChunk`/`ChatTransport` types from `ai`) bridged exclusively through `ElectronIpcChatTransport`; never import provider SDKs (`@ai-sdk/anthropic`, `@ai-sdk/openai`, `@ai-sdk/google`, `@ai-sdk/openai-compatible`, `@ai-sdk/mcp`), `streamText`/`generateText`, or issue direct LLM calls from `apps/desktop/src/renderer/`.
- **AI SDK v7 worker & HITL invariants**: call `AbortController.abort()` with no argument or `DOMException(..., "AbortError")` (never a raw string), never pass both `apiKey` and `authToken` to `@ai-sdk/anthropic`, set `includeUsage: true` on `@ai-sdk/openai-compatible`, keep `mcp__navis__*` approvals exclusively on Go `ops-daemon` `ApprovalGate` (no duplicate client prompts), and protect `denied` tool timeline entries from being overwritten by error results.
- Production MCP tools (`services/ops-daemon/internal/mcp/` and `apps/desktop/src/main/internalMcp/`) must operate exclusively on real workspace/session state — zero mock tools or fabricated responses.
