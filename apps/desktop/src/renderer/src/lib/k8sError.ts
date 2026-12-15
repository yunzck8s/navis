import type { K8sErrorCode, K8sErrorEnvelope } from "@navis/ipc-contract";

export type K8sErrorActionHint = "open_diff" | "retry" | "reconnect" | "diagnose";

export interface ParsedK8sError {
  code: K8sErrorCode;
  httpStatus?: number;
  title: string;
  message: string;
  details?: string[];
  retryable: boolean;
  rawMessage: string;
  actionHint?: K8sErrorActionHint;
}

const NAVIS_K8S_ERR_MARKER = "NAVIS_K8S_ERR:";
const EIPC_PREFIX_RE =
  /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/;
const HTTP_STATUS_RE = /\bHTTP\s+(\d{3})\b/i;

const VALID_K8S_ERROR_CODES = new Set<K8sErrorCode>([
  "FORBIDDEN",
  "UNAUTHORIZED",
  "NOT_FOUND",
  "CONFLICT",
  "ALREADY_EXISTS",
  "INVALID",
  "RATE_LIMITED",
  "PDB_BLOCKED",
  "TIMEOUT",
  "CLUSTER_OFFLINE",
  "DAEMON_DISCONNECTED",
  "INTERNAL",
]);

interface ErrorPresentation {
  title: string;
  summary: string;
  defaultRetryable: boolean;
  actionHint?: K8sErrorActionHint;
}

function getPresentation(
  code: K8sErrorCode,
  httpStatus?: number,
): ErrorPresentation {
  switch (code) {
    case "FORBIDDEN":
      return {
        title: "缺少集群权限 (403)",
        summary: "当前集群凭据无权执行该操作",
        defaultRetryable: false,
        actionHint: "diagnose",
      };
    case "UNAUTHORIZED":
      return {
        title: "集群认证失败 (401)",
        summary: "集群凭据无效或已过期，请检查 kubeconfig 或重新连接",
        defaultRetryable: false,
        actionHint: "reconnect",
      };
    case "NOT_FOUND":
      return {
        title: "资源不存在 (404)",
        summary: "目标资源或命名空间未找到，可能已被删除",
        defaultRetryable: false,
      };
    case "CONFLICT":
      return {
        title: "资源版本冲突 (409)",
        summary: "资源在服务端已被修改，请先对比差异后再提交",
        defaultRetryable: true,
        actionHint: "open_diff",
      };
    case "ALREADY_EXISTS":
      return {
        title: "资源已存在 (409)",
        summary: "集群中已存在同名资源，请确认是否改为更新操作",
        defaultRetryable: false,
        actionHint: "open_diff",
      };
    case "INVALID":
      return {
        title: httpStatus === 422 ? "资源配置校验失败 (422)" : "请求参数无效 (400)",
        summary: "提交的资源配置或请求参数未通过校验",
        defaultRetryable: false,
        actionHint: "diagnose",
      };
    case "RATE_LIMITED":
      return {
        title: "集群请求过于频繁 (429)",
        summary: "API Server 当前限流，请稍后重试",
        defaultRetryable: true,
        actionHint: "retry",
      };
    case "PDB_BLOCKED":
      return {
        title: "PodDisruptionBudget 阻断驱逐 (429)",
        summary: "PodDisruptionBudget (PDB) 策略阻断了 Pod 驱逐，可稍后重试或检查 PDB 配置",
        defaultRetryable: true,
        actionHint: "diagnose",
      };
    case "TIMEOUT":
      return {
        title: "操作超时",
        summary: "请求在超时时间内未完成，请检查集群状态或稍后重试",
        defaultRetryable: true,
        actionHint: "retry",
      };
    case "CLUSTER_OFFLINE":
      return {
        title: "集群未连接",
        summary: "目标集群当前离线或网络不可达，请重新连接后重试",
        defaultRetryable: true,
        actionHint: "reconnect",
      };
    case "DAEMON_DISCONNECTED":
      return {
        title: "本地守护进程未连接",
        summary: "navis-ops-daemon 服务尚未就绪或已断开连接",
        defaultRetryable: true,
        actionHint: "reconnect",
      };
    case "INTERNAL":
    default:
      return {
        title: "操作执行失败",
        summary: "服务处理请求时发生内部错误",
        defaultRetryable: false,
        actionHint: "diagnose",
      };
  }
}

function extractRawString(err: unknown): string {
  if (err instanceof Error) {
    return err.name && err.name !== "Error" && !err.message.startsWith(err.name)
      ? `${err.name}: ${err.message}`
      : err.message;
  }
  if (typeof err === "string") {
    return err;
  }
  if (err && typeof err === "object" && "message" in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === "string") {
      return msg;
    }
  }
  if (err === null || err === undefined) {
    return "未知错误";
  }
  try {
    return String(err);
  } catch {
    return "未知错误";
  }
}

function stripEipcPrefix(message: string): string {
  let out = message.trim();
  while (EIPC_PREFIX_RE.test(out)) {
    out = out.replace(EIPC_PREFIX_RE, "").trim();
  }
  return out;
}

function extractJsonSlice(input: string, startIdx: number): string | null {
  if (input[startIdx] !== "{") {
    return null;
  }
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIdx; i < input.length; i += 1) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return input.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}

