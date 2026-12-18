import type {
  K8sApplyYamlResult,
  K8sSsaDiffResult,
} from "@navis/ipc-contract";
import {
  AlertTriangle,
  ArrowUpDown,
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  FileDiff,
  Loader2,
  RotateCcw,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  type NavisToastAction,
  navisToast,
} from "../../lib/feedback/toast";
import { parseK8sError } from "../../lib/k8sError";
import { getNavisApi } from "../../lib/navisClient";
import { cn } from "../../lib/utils";
import {
  makeResourceMutationKey,
  useK8sStore,
} from "../../store/useK8sStore";
import { Button, ConfirmDialog, IconButton } from "../ui";

type MonacoNamespace = typeof import("monaco-editor");
type StandaloneCodeEditor = import("monaco-editor").editor.IStandaloneCodeEditor;
type StandaloneDiffEditor = import("monaco-editor").editor.IStandaloneDiffEditor;
type TextModel = import("monaco-editor").editor.ITextModel;

let monacoPromise: Promise<MonacoNamespace> | null = null;

function ensureMonacoEnvironment(): void {
  const g = globalThis as unknown as {
    MonacoEnvironment?: {
      getWorker?: (workerId: string, label: string) => Worker;
    };
  };
  if (g.MonacoEnvironment) return;
  g.MonacoEnvironment = {
    getWorker: () => {
      // Safe noop worker fallback when web workers are restricted by CSP or test DOM
      const noopWorker = {
        postMessage: () => undefined,
        terminate: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
        onmessage: null,
        onmessageerror: null,
        onerror: null,
      };
      return noopWorker as unknown as Worker;
    },
  };
}

export async function loadMonaco(): Promise<MonacoNamespace> {
  if (!monacoPromise) {
    ensureMonacoEnvironment();
    monacoPromise = import("monaco-editor");
  }
  return monacoPromise;
}

function getMonacoTheme(isDark: boolean): string {
  return isDark ? "vs-dark" : "vs";
}

function detectIsDark(override?: boolean): boolean {
  if (override !== undefined) return override;
  if (typeof document === "undefined") return true;
  return document.documentElement.classList.contains("dark");
}

/**
 * Converts a plain JS object (e.g. K8s unstructured raw manifest) to readable YAML.
 */
export function objectToYaml(
  value: unknown,
  indent = 0,
  options?: { sortKeys?: boolean; showManagedFields?: boolean },
): string {
  const pad = "  ".repeat(indent);
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean" || typeof value === "number") {
    return String(value);
  }
  if (typeof value === "string") {
    if (value === "") return '""';
    if (value.includes("\n")) {
      const lines = value.split("\n").map((line) => `${pad}  ${line}`);
      return `|\n${lines.join("\n")}`;
    }
    if (
      /^[\w./:@-]+$/.test(value) &&
      !["true", "false", "null", "yes", "no", "on", "off"].includes(
        value.toLowerCase(),
      ) &&
      !/^-?\d+(\.\d+)?$/.test(value)
    ) {
      return value;
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return value
      .map((item) => {
        if (item !== null && typeof item === "object" && !Array.isArray(item)) {
          const inner = objectToYaml(item, indent + 1, options);
          if (inner === "{}") return `${pad}- {}`;
          const innerLines = inner.split("\n");
          const first = innerLines[0]?.trimStart() ?? "";
          const rest = innerLines.slice(1).join("\n");
          return rest ? `${pad}- ${first}\n${rest}` : `${pad}- ${first}`;
        }
        return `${pad}- ${objectToYaml(item, indent + 1, options)}`;
      })
      .join("\n");
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    let keys = Object.keys(obj).filter((k) => {
      if (
        options?.showManagedFields === false &&
        indent === 1 &&
        k === "managedFields"
      ) {
        return false;
      }
      return obj[k] !== undefined;
    });
    if (options?.sortKeys) {
      keys = [...keys].sort((a, b) => a.localeCompare(b));
    }
    if (keys.length === 0) return "{}";
    return keys
      .map((k) => {
        const v = obj[k];
        if (
          v !== null &&
          typeof v === "object" &&
          ((Array.isArray(v) && v.length > 0) ||
            (!Array.isArray(v) && Object.keys(v as object).length > 0))
        ) {
          const child = objectToYaml(v, indent + 1, options);
          return `${pad}${k}:\n${child}`;
        }
        return `${pad}${k}: ${objectToYaml(v, indent + 1, options)}`;
      })
      .join("\n");
  }
  return String(value);
}

/**
 * Strips `metadata.managedFields:` block from a YAML string by indentation.
 */
