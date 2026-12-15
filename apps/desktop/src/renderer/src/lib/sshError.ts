import type {
  SshErrorActionHint,
  SshErrorCode,
  SshErrorEnvelope,
} from "@navis/ipc-contract";

export type { SshErrorActionHint, SshErrorCode, SshErrorEnvelope };

export interface ParsedSshError {
  code: SshErrorCode;
  httpStatus?: number;
  sshReason?: string;
  title: string;
  message: string;
  details?: string[];
  retryable: boolean;
  rawMessage: string;
  actionHint?: SshErrorActionHint;
}

const NAVIS_SSH_ERR_MARKER = "NAVIS_SSH_ERR:";
const EIPC_PREFIX_RE =
  /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/;
const HTTP_STATUS_RE = /\bHTTP\s+(\d{3})\b/i;

const VALID_SSH_ERROR_CODES = new Set<SshErrorCode>([
  "AUTH_FAILED",
  "KEY_PASSPHRASE_REQUIRED",
  "HOST_KEY_MISMATCH",
  "HOST_KEY_UNTRUSTED",
  "PERMISSION_DENIED",
  "SUDO_DENIED",
  "NOT_FOUND",
  "FILE_TOO_LARGE",
  "INVALID",
  "SFTP_UNAVAILABLE",
  "EXEC_REJECTED",
  "UNREACHABLE",
  "PROXY_ERROR",
  "TIMEOUT",
  "VAULT_LOCKED",
  "DAEMON_DISCONNECTED",
  "INTERNAL",
]);

export function isSshErrorCode(value: unknown): value is SshErrorCode {
  return (
    typeof value === "string" &&
    VALID_SSH_ERROR_CODES.has(value as SshErrorCode)
  );
}

interface ErrorPresentation {
  title: string;
  summary: string;
  defaultRetryable: boolean;
  actionHint?: SshErrorActionHint;
}

