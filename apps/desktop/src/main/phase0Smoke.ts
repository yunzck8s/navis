import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { executeManaged } from "./managedRuntime.js";
import path from "node:path";
import {
  app,
  type BrowserWindow,
  type Session,
  utilityProcess,
} from "electron";
import { buildMinimalAgentWorkerEnv } from "../shared/workerEnv.js";
import type { PiSmokeWorkerReport } from "../workers/piSmokeWorker.js";
import type { OpsDaemonClient } from "./opsDaemonClient.js";

export const PHASE0_SMOKE_SWITCH = "navis-phase0-smoke";
export const PHASE0_SMOKE_REPORT_FILENAME = "phase0-smoke-report.json";

export interface Phase0SmokeNetworkTracker {
  networkErrors: Array<{ url: string; error: string; resourceType: string }>;
  httpErrors: Array<{ url: string; statusCode: number; resourceType: string }>;
  dispose: () => void;
}

export interface Phase0SmokeFontFamilyResult {
  family: string;
  sample: string;
  weightsTested: number[];
  loadedFaces: number;
  allLoaded: boolean;
  checked: boolean;
  statuses: string[];
  error?: string;
}

export interface Phase0SmokeContrastPairResult {
  theme: "light" | "dark";
  label: string;
  bgRaw: string;
  fgRaw: string;
  bgRgb: [number, number, number, number];
  fgRgb: [number, number, number, number];
  ratio: number;
  passed: boolean;
}

export interface Phase0SmokeR15CellResult {
  theme: "light" | "dark";
  material: "mica" | "vibrancy";
  focused: boolean;
  reduceTransparency: boolean;
  htmlBgAlpha: number;
  bodyBgAlpha: number;
  rootElBgAlpha: number;
  sidebarAlpha: number;
  titlebarAlpha: number;
  glassAlpha: number;
  backdropBlurGlass: string;
  passed: boolean;
  failureReason?: string;
}

export interface Phase0SmokeReport {
  timestamp: string;
  passed: boolean;
  isPackaged: boolean;
  appVersion: string;
  electronVersion: string;
  chromeVersion: string;
  platform: string;
  arch: string;
  userDataDir: string;
  reportPath: string;
  managedTools: { search: boolean; diagnostics: boolean };
  updatesOffline: boolean;
  checkA_piAsarRuntime: PiSmokeWorkerReport;
  checkB_offlineFonts: {
    passed: boolean;
    offlineEmulationEnabled: boolean;
    computedFonts: {
      bodyFontFamily: string;
      cjkFontFamily: string;
      codeFontFamily: string;
      bodyPrimaryIsGeist: boolean;
      cjkUsesNotoBeforeYaHei: boolean;
      codePrimaryIsJetBrainsMono: boolean;
      yaHeiNotPrimary: boolean;
    };
    families: Phase0SmokeFontFamilyResult[];
    networkErrors: Array<{ url: string; error: string; resourceType: string }>;
    httpErrors: Array<{
      url: string;
      statusCode: number;
      resourceType: string;
    }>;
    errors: string[];
  };
  checkC_chromiumR16R15: {
    passed: boolean;
    r16Contrast: {
      passed: boolean;
      threshold: number;
      minRatio: number;
      minPair: string;
      pairCount: number;
      pairs: Phase0SmokeContrastPairResult[];
    };
    r15Cascade: {
      passed: boolean;
      osPrefersReducedTransparency: boolean;
      cellCount: number;
      failedCells: Phase0SmokeR15CellResult[];
      cells: Phase0SmokeR15CellResult[];
    };
    errors: string[];
  };
  checkD_launchHealth: {
    passed: boolean;
    agentReady: boolean;
    opsDaemonHealthy: boolean;
    opsDaemonHealthz: { status: string; service?: string } | null;
    uncaughtExceptions: string[];
    unhandledRejections: string[];
    renderProcessGone: string[];
    rendererConsoleErrors: string[];
  };
  errors: string[];
}

/**
 * Installs offline Chromium network emulation and request error/404 trackers
 * BEFORE the main window loads index.html so Check B proves zero network hits
 * from first paint through explicit 5-font loading.
 */