function extractStructuredEnvelope(
  cleaned: string,
): { envelope: K8sErrorEnvelope; withoutTag: string } | null {
  const markerIdx = cleaned.indexOf(NAVIS_K8S_ERR_MARKER);
  if (markerIdx === -1) {
    return null;
  }

  const afterMarker = cleaned.slice(markerIdx + NAVIS_K8S_ERR_MARKER.length);
  const leadingWs = afterMarker.length - afterMarker.trimStart().length;
  const jsonStart = markerIdx + NAVIS_K8S_ERR_MARKER.length + leadingWs;
  const jsonText = extractJsonSlice(cleaned, jsonStart);
  if (!jsonText) {
    return null;
  }

  try {
    const parsed = JSON.parse(jsonText) as Partial<K8sErrorEnvelope>;
    const code =
      typeof parsed.code === "string" &&
      VALID_K8S_ERROR_CODES.has(parsed.code as K8sErrorCode)
        ? (parsed.code as K8sErrorCode)
        : "INTERNAL";
    const withoutTag = (
      cleaned.slice(0, markerIdx) + cleaned.slice(jsonStart + jsonText.length)
    ).trim();

    return {
      envelope: {
        code,
        httpStatus:
          typeof parsed.httpStatus === "number" ? parsed.httpStatus : undefined,
        k8sReason:
          typeof parsed.k8sReason === "string" && parsed.k8sReason
            ? parsed.k8sReason
            : undefined,
        message:
          typeof parsed.message === "string" && parsed.message
            ? parsed.message
            : withoutTag || "未知错误",
        details: Array.isArray(parsed.details)
          ? parsed.details.filter((d): d is string => typeof d === "string")
          : undefined,
        retryable:
          typeof parsed.retryable === "boolean"
            ? parsed.retryable
            : getPresentation(code).defaultRetryable,
      },
      withoutTag,
    };
  } catch {
    return null;
  }
}

function classifyFallback(cleaned: string): {
  code: K8sErrorCode;
  httpStatus?: number;
} {
  const low = cleaned.toLowerCase();

  if (low.includes("ops-daemon is not connected")) {
    return { code: "DAEMON_DISCONNECTED" };
  }

  if (
    low.includes("timeouterror") ||
    low.includes("aborted due to timeout") ||
    low.includes("deadline exceeded") ||
    low.includes("etimedout") ||
    low.includes("timed out")
  ) {
    return { code: "TIMEOUT", httpStatus: 504 };
  }

  const httpMatch = HTTP_STATUS_RE.exec(cleaned);
  const httpStatus = httpMatch ? Number.parseInt(httpMatch[1], 10) : undefined;

  if (httpStatus !== undefined) {
    switch (httpStatus) {
      case 401:
        return { code: "UNAUTHORIZED", httpStatus };
      case 403:
        return { code: "FORBIDDEN", httpStatus };
      case 404:
        return { code: "NOT_FOUND", httpStatus };
      case 409:
        return {
          code: low.includes("already exists") ? "ALREADY_EXISTS" : "CONFLICT",
          httpStatus,
        };
      case 422:
      case 400:
        return { code: "INVALID", httpStatus };
      case 429:
        return {
          code:
            low.includes("pdb") || low.includes("disruption")
              ? "PDB_BLOCKED"
              : "RATE_LIMITED",
          httpStatus,
        };
      case 503:
        return { code: "CLUSTER_OFFLINE", httpStatus };
      case 504:
        return { code: "TIMEOUT", httpStatus };
      default:
        if (httpStatus >= 500) {
          return { code: "INTERNAL", httpStatus };
        }
    }
  }

  if (
    low.includes("is offline") ||
    low.includes("unavailable (offline)") ||
    low.includes("is disconnected") ||
    low.includes("not connected")
  ) {
    return { code: "CLUSTER_OFFLINE", httpStatus: 503 };
  }

  return { code: "INTERNAL", httpStatus };
}

function extractFallbackDetail(cleaned: string): string {
  const httpDetailMatch = /^ops-daemon\s+\S+\s+\S+\s+failed:\s*HTTP\s+\d{3}\s*-\s*(.+)$/i.exec(
    cleaned,
  );
  if (httpDetailMatch?.[1]) {
    return httpDetailMatch[1].trim();
  }
  return cleaned;
}

function formatChineseMessage(summary: string, detail?: string): string {
  const trimmed = detail?.trim();
  if (!trimmed || /^HTTP\s+\d{3}$/i.test(trimmed)) {
    return summary;
  }
  return `${summary}：${trimmed}`;
}

/**
 * Translates raw IPC / `ops-daemon` / Kubernetes errors into structured Chinese
 * UI error metadata with retryability and remediation action hints.
 */
export function parseK8sError(err: unknown): ParsedK8sError {
  const rawInput = extractRawString(err);
  const cleaned = stripEipcPrefix(rawInput);

  const extracted = extractStructuredEnvelope(cleaned);
  if (extracted) {
    const { envelope, withoutTag } = extracted;
    const presentation = getPresentation(envelope.code, envelope.httpStatus);
    return {
      code: envelope.code,
      httpStatus: envelope.httpStatus,
      title: presentation.title,
      message: formatChineseMessage(presentation.summary, envelope.message),
      details:
        envelope.details && envelope.details.length > 0
          ? envelope.details
          : undefined,
      retryable: envelope.retryable,
      rawMessage: withoutTag || envelope.message,
      actionHint: presentation.actionHint,
    };
  }

  const { code, httpStatus } = classifyFallback(cleaned);
  const presentation = getPresentation(code, httpStatus);
  const detail = extractFallbackDetail(cleaned);

  return {
    code,
    httpStatus,
    title: presentation.title,
    message: formatChineseMessage(presentation.summary, detail),
    retryable: presentation.defaultRetryable,
    rawMessage: cleaned || "未知错误",
    actionHint: presentation.actionHint,
  };
}