function getPresentation(
  code: SshErrorCode,
  httpStatus?: number,
): ErrorPresentation {
  switch (code) {
    case "AUTH_FAILED":
      return {
        title: "SSH 认证失败 (401)",
        summary: "远端主机拒绝了当前凭据，请检查用户名、密码或私钥配置",
        defaultRetryable: false,
        actionHint: "auth",
      };
    case "KEY_PASSPHRASE_REQUIRED":
      return {
        title: "私钥需要解锁口令 (401)",
        summary: "当前 SSH 私钥已加密，请输入私钥口令后重试",
        defaultRetryable: false,
        actionHint: "auth",
      };
    case "HOST_KEY_MISMATCH":
      return {
        title: "主机指纹变更警告 (409)",
        summary:
          "远端主机密钥指纹与已保存记录不一致，可能存在中间人风险或主机已重装",
        defaultRetryable: false,
        actionHint: "verify_host_key",
      };
    case "HOST_KEY_UNTRUSTED":
      return {
        title: "主机指纹尚未信任 (409)",
        summary: "首次连接该主机，请核对 SSH 指纹并确认信任后继续",
        defaultRetryable: false,
        actionHint: "verify_host_key",
      };
    case "PERMISSION_DENIED":
      return {
        title: "远端权限不足 (403)",
        summary: "当前账号无权访问该路径或执行此操作",
        defaultRetryable: false,
        actionHint: "diagnose",
      };
    case "SUDO_DENIED":
      return {
        title: "sudo 提权被拒绝 (403)",
        summary: "远端主机拒绝了 sudo 提权请求，请检查 sudoers 权限或密码",
        defaultRetryable: false,
        actionHint: "diagnose",
      };
    case "NOT_FOUND":
      return {
        title: "路径或目标不存在 (404)",
        summary: "远端文件、目录或主机记录未找到",
        defaultRetryable: false,
      };
    case "FILE_TOO_LARGE":
      return {
        title: "文件超过编辑器上限 (413)",
        summary: "文件体积超过 10 MB 内联编辑限制，请改用 SFTP 下载后编辑",
        defaultRetryable: false,
      };
    case "INVALID":
      return {
        title:
          httpStatus === 422 ? "参数校验失败 (422)" : "请求参数无效 (400)",
        summary: "提交的连接参数、路径或配置未通过校验",
        defaultRetryable: false,
      };
    case "SFTP_UNAVAILABLE":
      return {
        title: "SFTP 子系统不可用 (501)",
        summary: "目标主机未开启 SFTP 子系统，可继续使用纯终端模式",
        defaultRetryable: false,
        actionHint: "diagnose",
      };
    case "EXEC_REJECTED":
      return {
        title: "SSH Exec 通道被禁用 (501)",
        summary: "目标主机或堡垒机禁用了独立 exec 通道，已降级为纯终端模式",
        defaultRetryable: false,
        actionHint: "diagnose",
      };
    case "UNREACHABLE":
      return {
        title: "远端主机不可达 (503)",
        summary: "无法连接目标主机，请检查网络、端口或防火墙策略",
        defaultRetryable: true,
        actionHint: "reconnect",
      };
    case "PROXY_ERROR":
      return {
        title: "代理或跳板机连接失败 (502)",
        summary: "经由网络代理或 ProxyJump 跳板机拨号失败，请检查链路配置",
        defaultRetryable: true,
        actionHint: "diagnose",
      };
    case "TIMEOUT":
      return {
        title: "SSH 操作超时 (504)",
        summary: "连接握手或远端操作在超时时间内未完成，请稍后重试",
        defaultRetryable: true,
        actionHint: "reconnect",
      };
    case "VAULT_LOCKED":
      return {
        title: "凭据密钥库未解锁 (423)",
        summary: "本地加密凭据库当前已锁定，请重新解锁守护进程密钥库",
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
        title: "SSH 操作执行失败",
        summary: "服务处理 SSH 请求时发生内部错误",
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

function normalizeEnvelope(
  raw: Partial<SshErrorEnvelope>,
  fallbackMessage: string,
): SshErrorEnvelope {
  const code: SshErrorCode = isSshErrorCode(raw.code) ? raw.code : "INTERNAL";
  const details = Array.isArray(raw.details)
    ? raw.details.filter((d): d is string => typeof d === "string")
    : undefined;
  return {
    code,
    httpStatus:
      typeof raw.httpStatus === "number" ? raw.httpStatus : undefined,
    sshReason:
      typeof raw.sshReason === "string" && raw.sshReason
        ? raw.sshReason
        : undefined,
    message:
      typeof raw.message === "string" && raw.message
        ? raw.message
        : fallbackMessage || "未知错误",
    details: details && details.length > 0 ? details : undefined,
    retryable:
      typeof raw.retryable === "boolean"
        ? raw.retryable
        : getPresentation(code, raw.httpStatus).defaultRetryable,
  };
}

function extractStructuredEnvelope(
  cleaned: string,
): { envelope: SshErrorEnvelope; withoutTag: string } | null {
  const markerIdx = cleaned.indexOf(NAVIS_SSH_ERR_MARKER);
  if (markerIdx === -1) {
    return null;
  }

  const afterMarker = cleaned.slice(markerIdx + NAVIS_SSH_ERR_MARKER.length);
  const leadingWs = afterMarker.length - afterMarker.trimStart().length;
  const jsonStart = markerIdx + NAVIS_SSH_ERR_MARKER.length + leadingWs;
  const jsonText = extractJsonSlice(cleaned, jsonStart);
  if (!jsonText) {
    return null;
  }

  try {
    const parsed = JSON.parse(jsonText) as Partial<SshErrorEnvelope>;
    const withoutTag = (
      cleaned.slice(0, markerIdx) + cleaned.slice(jsonStart + jsonText.length)
    ).trim();

    return {
      envelope: normalizeEnvelope(parsed, withoutTag),
      withoutTag,
    };
  } catch {
    return null;
  }
}

function tryExtractDirectObjectEnvelope(
  err: unknown,
): SshErrorEnvelope | null {
  if (!err || typeof err !== "object" || err instanceof Error) {
    return null;
  }
  const candidate = err as Partial<SshErrorEnvelope> & { error?: unknown };
  if (!isSshErrorCode(candidate.code)) {
    return null;
  }
  const msgSource =
    typeof candidate.message === "string" && candidate.message.trim().length > 0
      ? candidate.message
      : typeof candidate.error === "string"
        ? candidate.error
        : "";
  const rawMessage = msgSource ? stripEipcPrefix(msgSource) : "";
  return normalizeEnvelope({ ...candidate, message: rawMessage }, rawMessage);
}

function classifyFallback(cleaned: string): {
  code: SshErrorCode;
  httpStatus?: number;
} {
  const low = cleaned.toLowerCase();
  const httpMatch = HTTP_STATUS_RE.exec(cleaned);
  const httpStatus = httpMatch ? Number.parseInt(httpMatch[1], 10) : undefined;

  if (low.includes("ops-daemon is not connected")) {
    return { code: "DAEMON_DISCONNECTED", httpStatus: httpStatus ?? 503 };
  }

  if (
    low.includes("vault locked") ||
    low.includes("vault is locked") ||
    low.includes("dek not unlocked") ||
    low.includes("vault not unlocked")
  ) {
    return { code: "VAULT_LOCKED", httpStatus: httpStatus ?? 423 };
  }

  if (
    low.includes("timeouterror") ||
    low.includes("aborted due to timeout") ||
    low.includes("deadline exceeded") ||
    low.includes("etimedout") ||
    low.includes("i/o timeout") ||
    low.includes("timed out")
  ) {
    return { code: "TIMEOUT", httpStatus: httpStatus ?? 504 };
  }

  if (
    low.includes("passphrase") ||
    low.includes("encrypted private key") ||
    low.includes("cannot decode encrypted")
  ) {
    return { code: "KEY_PASSPHRASE_REQUIRED", httpStatus: httpStatus ?? 401 };
  }

  if (
    low.includes("host key mismatch") ||
    low.includes("knownhosts: key mismatch") ||
    low.includes("remote host identification has changed")
  ) {
    return { code: "HOST_KEY_MISMATCH", httpStatus: httpStatus ?? 409 };
  }

  if (
    low.includes("host key untrusted") ||
    low.includes("knownhosts: key is unknown") ||
    low.includes("host key verification failed") ||
    low.includes("untrusted host key")
  ) {
    return { code: "HOST_KEY_UNTRUSTED", httpStatus: httpStatus ?? 409 };
  }

  if (
    low.includes("unable to authenticate") ||
    low.includes("authentication failed") ||
    low.includes("auth failed")
  ) {
    return { code: "AUTH_FAILED", httpStatus: httpStatus ?? 401 };
  }

  if (
    low.includes("sudo") &&
    (low.includes("denied") ||
      low.includes("not in the sudoers") ||
      low.includes("incorrect password") ||
      low.includes("password is required") ||
      low.includes("authentication failure") ||
      low.includes("permission denied"))
  ) {
    return { code: "SUDO_DENIED", httpStatus: httpStatus ?? 403 };
  }

  if (
    low.includes("sftp") &&
    (low.includes("unavailable") ||
      low.includes("subsystem request failed") ||
      low.includes("not enabled") ||
      low.includes("not supported"))
  ) {
    return { code: "SFTP_UNAVAILABLE", httpStatus: httpStatus ?? 501 };
  }

  if (
    low.includes("exec") &&
    (low.includes("rejected") ||
      low.includes("disabled") ||
      low.includes("administratively prohibited") ||
      low.includes("exec request failed"))
  ) {
    return { code: "EXEC_REJECTED", httpStatus: httpStatus ?? 501 };
  }

  if (
    low.includes("file too large") ||
    low.includes("exceeds 10mb") ||
    low.includes("exceeds 10 mb") ||
    low.includes("payload too large")
  ) {
    return { code: "FILE_TOO_LARGE", httpStatus: httpStatus ?? 413 };
  }

  if (
    low.includes("proxyjump") ||
    low.includes("bastion") ||
    (low.includes("proxy") &&
      (low.includes("failed") ||
        low.includes("refused") ||
        low.includes("error") ||
        low.includes("socks") ||
        low.includes("connect")))
  ) {
    return { code: "PROXY_ERROR", httpStatus: httpStatus ?? 502 };
  }

  if (httpStatus !== undefined) {
    switch (httpStatus) {
      case 400:
      case 422:
        return { code: "INVALID", httpStatus };
      case 401:
        return { code: "AUTH_FAILED", httpStatus };
      case 403:
        return {
          code: low.includes("sudo") ? "SUDO_DENIED" : "PERMISSION_DENIED",
          httpStatus,
        };
      case 404:
        return { code: "NOT_FOUND", httpStatus };
      case 409:
        return {
          code:
            low.includes("mismatch") || low.includes("changed")
              ? "HOST_KEY_MISMATCH"
              : "HOST_KEY_UNTRUSTED",
          httpStatus,
        };
      case 413:
        return { code: "FILE_TOO_LARGE", httpStatus };
      case 423:
        return { code: "VAULT_LOCKED", httpStatus };
      case 501:
        return {
          code: low.includes("exec") ? "EXEC_REJECTED" : "SFTP_UNAVAILABLE",
          httpStatus,
        };
      case 502:
        return { code: "PROXY_ERROR", httpStatus };
      case 503:
        return { code: "UNREACHABLE", httpStatus };
      case 504:
        return { code: "TIMEOUT", httpStatus };
      default:
        if (httpStatus >= 500) {
          return { code: "INTERNAL", httpStatus };
        }
    }
  }

  if (low.includes("permission denied") || low.includes("eacces")) {
    return { code: "PERMISSION_DENIED", httpStatus: 403 };
  }

  if (
    low.includes("no such file") ||
    low.includes("enoent") ||
    low.includes("not found")
  ) {
    return { code: "NOT_FOUND", httpStatus: 404 };
  }

  if (
    low.includes("econnrefused") ||
    low.includes("connection refused") ||
    low.includes("no route to host") ||
    low.includes("enotfound") ||
    low.includes("host unreachable") ||
    low.includes("unreachable") ||
    low.includes("is disconnected") ||
    low.includes("not connected")
  ) {
    return { code: "UNREACHABLE", httpStatus: 503 };
  }

  return { code: "INTERNAL", httpStatus };
}

function extractFallbackDetail(cleaned: string): string {
  const httpDetailMatch =
    /^ops-daemon\s+\S+\s+\S+\s+failed:\s*HTTP\s+\d{3}\s*-\s*(.+)$/i.exec(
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

function buildParsedFromEnvelope(
  envelope: SshErrorEnvelope,
  rawMessage: string,
): ParsedSshError {
  const presentation = getPresentation(envelope.code, envelope.httpStatus);
  return {
    code: envelope.code,
    httpStatus: envelope.httpStatus,
    sshReason: envelope.sshReason,
    title: presentation.title,
    message: formatChineseMessage(presentation.summary, envelope.message),
    details:
      envelope.details && envelope.details.length > 0
        ? envelope.details
        : undefined,
    retryable: envelope.retryable,
    rawMessage: rawMessage || envelope.message,
    actionHint: presentation.actionHint,
  };
}

/**
 * Translates raw Electron EIPC / `ops-daemon` / `/ws/ssh` SSH errors into
 * structured Chinese UI error metadata with retryability and remediation hints.
 */
export function parseSshError(err: unknown): ParsedSshError {
  const directEnvelope = tryExtractDirectObjectEnvelope(err);
  if (directEnvelope) {
    return buildParsedFromEnvelope(directEnvelope, directEnvelope.message);
  }

  const rawInput = extractRawString(err);
  const cleaned = stripEipcPrefix(rawInput);

  const extracted = extractStructuredEnvelope(cleaned);
  if (extracted) {
    return buildParsedFromEnvelope(
      extracted.envelope,
      extracted.withoutTag || extracted.envelope.message,
    );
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
