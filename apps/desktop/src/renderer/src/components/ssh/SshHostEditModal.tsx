import type { SshHostSaveInput, SshHostSummary } from "@navis/ipc-contract";
import { AlertTriangle, CheckCircle2, Plug, Server } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useSshStore } from "../../store/useSshStore";
import {
  Button,
  FormDialog,
  SegmentedControl,
  type SegmentedControlOption,
} from "../ui";
import {
  SshHostAuthTab,
  SshHostBasicTab,
  type SshHostFormState,
} from "./SshHostEditBasicAuthTabs";
import {
  SshHostAdvancedTab,
  SshHostInitTab,
  SshHostProxyTab,
} from "./SshHostEditProxyAdvancedTabs";

export interface SshHostEditModalProps {
  open: boolean;
  host: SshHostSummary | null;
  defaultGroupId?: string | null;
  onClose: () => void;
}

type EditTab = "basic" | "auth" | "proxy" | "init" | "advanced";

const EDIT_TABS: readonly SegmentedControlOption<EditTab>[] = [
  { value: "basic", label: "基本信息" },
  { value: "auth", label: "连接与认证" },
  { value: "proxy", label: "跳板机与代理" },
  { value: "init", label: "初始化与环境" },
  { value: "advanced", label: "高级选项" },
];

function createInitialFormState(
  host: SshHostSummary | null,
  defaultGroupId: string | null,
): SshHostFormState {
  if (!host) {
    return {
      title: "",
      hostname: "",
      port: "22",
      username: "root",
      groupId: defaultGroupId ?? "",
      envTag: "",
      colorAccent: "",
      favorite: false,
      note: "",
      authType: "password",
      password: "",
      privateKey: "",
      passphrase: "",
      identityId: "",
      identityFilePath: "",
      extProvider: "os_keychain",
      extReference: "",
      clearSecret: false,
      proxyJumpChain: [],
      proxyUrl: "",
      disableProxy: false,
      initialCwd: "",
      startupCommand: "",
      termType: "xterm-256color",
      encoding: "utf-8",
      verifyHostKey: true,
      forwardAgent: false,
      keepaliveIntervalSec: "15",
      keepaliveCountMax: "3",
      connectTimeoutSec: "15",
      shellIntegration: "inherit",
      enableZmodem: false,
      enableMonitor: true,
    };
  }
  return {
    title: host.title,
    hostname: host.host,
    port: String(host.port || 22),
    username: host.username || "root",
    groupId: host.groupId ?? "",
    envTag: host.envTag ?? "",
    colorAccent: host.colorAccent ?? "",
    favorite: Boolean(host.favorite),
    note: host.note ?? "",
    authType: host.authType ?? "password",
    password: "",
    privateKey: "",
    passphrase: "",
    identityId: host.identityId ?? "",
    identityFilePath: host.options?.identityFilePath ?? "",
    extProvider: host.externalCred?.provider ?? "os_keychain",
    extReference: host.externalCred?.reference ?? "",
    clearSecret: false,
    proxyJumpChain: host.proxyJumpChain ?? [],
    proxyUrl: host.proxyUrl ?? "",
    disableProxy: Boolean(host.disableProxy),
    initialCwd: host.options?.initialCwd ?? "",
    startupCommand: host.options?.startupCommand ?? "",
    termType: host.options?.termType ?? "xterm-256color",
    encoding: host.options?.encoding ?? "utf-8",
    verifyHostKey: host.verifyHostKey ?? true,
    forwardAgent: Boolean(host.forwardAgent),
    keepaliveIntervalSec: String(host.options?.keepaliveIntervalSec ?? 15),
    keepaliveCountMax: String(host.options?.keepaliveCountMax ?? 3),
    connectTimeoutSec: String(host.options?.connectTimeoutSec ?? 15),
    shellIntegration: host.options?.shellIntegration ?? "inherit",
    enableZmodem: Boolean(host.options?.enableZmodem),
    enableMonitor: host.options?.enableMonitor ?? true,
  };
}