export function stripManagedFieldsFromYaml(yamlText: string): string {
  const lines = yamlText.split("\n");
  const out: string[] = [];
  let skipIndent: number | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    const leading = line.length - line.trimStart().length;

    if (skipIndent !== null) {
      if (trimmed === "" || leading > skipIndent) {
        continue;
      }
      skipIndent = null;
    }

    if (/^\s{2}managedFields\s*:/.test(line)) {
      skipIndent = leading;
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

interface YamlBlockNode {
  keyLine: string;
  keyName: string;
  children: YamlBlockNode[];
  rawLines: string[];
}

function getIndent(line: string): number {
  return line.length - line.trimStart().length;
}

/**
 * Best-effort YAML mapping key sorter preserving block structures.
 */
export function sortYamlKeys(yamlText: string): string {
  const lines = yamlText.split("\n");
  // Bail out safely if multi-document or contains anchors/comments at block edges
  if (lines.some((l) => l.trim() === "---")) {
    return yamlText;
  }

  function parseBlocks(start: number, baseIndent: number): {
    nodes: YamlBlockNode[];
    nextIndex: number;
  } {
    const nodes: YamlBlockNode[] = [];
    let i = start;
    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();
      if (trimmed === "") {
        if (nodes.length > 0) {
          nodes[nodes.length - 1].rawLines.push(line);
        }
        i += 1;
        continue;
      }
      const indent = getIndent(line);
      if (indent < baseIndent) break;
      if (indent > baseIndent) {
        if (nodes.length > 0) {
          nodes[nodes.length - 1].rawLines.push(line);
        }
        i += 1;
        continue;
      }

      // Sequence item at baseIndent: do not reorder array elements
      if (trimmed.startsWith("-")) {
        return { nodes: [], nextIndex: start };
      }

      const colonIdx = trimmed.indexOf(":");
      if (colonIdx <= 0 || trimmed.startsWith("#")) {
        return { nodes: [], nextIndex: start };
      }
      const keyName = trimmed.slice(0, colonIdx).trim();
      const rest = trimmed.slice(colonIdx + 1).trim();

      const node: YamlBlockNode = {
        keyLine: line,
        keyName,
        children: [],
        rawLines: [],
      };
      i += 1;

      if (rest === "" || rest.startsWith("#")) {
        // Peek child indent
        let peek = i;
        while (peek < lines.length && lines[peek].trim() === "") peek += 1;
        if (peek < lines.length && getIndent(lines[peek]) > baseIndent) {
          const childIndent = getIndent(lines[peek]);
          const parsedChild = parseBlocks(i, childIndent);
          if (parsedChild.nodes.length > 0) {
            node.children = parsedChild.nodes;
            i = parsedChild.nextIndex;
          } else {
            while (i < lines.length) {
              const l = lines[i];
              if (l.trim() !== "" && getIndent(l) <= baseIndent) break;
              node.rawLines.push(l);
              i += 1;
            }
          }
        }
      } else if (rest === "|" || rest === ">") {
        while (i < lines.length) {
          const l = lines[i];
          if (l.trim() !== "" && getIndent(l) <= baseIndent) break;
          node.rawLines.push(l);
          i += 1;
        }
      }

      nodes.push(node);
    }
    return { nodes, nextIndex: i };
  }

  function renderNodes(nodes: YamlBlockNode[]): string[] {
    const sorted = [...nodes].sort((a, b) =>
      a.keyName.localeCompare(b.keyName),
    );
    const out: string[] = [];
    for (const node of sorted) {
      out.push(node.keyLine);
      if (node.children.length > 0) {
        out.push(...renderNodes(node.children));
      }
      if (node.rawLines.length > 0) {
        out.push(...node.rawLines);
      }
    }
    return out;
  }

  const parsed = parseBlocks(0, 0);
  if (parsed.nodes.length === 0) return yamlText;
  return renderNodes(parsed.nodes).join("\n");
}

/**
 * Reconstructs before/after text from a unified diff string when explicit
 * original/modified strings are not provided (e.g. ApprovalCard diffPreview).
 */
export function parseUnifiedDiff(unifiedDiff: string): {
  original: string;
  modified: string;
} {
  const originalLines: string[] = [];
  const modifiedLines: string[] = [];
  for (const line of unifiedDiff.split("\n")) {
    if (
      line.startsWith("---") ||
      line.startsWith("+++") ||
      line.startsWith("@@") ||
      line.startsWith("diff ") ||
      line.startsWith("index ")
    ) {
      continue;
    }
    if (line.startsWith("-")) {
      originalLines.push(line.slice(1));
    } else if (line.startsWith("+")) {
      modifiedLines.push(line.slice(1));
    } else if (line.startsWith(" ")) {
      const content = line.slice(1);
      originalLines.push(content);
      modifiedLines.push(content);
    } else {
      originalLines.push(line);
      modifiedLines.push(line);
    }
  }
  return {
    original: originalLines.join("\n"),
    modified: modifiedLines.join("\n"),
  };
}

export interface MonacoDiffModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  original?: string;
  modified?: string;
  unifiedDiff?: string;
  language?: string;
  conflicts?: string[];
  warnings?: string[];
  isDark?: boolean;
  onConfirm?: () => void | Promise<void>;
  confirmLabel?: string;
  confirming?: boolean;
}

