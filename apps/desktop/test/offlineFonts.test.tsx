import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { build as viteBuild } from "vite";
import { describe, expect, it } from "vitest";

const DESKTOP_ROOT = resolve(import.meta.dirname, "..");
const REPO_ROOT = resolve(DESKTOP_ROOT, "../..");
const MAIN_TSX_PATH = resolve(DESKTOP_ROOT, "src/renderer/src/main.tsx");
const TOKENS_CSS_PATH = resolve(
  DESKTOP_ROOT,
  "src/renderer/src/styles/tokens.css",
);
const GLOBALS_CSS_PATH = resolve(
  DESKTOP_ROOT,
  "src/renderer/src/styles/globals.css",
);
const INDEX_HTML_PATH = resolve(DESKTOP_ROOT, "src/renderer/index.html");
const ELECTRON_VITE_CONFIG_PATH = resolve(
  DESKTOP_ROOT,
  "electron.vite.config.ts",
);

const REQUIRED_OFFLINE_FONT_PACKAGES = [
  {
    pkg: "@fontsource-variable/geist",
    importSpecifier: "@fontsource-variable/geist",
    cssFile: "index.css",
    expectedFamily: "Geist Variable",
  },
  {
    pkg: "@fontsource-variable/jetbrains-mono",
    importSpecifier: "@fontsource-variable/jetbrains-mono",
    cssFile: "index.css",
    expectedFamily: "JetBrains Mono Variable",
  },
  {
    pkg: "@fontsource-variable/newsreader",
    importSpecifier: "@fontsource-variable/newsreader/opsz.css",
    cssFile: "opsz.css",
    expectedFamily: "Newsreader Variable",
  },
  {
    pkg: "@fontsource-variable/atkinson-hyperlegible-next",
    importSpecifier: "@fontsource-variable/atkinson-hyperlegible-next",
    cssFile: "index.css",
    expectedFamily: "Atkinson Hyperlegible Next Variable",
  },
  {
    pkg: "@fontsource-variable/noto-sans-sc",
    importSpecifier: "@fontsource-variable/noto-sans-sc",
    cssFile: "index.css",
    expectedFamily: "Noto Sans SC Variable",
  },
] as const;

function resolveNodeModuleDir(pkgName: string): string {
  const candidates = [
    resolve(REPO_ROOT, "node_modules", pkgName),
    resolve(DESKTOP_ROOT, "node_modules", pkgName),
  ];
  for (const dir of candidates) {
    if (existsSync(dir)) return dir;
  }
  throw new Error(`Installed font package not found on disk: ${pkgName}`);
}

