# Claude Desktop & Codex Reference Map

Offline lookup index for aligning Navis UX and protocol behavior against local desktop builds.

## Sync & Search

```powershell
npm run sync:claude-ref
rg --no-ignore "<symbol>" .cache/claude-desktop-19.9903.1.0/
```

- **Claude Desktop MSIX (Windows)**: `AnthropicPBC.Claude_19.9903.1.0_*` (`app/resources/app.asar`, `app/resources/ion-dist.asar`)
- **Codex VS Code Webview**: `%USERPROFILE%\.vscode\extensions\openai.chatgpt-*\webview\`

## Chunk & Symbol Index

| Upstream File (`19.9903.1.0` / Codex) | Key Symbols / Responsibility | Navis Target |
| --- | --- | --- |
| `ion-dist/assets/v1/ce7768a40-DwwDtEJi.js` | `fL`, `TC`, `SZ`, `YX`, `p1` — TurnStatus grouping, live step progress, settled summary categories | `apps/desktop/src/renderer/src/components/TurnStatus.tsx`, `CoworkWorkspace.tsx` |
| `ion-dist/assets/v1/c3e2391e3-DkGlLsj1.js` | `useSettledFace`, `useTimedHold` (`m_`, 6000ms), `StatusMark`, live Bash labels | `apps/desktop/src/renderer/src/components/TurnStatus.tsx` |
| `ion-dist/assets/v1/cbf222ddf-C6zpKCzm.js` | `EVF`, `q42`, `HK`, `$b`, `I_`, `ZV`, `eW5`/`ESm`/`sPE`, `j5A`/`c5X`, `fqB`/`psN` — 17-feature narration classifier | `apps/desktop/src/renderer/src/lib/narrationClassifier.ts` |
| `ion-dist/assets/v1/cc728346b-DbfeTYOT.js` | Tool / Bash display summary formatters | `apps/desktop/src/renderer/src/components/TurnStatus.tsx`, `lib/modelConfig.ts` |
| `app/.vite/build/mcp-runtime/directMcpHost.js` | In-process SDK MCP host & tool dispatch | `apps/desktop/src/main/internalMcp/`, `coworkManager.ts` |
| `codex webview/access-row-*.js`, `effects-*.js` | `ModelPickerPowerSlider`, morphing dual-view popover, `max-fill` / `max-track-particles` / `max-burst` | `apps/desktop/src/renderer/src/components/CodexPowerSlider.tsx`, `ComposerCard.tsx` |
