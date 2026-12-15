import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface ResolvedCliLaunch {
  command: string;
  prefixArgs: string[];
  displayPath: string;
}

/**
 * Resolves a real `node` runtime binary rather than `process.execPath`,
 * because inside packaged Electron (with Fuse `RunAsNode=false`) `process.execPath`
 * points to the Electron app binary and cannot run Node `.js` scripts.
 */
export function resolveNodeBinary(
  preferredDir?: string,
  opts?: {
    platform?: NodeJS.Platform;
    isElectron?: boolean;
    pathEnv?: string;
  },
): string {
  const platform = opts?.platform ?? process.platform;
  const isElectron = opts?.isElectron ?? Boolean(process.versions.electron);
  const exeName = platform === "win32" ? "node.exe" : "node";

  if (preferredDir) {
    const sibling = path.join(preferredDir, exeName);
    if (fs.existsSync(sibling) && fs.statSync(sibling).isFile()) {
      return sibling;
    }
  }

  const foundOnPath = lookOnPath([exeName], opts?.pathEnv);
  if (foundOnPath) {
    return foundOnPath;
  }

  if (!isElectron) {
    return process.execPath;
  }

  return exeName;
}

/**
 * Unwraps npm-generated Windows `.cmd` shims so we can spawn the underlying
 * `.exe` or `node <script.js>` directly without `shell: true` quoting issues.
 */
export function unwrapWindowsCmdShim(
  cmdPath: string,
  opts?: { isElectron?: boolean; pathEnv?: string },
): ResolvedCliLaunch | null {
  if (!fs.existsSync(cmdPath)) {
    return null;
  }
  const content = fs.readFileSync(cmdPath, "utf8");
  const dir = path.dirname(cmdPath);

  // Pattern 1: "%dp0%\node_modules\@anthropic-ai\claude-code\bin\claude.exe" %*
  const exeMatch = content.match(/"%dp0%\\([^"]+\.exe)"/i);
  if (exeMatch) {
    const resolvedExe = path.resolve(dir, exeMatch[1]);
    if (fs.existsSync(resolvedExe)) {
      return {
        command: resolvedExe,
        prefixArgs: [],
        displayPath: resolvedExe,
      };
    }
  }

  // Pattern 2: "%_prog%" "%dp0%\node_modules\...\cli.js" %*
  const jsMatch = content.match(/"%dp0%\\([^"]+\.(?:js|mjs|cjs))"/i);
  if (jsMatch) {
    const resolvedJs = path.resolve(dir, jsMatch[1]);
    if (fs.existsSync(resolvedJs)) {
      const nodeCmd = resolveNodeBinary(dir, {
        platform: "win32",
        isElectron: opts?.isElectron,
        pathEnv: opts?.pathEnv,
      });
      return {
        command: nodeCmd,
        prefixArgs: [resolvedJs],
        displayPath: resolvedJs,
      };
    }
  }

  return null;
}

function lookOnPath(names: string[], explicitPathEnv?: string): string | null {
  const pathEnv = explicitPathEnv ?? process.env.PATH ?? "";
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const full = path.join(dir, name);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        return full;
      }
    }
  }
  return null;
}

export function resolveClaudeBinary(explicitPath?: string): ResolvedCliLaunch | null {
  const candidates = [explicitPath, process.env.NAVIS_CLAUDE_BIN].filter(
    (v): v is string => Boolean(v),
  );

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      if (process.platform === "win32" && candidate.toLowerCase().endsWith(".cmd")) {
        const unwrapped = unwrapWindowsCmdShim(candidate);
        if (unwrapped) return unwrapped;
      }
      return { command: candidate, prefixArgs: [], displayPath: candidate };
    }
  }

  if (process.platform === "win32") {
    const foundExe = lookOnPath(["claude.exe"]);
    if (foundExe) {
      return { command: foundExe, prefixArgs: [], displayPath: foundExe };
    }
    const foundCmd = lookOnPath(["claude.cmd"]);
    if (foundCmd) {
      const unwrapped = unwrapWindowsCmdShim(foundCmd);
      if (unwrapped) return unwrapped;
      return {
        command: process.env.ComSpec || "cmd.exe",
        prefixArgs: ["/d", "/s", "/c", foundCmd],
        displayPath: foundCmd,
      };
    }
    // Check default npm global prefix on Windows
    const appData = process.env.APPDATA;
    if (appData) {
      const npmBinExe = path.join(
        appData,
        "npm",
        "node_modules",
        "@anthropic-ai",
        "claude-code",
        "bin",
        "claude.exe",
      );
      if (fs.existsSync(npmBinExe)) {
        return { command: npmBinExe, prefixArgs: [], displayPath: npmBinExe };
      }
      const npmCmd = path.join(appData, "npm", "claude.cmd");
      if (fs.existsSync(npmCmd)) {
        const unwrapped = unwrapWindowsCmdShim(npmCmd);
        if (unwrapped) return unwrapped;
      }
    }
    return null;
  }

  const unixFound = lookOnPath(["claude"]);
  if (unixFound) {
    return { command: unixFound, prefixArgs: [], displayPath: unixFound };
  }
  return null;
}

export function resolveCodexBinary(explicitPath?: string): ResolvedCliLaunch | null {
  const candidates = [explicitPath, process.env.NAVIS_CODEX_BIN].filter(
    (v): v is string => Boolean(v),
  );
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      if (process.platform === "win32" && candidate.toLowerCase().endsWith(".cmd")) {
        const unwrapped = unwrapWindowsCmdShim(candidate);
        if (unwrapped) return unwrapped;
        return {
          command: process.env.ComSpec || "cmd.exe",
          prefixArgs: ["/d", "/s", "/c", candidate],
          displayPath: candidate,
        };
      }
      return { command: candidate, prefixArgs: [], displayPath: candidate };
    }
  }

  if (process.platform === "win32") {
    const foundExe = lookOnPath(["codex.exe"]);
    if (foundExe) {
      return { command: foundExe, prefixArgs: [], displayPath: foundExe };
    }
    const foundCmd = lookOnPath(["codex.cmd"]);
    if (foundCmd) {
      const unwrapped = unwrapWindowsCmdShim(foundCmd);
      if (unwrapped) return unwrapped;
      return {
        command: process.env.ComSpec || "cmd.exe",
        prefixArgs: ["/d", "/s", "/c", foundCmd],
        displayPath: foundCmd,
      };
    }
    const bundled = path.join(
      os.homedir(),
      ".codex",
      "plugins",
      ".plugin-appserver",
      "codex.exe",
    );
    if (fs.existsSync(bundled)) {
      return { command: bundled, prefixArgs: [], displayPath: bundled };
    }
    return null;
  }

  const unixFound = lookOnPath(["codex"]);
  if (unixFound) {
    return { command: unixFound, prefixArgs: [], displayPath: unixFound };
  }
  if (process.platform === "darwin") {
    const macBundled = "/Applications/Codex.app/Contents/Resources/codex";
    if (fs.existsSync(macBundled)) {
      return { command: macBundled, prefixArgs: [], displayPath: macBundled };
    }
  }
  return null;
}

export function probeCliVersion(launch: ResolvedCliLaunch): string | undefined {
  try {
    const output = execFileSync(
      launch.command,
      [...launch.prefixArgs, "--version"],
      {
        encoding: "utf8",
        timeout: 4000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return output.trim().split(/\r?\n/)[0]?.trim() || undefined;
  } catch {
    return undefined;
  }
}
