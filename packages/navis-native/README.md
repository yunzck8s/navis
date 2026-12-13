# `@navis/native`

Rust N-API native addon for Navis Desktop (mirroring `@ant/claude-native`), providing:

- **`safe_fs`**: Handle-based, symlink/reparse-point-escape-proof filesystem containment (`validatePathWithinRoot`, `readSafeFile`, `writeSafeFile`, `safeDeletePath`). On Windows uses `CreateFileW` with `FILE_FLAG_OPEN_REPARSE_POINT`, `GetFileInformationByHandle`, `GetFinalPathNameByHandleW`, and read-only attribute stripping; on Unix uses `O_NOFOLLOW | O_CLOEXEC`.
- **`process_job`**: OS process lifecycle containment (`createProcessJob`, `terminateProcessJob`, `closeProcessJob`, `isProcessAlive`). On Windows uses `CreateJobObjectW` + `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` + `AssignProcessToJobObject` with a thread-safe RAII handle registry.
- **`credentials`**: OS secret encryption (`encryptSecret`, `decryptSecret`) backed by Windows DPAPI (`CryptProtectData` / `CryptUnprotectData` with `CRYPTPROTECT_UI_FORBIDDEN` and zeroizing `LocalFree` guards).
- **`system_net`**: System proxy discovery (`getSystemProxy` from `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`) and trusted root CA discovery (`getTrustedRootCas` via CryptoAPI `"ROOT"` certificate store exported as PEM).
- **`nativeInfo`**: Build version, OS platform, CPU architecture, and supported capability flags.

## Build & Test

```bash
# Run Rust unit tests (auto-selects MSVC or MinGW GNU toolchain on Windows)
npm run test:rust

# Build release native addon -> navis-native.<triple>.node
npm run build

# Run Node.js N-API integration smoke test
npm run test:node

# Run everything (Rust unit tests + release build + Node smoke test)
npm test
```

> **Windows toolchain note**: `scripts/build.mjs` and `scripts/test-rust.mjs` automatically use the default MSVC toolchain when Visual Studio Build Tools (`link.exe`) are installed, and fall back to `cargo +stable-x86_64-pc-windows-gnu` on Windows hosts with MinGW-w64 UCRT installed. Set `NAVIS_NATIVE_TOOLCHAIN=msvc` or `gnu` to override.