export function preparePhase0SmokeSession(
  sess: Session,
): Phase0SmokeNetworkTracker {
  const networkErrors: Array<{
    url: string;
    error: string;
    resourceType: string;
  }> = [];
  const httpErrors: Array<{
    url: string;
    statusCode: number;
    resourceType: string;
  }> = [];

  sess.enableNetworkEmulation({ offline: true });

  sess.webRequest.onErrorOccurred((details) => {
    networkErrors.push({
      url: details.url,
      error: details.error,
      resourceType: details.resourceType,
    });
  });

  sess.webRequest.onCompleted((details) => {
    if (details.statusCode >= 400) {
      httpErrors.push({
        url: details.url,
        statusCode: details.statusCode,
        resourceType: details.resourceType,
      });
    }
  });

  return {
    networkErrors,
    httpErrors,
    dispose: () => {
      try {
        sess.webRequest.onErrorOccurred(null);
        sess.webRequest.onCompleted(null);
        sess.disableNetworkEmulation();
      } catch {
        // ignore teardown errors
      }
    },
  };
}

async function runCheckAPiWorker(mainDir: string): Promise<PiSmokeWorkerReport> {
  const workerPath = path.join(mainDir, "workers/piSmokeWorker.js");
  if (!fs.existsSync(workerPath)) {
    return {
      type: "result",
      passed: false,
      durationMs: 0,
      moduleUrl: workerPath,
      runningFromAsar: workerPath.toLowerCase().includes("app.asar"),
      envHygiene: {
        passed: false,
        noProxy: "",
        hasLoopbackNoProxy: false,
        leakedSecretKeys: [],
      },
      piSession: {
        passed: false,
        sessionCreated: false,
        extensionErrorCount: 0,
        extensionErrors: [],
        jitiErrors: [],
        loadedExtensions: [],
        activeToolNames: [],
        allToolNames: [],
        hasCodemodeExtension: false,
        hasCodemodeTool: false,
        error: `Worker script not found: ${workerPath}`,
      },
      photonResize: {
        passed: false,
        wasResized: false,
        originalWidth: 0,
        originalHeight: 0,
        width: 0,
        height: 0,
        mimeType: "",
        base64Length: 0,
        enoentErrors: [],
      },
      errors: [`Worker script not found: ${workerPath}`],
    };
  }

  // Inject a dummy sentinel into the source env passed to buildMinimalAgentWorkerEnv
  // to verify R04 stripping inside the live Utility Process without exposing real secrets.
  const workerEnv = buildMinimalAgentWorkerEnv({
    ...process.env,
    NAVIS_PHASE0_SMOKE_SENTINEL_SECRET: "must-be-stripped-by-r04",
  });

  const child = utilityProcess.fork(workerPath, [], {
    serviceName: "navis-phase0-pi-smoke",
    env: workerEnv,
    stdio: "pipe",
  });

  const stderrLines: string[] = [];
  child.stderr?.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8").trim();
    if (text) stderrLines.push(text);
  });

  return await new Promise<PiSmokeWorkerReport>((resolve) => {
    let settled = false;
    const finish = (report: PiSmokeWorkerReport) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try {
        child.kill();
      } catch {
        // ignore
      }
      resolve(report);
    };

    const timeout = setTimeout(() => {
      finish({
        type: "result",
        passed: false,
        durationMs: 30_000,
        moduleUrl: workerPath,
        runningFromAsar: workerPath.toLowerCase().includes("app.asar"),
        envHygiene: {
          passed: false,
          noProxy: "",
          hasLoopbackNoProxy: false,
          leakedSecretKeys: [],
        },
        piSession: {
          passed: false,
          sessionCreated: false,
          extensionErrorCount: 0,
          extensionErrors: [],
          jitiErrors: [],
          loadedExtensions: [],
          activeToolNames: [],
          allToolNames: [],
          hasCodemodeExtension: false,
          hasCodemodeTool: false,
          error: "piSmokeWorker timed out after 30s",
        },
        photonResize: {
          passed: false,
          wasResized: false,
          originalWidth: 0,
          originalHeight: 0,
          width: 0,
          height: 0,
          mimeType: "",
          base64Length: 0,
          enoentErrors: [],
        },
        errors: [
          "piSmokeWorker timed out after 30s",
          ...stderrLines.map((l) => `stderr: ${l}`),
        ],
      });
    }, 30_000);

    child.on("message", (data: unknown) => {
      const msg = data as PiSmokeWorkerReport;
      if (msg && msg.type === "result") {
        const enoentStderr = stderrLines.filter((line) =>
          /ENOENT|photon_rs_bg\.wasm/i.test(line),
        );
        if (enoentStderr.length > 0) {
          msg.photonResize.enoentErrors.push(...enoentStderr);
          msg.photonResize.passed = false;
          msg.passed = false;
          msg.errors.push(...enoentStderr);
        }
        finish(msg);
      }
    });

    child.once("exit", (code) => {
      if (!settled) {
        finish({
          type: "result",
          passed: false,
          durationMs: 0,
          moduleUrl: workerPath,
          runningFromAsar: workerPath.toLowerCase().includes("app.asar"),
          envHygiene: {
            passed: false,
            noProxy: "",
            hasLoopbackNoProxy: false,
            leakedSecretKeys: [],
          },
          piSession: {
            passed: false,
            sessionCreated: false,
            extensionErrorCount: 0,
            extensionErrors: [],
            jitiErrors: [],
            loadedExtensions: [],
            activeToolNames: [],
            allToolNames: [],
            hasCodemodeExtension: false,
            hasCodemodeTool: false,
            error: `piSmokeWorker exited early with code ${String(code)}`,
          },
          photonResize: {
            passed: false,
            wasResized: false,
            originalWidth: 0,
            originalHeight: 0,
            width: 0,
            height: 0,
            mimeType: "",
            base64Length: 0,
            enoentErrors: [],
          },
          errors: [
            `piSmokeWorker exited early with code ${String(code)}`,
            ...stderrLines.map((l) => `stderr: ${l}`),
          ],
        });
      }
    });

    child.postMessage({ type: "run" });
  });
}

