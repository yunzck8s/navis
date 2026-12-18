// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, render } from "@testing-library/react";
import { Compass } from "lucide-react";
import { afterEach, describe, expect, it } from "vitest";
import {
  NAVIS_ICON_PRESETS,
  NavisIcon,
} from "../src/renderer/src/components/ui/NavisIcon";
import { NavisMotionProvider } from "../src/renderer/src/lib/motion/MotionProvider";
import {
  MOTION_SPRING,
  MOTION_TRANSITION,
  resolveTransformOrigin,
} from "../src/renderer/src/lib/motion/presets";
import { useAppStore } from "../src/renderer/src/store/useAppStore";

const STYLES_DIR = resolve(
  import.meta.dirname,
  "../src/renderer/src/styles",
);
const TOKENS_CSS = readFileSync(resolve(STYLES_DIR, "tokens.css"), "utf8");
const SONNER_CSS = readFileSync(resolve(STYLES_DIR, "sonner.css"), "utf8");
const GLOBALS_CSS = readFileSync(resolve(STYLES_DIR, "globals.css"), "utf8");

// ---------------------------------------------------------------------------
// Minimal CSS parser + W3C Specificity + Cascade Engine (evaluated against
// real jsdom Element.matches() so R15 specificity & cascade are proven on real CSS)
// ---------------------------------------------------------------------------

interface CssRuleNode {
  selector: string;
  media: string | null;
  declarations: Record<string, string>;
  order: number;
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function parseCssRules(css: string): CssRuleNode[] {
  const src = stripCssComments(css);
  const rules: CssRuleNode[] = [];
  let order = 0;

  function parseBlock(text: string, media: string | null) {
    let i = 0;
    const len = text.length;
    while (i < len) {
      while (i < len && /\s/.test(text[i])) i++;
      if (i >= len) break;

      const start = i;
      while (i < len && text[i] !== "{" && text[i] !== ";") i++;
      if (i >= len) break;
      if (text[i] === ";") {
        i++;
        continue;
      }

      const prelude = text.slice(start, i).trim();
      let depth = 0;
      const bodyStart = i + 1;
      while (i < len) {
        if (text[i] === "{") depth++;
        else if (text[i] === "}") {
          depth--;
          if (depth === 0) break;
        }
        i++;
      }
      const body = text.slice(bodyStart, i).trim();
      i++; // skip '}'

      if (prelude.startsWith("@media")) {
        const cond = prelude.replace(/^@media\s+/, "").trim();
        parseBlock(body, cond);
      } else if (prelude.startsWith("@")) {
        // @layer and @supports (color: oklch(...)) recurse transparently for Chromium 140+ / Electron 45
        if (prelude.startsWith("@layer") || prelude.startsWith("@supports")) {
          parseBlock(body, media);
        }
      } else {
        const declarations: Record<string, string> = {};
        for (const decl of body.split(";")) {
          const trimmed = decl.trim();
          if (!trimmed) continue;
          const colonIdx = trimmed.indexOf(":");
          if (colonIdx === -1) continue;
          const prop = trimmed.slice(0, colonIdx).trim();
          const val = trimmed
            .slice(colonIdx + 1)
            .replace(/\s*!important\s*$/, "")
            .trim();
          // Last declaration wins (e.g. oklch progressive override after Hex fallback)
          declarations[prop] = val;
        }
        for (const rawSel of splitTopLevelSelectors(prelude)) {
          const sel = rawSel.trim();
          if (!sel) continue;
          rules.push({
            selector: sel,
            media,
            declarations,
            order: order++,
          });
        }
      }
    }
  }

  parseBlock(src, null);
  return rules;
}

function splitTopLevelSelectors(prelude: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of prelude) {
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) {
      out.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) out.push(current);
  return out;
}

type Specificity = readonly [number, number, number];

function compareSpecificity(a: Specificity, b: Specificity): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

function maxSpecificity(list: Specificity[]): Specificity {
  return list.reduce<Specificity>(
    (best, cur) => (compareSpecificity(cur, best) > 0 ? cur : best),
    [0, 0, 0],
  );
}