describe("Offline 5-Package Variable Fonts Integrity (R17 · Decision 1B)", () => {
  it("verifies all 5 @fontsource-variable/* packages exist on disk with genuine wOF2 .woff2 assets and matching CSS font-family", () => {
    let totalWoff2Bytes = 0;

    for (const spec of REQUIRED_OFFLINE_FONT_PACKAGES) {
      const pkgDir = resolveNodeModuleDir(spec.pkg);
      const cssPath = resolve(pkgDir, spec.cssFile);
      expect(existsSync(cssPath), `${spec.pkg}/${spec.cssFile}`).toBe(true);

      const cssContent = readFileSync(cssPath, "utf8");
      expect(cssContent).toContain(`font-family: '${spec.expectedFamily}'`);

      const filesDir = resolve(pkgDir, "files");
      expect(existsSync(filesDir), `${spec.pkg}/files/`).toBe(true);
      const woff2Files = readdirSync(filesDir).filter((f) =>
        f.endsWith(".woff2"),
      );
      expect(
        woff2Files.length,
        `${spec.pkg} must contain at least 1 .woff2 asset`,
      ).toBeGreaterThan(0);

      // Verify every referenced .woff2 in the imported CSS exists on disk and starts with wOF2 magic bytes
      const referencedUrls = Array.from(
        cssContent.matchAll(/url\(\.\/(files\/[^)]+\.woff2)\)/g),
      ).map((m) => m[1]);
      expect(referencedUrls.length).toBeGreaterThan(0);

      for (const relUrl of referencedUrls) {
        const assetPath = resolve(pkgDir, relUrl);
        expect(existsSync(assetPath), `${spec.pkg}/${relUrl}`).toBe(true);
        const stat = statSync(assetPath);
        expect(stat.size).toBeGreaterThan(100);
        totalWoff2Bytes += stat.size;
      }

      // Check wOF2 magic header on the first referenced file
      const firstHeader = readFileSync(
        resolve(pkgDir, referencedUrls[0]),
      ).subarray(0, 4);
      expect(firstHeader.toString("ascii")).toBe("wOF2");
    }

    // All 5 bundled variable font packages together should stay within offline budget (~4-8 MB referenced)
    expect(totalWoff2Bytes).toBeGreaterThan(2 * 1024 * 1024);
    expect(totalWoff2Bytes).toBeLessThan(12 * 1024 * 1024);
  });

  it("imports all 5 @fontsource-variable/* packages at top of main.tsx before globals.css", () => {
    const mainTsx = readFileSync(MAIN_TSX_PATH, "utf8");
    const globalsIdx = mainTsx.indexOf('import "./styles/globals.css"');
    expect(globalsIdx).toBeGreaterThan(0);

    for (const spec of REQUIRED_OFFLINE_FONT_PACKAGES) {
      const importStmt = `import "${spec.importSpecifier}"`;
      const idx = mainTsx.indexOf(importStmt);
      expect(idx, `main.tsx must import ${spec.importSpecifier}`).toBeGreaterThanOrEqual(0);
      expect(
        idx,
        `${spec.importSpecifier} must be imported before ./styles/globals.css`,
      ).toBeLessThan(globalsIdx);
    }
  });

  it("declares offline :root font stacks in tokens.css with 'Noto Sans SC Variable' as primary CJK and zero Microsoft YaHei primary", () => {
    const tokensCss = readFileSync(TOKENS_CSS_PATH, "utf8");
    const globalsCss = readFileSync(GLOBALS_CSS_PATH, "utf8");

    const extractStack = (varName: string): string => {
      const match = tokensCss.match(new RegExp(`${varName}\\s*:\\s*([^;]+);`));
      expect(match, `tokens.css must declare ${varName}`).not.toBeNull();
      return match?.[1].trim() ?? "";
    };

    const interfaceStack = extractStack("--font-interface");
    const responseStack = extractStack("--font-response");
    const serifStack = extractStack("--font-serif");
    const codeStack = extractStack("--font-code");

    expect(interfaceStack.indexOf('"Geist Variable"')).toBe(0);
    expect(interfaceStack).toContain('"Noto Sans SC Variable"');
    expect(interfaceStack).not.toContain('"Inter"');
    // Noto Sans SC Variable MUST precede Microsoft YaHei UI (last-resort only)
    expect(interfaceStack.indexOf('"Noto Sans SC Variable"')).toBeLessThan(
      interfaceStack.indexOf('"Microsoft YaHei UI"'),
    );

    expect(responseStack).toBe("var(--font-interface)");

    expect(serifStack.indexOf('"Newsreader Variable"')).toBe(0);
    expect(serifStack).toContain('"Noto Sans SC Variable"');
    expect(serifStack.indexOf('"Noto Sans SC Variable"')).toBeLessThan(
      serifStack.indexOf('"SimSun"'),
    );

    expect(codeStack.indexOf('"JetBrains Mono Variable"')).toBe(0);
    expect(codeStack).toContain('"Noto Sans SC Variable"');
    expect(codeStack.indexOf('"Noto Sans SC Variable"')).toBeLessThan(
      codeStack.indexOf("Consolas"),
    );

    // globals.css base rules must consume tokens.css stacks (no hardcoded Inter primary)
    expect(globalsCss).toContain("font-family: var(--font-interface);");
    expect(globalsCss).toContain("font-family: var(--font-code);");
    expect(globalsCss).not.toContain('"Inter"');
  });

  it("configures electron.vite.config.ts for discrete relative .woff2 assets (base: './', assetsInlineLimit: 0) and offline CSP", () => {
    const viteCfg = readFileSync(ELECTRON_VITE_CONFIG_PATH, "utf8");
    expect(viteCfg).toMatch(/base:\s*["']\.\/["']/);
    expect(viteCfg).toMatch(/assetsInlineLimit:\s*0/);

    const indexHtml = readFileSync(INDEX_HTML_PATH, "utf8");
    expect(indexHtml).toContain("font-src 'self' data:;");
    expect(indexHtml).not.toContain("fonts.googleapis.com");
    expect(indexHtml).not.toContain("fonts.gstatic.com");
  });

  it("emits discrete .woff2 files for all 5 variable font families under Vite assetsInlineLimit: 0 without Base64 CSS inlining", async () => {
    const virtualEntryId = "\0navis-offline-fonts-entry.js";
    const entrySource = REQUIRED_OFFLINE_FONT_PACKAGES.map(
      (s) => `import "${s.importSpecifier}";`,
    ).join("\n");

    const buildOutput = await viteBuild({
      configFile: false,
      root: resolve(DESKTOP_ROOT, "src/renderer"),
      base: "./",
      logLevel: "silent",
      plugins: [
        {
          name: "virtual-offline-fonts-entry",
          resolveId(id) {
            if (id === virtualEntryId) return virtualEntryId;
            return null;
          },
          load(id) {
            if (id === virtualEntryId) return entrySource;
            return null;
          },
        },
      ],
      build: {
        write: false,
        assetsInlineLimit: 0,
        rollupOptions: {
          input: virtualEntryId,
        },
      },
    });

    const outputs = Array.isArray(buildOutput) ? buildOutput : [buildOutput];
    const allAssets = outputs.flatMap((chunkOrOutput) =>
      "output" in chunkOrOutput ? chunkOrOutput.output : [],
    );

    const emittedWoff2Names = allAssets
      .filter((item) => item.type === "asset" && item.fileName.endsWith(".woff2"))
      .map((item) => item.fileName);

    expect(emittedWoff2Names.length).toBeGreaterThan(20);
    for (const familyToken of [
      "geist",
      "jetbrains-mono",
      "newsreader",
      "atkinson-hyperlegible-next",
      "noto-sans-sc",
    ]) {
      expect(
        emittedWoff2Names.some((f) => f.includes(familyToken)),
        `Vite build must emit discrete .woff2 asset for ${familyToken}`,
      ).toBe(true);
    }

    // Ensure emitted CSS references relative .woff2 files and contains ZERO base64 font data URIs
    const emittedCssAssets = allAssets.filter(
      (item) => item.type === "asset" && item.fileName.endsWith(".css"),
    );
    expect(emittedCssAssets.length).toBeGreaterThan(0);
    for (const cssAsset of emittedCssAssets) {
      if (cssAsset.type !== "asset") continue;
      const cssText = String(cssAsset.source);
      expect(cssText).not.toContain("data:font/woff2;base64");
      expect(cssText).toContain(".woff2");
    }
  }, 30_000);
});
