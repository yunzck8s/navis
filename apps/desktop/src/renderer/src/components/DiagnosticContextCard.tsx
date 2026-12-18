import type {
  DiagnosticContextAttachment,
  DiagnosticContextBadge,
  DiagnosticContextSection,
  DiagnosticReturnAnchor,
} from "@navis/ipc-contract";
import {
  Activity,
  ArrowLeft,
  ChevronDown,
  Cpu,
  FileCode2,
  FileText,
  Hexagon,
  ListChecks,
  Terminal,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { MOTION_SPRING, MOTION_TRANSITION } from "../lib/motion/presets";
import { cn } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";

const TRIGGER_SOURCE_LABELS: Record<
  DiagnosticContextAttachment["triggerSource"],
  string
> = {
  pod_status_badge: "Pod 异常状态",
  pod_logs: "Pod 容器日志",
  yaml_ssa_conflict: "YAML SSA 冲突",
  helm_release: "Helm Release 诊断",
  ssh_failed_cmd: "SSH 命令失败",
  ssh_monitor_alert: "SSH 监控告警",
  ssh_process: "SSH 进程诊断",
  ssh_remote_editor: "SSH 远程文件编辑",
};

function badgeToneStyle(tone: DiagnosticContextBadge["tone"]): {
  backgroundColor: string;
  color: string;
  borderColor: string;
} {
  switch (tone) {
    case "danger":
      return {
        backgroundColor: "var(--sem-danger-soft, var(--danger-soft))",
        color: "var(--sem-danger, var(--danger))",
        borderColor:
          "color-mix(in srgb, var(--sem-danger, var(--danger)) 28%, transparent)",
      };
    case "warning":
      return {
        backgroundColor: "var(--sem-warning-soft, rgba(217, 155, 58, 0.14))",
        color: "var(--sem-warning, #d99b3a)",
        borderColor:
          "color-mix(in srgb, var(--sem-warning, #d99b3a) 28%, transparent)",
      };
    case "info":
      return {
        backgroundColor: "var(--accent-soft)",
        color: "var(--accent)",
        borderColor: "color-mix(in srgb, var(--accent) 28%, transparent)",
      };
    default:
      return {
        backgroundColor: "var(--bg-hover)",
        color: "var(--ink-secondary, var(--text-secondary))",
        borderColor: "var(--border-hairline)",
      };
  }
}

function SectionIcon({ kind }: { kind: DiagnosticContextSection["kind"] }) {
  switch (kind) {
    case "events":
      return <ListChecks className="size-3 shrink-0" />;
    case "yaml_diff":
      return <FileCode2 className="size-3 shrink-0" />;
    case "processes":
      return <Cpu className="size-3 shrink-0" />;
    case "metrics":
      return <Activity className="size-3 shrink-0" />;
    case "command_output":
      return <Terminal className="size-3 shrink-0" />;
    default:
      return <FileText className="size-3 shrink-0" />;
  }
}

/**
 * Strips the auto-generated snapshot-path instruction block from bridge prompts
 * so the user bubble only displays the clean 1-2 line diagnostic intent.
 */
export function stripDiagnosticBoilerplate(promptText: string): string {
  const paragraphs = promptText.split(/\n{2,}/);
  const kept = paragraphs.filter(
    (p) => !/结构化诊断快照已写入\s*`?uploads\/\.context\//i.test(p),
  );
  return (kept.length > 0 ? kept : paragraphs).join("\n\n").trim();
}

/**
 * Builds a structured fallback `DiagnosticContextAttachment` from a snapshot path
 * and optional bridge prompt when the live JSON snapshot hasn't been fetched yet.
 */
export function parseDiagnosticContextFromPrompt(
  snapshotFilePath: string,
  promptText?: string,
): DiagnosticContextAttachment {
  const normalized = snapshotFilePath.replace(/\\/g, "/");
  const baseName = normalized.split("/").pop() ?? "diag.json";
  const id = baseName.replace(/\.json$/i, "") || "diag-context";
  const isSsh =
    /diag-ssh-/i.test(baseName) ||
    Boolean(promptText && /SSH|主机|systemd|进程/i.test(promptText));
  const domain: "k8s" | "ssh" = isSsh ? "ssh" : "k8s";

  let title = domain === "k8s" ? "Kubernetes 诊断快照" : "SSH 主机诊断快照";
  let subtitle = normalized;
  const badges: DiagnosticContextBadge[] = [];
  const includedSections: DiagnosticContextSection[] = [];

  if (promptText) {
    const k8sMatch = promptText.match(
      /Kubernetes\s*资源\s*([^\s（(]+)\s*[（(]([^）)]+)[）)]/,
    );
    const sshMatch = promptText.match(
      /SSH\s*主机\s*([^\s（(]+)\s*[（(]([^）)]+)[）)]/,
    );
    const match = k8sMatch ?? sshMatch;
    if (match) {
      title = match[1].trim();
      const rawMeta = match[2].trim();
      const [subPart, statusPart] = rawMeta.split(/\s*\|\s*状态[：:]/);
      subtitle = subPart?.trim() || subtitle;
      if (statusPart) {
        for (const label of statusPart
          .split("/")
          .map((s) => s.trim())
          .filter(Boolean)) {
          const lower = label.toLowerCase();
          badges.push({
            label,
            tone:
              lower === "prod" || /crash|oom|error|fail|backoff/i.test(lower)
                ? "danger"
                : /warn|restart|degrad/i.test(lower)
                  ? "warning"
                  : "info",
          });
        }
      }
    }

    const secMatch = promptText.match(/（包含[：:]([^）]+)）/);
    if (secMatch?.[1]) {
      for (const rawLabel of secMatch[1]
        .split("、")
        .map((s) => s.trim())
        .filter(Boolean)) {
        const lineMatch = rawLabel.match(/(\d+)\s*[行条]/);
        const kind: DiagnosticContextSection["kind"] = /event/i.test(rawLabel)
          ? "events"
          : /崩溃|上一/.test(rawLabel)
            ? "previous_logs"
            : /yaml|diff|manifest/i.test(rawLabel)
              ? "yaml_diff"
              : /进程|process/i.test(rawLabel)
                ? "processes"
                : /指标|metric|cpu|内存/i.test(rawLabel)
                  ? "metrics"
                  : /命令|command/i.test(rawLabel)
                    ? "command_output"
                    : "logs";
        includedSections.push({
          kind,
          label: rawLabel,
          ...(lineMatch ? { lineCount: Number.parseInt(lineMatch[1], 10) } : {}),
        });
      }
    }
  }

  const isProd = badges.some((b) => b.label.toUpperCase() === "PROD");

  return {
    id,
    domain,
    ...(isProd ? { envTag: "prod" } : {}),
    title,
    subtitle,
    triggerSource: domain === "k8s" ? "pod_status_badge" : "ssh_failed_cmd",
    badges,
    snapshotFilePath: normalized,
    includedSections,
    returnAnchor:
      domain === "k8s"
        ? {
            domain: "k8s",
            clusterId: "active",
            gvr: "pods",
            kind: title.split("/")[0] || "Pod",
            name: title.split("/")[1] || title,
          }
        : {
            domain: "ssh",
            hostId: "active",
          },
  };
}

export interface DiagnosticContextCardProps {
  attachment?: DiagnosticContextAttachment;
  sessionId?: string;
  snapshotFilePath?: string;
  fallbackPrompt?: string;
  onReturnToAnchor?: (anchor: DiagnosticReturnAnchor) => void;
  className?: string;
}

export function DiagnosticContextCard({
  attachment: directAttachment,
  sessionId,
  snapshotFilePath,
  fallbackPrompt,
  onReturnToAnchor,
  className,
}: DiagnosticContextCardProps) {
  const setActiveView = useAppStore((s) => s.setActiveView);
  const [expanded, setExpanded] = useState(false);
  const [loadedAttachment, setLoadedAttachment] =
    useState<DiagnosticContextAttachment | null>(null);
  const [rawPayloadPreview, setRawPayloadPreview] = useState<string | null>(
    null,
  );

  useEffect(() => {
    if (directAttachment || !sessionId || !snapshotFilePath) return;
    if (typeof fetch !== "function") return;
    const normalized = snapshotFilePath.replace(/\\/g, "/").replace(/^\/+/, "");
    const rel = normalized.replace(/^uploads\//, "");
    const url = `navis-file://${encodeURIComponent(sessionId)}/uploads/${encodeURIComponent(rel)}`;
    let cancelled = false;
    void fetch(url)
      .then((res) => (res.ok ? res.json() : null))
      .then((json: unknown) => {
        if (cancelled || !json || typeof json !== "object") return;
        const obj = json as Partial<DiagnosticContextAttachment> & {
          payload?: unknown;
        };
        if (obj.id && obj.domain && obj.title && obj.snapshotFilePath) {
          setLoadedAttachment({
            id: obj.id,
            domain: obj.domain,
            envTag: obj.envTag,
            title: obj.title,
            subtitle: obj.subtitle ?? normalized,
            triggerSource: obj.triggerSource ?? "pod_status_badge",
            badges: Array.isArray(obj.badges) ? obj.badges : [],
            snapshotFilePath: obj.snapshotFilePath,
            includedSections: Array.isArray(obj.includedSections)
              ? obj.includedSections
              : [],
            returnAnchor:
              obj.returnAnchor ??
              (obj.domain === "k8s"
                ? {
                    domain: "k8s",
                    clusterId: "active",
                    gvr: "pods",
                    kind: "Pod",
                    name: obj.title,
                  }
                : { domain: "ssh", hostId: "active" }),
          });
          if (obj.payload) {
            const serialized = JSON.stringify(obj.payload, null, 2);
            setRawPayloadPreview(
              serialized.length > 2400
                ? `${serialized.slice(0, 2400)}\n…（已截断，完整内容位于 ${obj.snapshotFilePath}）`
                : serialized,
            );
          }
        }
      })
      .catch(() => {
        // Fallback to parsed summary silently in non-Electron/test environments
      });
    return () => {
      cancelled = true;
    };
  }, [directAttachment, sessionId, snapshotFilePath]);

  const data = useMemo<DiagnosticContextAttachment | null>(() => {
    if (directAttachment) return directAttachment;
    if (loadedAttachment) return loadedAttachment;
    if (snapshotFilePath) {
      return parseDiagnosticContextFromPrompt(snapshotFilePath, fallbackPrompt);
    }
    return null;
  }, [directAttachment, loadedAttachment, snapshotFilePath, fallbackPrompt]);

  if (!data) return null;

  const isK8s = data.domain === "k8s";
  const isProd = data.envTag?.toLowerCase() === "prod";
  const domainColor = isK8s
    ? "var(--ws-k8s, var(--accent))"
    : "var(--ws-ssh, var(--accent))";
  const returnLabel =
    data.returnAnchor.domain === "k8s"
      ? `返回 ${data.returnAnchor.kind} 详情`
      : "返回 SSH 终端";

  const handleReturn = () => {
    if (onReturnToAnchor) {
      onReturnToAnchor(data.returnAnchor);
      return;
    }
    setActiveView(data.returnAnchor.domain);
  };

  return (
    <div
      data-testid="diagnostic-context-card"
      data-domain={data.domain}
      className={cn(
        "w-full rounded-xl border px-3.5 py-2.5 text-left",
        className,
      )}
      style={{
        backgroundColor: "var(--bg-elevated)",
        borderColor: "var(--border-hairline)",
        borderLeftWidth: "3px",
        borderLeftColor: isProd ? "var(--sem-danger, var(--danger))" : domainColor,
      }}
    >
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className="flex size-5 shrink-0 items-center justify-center rounded-md"
            style={{
              backgroundColor:
                "color-mix(in srgb, " + domainColor + " 14%, transparent)",
              color: domainColor,
            }}
          >
            {isK8s ? (
              <Hexagon className="size-3.5" />
            ) : (
              <Terminal className="size-3.5" />
            )}
          </span>
          <span
            className="text-[11.5px] font-semibold"
            style={{ color: "var(--ink-primary, var(--text-primary))" }}
          >
            {isK8s ? "K8s 诊断快照" : "SSH 诊断快照"}
          </span>
          {data.envTag && (
            <span
              data-testid="diagnostic-env-tag"
              className="rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase"
              style={badgeToneStyle(isProd ? "danger" : "info")}
            >
              {data.envTag}
            </span>
          )}
        </div>

        <button
          type="button"
          data-testid="diagnostic-return-btn"
          onClick={handleReturn}
          className="cds-ghost-btn inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium"
          style={{ color: domainColor }}
        >
          <ArrowLeft className="size-3" />
          <span>{returnLabel}</span>
        </button>
      </div>

      {/* Resource title & subtitle */}
      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span
          className="font-mono text-[12.5px] font-semibold"
          style={{ color: "var(--ink-primary, var(--text-primary))" }}
        >
          {data.title}
        </span>
        {data.subtitle && (
          <span
            className="truncate font-mono text-[11px]"
            style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
          >
            {data.subtitle}
          </span>
        )}
      </div>

      {/* Structured status badges */}
      {data.badges.length > 0 && (
        <div
          data-testid="diagnostic-badges"
          className="mt-2 flex flex-wrap items-center gap-1.5"
        >
          {data.badges.map((badge, idx) => (
            <span
              key={`${badge.label}-${idx}`}
              className="inline-flex items-center rounded-md border px-1.5 py-0.5 font-mono text-[10.5px] font-medium"
              style={badgeToneStyle(badge.tone)}
            >
              {badge.label}
            </span>
          ))}
        </div>
      )}

      {/* Included sections summary + expand toggle */}
      <div
        className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t pt-2"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {data.includedSections.length > 0 ? (
            data.includedSections.map((sec, idx) => (
              <span
                key={`${sec.kind}-${idx}`}
                data-testid={`diagnostic-section-${sec.kind}`}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px]"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  color: "var(--ink-secondary, var(--text-secondary))",
                }}
              >
                <SectionIcon kind={sec.kind} />
                <span>{sec.label}</span>
              </span>
            ))
          ) : (
            <span
              className="font-mono text-[11px]"
              style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
            >
              {data.snapshotFilePath}
            </span>
          )}
        </div>

        <button
          type="button"
          data-testid="diagnostic-expand-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="cds-ghost-btn inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px]"
          style={{ color: "var(--ink-secondary, var(--text-secondary))" }}
        >
          <span>{expanded ? "收起快照详情" : "查看快照详情"}</span>
          <ChevronDown
            className={cn(
              "size-3 transition-transform duration-150",
              expanded && "rotate-180",
            )}
          />
        </button>
      </div>

      {/* Expandable structured detail panel */}
      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            key="diagnostic-detail"
            data-testid="diagnostic-detail-panel"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{
              opacity: 0,
              height: 0,
              transition: MOTION_TRANSITION.exitFast,
            }}
            transition={MOTION_SPRING.listItem}
            className="overflow-hidden"
          >
            <div
              className="mt-2 space-y-1.5 rounded-lg border p-2.5 text-[11px]"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
                color: "var(--ink-secondary, var(--text-secondary))",
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono">{data.snapshotFilePath}</span>
                <span
                  className="rounded px-1.5 py-0.5 text-[10px]"
                  style={{
                    backgroundColor: "var(--bg-hover)",
                    color: "var(--ink-tertiary, var(--text-muted))",
                  }}
                >
                  来源：{TRIGGER_SOURCE_LABELS[data.triggerSource]}
                </span>
              </div>
              {data.returnAnchor.domain === "k8s" ? (
                <div className="font-mono text-[10.5px]">
                  锚点：{data.returnAnchor.clusterId}
                  {data.returnAnchor.namespace
                    ? ` / ${data.returnAnchor.namespace}`
                    : ""}{" "}
                  / {data.returnAnchor.kind}/{data.returnAnchor.name}
                  {data.returnAnchor.tab ? ` (${data.returnAnchor.tab})` : ""}
                </div>
              ) : (
                <div className="font-mono text-[10.5px]">
                  锚点：主机 {data.returnAnchor.hostId}
                  {data.returnAnchor.cwd ? ` · ${data.returnAnchor.cwd}` : ""}
                  {data.returnAnchor.filePath
                    ? ` · ${data.returnAnchor.filePath}`
                    : ""}
                </div>
              )}
              {rawPayloadPreview && (
                <pre
                  className="mt-1.5 max-h-48 overflow-auto rounded-md p-2 font-mono text-[10.5px] leading-relaxed select-text"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    color: "var(--ink-primary, var(--text-primary))",
                  }}
                >
                  {rawPayloadPreview}
                </pre>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