// Fixed compile-time renderer probe script (zero dynamic or user-supplied input).
const RENDERER_CHECK_B_SCRIPT = `
(async () => {
  const errors = [];
  // Wait for React root to finish mounting beyond static boot-shell
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (!document.querySelector(".boot-shell")) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  // Allow one animation frame + microtask flush for App useEffects
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await document.fonts.ready;

  const probeRoot = document.createElement("div");
  probeRoot.id = "__navis-phase0-font-probe";
  probeRoot.style.cssText = "position:fixed;top:-9999px;left:-9999px;pointer-events:none;visibility:hidden;";
  const cjkSpan = document.createElement("span");
  cjkSpan.textContent = "导航集群运维审批配置";
  const codeEl = document.createElement("code");
  codeEl.textContent = "kubectl get pods -n prod";
  probeRoot.appendChild(cjkSpan);
  probeRoot.appendChild(codeEl);
  document.body.appendChild(probeRoot);

  let bodyFontFamily = "";
  let cjkFontFamily = "";
  let codeFontFamily = "";
  try {
    bodyFontFamily = getComputedStyle(document.body).fontFamily;
    cjkFontFamily = getComputedStyle(cjkSpan).fontFamily;
    codeFontFamily = getComputedStyle(codeEl).fontFamily;
  } finally {
    probeRoot.remove();
  }

  const normalize = (s) => s.toLowerCase();
  const splitFamilies = (stack) =>
    stack.split(",").map((p) => p.trim().replace(/^["']|["']$/g, ""));

  const bodyList = splitFamilies(bodyFontFamily);
  const cjkList = splitFamilies(cjkFontFamily);
  const codeList = splitFamilies(codeFontFamily);

  const bodyPrimaryIsGeist = bodyList.length > 0 && normalize(bodyList[0]) === "geist variable";
  const yaHeiNotPrimary =
    bodyList.length > 0 &&
    !normalize(bodyList[0]).includes("microsoft yahei") &&
    cjkList.length > 0 &&
    !normalize(cjkList[0]).includes("microsoft yahei");

  const idxNotoCjk = cjkList.findIndex((f) => normalize(f) === "noto sans sc variable");
  const idxYaHeiCjk = cjkList.findIndex((f) => normalize(f).includes("microsoft yahei"));
  const cjkUsesNotoBeforeYaHei =
    idxNotoCjk >= 0 && (idxYaHeiCjk === -1 || idxNotoCjk < idxYaHeiCjk);

  const codePrimaryIsJetBrainsMono =
    codeList.length > 0 && normalize(codeList[0]) === "jetbrains mono variable";

  if (!bodyPrimaryIsGeist) {
    errors.push("Body primary fontFamily is not 'Geist Variable': " + bodyFontFamily);
  }
  if (!cjkUsesNotoBeforeYaHei) {
    errors.push("CJK fontFamily does not resolve 'Noto Sans SC Variable' before Microsoft YaHei: " + cjkFontFamily);
  }
  if (!codePrimaryIsJetBrainsMono) {
    errors.push("Code primary fontFamily is not 'JetBrains Mono Variable': " + codeFontFamily);
  }
  if (!yaHeiNotPrimary) {
    errors.push("Microsoft YaHei resolved as primary font");
  }

  const fontSpecs = [
    { family: "Geist Variable", weights: [400, 500, 600, 700], sample: "Navis Cowork Ops 0123456789" },
    { family: "JetBrains Mono Variable", weights: [400, 500, 600], sample: "kubectl get pods -n prod 0123456789" },
    { family: "Newsreader Variable", weights: [400, 500, 600], sample: "Navis Editorial Architecture" },
    { family: "Atkinson Hyperlegible Next Variable", weights: [400, 500, 700], sample: "Approve rollout Il10O" },
    { family: "Noto Sans SC Variable", weights: [400, 500, 600, 700], sample: "导航集群运维审批配置" },
  ];

  const families = [];
  for (const spec of fontSpecs) {
    const statuses = [];
    let totalFaces = 0;
    let allLoaded = true;
    let checked = true;
    let familyError = undefined;
    try {
      for (const w of spec.weights) {
        const descriptor = w + ' 14px "' + spec.family + '"';
        const loaded = await document.fonts.load(descriptor, spec.sample);
        if (!loaded || loaded.length === 0) {
          allLoaded = false;
          statuses.push(w + ":empty");
        } else {
          totalFaces += loaded.length;
          for (const face of loaded) {
            statuses.push(w + ":" + face.status);
            if (face.status !== "loaded") {
              allLoaded = false;
            }
          }
        }
        if (!document.fonts.check(descriptor, spec.sample)) {
          checked = false;
        }
      }
    } catch (e) {
      allLoaded = false;
      checked = false;
      familyError = e instanceof Error ? e.message : String(e);
    }
    if (!allLoaded || !checked || totalFaces === 0) {
      errors.push(
        "Font '" + spec.family + "' failed offline load: totalFaces=" + totalFaces +
        ", allLoaded=" + allLoaded + ", checked=" + checked +
        (familyError ? ", error=" + familyError : "")
      );
    }
    families.push({
      family: spec.family,
      sample: spec.sample,
      weightsTested: spec.weights,
      loadedFaces: totalFaces,
      allLoaded: allLoaded && totalFaces > 0,
      checked,
      statuses,
      ...(familyError ? { error: familyError } : {}),
    });
  }

  return {
    computedFonts: {
      bodyFontFamily,
      cjkFontFamily,
      codeFontFamily,
      bodyPrimaryIsGeist,
      cjkUsesNotoBeforeYaHei,
      codePrimaryIsJetBrainsMono,
      yaHeiNotPrimary,
    },
    families,
    errors,
  };
})()
`;