function extractParenGroup(
  str: string,
  openIdx: number,
): { inner: string; endIdx: number } {
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    if (str[i] === "(") depth++;
    else if (str[i] === ")") {
      depth--;
      if (depth === 0) {
        return { inner: str.slice(openIdx + 1, i), endIdx: i };
      }
    }
  }
  return { inner: str.slice(openIdx + 1), endIdx: str.length - 1 };
}

function computeSpecificity(selector: string): Specificity {
  let a = 0;
  let b = 0;
  let c = 0;
  let i = 0;
  const s = selector.trim();

  while (i < s.length) {
    const ch = s[i];
    if (/\s|>|\+|~/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "#") {
      a++;
      i++;
      while (i < s.length && /[a-zA-Z0-9_-]/.test(s[i])) i++;
    } else if (ch === ".") {
      b++;
      i++;
      while (i < s.length && /[a-zA-Z0-9_-]/.test(s[i])) i++;
    } else if (ch === "[") {
      b++;
      while (i < s.length && s[i] !== "]") i++;
      i++;
    } else if (ch === ":") {
      if (s[i + 1] === ":") {
        // pseudo-element
        c++;
        i += 2;
        while (i < s.length && /[a-zA-Z0-9_-]/.test(s[i])) i++;
      } else {
        i++;
        const nameStart = i;
        while (i < s.length && /[a-zA-Z0-9_-]/.test(s[i])) i++;
        const name = s.slice(nameStart, i).toLowerCase();
        if (s[i] === "(") {
          const { inner, endIdx } = extractParenGroup(s, i);
          i = endIdx + 1;
          if (name === "where") {
            // :where(...) ALWAYS contributes (0, 0, 0)
          } else if (name === "is" || name === "not") {
            const sub = maxSpecificity(
              splitTopLevelSelectors(inner).map((x) => computeSpecificity(x)),
            );
            a += sub[0];
            b += sub[1];
            c += sub[2];
          } else {
            b++;
          }
        } else {
          b++;
        }
      }
    } else if (ch === "*") {
      i++;
    } else if (/[a-zA-Z_-]/.test(ch)) {
      c++;
      while (i < s.length && /[a-zA-Z0-9_-]/.test(s[i])) i++;
    } else {
      i++;
    }
  }
  return [a, b, c];
}

function evaluateCascade(
  rules: CssRuleNode[],
  el: Element,
  prefersReducedTransparency: "no-preference" | "reduce",
): Record<string, string> {
  const matched = rules
    .filter((r) => {
      if (r.media) {
        if (
          r.media === "(prefers-reduced-transparency: no-preference)" &&
          prefersReducedTransparency !== "no-preference"
        ) {
          return false;
        }
        if (
          r.media === "(prefers-reduced-transparency: reduce)" &&
          prefersReducedTransparency !== "reduce"
        ) {
          return false;
        }
      }
      try {
        return el.matches(r.selector);
      } catch {
        return false;
      }
    })
    .map((r) => ({ rule: r, spec: computeSpecificity(r.selector) }))
    .sort((x, y) => {
      const cmp = compareSpecificity(x.spec, y.spec);
      return cmp !== 0 ? cmp : x.rule.order - y.rule.order;
    });

  const resolved: Record<string, string> = {};
  for (const { rule } of matched) {
    Object.assign(resolved, rule.declarations);
  }
  return resolved;
}

function resolveVar(
  value: string,
  vars: Record<string, string>,
  depth = 0,
): string {
  if (depth > 10) return value;
  return value.replace(
    /var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]+))?\)/g,
    (_, name: string, fallback?: string) => {
      const target = vars[name];
      if (target !== undefined) {
        return resolveVar(target, vars, depth + 1);
      }
      return fallback ? resolveVar(fallback.trim(), vars, depth + 1) : "";
    },
  );
}