function buildSavePayload(
  form: SshHostFormState,
  host: SshHostSummary | null,
): { ok: true; data: SshHostSaveInput } | { ok: false; error: string } {
  const cleanHost = form.hostname.trim();
  if (!cleanHost) return { ok: false, error: "请输入主机地址（IP 或域名）" };
  const parsedPort = Number.parseInt(form.port, 10);
  if (!Number.isFinite(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
    return { ok: false, error: "端口必须为 1–65535 之间的整数" };
  }
  const cleanUser = form.username.trim() || "root";
  const cleanTitle = form.title.trim() || `${cleanUser}@${cleanHost}`;
  if (form.authType === "identity" && !form.identityId) {
    return { ok: false, error: "请选择一条托管凭据，或切换其他认证方式" };
  }
  if (form.authType === "external_vault" && !form.extReference.trim()) {
    return { ok: false, error: "请输入外部凭据库引用标识" };
  }

  const kaInterval = Number.parseInt(form.keepaliveIntervalSec, 10);
  const kaMax = Number.parseInt(form.keepaliveCountMax, 10);
  const connTimeout = Number.parseInt(form.connectTimeoutSec, 10);

  return {
    ok: true,
    data: {
      ...(host ? { id: host.id, source: host.source } : {}),
      groupId: form.groupId || null,
      title: cleanTitle,
      host: cleanHost,
      port: parsedPort,
      username: cleanUser,
      authType: form.authType,
      identityId: form.authType === "identity" ? form.identityId : null,
      externalCred:
        form.authType === "external_vault"
          ? { provider: form.extProvider, reference: form.extReference.trim() }
          : null,
      ...(form.authType === "password" && form.password
        ? { password: form.password }
        : {}),
      ...(form.authType === "private_key" && form.privateKey.trim()
        ? { privateKey: form.privateKey.trim() }
        : {}),
      ...(form.authType === "private_key" && form.passphrase
        ? { passphrase: form.passphrase }
        : {}),
      ...(form.clearSecret ? { clearSecret: true } : {}),
      proxyJumpChain: form.proxyJumpChain,
      proxyUrl: form.proxyUrl.trim() || undefined,
      disableProxy: form.disableProxy,
      forwardAgent: form.forwardAgent,
      verifyHostKey: form.verifyHostKey,
      envTag: form.envTag,
      colorAccent: form.colorAccent || undefined,
      favorite: form.favorite,
      note: form.note.trim(),
      options: {
        ...(form.initialCwd.trim()
          ? { initialCwd: form.initialCwd.trim() }
          : {}),
        ...(form.startupCommand.trim()
          ? { startupCommand: form.startupCommand.trim() }
          : {}),
        ...(form.termType.trim() ? { termType: form.termType.trim() } : {}),
        encoding: form.encoding,
        ...(form.identityFilePath.trim()
          ? { identityFilePath: form.identityFilePath.trim() }
          : {}),
        ...(Number.isFinite(kaInterval) && kaInterval >= 0
          ? { keepaliveIntervalSec: kaInterval }
          : {}),
        ...(Number.isFinite(kaMax) && kaMax > 0
          ? { keepaliveCountMax: kaMax }
          : {}),
        ...(Number.isFinite(connTimeout) && connTimeout > 0
          ? { connectTimeoutSec: connTimeout }
          : {}),
        shellIntegration: form.shellIntegration,
        enableZmodem: form.enableZmodem,
        enableMonitor: form.enableMonitor,
      },
    },
  };
}

export function SshHostEditModal({
  open,
  host,
  defaultGroupId = null,
  onClose,
}: SshHostEditModalProps) {
  const hosts = useSshStore((s) => s.hosts);
  const groups = useSshStore((s) => s.groups);
  const identities = useSshStore((s) => s.identities);
  const saveHost = useSshStore((s) => s.saveHost);
  const testConnection = useSshStore((s) => s.testConnection);

  const [activeTab, setActiveTab] = useState<EditTab>("basic");
  const [form, setForm] = useState<SshHostFormState>(() =>
    createInitialFormState(host, defaultGroupId),
  );
  const [testing, setTesting] = useState(false);
  const [testFeedback, setTestFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    setActiveTab("basic");
    setForm(createInitialFormState(host, defaultGroupId));
    setTesting(false);
    setTestFeedback(null);
  }, [open, host, defaultGroupId]);

  const patchForm = useCallback((patch: Partial<SshHostFormState>) => {
    setForm((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleTest = async () => {
    const built = buildSavePayload(form, host);
    if (!built.ok) {
      setTestFeedback({ ok: false, text: built.error });
      return;
    }
    setTesting(true);
    setTestFeedback(null);
    try {
      const res = await testConnection({ host: built.data });
      if (res.ok) {
        const latency =
          res.latencyMs !== undefined
            ? `${Math.round(res.latencyMs)} ms`
            : "连通";
        const ver = res.serverVersion ? ` · ${res.serverVersion}` : "";
        setTestFeedback({ ok: true, text: `连接成功 (${latency}${ver})` });
      } else {
        setTestFeedback({
          ok: false,
          text:
            res.parsedError?.message ?? res.error?.message ?? "连接测试失败",
        });
      }
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async () => {
    const built = buildSavePayload(form, host);
    if (!built.ok) return { ok: false, error: built.error };
    const res = await saveHost(built.data);
    if (!res.ok) return { ok: false, error: res.error ?? "保存主机失败" };
    return { ok: true };
  };

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      onSubmit={handleSubmit}
      title={host ? `编辑主机 · ${host.title}` : "新建 SSH 主机"}
      subtitle="凭据经 OS DPAPI / Keychain 密封，不会以明文落盘或注入沙箱"
      icon={<Server className="size-4" />}
      maxWidthClass="max-w-[660px]"
      submitLabel={host ? "保存修改" : "保存主机"}
      footerExtra={
        <Button
          variant="secondary"
          size="sm"
          loading={testing}
          leftIcon={<Plug className="size-3.5" />}
          onClick={() => void handleTest()}
          data-testid="ssh-host-test-btn"
        >
          测试连接
        </Button>
      }
    >
      <div className="space-y-4 text-[12px]">
        <div className="overflow-x-auto pb-0.5">
          <SegmentedControl
            options={EDIT_TABS}
            value={activeTab}
            onChange={setActiveTab}
            ariaLabel="主机配置标签页"
          />
        </div>

        {testFeedback && (
          <div
            data-testid="ssh-host-test-feedback"
            className="flex items-start gap-2 rounded-xl border px-3 py-2 text-[11.5px]"
            style={
              testFeedback.ok
                ? {
                    backgroundColor: "var(--success-soft)",
                    borderColor:
                      "color-mix(in srgb, var(--success) 30%, transparent)",
                    color: "var(--success)",
                  }
                : {
                    backgroundColor: "var(--danger-soft)",
                    borderColor:
                      "color-mix(in srgb, var(--danger) 30%, transparent)",
                    color: "var(--danger)",
                  }
            }
          >
            {testFeedback.ok ? (
              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" />
            ) : (
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            )}
            <span className="break-words">{testFeedback.text}</span>
          </div>
        )}

        {activeTab === "basic" && (
          <SshHostBasicTab form={form} patch={patchForm} groups={groups} />
        )}
        {activeTab === "auth" && (
          <SshHostAuthTab
            form={form}
            patch={patchForm}
            host={host}
            identities={identities}
          />
        )}
        {activeTab === "proxy" && (
          <SshHostProxyTab
            form={form}
            patch={patchForm}
            hosts={hosts}
            currentHostId={host?.id}
          />
        )}
        {activeTab === "init" && (
          <SshHostInitTab form={form} patch={patchForm} />
        )}
        {activeTab === "advanced" && (
          <SshHostAdvancedTab form={form} patch={patchForm} />
        )}
      </div>
    </FormDialog>
  );
}