const RENDERER_CHECK_C_SCRIPT = `
(async () => {
  const errors = [];
  const root = document.documentElement;
  const savedClassName = root.className;
  const savedMaterial = root.getAttribute("data-window-material");
  const savedFocused = root.getAttribute("data-window-focused");
  const savedReduce = root.getAttribute("data-reduce-transparency");

  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true, colorSpace: "srgb" });

  function rasterizeColor(cssColor) {
    if (!ctx) throw new Error("2D canvas context unavailable");
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "rgba(0, 0, 0, 0)";
    ctx.fillStyle = cssColor;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  }

  function relLum(rgb) {
    const lin = (v) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  }

  function contrastRatio(c1, c2) {
    const l1 = relLum(c1);
    const l2 = relLum(c2);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }

  function resolveTokenColor(probeEl, tokenExpr) {
    probeEl.style.backgroundColor = "";
    probeEl.style.backgroundColor = tokenExpr;
    const raw = getComputedStyle(probeEl).backgroundColor;
    return { raw, rgba: rasterizeColor(raw) };
  }

  const probeHost = document.createElement("div");
  probeHost.id = "__navis-phase0-r16-r15-probe";
  probeHost.style.cssText = "position:fixed;top:-9999px;left:-9999px;pointer-events:none;";
  document.body.appendChild(probeHost);

  const pairs = [];
  const cells = [];
  const THRESHOLD = 4.8;
  const SOLID_TOKENS = [
    "--accent-solid",
    "--accent-solid-hover",
    "--sem-danger-solid",
    "--sem-danger-solid-hover",
    "--sem-warning-solid",
    "--sem-warning-solid-hover",
  ];
  const osPrefersReducedTransparency = window.matchMedia("(prefers-reduced-transparency: reduce)").matches;

  try {
    // --- R16: Real Chromium Rendered RGB Contrast ---
    for (const theme of ["light", "dark"]) {
      root.classList.toggle("dark", theme === "dark");

      const accentBtn = document.createElement("button");
      accentBtn.type = "button";
      accentBtn.className = "navis-accent-btn";
      accentBtn.textContent = "发送";
      probeHost.appendChild(accentBtn);

      const dangerBtn = document.createElement("button");
      dangerBtn.type = "button";
      dangerBtn.className = "cds-btn-danger";
      dangerBtn.textContent = "确认删除";
      probeHost.appendChild(dangerBtn);

      const classProbes = [
        { label: ".navis-accent-btn", el: accentBtn },
        { label: ".cds-btn-danger", el: dangerBtn },
      ];
      for (const cp of classProbes) {
        const cs = getComputedStyle(cp.el);
        const bgRaw = cs.backgroundColor;
        const fgRaw = cs.color;
        const bgRgb = rasterizeColor(bgRaw);
        const fgRgb = rasterizeColor(fgRaw);
        const ratio = Number(contrastRatio(bgRgb, fgRgb).toFixed(3));
        const passed = bgRgb[3] === 255 && fgRgb[3] === 255 && ratio >= THRESHOLD;
        if (!passed) {
          errors.push("R16 " + theme + " " + cp.label + " failed contrast: " + ratio + " < " + THRESHOLD);
        }
        pairs.push({ theme, label: cp.label, bgRaw, fgRaw, bgRgb, fgRgb, ratio, passed });
      }
      accentBtn.remove();
      dangerBtn.remove();

      for (const token of SOLID_TOKENS) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.style.backgroundColor = "var(" + token + ")";
        btn.style.color = "var(--ink-on-accent)";
        btn.textContent = "Action";
        probeHost.appendChild(btn);

        const cs = getComputedStyle(btn);
        const bgRaw = cs.backgroundColor;
        const fgRaw = cs.color;
        const bgRgb = rasterizeColor(bgRaw);
        const fgRgb = rasterizeColor(fgRaw);
        const ratio = Number(contrastRatio(bgRgb, fgRgb).toFixed(3));
        const passed = bgRgb[3] === 255 && fgRgb[3] === 255 && ratio >= THRESHOLD;
        if (!passed) {
          errors.push("R16 " + theme + " " + token + " failed contrast: " + ratio + " < " + THRESHOLD);
        }
        pairs.push({ theme, label: token, bgRaw, fgRaw, bgRgb, fgRgb, ratio, passed });
        btn.remove();
      }
    }

    // --- R15: Real Chromium Cascade & Specificity Matrix ---
    const colorProbe = document.createElement("div");
    probeHost.appendChild(colorProbe);

    for (const theme of ["light", "dark"]) {
      root.classList.toggle("dark", theme === "dark");
      for (const material of ["mica", "vibrancy"]) {
        root.setAttribute("data-window-material", material);
        for (const focused of [true, false]) {
          root.setAttribute("data-window-focused", focused ? "true" : "false");
          for (const reduceTransparency of [false, true]) {
            if (reduceTransparency) {
              root.setAttribute("data-reduce-transparency", "true");
            } else {
              root.removeAttribute("data-reduce-transparency");
            }

            const rootCs = getComputedStyle(root);
            const bodyCs = getComputedStyle(document.body);
            const rootEl = document.getElementById("root");
            const htmlBg = rasterizeColor(rootCs.backgroundColor);
            const bodyBg = rasterizeColor(bodyCs.backgroundColor);
            const rootElBg = rootEl ? rasterizeColor(getComputedStyle(rootEl).backgroundColor) : [0, 0, 0, 0];
            const sidebar = resolveTokenColor(colorProbe, "var(--bg-chrome-sidebar)");
            const titlebar = resolveTokenColor(colorProbe, "var(--bg-chrome-titlebar)");
            const glass = resolveTokenColor(colorProbe, "var(--bg-glass)");
            const canvasTok = resolveTokenColor(colorProbe, "var(--bg-canvas)");
            const sidebarTok = resolveTokenColor(colorProbe, "var(--bg-sidebar)");
            const elevatedTok = resolveTokenColor(colorProbe, "var(--bg-elevated)");
            const backdropBlurGlass = rootCs.getPropertyValue("--backdrop-blur-glass").trim();

            const expectOpaqueGlass = reduceTransparency || osPrefersReducedTransparency;
            const expectTranslucentChrome = !expectOpaqueGlass && focused;

            const rgbEq = (a, b) =>
              Math.abs(a[0] - b[0]) <= 1 &&
              Math.abs(a[1] - b[1]) <= 1 &&
              Math.abs(a[2] - b[2]) <= 1 &&
              Math.abs(a[3] - b[3]) <= 1;

            const reasons = [];
            if (bodyBg[3] !== 0) {
              reasons.push("body background not transparent (alpha=" + bodyBg[3] + ")");
            }
            if (rootElBg[3] !== 0) {
              reasons.push("#root background not transparent (alpha=" + rootElBg[3] + ")");
            }
            if (expectTranslucentChrome) {
              if (htmlBg[3] !== 0) reasons.push("html bg expected transparent, got alpha=" + htmlBg[3]);
              if (!(sidebar.rgba[3] > 0 && sidebar.rgba[3] < 255)) reasons.push("sidebar expected translucent, got alpha=" + sidebar.rgba[3]);
              if (!(titlebar.rgba[3] > 0 && titlebar.rgba[3] < 255)) reasons.push("titlebar expected translucent, got alpha=" + titlebar.rgba[3]);
            } else {
              if (htmlBg[3] !== 255 || !rgbEq(htmlBg, canvasTok.rgba)) reasons.push("html bg expected opaque --bg-canvas");
              if (sidebar.rgba[3] !== 255 || !rgbEq(sidebar.rgba, sidebarTok.rgba)) reasons.push("sidebar expected opaque --bg-sidebar");
              if (titlebar.rgba[3] !== 255 || !rgbEq(titlebar.rgba, canvasTok.rgba)) reasons.push("titlebar expected opaque --bg-canvas");
            }

            if (expectOpaqueGlass) {
              if (backdropBlurGlass !== "none") reasons.push("--backdrop-blur-glass expected 'none', got '" + backdropBlurGlass + "'");
              if (glass.rgba[3] !== 255 || !rgbEq(glass.rgba, elevatedTok.rgba)) reasons.push("--bg-glass expected opaque --bg-elevated, got alpha=" + glass.rgba[3]);
            } else {
              const expectedBlur = theme === "dark" ? "blur(18px)" : "blur(16px)";
              if (backdropBlurGlass !== expectedBlur) reasons.push("--backdrop-blur-glass expected '" + expectedBlur + "', got '" + backdropBlurGlass + "'");
              if (!(glass.rgba[3] > 0 && glass.rgba[3] < 255)) reasons.push("--bg-glass expected translucent, got alpha=" + glass.rgba[3]);
            }

            const passed = reasons.length === 0;
            if (!passed) {
              errors.push(
                "R15 " + theme + "/" + material + "/focused=" + focused + "/reduce=" + reduceTransparency + ": " + reasons.join("; ")
              );
            }
            cells.push({
              theme,
              material,
              focused,
              reduceTransparency,
              htmlBgAlpha: htmlBg[3],
              bodyBgAlpha: bodyBg[3],
              rootElBgAlpha: rootElBg[3],
              sidebarAlpha: sidebar.rgba[3],
              titlebarAlpha: titlebar.rgba[3],
              glassAlpha: glass.rgba[3],
              backdropBlurGlass,
              passed,
              ...(reasons.length > 0 ? { failureReason: reasons.join("; ") } : {}),
            });
          }
        }
      }
    }
  } finally {
    probeHost.remove();
    root.className = savedClassName;
    if (savedMaterial === null) root.removeAttribute("data-window-material");
    else root.setAttribute("data-window-material", savedMaterial);
    if (savedFocused === null) root.removeAttribute("data-window-focused");
    else root.setAttribute("data-window-focused", savedFocused);
    if (savedReduce === null) root.removeAttribute("data-reduce-transparency");
    else root.setAttribute("data-reduce-transparency", savedReduce);
  }

  let minRatio = Infinity;
  let minPair = "";
  for (const p of pairs) {
    if (p.ratio < minRatio) {
      minRatio = p.ratio;
      minPair = p.theme + " " + p.label;
    }
  }
  const r16Passed = pairs.length === 16 && pairs.every((p) => p.passed);
  const failedCells = cells.filter((c) => !c.passed);
  const r15Passed = cells.length === 16 && failedCells.length === 0;

  return {
    passed: r16Passed && r15Passed,
    r16Contrast: {
      passed: r16Passed,
      threshold: THRESHOLD,
      minRatio: Number.isFinite(minRatio) ? minRatio : 0,
      minPair,
      pairCount: pairs.length,
      pairs,
    },
    r15Cascade: {
      passed: r15Passed,
      osPrefersReducedTransparency,
      cellCount: cells.length,
      failedCells,
      cells,
    },
    errors,
  };
})()
`;