export function MonacoDiffModal({
  open,
  onClose,
  title = "变更对比预览 (SSA Dry-Run Diff)",
  subtitle,
  original,
  modified,
  unifiedDiff,
  language = "yaml",
  conflicts = [],
  warnings = [],
  isDark,
  onConfirm,
  confirmLabel = "确认应用变更",
  confirming = false,
}: MonacoDiffModalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const diffEditorRef = useRef<StandaloneDiffEditor | null>(null);
  const modelsRef = useRef<{ orig?: TextModel; mod?: TextModel }>({});
  const [monacoError, setMonacoError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const resolved = useMemo(() => {
    if (original !== undefined || modified !== undefined) {
      return {
        original: original ?? "",
        modified: modified ?? "",
      };
    }
    if (unifiedDiff) {
      return parseUnifiedDiff(unifiedDiff);
    }
    return { original: "", modified: "" };
  }, [original, modified, unifiedDiff]);

  useEffect(() => {
    if (!open) return;
    let disposed = false;
    setLoading(true);
    setMonacoError(null);

    void loadMonaco()
      .then((monaco) => {
        if (disposed || !containerRef.current) return;
        try {
          const origModel = monaco.editor.createModel(
            resolved.original,
            language,
          );
          const modModel = monaco.editor.createModel(
            resolved.modified,
            language,
          );
          modelsRef.current = { orig: origModel, mod: modModel };

          const diffEditor = monaco.editor.createDiffEditor(
            containerRef.current,
            {
              theme: getMonacoTheme(detectIsDark(isDark)),
              readOnly: true,
              automaticLayout: true,
              renderSideBySide: true,
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              fontSize: 12,
              fontFamily:
                '"JetBrains Mono", "Cascadia Code", Menlo, Consolas, monospace',
            },
          );
          diffEditor.setModel({ original: origModel, modified: modModel });
          diffEditorRef.current = diffEditor;
        } catch (err) {
          setMonacoError(
            err instanceof Error ? err.message : "Monaco Diff 初始化失败",
          );
        }
      })
      .catch((err) => {
        if (!disposed) {
          setMonacoError(
            err instanceof Error ? err.message : "Monaco 加载失败",
          );
        }
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });

    return () => {
      disposed = true;
      try {
        diffEditorRef.current?.dispose();
      } catch {
        // ignore
      }
      diffEditorRef.current = null;
      try {
        modelsRef.current.orig?.dispose();
        modelsRef.current.mod?.dispose();
      } catch {
        // ignore
      }
      modelsRef.current = {};
    };
  }, [open, resolved.original, resolved.modified, language, isDark]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!confirming) {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, confirming, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="cds-dialog-backdrop fixed inset-0 z-[80] flex items-center justify-center p-6"
      onMouseDown={(e) => {
        if (!confirming && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="cds-dialog-panel flex h-[82vh] w-[min(1120px,94vw)] flex-col overflow-hidden rounded-2xl border"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-machined)",
          boxShadow: "var(--shadow-modal)",
        }}
      >
        <div
          className="flex items-center justify-between gap-3 border-b px-4 py-3"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <FileDiff className="size-4 shrink-0" style={{ color: "var(--accent)" }} />
            <div className="min-w-0">
              <h3
                className="truncate text-[13.5px] font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                {title}
              </h3>
              {subtitle && (
                <p
                  className="truncate text-[11.5px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {subtitle}
                </p>
              )}
            </div>
          </div>
          <IconButton
            size="sm"
            variant="ghost"
            disabled={confirming}
            onClick={onClose}
            aria-label="关闭 Diff 预览"
            icon={<X className="size-4" />}
          />
        </div>

        {(conflicts.length > 0 || warnings.length > 0) && (
          <div
            className="space-y-1 border-b px-4 py-2 text-[11.5px]"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-subtle)",
            }}
          >
            {conflicts.map((c, idx) => (
              <div
                key={"c-" + idx}
                className="flex items-center gap-1.5"
                style={{ color: "var(--danger)" }}
              >
                <AlertTriangle className="size-3.5 shrink-0" />
                <span>冲突: {c}</span>
              </div>
            ))}
            {warnings.map((w, idx) => (
              <div
                key={"w-" + idx}
                className="flex items-center gap-1.5"
                style={{ color: "var(--warning)" }}
              >
                <AlertTriangle className="size-3.5 shrink-0" />
                <span>提示: {w}</span>
              </div>
            ))}
          </div>
        )}

        <div
          className="relative min-h-0 flex-1"
          style={{ backgroundColor: "var(--bg-code)" }}
        >
          {loading && (
            <div
              className="absolute inset-0 z-10 flex items-center justify-center gap-2 text-[12px]"
              style={{
                backgroundColor: "var(--bg-code)",
                color: "var(--text-secondary)",
              }}
            >
              <Loader2 className="size-4 animate-spin" />
              <span>正在加载 Monaco Diff 编辑器…</span>
            </div>
          )}

          {monacoError ? (
            <div className="grid h-full grid-cols-2 divide-x overflow-auto p-3 font-mono text-[11.5px]">
              <div className="pr-3">
                <div
                  className="mb-1.5 text-[11px] font-semibold"
                  style={{ color: "var(--text-muted)" }}
                >
                  Original (Live)
                </div>
                <pre className="whitespace-pre-wrap break-all select-text">
                  {resolved.original || "(空)"}
                </pre>
              </div>
              <div className="pl-3">
                <div
                  className="mb-1.5 text-[11px] font-semibold"
                  style={{ color: "var(--text-muted)" }}
                >
                  Modified (SSA Dry-Run)
                </div>
                <pre className="whitespace-pre-wrap break-all select-text">
                  {resolved.modified || "(空)"}
                </pre>
              </div>
            </div>
          ) : (
            <div ref={containerRef} className="h-full w-full" />
          )}
        </div>

        <div
          className="flex items-center justify-end gap-2 border-t px-4 py-2.5"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <Button
            variant="secondary"
            size="sm"
            disabled={confirming}
            onClick={onClose}
          >
            关闭
          </Button>
          {onConfirm && (
            <Button
              variant="primary"
              size="sm"
              loading={confirming}
              leftIcon={<Check className="size-3.5" />}
              onClick={() => void onConfirm()}
            >
              {confirmLabel}
            </Button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function extractYamlTopField(yamlText: string, field: string): string {
  const re = new RegExp(`^${field}\\s*:\\s*(.+)$`, "m");
  const match = yamlText.match(re);
  if (!match) return "";
  const raw = match[1].split("#")[0]?.trim() ?? "";
  if (
    (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'"))
  ) {
    return raw.slice(1, -1).trim();
  }
  return raw;
}

export function replaceYamlApiVersion(
  yamlText: string,
  nextApiVersion: string,
): string {
  const trimmed = nextApiVersion.trim();
  if (!trimmed) return yamlText;
  const lines = yamlText.split("\n");
  const idx = lines.findIndex((l) => /^apiVersion\s*:/.test(l));
  if (idx >= 0) {
    lines[idx] = `apiVersion: ${trimmed}`;
    return lines.join("\n");
  }
  return `apiVersion: ${trimmed}\n${yamlText}`;
}

export type YamlTemplateKey =
  | "pod"
  | "deployment"
  | "statefulset"
  | "service"
  | "configmap"
  | "ingress"
  | "cronjob"
  | "pvc";

export const YAML_CREATE_TEMPLATES: readonly {
  key: YamlTemplateKey;
  label: string;
}[] = [
  { key: "pod", label: "空白 Pod" },
  { key: "deployment", label: "Deployment" },
  { key: "statefulset", label: "StatefulSet" },
  { key: "service", label: "Service" },
  { key: "configmap", label: "ConfigMap" },
  { key: "ingress", label: "Ingress" },
  { key: "cronjob", label: "CronJob" },
  { key: "pvc", label: "PVC" },
];

export function buildYamlTemplate(
  templateKey: YamlTemplateKey,
  namespace?: string,
  name?: string,
): string {
  const nsLine = namespace ? `  namespace: ${namespace}\n` : "";
  switch (templateKey) {
    case "pod":
      return [
        "apiVersion: v1",
        "kind: Pod",
        "metadata:",
        `  name: ${name ?? "my-pod"}`,
        ...(namespace ? [`  namespace: ${namespace}`] : []),
        "  labels:",
        `    app: ${name ?? "my-pod"}`,
        "spec:",
        "  containers:",
        "    - name: app",
        "      image: nginx:1.27-alpine",
        "      ports:",
        "        - containerPort: 80",
        "",
      ].join("\n");
    case "deployment":
      return [
        "apiVersion: apps/v1",
        "kind: Deployment",
        "metadata:",
        `  name: ${name ?? "my-deployment"}`,
        ...(namespace ? [`  namespace: ${namespace}`] : []),
        "spec:",
        "  replicas: 2",
        "  selector:",
        "    matchLabels:",
        `      app: ${name ?? "my-deployment"}`,
        "  template:",
        "    metadata:",
        "      labels:",
        `        app: ${name ?? "my-deployment"}`,
        "    spec:",
        "      containers:",
        "        - name: app",
        "          image: nginx:1.27-alpine",
        "          ports:",
        "            - containerPort: 80",
        "",
      ].join("\n");
    case "statefulset":
      return [
        "apiVersion: apps/v1",
        "kind: StatefulSet",
        "metadata:",
        `  name: ${name ?? "my-statefulset"}`,
        ...(namespace ? [`  namespace: ${namespace}`] : []),
        "spec:",
        `  serviceName: ${name ?? "my-statefulset"}`,
        "  replicas: 1",
        "  selector:",
        "    matchLabels:",
        `      app: ${name ?? "my-statefulset"}`,
        "  template:",
        "    metadata:",
        "      labels:",
        `        app: ${name ?? "my-statefulset"}`,
        "    spec:",
        "      containers:",
        "        - name: app",
        "          image: nginx:1.27-alpine",
        "          ports:",
        "            - containerPort: 80",
        "",
      ].join("\n");
    case "service":
      return [
        "apiVersion: v1",
        "kind: Service",
        "metadata:",
        `  name: ${name ?? "my-service"}`,
        ...(namespace ? [`  namespace: ${namespace}`] : []),
        "spec:",
        "  type: ClusterIP",
        "  selector:",
        "    app: my-app",
        "  ports:",
        "    - name: http",
        "      port: 80",
        "      targetPort: 80",
        "",
      ].join("\n");
    case "configmap":
      return (
        "apiVersion: v1\n" +
        "kind: ConfigMap\n" +
        "metadata:\n" +
        `  name: ${name ?? "my-config"}\n` +
        nsLine +
        "data:\n" +
        "  APP_ENV: production\n"
      );
    case "ingress":
      return [
        "apiVersion: networking.k8s.io/v1",
        "kind: Ingress",
        "metadata:",
        `  name: ${name ?? "my-ingress"}`,
        ...(namespace ? [`  namespace: ${namespace}`] : []),
        "spec:",
        "  rules:",
        "    - host: app.example.com",
        "      http:",
        "        paths:",
        "          - path: /",
        "            pathType: Prefix",
        "            backend:",
        "              service:",
        "                name: my-service",
        "                port:",
        "                  number: 80",
        "",
      ].join("\n");
    case "cronjob":
      return [
        "apiVersion: batch/v1",
        "kind: CronJob",
        "metadata:",
        `  name: ${name ?? "my-cronjob"}`,
        ...(namespace ? [`  namespace: ${namespace}`] : []),
        "spec:",
        '  schedule: "*/15 * * * *"',
        "  jobTemplate:",
        "    spec:",
        "      template:",
        "        spec:",
        "          restartPolicy: OnFailure",
        "          containers:",
        "            - name: job",
        "              image: busybox:1.36",
        '              command: ["sh", "-c", "date; echo done"]',
        "",
      ].join("\n");
    case "pvc":
      return [
        "apiVersion: v1",
        "kind: PersistentVolumeClaim",
        "metadata:",
        `  name: ${name ?? "my-pvc"}`,
        ...(namespace ? [`  namespace: ${namespace}`] : []),
        "spec:",
        "  accessModes:",
        "    - ReadWriteOnce",
        "  resources:",
        "    requests:",
        "      storage: 1Gi",
        "",
      ].join("\n");
  }
}

function inferTemplateKeyFromKind(kind: string): YamlTemplateKey {
  const lower = kind.trim().toLowerCase();
  if (lower === "deployment") return "deployment";
  if (lower === "statefulset") return "statefulset";
  if (lower === "service") return "service";
  if (lower === "configmap") return "configmap";
  if (lower === "ingress") return "ingress";
  if (lower === "cronjob") return "cronjob";
  if (lower === "persistentvolumeclaim" || lower === "pvc") return "pvc";
  return "pod";
}

export interface YamlEditorTabProps {
  tabId: string;
  clusterId: string;
  gvr?: string;
  namespace?: string;
  name?: string;
  kind?: string;
  apiVersion?: string;
  initialYaml?: string;
  isCreate?: boolean;
  isDark?: boolean;
  onApplied?: (result: K8sApplyYamlResult) => void;
  onClose?: () => void;
}

export function YamlEditorTab({
  tabId,
  clusterId,
  gvr,
  namespace,
  name,
  kind = "Pod",
  apiVersion = "v1",
  initialYaml,
  isCreate = false,
  isDark,
  onApplied,
}: YamlEditorTabProps) {
  const editorContainerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<StandaloneCodeEditor | null>(null);
  const modelRef = useRef<TextModel | null>(null);

  const selectedNamespaces = useK8sStore(
    (s) => s.selectedNamespacesByCluster[clusterId],
  );
  const resolvedNamespace =
    namespace ??
    (selectedNamespaces && selectedNamespaces.length === 1
      ? selectedNamespaces[0]
      : undefined);

  const [selectedTemplate, setSelectedTemplate] = useState<YamlTemplateKey>(
    () => inferTemplateKeyFromKind(kind),
  );

  const defaultTemplate = useMemo(() => {
    if (initialYaml !== undefined) return initialYaml;
    if (isCreate) {
      return buildYamlTemplate(
        inferTemplateKeyFromKind(kind),
        resolvedNamespace,
        name,
      );
    }
    return "";
  }, [initialYaml, isCreate, kind, name, resolvedNamespace]);

  const capabilities = useK8sStore((s) => s.capabilitiesByCluster[clusterId]);
  const cluster = useK8sStore((s) =>
    s.clusters.find((c) => c.id === clusterId),
  );
  const clusterLabel = cluster?.alias || cluster?.name || clusterId;

  const [rawOriginalYaml, setRawOriginalYaml] = useState<string>(defaultTemplate);
  const [editorText, setEditorText] = useState<string>(defaultTemplate);
  const [fetchedApiVersion, setFetchedApiVersion] = useState<string>("");
  const [fetchedKind, setFetchedKind] = useState<string>("");
  const [sortKeys, setSortKeys] = useState(false);
  const [showManagedFields, setShowManagedFields] = useState(false);
  const [forceConflicts, setForceConflicts] = useState(false);
  const [loadingResource, setLoadingResource] = useState(false);
  const [monacoReady, setMonacoReady] = useState(false);
  const [monacoFallback, setMonacoFallback] = useState(false);
  const [previewingDiff, setPreviewingDiff] = useState(false);
  const [applying, setApplying] = useState(false);
  const [revertConfirmOpen, setRevertConfirmOpen] = useState(false);
  const [applyConfirmOpen, setApplyConfirmOpen] = useState(false);
  const [diffModalData, setDiffModalData] = useState<K8sSsaDiffResult | null>(
    null,
  );
  const [copiedYaml, setCopiedYaml] = useState(false);
  const [downloadedYaml, setDownloadedYaml] = useState(false);
  const [statusBanner, setStatusBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const downloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (downloadTimerRef.current) clearTimeout(downloadTimerRef.current);
    };
  }, []);

  const editorTextRef = useRef(editorText);
  editorTextRef.current = editorText;
  const sortKeysRef = useRef(sortKeys);
  sortKeysRef.current = sortKeys;
  const showManagedFieldsRef = useRef(showManagedFields);
  showManagedFieldsRef.current = showManagedFields;

  const transformYaml = useCallback(
    (source: string, sort: boolean, includeManaged: boolean): string => {
      let result = includeManaged ? source : stripManagedFieldsFromYaml(source);
      if (sort) {
        result = sortYamlKeys(result);
      }
      return result;
    },
    [],
  );

  // Keep Monaco model synchronized when programmatic updates occur (fetch, revert, toggles)
  const syncEditorContent = useCallback((nextText: string) => {
    editorTextRef.current = nextText;
    setEditorText(nextText);
    const editor = editorRef.current;
    if (editor && editor.getValue() !== nextText) {
      editor.setValue(nextText);
    }
  }, []);

  // Fetch live resource YAML when opened for an existing resource without initialYaml
  useEffect(() => {
    if (initialYaml !== undefined || isCreate || !gvr || !name) return;
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.getResource) return;

    let cancelled = false;
    const isSecretResource =
      gvr?.toLowerCase() === "v1/secrets" ||
      gvr?.toLowerCase() === "secrets" ||
      kind.toLowerCase() === "secret";
    setLoadingResource(true);
    void k8sApi
      .getResource({
        clusterId,
        gvr,
        name,
        namespace,
        ...(isSecretResource ? { revealSecrets: true } : {}),
      })
      .then((item) => {
        if (cancelled || !item) return;
        const sourceObj = (item.raw ?? item) as Record<string, unknown>;
        const resolvedApiVer =
          (typeof sourceObj.apiVersion === "string" && sourceObj.apiVersion) ||
          item.apiVersion ||
          "";
        const resolvedKind =
          (typeof sourceObj.kind === "string" && sourceObj.kind) ||
          item.kind ||
          "";
        if (resolvedApiVer) setFetchedApiVersion(resolvedApiVer);
        if (resolvedKind) setFetchedKind(resolvedKind);

        const serialized = objectToYaml(sourceObj, 0, {
          sortKeys: false,
          showManagedFields: true,
        });
        setRawOriginalYaml(serialized);
        syncEditorContent(
          transformYaml(
            serialized,
            sortKeysRef.current,
            showManagedFieldsRef.current,
          ),
        );
      })
      .catch((err) => {
        if (!cancelled) {
          setStatusBanner({
            type: "error",
            text: err instanceof Error ? err.message : "加载资源 YAML 失败",
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingResource(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    clusterId,
    gvr,
    name,
    namespace,
    kind,
    initialYaml,
    isCreate,
    syncEditorContent,
    transformYaml,
  ]);

  const handlePreviewDiffRef = useRef<() => void>(() => undefined);

  // Mount lazy-loaded Monaco standalone editor
  useEffect(() => {
    let disposed = false;

    void loadMonaco()
      .then((monaco) => {
        if (disposed || !editorContainerRef.current) return;
        try {
          const model = monaco.editor.createModel(
            editorTextRef.current,
            "yaml",
          );
          modelRef.current = model;
          const editor = monaco.editor.create(editorContainerRef.current, {
            model,
            theme: getMonacoTheme(detectIsDark(isDark)),
            automaticLayout: true,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            tabSize: 2,
            insertSpaces: true,
            fontSize: 12,
            fontFamily:
              '"JetBrains Mono", "Cascadia Code", Menlo, Consolas, monospace',
          });
          editor.onDidChangeModelContent(() => {
            const val = editor.getValue();
            editorTextRef.current = val;
            setEditorText(val);
          });
          if (
            typeof editor.addCommand === "function" &&
            monaco.KeyMod &&
            monaco.KeyCode
          ) {
            editor.addCommand(
              monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS,
              () => {
                handlePreviewDiffRef.current();
              },
            );
          }
          editorRef.current = editor;
          setMonacoReady(true);
        } catch {
          setMonacoFallback(true);
        }
      })
      .catch(() => {
        if (!disposed) setMonacoFallback(true);
      });

    return () => {
      disposed = true;
      try {
        editorRef.current?.dispose();
      } catch {
        // ignore
      }
      editorRef.current = null;
      try {
        modelRef.current?.dispose();
      } catch {
        // ignore
      }
      modelRef.current = null;
    };
  }, [isDark]);

  const handleToggleSortKeys = () => {
    const nextSort = !sortKeys;
    setSortKeys(nextSort);
    if (nextSort) {
      syncEditorContent(sortYamlKeys(editorText));
    } else if (rawOriginalYaml) {
      syncEditorContent(
        transformYaml(rawOriginalYaml, false, showManagedFields),
      );
    }
  };

  const handleToggleManagedFields = () => {
    const nextShow = !showManagedFields;
    setShowManagedFields(nextShow);
    if (!nextShow) {
      syncEditorContent(stripManagedFieldsFromYaml(editorText));
    } else if (rawOriginalYaml) {
      syncEditorContent(transformYaml(rawOriginalYaml, sortKeys, true));
    }
  };

  const handleRevert = () => {
    syncEditorContent(
      transformYaml(rawOriginalYaml, sortKeys, showManagedFields),
    );
    setStatusBanner(null);
    navisToast.info("已还原 YAML 修改", {
      id: `navis:k8s:yaml:revert:${tabId}`,
      description: `${clusterLabel} · ${namespace ? `${namespace}/` : ""}${name ?? "manifest"}`,
    });
  };

  const buildApplyDiagnoseAction = useCallback(
    (
      parsed: ReturnType<typeof parseK8sError>,
      resolvedKind: string,
      resolvedName: string,
      warningSummary: string,
    ): NavisToastAction => {
      const conflicts = diffModalData?.conflicts?.length
        ? diffModalData.conflicts
        : parsed.code === "CONFLICT" && parsed.details?.length
          ? parsed.details
          : undefined;
      const ssaDiff =
        diffModalData?.unifiedDiff ||
        (diffModalData && (diffModalData.beforeYaml || diffModalData.afterYaml)
          ? `--- before\n${diffModalData.beforeYaml}\n+++ after\n${diffModalData.afterYaml}`
          : undefined);
      return {
        label: "AI 诊断",
        onClick: () =>
          void useK8sStore.getState().sendToCoworkDiagnosis({
            clusterId,
            clusterName: cluster?.alias || cluster?.name,
            gvr,
            kind: resolvedKind,
            name: resolvedName,
            namespace,
            warningSummary,
            triggerSource:
              parsed.code === "CONFLICT" ? "yaml_conflict" : "mutation_error",
            failedOperation: {
              action: "apply_yaml",
              errorCode: parsed.code,
              errorMessage: parsed.message,
              ...(conflicts ? { conflicts } : {}),
              ...(ssaDiff ? { ssaDiff } : {}),
            },
          }),
      };
    },
    [
      cluster?.alias,
      cluster?.name,
      clusterId,
      diffModalData,
      gvr,
      namespace,
    ],
  );

  const handlePreviewDiff = useCallback(async () => {
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.previewApplyDiff || !editorTextRef.current.trim()) return;
    setPreviewingDiff(true);
    setStatusBanner(null);
    try {
      const diff = await k8sApi.previewApplyDiff({
        clusterId,
        yaml: editorTextRef.current,
        namespace,
        fieldManager: "navis",
        force: forceConflicts,
        includeManagedFields: showManagedFields,
      });
      setDiffModalData(diff);
    } catch (err) {
      const parsed = parseK8sError(err);
      const resolvedName =
        extractYamlTopField(editorTextRef.current, "name") || name || "manifest";
      const resolvedKind =
        extractYamlTopField(editorTextRef.current, "kind") || fetchedKind || kind;
      setStatusBanner({
        type: "error",
        text: parsed.message,
      });
      navisToast.error(parsed.title, {
        id: `navis:k8s:apply:${clusterId}:${namespace ?? "_"}:${resolvedName}`,
        description: parsed.message,
        action: buildApplyDiagnoseAction(
          parsed,
          resolvedKind,
          resolvedName,
          parsed.message,
        ),
      });
    } finally {
      setPreviewingDiff(false);
    }
  }, [
    buildApplyDiagnoseAction,
    clusterId,
    fetchedKind,
    forceConflicts,
    kind,
    name,
    namespace,
    showManagedFields,
  ]);

  handlePreviewDiffRef.current = () => {
    void handlePreviewDiff();
  };

  const handleApply = async (): Promise<{ ok: boolean; error?: string }> => {
    const k8sApi = getNavisApi().k8s;
    const resolvedName =
      extractYamlTopField(editorText, "name") || name || "manifest";
    const resolvedKind =
      extractYamlTopField(editorText, "kind") || fetchedKind || kind;
    const toastId = `navis:k8s:apply:${clusterId}:${namespace ?? "_"}:${resolvedName}`;

    if (!k8sApi?.applyYaml) {
      const msg = "YAML Apply 通道尚未就绪";
      navisToast.error("应用 YAML 失败", { id: toastId, description: msg });
      return { ok: false, error: msg };
    }

    setApplying(true);
    setStatusBanner(null);

    try {
      const result = await navisToast.runAsync(
        toastId,
        `正在应用 ${resolvedKind}/${resolvedName}…`,
        async () => {
          const res = await k8sApi.applyYaml({
            clusterId,
            yaml: editorText,
            namespace,
            fieldManager: "navis",
            force: forceConflicts,
          });
          if (!res.ok) {
            throw { __applyResultError: res.error || "YAML 应用失败" };
          }
          return res;
        },
        {
          onSuccess: (res) => {
            const summary = res.appliedResources
              .map((r) => `${r.kind}/${r.name} (${r.action ?? "updated"})`)
              .join(", ");
            const warningsSummary =
              Array.isArray(res.warnings) && res.warnings.length > 0
                ? ` · ${res.warnings.length} 条告警`
                : "";
            const msg = summary ? `已应用: ${summary}` : "YAML 应用成功";
            setStatusBanner({
              type: "success",
              text: msg,
            });
            setRawOriginalYaml(editorText);
            setDiffModalData(null);
            return {
              title: "YAML 应用成功",
              opts: {
                description: `${summary || `${resolvedKind}/${resolvedName}`}${warningsSummary}`,
                duration: 3500,
              },
            };
          },
          onError: (err) => {
            const rawErr =
              typeof err === "object" &&
              err !== null &&
              "__applyResultError" in err
                ? (err as { __applyResultError: string }).__applyResultError
                : err;
            const parsed = parseK8sError(rawErr);
            const errText =
              typeof rawErr === "string" ? parsed.message : parsed.message;
            setStatusBanner({
              type: "error",
              text: errText,
            });
            return {
              title: parsed.title,
              opts: {
                description: errText,
                action: buildApplyDiagnoseAction(
                  parsed,
                  resolvedKind,
                  resolvedName,
                  errText,
                ),
              },
            };
          },
        },
      );

      const store = useK8sStore.getState();
      if (gvr && resolvedName) {
        store.markResourceMutated(
          undefined,
          makeResourceMutationKey(clusterId, gvr, namespace, resolvedName),
        );
        void store.refreshResourceDetail({
          clusterId,
          gvr,
          name: resolvedName,
          namespace,
          kind: resolvedKind,
        });
      }
      onApplied?.(result);
      return { ok: true };
    } catch (err) {
      const rawErr =
        typeof err === "object" && err !== null && "__applyResultError" in err
          ? (err as { __applyResultError: string }).__applyResultError
          : err;
      const parsed = parseK8sError(rawErr);
      return { ok: false, error: parsed.message };
    } finally {
      setApplying(false);
    }
  };

  const isDirty = useMemo(() => {
    const baseline = transformYaml(
      rawOriginalYaml,
      sortKeys,
      showManagedFields,
    );
    return editorText !== baseline;
  }, [editorText, rawOriginalYaml, sortKeys, showManagedFields, transformYaml]);

  useEffect(() => {
    useK8sStore.getState().setDockTabDirty(tabId, isDirty);
  }, [tabId, isDirty]);

  useEffect(() => {
    return () => {
      useK8sStore.getState().setDockTabDirty(tabId, false);
    };
  }, [tabId]);

  const handleSelectTemplate = (templateKey: YamlTemplateKey) => {
    setSelectedTemplate(templateKey);
    const tplYaml = buildYamlTemplate(templateKey, resolvedNamespace);
    setSortKeys(false);
    setRawOriginalYaml(tplYaml);
    syncEditorContent(tplYaml);
    setStatusBanner(null);
  };

  const handleCopyYaml = async () => {
    const text = editorTextRef.current;
    if (!text.trim()) return;
    try {
      await navigator.clipboard?.writeText(text);
    } catch {
      // ignore clipboard errors in headless environments
    }
    setCopiedYaml(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedYaml(false), 1400);
    const resolvedName =
      extractYamlTopField(text, "name") || name || "manifest";
    navisToast.micro("已复制 YAML", {
      id: "navis:clipboard:copy",
      description: `${clusterLabel} · ${resolvedNamespace ? `${resolvedNamespace}/` : ""}${resolvedName}`,
    });
  };

  const handleDownloadYaml = () => {
    const text = editorTextRef.current;
    if (!text.trim()) return;
    const resolvedName =
      extractYamlTopField(text, "name") || name || "manifest";
    const filename = `${resolvedNamespace ? `${resolvedNamespace}-` : ""}${resolvedName}.yaml`;
    const blob = new Blob([text], { type: "text/yaml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setDownloadedYaml(true);
    if (downloadTimerRef.current) clearTimeout(downloadTimerRef.current);
    downloadTimerRef.current = setTimeout(
      () => setDownloadedYaml(false),
      1400,
    );
    navisToast.success("已下载 YAML 文件", {
      id: `navis:k8s:yaml:download:${filename}`,
      description: filename,
    });
  };

  const currentKind = useMemo(
    () => extractYamlTopField(editorText, "kind") || fetchedKind || kind,
    [editorText, fetchedKind, kind],
  );

  const gvrApiVersion = useMemo(() => {
    if (!gvr) return "";
    const parts = gvr.split("/");
    if (parts.length === 2) return parts[0];
    if (parts.length === 3) return `${parts[0]}/${parts[1]}`;
    return "";
  }, [gvr]);

  const currentApiVersion = useMemo(
    () =>
      extractYamlTopField(editorText, "apiVersion") ||
      fetchedApiVersion ||
      gvrApiVersion ||
      apiVersion,
    [editorText, fetchedApiVersion, gvrApiVersion, apiVersion],
  );

  const apiVersionOptions = useMemo(() => {
    const set = new Set<string>();
    if (currentApiVersion) set.add(currentApiVersion);

    const gvrParts = gvr ? gvr.split("/") : [];
    const gvrGroup = gvrParts.length === 3 ? gvrParts[0] : "";
    const gvrResource =
      gvrParts.length >= 2 ? gvrParts[gvrParts.length - 1] : "";

    for (const res of capabilities?.apiResources ?? []) {
      const sameKind =
        currentKind &&
        res.gvr.kind &&
        res.gvr.kind.toLowerCase() === currentKind.toLowerCase();
      const sameGvrResource =
        gvrResource &&
        res.gvr.resource === gvrResource &&
        (gvrParts.length === 2 ? res.gvr.group === "" : res.gvr.group === gvrGroup);
      if (sameKind || sameGvrResource) {
        const ver = res.gvr.group
          ? `${res.gvr.group}/${res.gvr.version}`
          : res.gvr.version;
        if (ver) set.add(ver);
      }
    }
    return Array.from(set);
  }, [capabilities?.apiResources, currentApiVersion, currentKind, gvr]);

  const handleApiVersionChange = (nextVer: string) => {
    if (!nextVer) return;
    syncEditorContent(replaceYamlApiVersion(editorText, nextVer));
  };

  return (
    <div
      className="flex h-full flex-col"
      style={{ backgroundColor: "var(--bg-code)" }}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          if (!previewingDiff && editorText.trim()) {
            void handlePreviewDiff();
          }
        }
      }}
    >
      {/* Toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div className="flex items-center gap-2 text-[11.5px]">
          <Code2 className="size-3.5" style={{ color: "var(--accent)" }} />
          <span
            className="font-medium"
            style={{ color: "var(--text-primary)" }}
          >
            {isCreate
              ? `Create ${currentKind}`
              : `${currentKind}/${name ?? "manifest"}`}
          </span>
          {resolvedNamespace && (
            <span
              className="rounded px-1.5 py-0.5 font-mono text-[10.5px]"
              style={{
                backgroundColor: "var(--bg-hover)",
                color: "var(--text-secondary)",
              }}
            >
              ns:{resolvedNamespace}
            </span>
          )}
          {isDirty && (
            <span
              className="rounded px-1.5 py-0.5 text-[10.5px] font-medium"
              style={{
                backgroundColor: "var(--warning-soft)",
                color: "var(--warning)",
              }}
            >
              未保存修改
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {isCreate && (
            <select
              aria-label="YAML 模板"
              value={selectedTemplate}
              onChange={(e) =>
                handleSelectTemplate(e.target.value as YamlTemplateKey)
              }
              className="rounded-md border px-2 py-1 text-[11px] outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
              title="选择新建 YAML 资源模板"
            >
              {YAML_CREATE_TEMPLATES.map((tpl) => (
                <option key={tpl.key} value={tpl.key}>
                  模板: {tpl.label}
                </option>
              ))}
            </select>
          )}

          {apiVersionOptions.length > 0 && (
            <select
              aria-label="API Version"
              value={currentApiVersion}
              onChange={(e) => handleApiVersionChange(e.target.value)}
              className="rounded-md border px-2 py-1 font-mono text-[11px] outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
              title="选择资源 API Version"
            >
              {apiVersionOptions.map((ver) => (
                <option key={ver} value={ver}>
                  {ver}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={handleToggleSortKeys}
            data-active={sortKeys}
            className="cds-ghost-btn flex items-center gap-1 rounded-md border px-2 py-1 text-[11px]"
            style={{ borderColor: "var(--border-subtle)" }}
            title="按字母序重排 YAML Key"
          >
            <ArrowUpDown className="size-3" />
            <span>Sort Keys</span>
          </button>

          <button
            type="button"
            onClick={handleToggleManagedFields}
            data-active={showManagedFields}
            className="cds-ghost-btn flex items-center gap-1 rounded-md border px-2 py-1 text-[11px]"
            style={{ borderColor: "var(--border-subtle)" }}
            title="显示/隐藏 metadata.managedFields"
          >
            <Eye className="size-3" />
            <span>Show Managed Fields</span>
          </button>

          <button
            type="button"
            onClick={() => void handleCopyYaml()}
            disabled={!editorText.trim()}
            className="cds-ghost-btn flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] disabled:opacity-40"
            style={{
              borderColor: copiedYaml
                ? "var(--success)"
                : "var(--border-subtle)",
              color: copiedYaml ? "var(--success)" : undefined,
            }}
            title="复制 YAML 内容"
            aria-label="复制 YAML"
          >
            {copiedYaml ? (
              <Check className="size-3" style={{ color: "var(--success)" }} />
            ) : (
              <Copy className="size-3" />
            )}
            <span>{copiedYaml ? "已复制" : "复制"}</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadYaml}
            disabled={!editorText.trim()}
            className="cds-ghost-btn flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] disabled:opacity-40"
            style={{
              borderColor: downloadedYaml
                ? "var(--success)"
                : "var(--border-subtle)",
              color: downloadedYaml ? "var(--success)" : undefined,
            }}
            title="下载 .yaml 文件"
            aria-label="下载 YAML"
          >
            {downloadedYaml ? (
              <Check className="size-3" style={{ color: "var(--success)" }} />
            ) : (
              <Download className="size-3" />
            )}
            <span>{downloadedYaml ? "已下载" : ".yaml"}</span>
          </button>

          <Button
            size="xs"
            variant="ghost"
            onClick={() => setRevertConfirmOpen(true)}
            disabled={!isDirty || applying}
            leftIcon={<RotateCcw className="size-3" />}
          >
            Revert
          </Button>

          <label
            className="flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-[11px]"
            style={{
              borderColor: "var(--border-subtle)",
              color: forceConflicts
                ? "var(--warning)"
                : "var(--text-secondary)",
            }}
            title="Server-Side Apply 强制接管字段所有权 (--force-conflicts)"
          >
            <input
              type="checkbox"
              checked={forceConflicts}
              onChange={(e) => setForceConflicts(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span>Force conflicts</span>
          </label>

          <Button
            size="xs"
            variant="secondary"
            loading={previewingDiff}
            disabled={!editorText.trim()}
            onClick={() => void handlePreviewDiff()}
            leftIcon={<FileDiff className="size-3" />}
            title="Ctrl/Cmd+S"
          >
            Preview Diff (SSA Dry-Run)
          </Button>

          <Button
            size="xs"
            variant="primary"
            loading={applying}
            disabled={!editorText.trim()}
            onClick={() => setApplyConfirmOpen(true)}
            leftIcon={<Upload className="size-3" />}
          >
            Apply
          </Button>
        </div>
      </div>

      {statusBanner && (
        <div
          className="flex items-center justify-between gap-2 border-b px-3 py-1.5 text-[11.5px]"
          style={{
            backgroundColor:
              statusBanner.type === "success"
                ? "var(--success-soft)"
                : "var(--danger-soft)",
            borderColor: "var(--border-subtle)",
            color:
              statusBanner.type === "success"
                ? "var(--success)"
                : "var(--danger)",
          }}
        >
          <span className="truncate">{statusBanner.text}</span>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="shrink-0 opacity-75 hover:opacity-100"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {/* Editor Surface */}
      <div className="relative min-h-0 flex-1">
        {(loadingResource || (!monacoReady && !monacoFallback)) && (
          <div
            className="absolute inset-0 z-10 flex items-center justify-center gap-2 text-[12px]"
            style={{
              backgroundColor: "var(--bg-code)",
              color: "var(--text-secondary)",
            }}
          >
            <Loader2 className="size-4 animate-spin" />
            <span>
              {loadingResource ? "正在获取资源 YAML…" : "正在加载 Monaco YAML 编辑器…"}
            </span>
          </div>
        )}

        {monacoFallback ? (
          <textarea
            aria-label="YAML 编辑器"
            value={editorText}
            onChange={(e) => setEditorText(e.target.value)}
            spellCheck={false}
            className={cn(
              "h-full w-full resize-none border-0 p-3 font-mono text-[12px] leading-relaxed outline-none select-text",
            )}
            style={{
              backgroundColor: "var(--bg-code)",
              color: "var(--text-primary)",
            }}
          />
        ) : (
          <div ref={editorContainerRef} className="h-full w-full" />
        )}
      </div>

      <MonacoDiffModal
        open={diffModalData !== null}
        onClose={() => setDiffModalData(null)}
        title={`SSA Dry-Run Diff · ${diffModalData?.kind ?? currentKind}/${diffModalData?.name ?? name ?? "manifest"}`}
        subtitle={
          diffModalData?.isNewResource
            ? "新建资源（Server-Side Apply Dry-Run）"
            : "线上对象 vs 目标变更（Server-Side Apply Dry-Run）"
        }
        original={diffModalData?.beforeYaml ?? ""}
        modified={diffModalData?.afterYaml ?? editorText}
        conflicts={diffModalData?.conflicts}
        warnings={diffModalData?.warnings}
        isDark={isDark}
        onConfirm={async () => {
          await handleApply();
        }}
        confirmLabel="确认并 Apply"
        confirming={applying}
      />

      {/* L1: Revert Confirmation */}
      <ConfirmDialog
        open={revertConfirmOpen}
        onClose={() => setRevertConfirmOpen(false)}
        onConfirm={handleRevert}
        tone="warning"
        title="确认还原未保存修改"
        description="将丢弃当前 YAML 编辑器中尚未应用的改动，并恢复到基线版本。"
        confirmLabel="确认还原"
      />

      {/* L2: Apply YAML Confirmation */}
      <ConfirmDialog
        open={applyConfirmOpen}
        onClose={() => setApplyConfirmOpen(false)}
        onConfirm={handleApply}
        tone={forceConflicts ? "warning" : "info"}
        title="确认应用 YAML 变更"
        target={{
          cluster: clusterLabel,
          namespace,
          kind: currentKind,
          name: extractYamlTopField(editorText, "name") || name || "manifest",
        }}
        impactNote={
          forceConflicts
            ? "已启用 Force conflicts，将强制接管冲突字段所有权；建议先执行 Preview Diff (Ctrl/Cmd+S) 确认差异。"
            : "将通过 Server-Side Apply 提交当前 YAML 清单到集群。"
        }
        confirmLabel="确认 Apply"
      />
    </div>
  );
}