function extractColorAlpha(colorStr: string): number {
  const s = colorStr.trim().toLowerCase();
  if (s === "transparent") return 0;
  const oklchAlpha = s.match(/^oklch\([^)]*\/\s*([0-9.]+)\s*\)$/);
  if (oklchAlpha) return Number.parseFloat(oklchAlpha[1]);
  if (s.startsWith("oklch(")) return 1;
  const rgbaAlpha = s.match(
    /^rgba?\(\s*[0-9.]+\s*,\s*[0-9.]+\s*,\s*[0-9.]+\s*,\s*([0-9.]+)\s*\)$/,
  );
  if (rgbaAlpha) return Number.parseFloat(rgbaAlpha[1]);
  if (s.startsWith("#") || s.startsWith("rgb(")) return 1;
  throw new Error(`Unrecognized color string: ${colorStr}`);
}

// ---------------------------------------------------------------------------
// Exact W3C CSS Color 4 OKLCH -> sRGB + WCAG 2.1 Contrast Ratio Math
// ---------------------------------------------------------------------------

interface Rgb01 {
  r: number;
  g: number;
  b: number;
}

function oklchToSrgb(L: number, C: number, hDeg: number): Rgb01 {
  const hRad = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  const toGamma = (u: number) =>
    u <= 0.0031308 ? 12.92 * u : 1.055 * u ** (1 / 2.4) - 0.055;

  return { r: toGamma(lr), g: toGamma(lg), b: toGamma(lb) };
}