export interface RunPhase0SmokeOptions {
  agentReady: Promise<boolean>;
  mainWindow: BrowserWindow;
  mainDir: string;
  opsDaemon: OpsDaemonClient | null;
  networkTracker: Phase0SmokeNetworkTracker;
  uncaughtExceptions: string[];
  unhandledRejections: string[];
  renderProcessGone: string[];
  rendererConsoleErrors: string[];
}

export async function runPhase0PackagedSmoke(
  opts: RunPhase0SmokeOptions,
): Promise<Phase0SmokeReport> {
  const { mainWindow, mainDir, opsDaemon, networkTracker } = opts;
  const userDataDir = app.getPath("userData");
  const reportPath = path.join(userDataDir, PHASE0_SMOKE_REPORT_FILENAME);
  const errors: string[] = [];

  // Ensure offline emulation is active on the window's own session as well.
  mainWindow.webContents.session.enableNetworkEmulation({ offline: true });

  // Run Check A (Pi Worker + Photon WASM) in parallel with Check D healthz
  const [checkA, opsDaemonHealthz, agentReady] = await Promise.all([
    runCheckAPiWorker(mainDir),
    opsDaemon ? opsDaemon.healthz().catch(() => null) : Promise.resolve(null),
    opts.agentReady,
  ]);
  if (!checkA.passed) {
    errors.push(...checkA.errors.map((e) => `Check A: ${e}`));
  }

  // Run Check B (Offline 5-Font Verification in real Chromium)
  let checkBResult: {
    computedFonts: Phase0SmokeReport["checkB_offlineFonts"]["computedFonts"];
    families: Phase0SmokeFontFamilyResult[];
    errors: string[];
  };
  try {
    checkBResult = (await mainWindow.webContents.executeJavaScript(
      RENDERER_CHECK_B_SCRIPT,
      true,
    )) as typeof checkBResult;
  } catch (err) {
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    checkBResult = {
      computedFonts: {
        bodyFontFamily: "",
        cjkFontFamily: "",
        codeFontFamily: "",
        bodyPrimaryIsGeist: false,
        cjkUsesNotoBeforeYaHei: false,
        codePrimaryIsJetBrainsMono: false,
        yaHeiNotPrimary: false,
      },
      families: [],
      errors: [`executeJavaScript Check B failed: ${msg}`],
    };
  }

  const checkBPassed =
    checkBResult.errors.length === 0 &&
    checkBResult.families.length === 5 &&
    checkBResult.families.every((f) => f.allLoaded && f.checked) &&
    checkBResult.computedFonts.bodyPrimaryIsGeist &&
    checkBResult.computedFonts.cjkUsesNotoBeforeYaHei &&
    checkBResult.computedFonts.codePrimaryIsJetBrainsMono &&
    checkBResult.computedFonts.yaHeiNotPrimary &&
    networkTracker.networkErrors.length === 0 &&
    networkTracker.httpErrors.length === 0;

  if (!checkBPassed) {
    errors.push(...checkBResult.errors.map((e) => `Check B: ${e}`));
    if (networkTracker.networkErrors.length > 0) {
      errors.push(
        `Check B: ${networkTracker.networkErrors.length} network error(s) detected`,
      );
    }
    if (networkTracker.httpErrors.length > 0) {
      errors.push(
        `Check B: ${networkTracker.httpErrors.length} HTTP >=400 error(s) detected`,
      );
    }
  }

  // Run Check C (Real Chromium Rendered RGB Contrast R16 & CSS Cascade R15)
  let checkCResult: Phase0SmokeReport["checkC_chromiumR16R15"];
  try {
    checkCResult = (await mainWindow.webContents.executeJavaScript(
      RENDERER_CHECK_C_SCRIPT,
      true,
    )) as Phase0SmokeReport["checkC_chromiumR16R15"];
  } catch (err) {
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    checkCResult = {
      passed: false,
      r16Contrast: {
        passed: false,
        threshold: 4.8,
        minRatio: 0,
        minPair: "",
        pairCount: 0,
        pairs: [],
      },
      r15Cascade: {
        passed: false,
        osPrefersReducedTransparency: false,
        cellCount: 0,
        failedCells: [],
        cells: [],
      },
      errors: [`executeJavaScript Check C failed: ${msg}`],
    };
  }
  if (!checkCResult.passed) {
    errors.push(...checkCResult.errors.map((e) => `Check C: ${e}`));
  }

  // Check D: Launch health & ops-daemon
  const opsDaemonHealthy = opsDaemonHealthz?.status === "ok";
  const checkDPassed =
    agentReady &&
    opsDaemonHealthy &&
    opts.uncaughtExceptions.length === 0 &&
    opts.unhandledRejections.length === 0 &&
    opts.renderProcessGone.length === 0;

  if (!agentReady) errors.push("Check D: production Agent Worker did not start");
  if (!opsDaemonHealthy) {
    errors.push(
      `Check D: ops-daemon healthz not ok (${JSON.stringify(opsDaemonHealthz)})`,
    );
  }
  if (opts.uncaughtExceptions.length > 0) {
    errors.push(
      `Check D: ${opts.uncaughtExceptions.length} uncaughtException(s)`,
    );
  }
  if (opts.unhandledRejections.length > 0) {
    errors.push(
      `Check D: ${opts.unhandledRejections.length} unhandledRejection(s)`,
    );
  }
  if (opts.renderProcessGone.length > 0) {
    errors.push(
      `Check D: ${opts.renderProcessGone.length} render-process-gone event(s)`,
    );
  }

  // These fixtures exercise app.asar with production fuses and no external I/O.
  const managedTools = { search: false, diagnostics: false };
  try {
    const result = await executeManaged({
      action: "search",
      query: "offline fixture",
      response: JSON.stringify({ jsonrpc: "2.0", id: 1, result: {
        content: [{ type: "text", text: "Title: Fixture\nURL: https://example.org\nText: Example" }],
      } }),
    }, randomUUID(), new AbortController().signal);
    managedTools.search = result.includes("https://example.org");
  } catch { /* A failed check is recorded below. */ }
  try {
    const result = await executeManaged({
      action: "diagnose", name: "fixture.ts",
      text: "// TODO: fixture\nconst code: number = 'offline';",
    }, randomUUID(), new AbortController().signal);
    managedTools.diagnostics = result.includes("[TODO]") && result.includes("TS2322");
  } catch { /* A failed check is recorded below. */ }
  if (!managedTools.search) errors.push("Managed search parser unavailable");
  if (!managedTools.diagnostics) errors.push("Managed lens or TypeScript unavailable");

  const updatesOffline = await mainWindow.webContents.executeJavaScript(
    "(async () => { const u = window.navis.updates; return (await u.getState()).status === 'disabled' && (await u.check()).status === 'disabled'; })()",
  ).catch(() => false);
  if (!updatesOffline) errors.push("Update IPC unavailable or enabled in offline smoke");

  const report: Phase0SmokeReport = {
    managedTools,
    updatesOffline,
    timestamp: new Date().toISOString(),
    passed: checkA.passed && checkBPassed && checkCResult.passed && checkDPassed &&
      updatesOffline && managedTools.search && managedTools.diagnostics,
    isPackaged: app.isPackaged,
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron ?? "",
    chromeVersion: process.versions.chrome ?? "",
    platform: process.platform,
    arch: process.arch,
    userDataDir,
    reportPath,
    checkA_piAsarRuntime: checkA,
    checkB_offlineFonts: {
      passed: checkBPassed,
      offlineEmulationEnabled: true,
      computedFonts: checkBResult.computedFonts,
      families: checkBResult.families,
      networkErrors: [...networkTracker.networkErrors],
      httpErrors: [...networkTracker.httpErrors],
      errors: checkBResult.errors,
    },
    checkC_chromiumR16R15: checkCResult,
    checkD_launchHealth: {
      passed: checkDPassed,
      agentReady,
      opsDaemonHealthy,
      opsDaemonHealthz,
      uncaughtExceptions: [...opts.uncaughtExceptions],
      unhandledRejections: [...opts.unhandledRejections],
      renderProcessGone: [...opts.renderProcessGone],
      rendererConsoleErrors: [...opts.rendererConsoleErrors],
    },
    errors,
  };

  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(`[navis:phase0-smoke] REPORT_PATH=${reportPath}`);
  console.log(`[navis:phase0-smoke] PASSED=${String(report.passed)}`);
  console.log(`[navis:phase0-smoke] REPORT_JSON=${JSON.stringify(report)}`);

  networkTracker.dispose();
  return report;
}