function hexToSrgb(hex: string): Rgb01 {
  const clean = hex.trim().replace(/^#/, "");
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  return { r, g, b };
}

function parseColorToSrgb(value: string): Rgb01 {
  const trimmed = value.trim();
  const oklchMatch = trimmed.match(
    /^oklch\(\s*([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s*\)$/,
  );
  if (oklchMatch) {
    return oklchToSrgb(
      Number.parseFloat(oklchMatch[1]),
      Number.parseFloat(oklchMatch[2]),
      Number.parseFloat(oklchMatch[3]),
    );
  }
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return hexToSrgb(trimmed);
  }
  throw new Error(`Expected opaque oklch(...) or #rrggbb, got: ${value}`);
}

function relativeLuminance(rgb: Rgb01): number {
  const lin = (c: number) => {
    const clamped = Math.min(1, Math.max(0, c));
    return clamped <= 0.04045
      ? clamped / 12.92
      : ((clamped + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b);
}

function contrastRatio(c1: Rgb01, c2: Rgb01): number {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractDualDeclarationsFromRules(
  rules: CssRuleNode[],
  selector: ":root" | ".dark",
  tokenName: string,
): { hex: string; oklch: string } {
  const values = rules
    .filter((r) => r.media === null && r.selector === selector)
    .map((r) => r.declarations[tokenName])
    .filter((v): v is string => typeof v === "string");
  const hex = values.find((v) => v.startsWith("#"));
  const oklch = values.find((v) => v.startsWith("oklch("));
  if (!hex || !oklch) {
    throw new Error(
      `Token ${tokenName} (${selector}) must declare both Hex fallback and @supports OKLCH override; found: ${JSON.stringify(values)}`,
    );
  }
  return { hex, oklch };
}

describe("Design Tokens R15 (Specificity & 12-Cell Transparency Matrix) + R16 (Solid Button WCAG Contrast)", () => {
  const tokenRules = parseCssRules(TOKENS_CSS);
  const sonnerRules = parseCssRules(SONNER_CSS);
  const globalsRules = parseCssRules(GLOBALS_CSS);

  afterEach(() => {
    cleanup();
    const root = document.documentElement;
    root.className = "";
    delete root.dataset.windowMaterial;
    delete root.dataset.windowFocused;
    delete root.dataset.reduceTransparency;
  });

  describe("R15: :root:where(...) specificity safety & 12-cell reduced-transparency matrix", () => {
    it("locks all 4 translucent material selectors to specificity (0,1,0) and all opaque overrides strictly higher", () => {
      const translucentRules = tokenRules.filter(
        (r) => r.media === "(prefers-reduced-transparency: no-preference)",
      );
      expect(translucentRules).toHaveLength(4);
      for (const rule of translucentRules) {
        expect(rule.selector).toContain(":root:where(");
        expect(rule.selector).toContain('[data-window-focused="true"]');
        expect(rule.selector).toContain(
          ':not([data-reduce-transparency="true"])',
        );
        expect(computeSpecificity(rule.selector)).toEqual([0, 1, 0]);
      }

      const osReduceRules = tokenRules.filter(
        (r) => r.media === "(prefers-reduced-transparency: reduce)",
      );
      expect(osReduceRules.length).toBeGreaterThanOrEqual(2);
      for (const rule of osReduceRules) {
        expect(
          compareSpecificity(computeSpecificity(rule.selector), [0, 1, 0]),
        ).toBeGreaterThan(0);
      }

      const appSolidRule = tokenRules.find(
        (r) =>
          r.media === null &&
          r.selector === ':root[data-reduce-transparency="true"]',
      );
      expect(appSolidRule).toBeDefined();
      expect(
        computeSpecificity(appSolidRule?.selector ?? ""),
      ).toEqual([0, 2, 0]);
    });

    it("enforces zero hardcoded blur() and zero --claude tokens in sonner.css", () => {
      expect(SONNER_CSS).not.toMatch(/blur\s*\(/);
      expect(SONNER_CSS).not.toContain("--claude");
      expect(SONNER_CSS).toContain("backdrop-filter: var(--backdrop-blur-glass)");
      expect(SONNER_CSS).toContain("background: var(--bg-glass)");
    });

    const MATRIX_12_CELLS: ReadonlyArray<{
      cell: number;
      theme: "light" | "dark";
      focused: boolean;
      mode: "normal" | "os-reduce" | "app-solid";
      expectTranslucentChrome: boolean;
      expectOpaqueGlass: boolean;
    }> = [
      { cell: 1, theme: "light", focused: true, mode: "normal", expectTranslucentChrome: true, expectOpaqueGlass: false },
      { cell: 2, theme: "light", focused: false, mode: "normal", expectTranslucentChrome: false, expectOpaqueGlass: false },
      { cell: 3, theme: "light", focused: true, mode: "os-reduce", expectTranslucentChrome: false, expectOpaqueGlass: true },
      { cell: 4, theme: "light", focused: false, mode: "os-reduce", expectTranslucentChrome: false, expectOpaqueGlass: true },
      { cell: 5, theme: "light", focused: true, mode: "app-solid", expectTranslucentChrome: false, expectOpaqueGlass: true },
      { cell: 6, theme: "light", focused: false, mode: "app-solid", expectTranslucentChrome: false, expectOpaqueGlass: true },
      { cell: 7, theme: "dark", focused: true, mode: "normal", expectTranslucentChrome: true, expectOpaqueGlass: false },
      { cell: 8, theme: "dark", focused: false, mode: "normal", expectTranslucentChrome: false, expectOpaqueGlass: false },
      { cell: 9, theme: "dark", focused: true, mode: "os-reduce", expectTranslucentChrome: false, expectOpaqueGlass: true },
      { cell: 10, theme: "dark", focused: false, mode: "os-reduce", expectTranslucentChrome: false, expectOpaqueGlass: true },
      { cell: 11, theme: "dark", focused: true, mode: "app-solid", expectTranslucentChrome: false, expectOpaqueGlass: true },
      { cell: 12, theme: "dark", focused: false, mode: "app-solid", expectTranslucentChrome: false, expectOpaqueGlass: true },
    ];

    for (const material of ["mica", "vibrancy"] as const) {
      it(`evaluates all 12 R15 matrix cells accurately for ${material} including Sidebar, TitleBar, html, and .navis-sonner-toast`, () => {
        const { getByTestId } = render(
          <div>
            <aside data-testid="r15-sidebar" />
            <header data-testid="r15-titlebar" />
            <li className="navis-sonner-toast" data-testid="r15-toast" />
          </div>,
        );
        const toastEl = getByTestId("r15-toast");

        for (const row of MATRIX_12_CELLS) {
          const root = document.documentElement;
          root.className = row.theme === "dark" ? "dark" : "";
          root.dataset.windowMaterial = material;
          root.dataset.windowFocused = row.focused ? "true" : "false";
          if (row.mode === "app-solid") {
            root.dataset.reduceTransparency = "true";
          } else {
            delete root.dataset.reduceTransparency;
          }

          const osPref = row.mode === "os-reduce" ? "reduce" : "no-preference";
          const rootStyles = evaluateCascade(tokenRules, root, osPref);
          const toastStyles = evaluateCascade(sonnerRules, toastEl, osPref);

          const htmlBg = resolveVar(rootStyles["background-color"], rootStyles);
          const sidebarBg = resolveVar(
            rootStyles["--bg-chrome-sidebar"],
            rootStyles,
          );
          const titlebarBg = resolveVar(
            rootStyles["--bg-chrome-titlebar"],
            rootStyles,
          );
          const glassBg = resolveVar(rootStyles["--bg-glass"], rootStyles);
          const blurGlass = resolveVar(
            rootStyles["--backdrop-blur-glass"],
            rootStyles,
          );
          const toastBg = resolveVar(toastStyles.background, rootStyles);
          const toastBlur = resolveVar(
            toastStyles["backdrop-filter"],
            rootStyles,
          );

          const expectedCanvas = resolveVar(rootStyles["--bg-canvas"], rootStyles);
          const expectedSidebar = resolveVar(
            rootStyles["--bg-sidebar"],
            rootStyles,
          );
          const expectedElevated = resolveVar(
            rootStyles["--bg-elevated"],
            rootStyles,
          );

          if (row.expectTranslucentChrome) {
            expect(htmlBg).toBe("transparent");
            expect(extractColorAlpha(sidebarBg)).toBeLessThan(1);
            expect(extractColorAlpha(titlebarBg)).toBeLessThan(1);
          } else {
            expect(htmlBg).toBe(expectedCanvas);
            expect(extractColorAlpha(htmlBg)).toBe(1);
            expect(sidebarBg).toBe(expectedSidebar);
            expect(extractColorAlpha(sidebarBg)).toBe(1);
            expect(titlebarBg).toBe(expectedCanvas);
            expect(extractColorAlpha(titlebarBg)).toBe(1);
          }

          if (row.expectOpaqueGlass) {
            expect(glassBg).toBe(expectedElevated);
            expect(extractColorAlpha(glassBg)).toBe(1);
            expect(blurGlass).toBe("none");
            expect(toastBg).toBe(expectedElevated);
            expect(toastBlur).toBe("none");
          } else {
            expect(extractColorAlpha(glassBg)).toBeLessThan(1);
            expect(blurGlass).toBe(
              row.theme === "dark" ? "blur(18px)" : "blur(16px)",
            );
            expect(toastBlur).toBe(blurGlass);
          }
        }
      });
    }
  });

  describe("R16: Solid white-text button contrast >= 4.87:1 (OKLCH) across all 12 pairs & atomic globals.css migration", () => {
    const SOLID_BUTTON_TOKENS = [
      "--accent-solid",
      "--accent-solid-hover",
      "--sem-danger-solid",
      "--sem-danger-solid-hover",
      "--sem-warning-solid",
      "--sem-warning-solid-hover",
    ] as const;

    it("verifies all 12 Light/Dark solid button tokens vs --ink-on-accent are in sRGB gamut and >= 4.87:1 (OKLCH) / >= 4.89:1 (Hex)", () => {
      const themes = [
        { theme: "light", selector: ":root" as const },
        { theme: "dark", selector: ".dark" as const },
      ] as const;

      let checkedPairs = 0;
      for (const { theme, selector } of themes) {
        const ink = extractDualDeclarationsFromRules(
          tokenRules,
          selector,
          "--ink-inverse",
        );
        const hasOnAccentAlias = tokenRules.some(
          (r) =>
            r.media === null &&
            r.selector === selector &&
            r.declarations["--ink-on-accent"] === "var(--ink-inverse)",
        );
        expect(hasOnAccentAlias, `${theme} --ink-on-accent alias`).toBe(true);
        const inkOklchRgb = parseColorToSrgb(ink.oklch);
        const inkHexRgb = parseColorToSrgb(ink.hex);

        for (const token of SOLID_BUTTON_TOKENS) {
          const bg = extractDualDeclarationsFromRules(
            tokenRules,
            selector,
            token,
          );
          const bgOklchRgb = parseColorToSrgb(bg.oklch);
          const bgHexRgb = parseColorToSrgb(bg.hex);

          // Strict sRGB gamut check (no out-of-gamut clipping)
          for (const ch of [bgOklchRgb.r, bgOklchRgb.g, bgOklchRgb.b]) {
            expect(ch, `${theme} ${token} sRGB gamut`).toBeGreaterThanOrEqual(
              -0.002,
            );
            expect(ch, `${theme} ${token} sRGB gamut`).toBeLessThanOrEqual(
              1.002,
            );
          }

          const oklchRatio = contrastRatio(bgOklchRgb, inkOklchRgb);
          const hexRatio = contrastRatio(bgHexRgb, inkHexRgb);

          expect(
            oklchRatio,
            `${theme} ${token} OKLCH contrast vs --ink-on-accent`,
          ).toBeGreaterThanOrEqual(4.87);
          expect(
            hexRatio,
            `${theme} ${token} Hex contrast vs --ink-on-accent`,
          ).toBeGreaterThanOrEqual(4.89);
          checkedPairs++;
        }

        // Also validate --sem-success-solid
        const successBg = extractDualDeclarationsFromRules(
          tokenRules,
          selector,
          "--sem-success-solid",
        );
        expect(
          contrastRatio(parseColorToSrgb(successBg.oklch), inkOklchRgb),
        ).toBeGreaterThanOrEqual(4.8);
      }

      expect(checkedPairs).toBe(12);
    });

    it("verifies .navis-accent-btn & .cds-btn-danger in globals.css resolve to >= 4.8:1 in both Light and Dark default/hover states", () => {
      const accentRule = globalsRules.find(
        (r) => r.selector === ".navis-accent-btn",
      );
      const accentHoverRule = globalsRules.find(
        (r) => r.selector === ".navis-accent-btn:hover:not(:disabled)",
      );
      const dangerRule = globalsRules.find(
        (r) => r.selector === ".cds-btn-danger",
      );
      const dangerHoverRule = globalsRules.find(
        (r) => r.selector === ".cds-btn-danger:hover:not(:disabled)",
      );

      expect(accentRule?.declarations["background-color"]).toBe(
        "var(--accent-solid)",
      );
      expect(accentRule?.declarations.color).toBe("var(--ink-on-accent)");
      expect(accentHoverRule?.declarations["background-color"]).toBe(
        "var(--accent-solid-hover)",
      );

      expect(dangerRule?.declarations["background-color"]).toBe(
        "var(--sem-danger-solid)",
      );
      expect(dangerRule?.declarations.color).toBe("var(--ink-on-accent)");
      expect(dangerHoverRule?.declarations["background-color"]).toBe(
        "var(--sem-danger-solid-hover)",
      );

      const { getByTestId } = render(
        <div>
          <button
            type="button"
            className="navis-accent-btn"
            data-testid="send-btn"
          >
            发送
          </button>
          <button
            type="button"
            className="cds-btn-danger"
            data-testid="danger-btn"
          >
            确认删除
          </button>
        </div>,
      );
      expect(getByTestId("send-btn")).toHaveClass("navis-accent-btn");
      expect(getByTestId("danger-btn")).toHaveClass("cds-btn-danger");

      for (const theme of ["light", "dark"] as const) {
        document.documentElement.className = theme === "dark" ? "dark" : "";
        const rootVars = evaluateCascade(
          tokenRules,
          document.documentElement,
          "no-preference",
        );

        const fg = parseColorToSrgb(
          resolveVar(accentRule?.declarations.color ?? "", rootVars),
        );
        for (const [label, bgExpr] of [
          ["accent-default", accentRule?.declarations["background-color"]],
          ["accent-hover", accentHoverRule?.declarations["background-color"]],
          ["danger-default", dangerRule?.declarations["background-color"]],
          ["danger-hover", dangerHoverRule?.declarations["background-color"]],
        ] as const) {
          const bg = parseColorToSrgb(resolveVar(bgExpr ?? "", rootVars));
          expect(
            contrastRatio(bg, fg),
            `${theme} ${label} computed contrast`,
          ).toBeGreaterThanOrEqual(4.8);
        }
      }
    });
  });

  describe("Motion v15 presets & NavisIcon optical governance smoke checks", () => {
    it("pairs every visualDuration spring with explicit bounce", () => {
      const springKeys = Object.keys(MOTION_SPRING);
      expect(springKeys).toHaveLength(9);
      for (const [name, transition] of Object.entries(MOTION_SPRING)) {
        expect(transition, name).toMatchObject({
          type: "spring",
          visualDuration: expect.any(Number),
          bounce: expect.any(Number),
        });
      }
      expect(MOTION_TRANSITION.layoutAutoMass).toMatchObject({
        type: "spring",
        visualDuration: 0.26,
        bounce: 0,
        mass: "auto",
      });
      expect(resolveTransformOrigin("top", "end")).toBe("bottom right");
      expect(resolveTransformOrigin("bottom", "start")).toBe("top left");
    });

    it("renders NavisIcon with governed optical strokeWidth per scale", () => {
      const { container } = render(
        <div>
          <NavisIcon icon={Compass} scale="xs" data-testid="icon-xs" />
          <NavisIcon icon={Compass} scale="md" data-testid="icon-md" />
          <NavisIcon icon={Compass} scale="xl" data-testid="icon-xl" />
        </div>,
      );
      const svgs = container.querySelectorAll("svg");
      expect(svgs).toHaveLength(3);
      expect(svgs[0]).toHaveAttribute("width", String(NAVIS_ICON_PRESETS.xs.size));
      expect(svgs[0]).toHaveAttribute(
        "stroke-width",
        String(NAVIS_ICON_PRESETS.xs.strokeWidth),
      );
      expect(svgs[1]).toHaveAttribute("width", String(NAVIS_ICON_PRESETS.md.size));
      expect(svgs[1]).toHaveAttribute(
        "stroke-width",
        String(NAVIS_ICON_PRESETS.md.strokeWidth),
      );
      expect(svgs[2]).toHaveAttribute("width", String(NAVIS_ICON_PRESETS.xl.size));
      expect(svgs[2]).toHaveAttribute("aria-hidden", "true");
    });

    it("renders NavisMotionProvider cleanly across system and reduced motion preferences", () => {
      const prevSettings = useAppStore.getState().appSettings;
      try {
        useAppStore.setState({
          appSettings: { ...prevSettings, reducedMotion: "reduced" },
        });
        const { getByTestId, rerender } = render(
          <NavisMotionProvider>
            <div data-testid="motion-child">Navis Motion Ready</div>
          </NavisMotionProvider>,
        );
        expect(getByTestId("motion-child")).toHaveTextContent(
          "Navis Motion Ready",
        );

        act(() => {
          useAppStore.setState({
            appSettings: { ...prevSettings, reducedMotion: "system" },
          });
        });
        rerender(
          <NavisMotionProvider>
            <div data-testid="motion-child">Navis Motion System</div>
          </NavisMotionProvider>,
        );
        expect(getByTestId("motion-child")).toHaveTextContent(
          "Navis Motion System",
        );
      } finally {
        act(() => {
          useAppStore.setState({ appSettings: prevSettings });
        });
      }
    });

    it("imports ./tokens.css and ./sonner.css in globals.css without overriding core v2.0 tokens", () => {
      expect(GLOBALS_CSS).toContain('@import "./tokens.css";');
      expect(GLOBALS_CSS).toContain('@import "./sonner.css";');
      const globalsRoot = globalsRules.find((r) => r.selector === ":root");
      expect(globalsRoot?.declarations["--bg-canvas"]).toBeUndefined();
      expect(globalsRoot?.declarations["--accent"]).toBeUndefined();
      expect(globalsRoot?.declarations["--accent-solid"]).toBeUndefined();
      expect(globalsRoot?.declarations["--sem-danger-solid"]).toBeUndefined();
    });
  });
});
