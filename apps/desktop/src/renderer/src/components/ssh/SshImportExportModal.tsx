import {
  Check,
  Copy,
  Download,
  FileCode2,
  RefreshCw,
  Upload,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useSshStore } from "../../store/useSshStore";
import {
  Button,
  FormDialog,
  SegmentedControl,
  type SegmentedControlOption,
} from "../ui";
import type { SshImportExportMode } from "./sshUiEvents";

export interface SshImportExportModalProps {
  open: boolean;
  initialMode?: SshImportExportMode;
  onClose: () => void;
}

const MODE_OPTIONS: readonly SegmentedControlOption<SshImportExportMode>[] = [
  { value: "import", label: "导入主机" },
  { value: "export", label: "脱敏导出" },
];

const FORMAT_OPTIONS: readonly SegmentedControlOption<"ssh_config" | "json">[] =
  [
    { value: "ssh_config", label: "OpenSSH Config" },
    { value: "json", label: "JSON" },
  ];

export function SshImportExportModal({
  open,
  initialMode = "import",
  onClose,
}: SshImportExportModalProps) {
  const groups = useSshStore((s) => s.groups);
  const selectedHostIds = useSshStore((s) => s.selectedHostIds);
  const importHosts = useSshStore((s) => s.importHosts);
  const exportHosts = useSshStore((s) => s.exportHosts);
  const rescanSshConfig = useSshStore((s) => s.rescanSshConfig);

  const [mode, setMode] = useState<SshImportExportMode>(initialMode);
  const [format, setFormat] = useState<"ssh_config" | "json">("ssh_config");
  const [groupId, setGroupId] = useState<string>("");
  const [overwriteExisting, setOverwriteExisting] = useState(false);
  const [importContent, setImportContent] = useState("");
  const [importWarnings, setImportWarnings] = useState<string[]>([]);
  const [rescanning, setRescanning] = useState(false);

  const [exportOnlySelected, setExportOnlySelected] = useState(false);
  const [exportContent, setExportContent] = useState("");
  const [exportCount, setExportCount] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setImportWarnings([]);
      setExportContent("");
      setExportCount(null);
      setCopied(false);
      setExportOnlySelected(selectedHostIds.length > 0);
    }
  }, [open, initialMode, selectedHostIds.length]);

  const handleGenerateExport = async () => {
    setExporting(true);
    try {
      const res = await exportHosts({
        format,
        hostIds:
          exportOnlySelected && selectedHostIds.length > 0
            ? selectedHostIds
            : undefined,
      });
      if (res.ok && res.data) {
        setExportContent(res.data.content);
        setExportCount(res.data.hostCount);
      }
    } finally {
      setExporting(false);
    }
  };

  const handleRescan = async () => {
    setRescanning(true);
    try {
      await rescanSshConfig();
    } finally {
      setRescanning(false);
    }
  };

  const handleCopyExport = () => {
    if (!exportContent) return;
    void navigator.clipboard?.writeText?.(exportContent);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleDownloadExport = () => {
    if (!exportContent) return;
    const blob = new Blob([exportContent], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = format === "json" ? "navis-ssh-hosts.json" : "ssh_config";
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSubmit = async () => {
    if (mode === "export") {
      return { ok: true };
    }
    if (!importContent.trim()) {
      return { ok: false, error: "请粘贴 ~/.ssh/config 或 JSON 内容后再导入" };
    }
    const res = await importHosts({
      format,
      content: importContent,
      groupId: groupId || null,
      overwriteExisting,
    });
    if (!res.ok) {
      return { ok: false, error: res.error ?? "导入失败" };
    }
    if (res.data?.warnings && res.data.warnings.length > 0) {
      setImportWarnings(res.data.warnings);
    }
    return { ok: true };
  };

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      onSubmit={handleSubmit}
      title="导入 / 导出 SSH 主机"
      subtitle="支持标准 OpenSSH ~/.ssh/config 与 JSON，导出自动脱敏全部密码与私钥"
      icon={<FileCode2 className="size-4" />}
      maxWidthClass="max-w-[580px]"
      submitLabel={mode === "import" ? "开始导入" : "完成"}
      footerExtra={
        mode === "import" ? (
          <Button
            variant="secondary"
            size="sm"
            loading={rescanning}
            leftIcon={<RefreshCw className="size-3.5" />}
            onClick={() => void handleRescan()}
          >
            重扫 ~/.ssh/config
          </Button>
        ) : (
          <div className="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="sm"
              loading={exporting}
              onClick={() => void handleGenerateExport()}
            >
              生成导出内容
            </Button>
            {exportContent && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={
                    copied ? (
                      <Check className="size-3.5" />
                    ) : (
                      <Copy className="size-3.5" />
                    )
                  }
                  onClick={handleCopyExport}
                >
                  {copied ? "已复制" : "复制"}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={<Download className="size-3.5" />}
                  onClick={handleDownloadExport}
                >
                  下载文件
                </Button>
              </>
            )}
          </div>
        )
      }
    >
      <div className="space-y-3.5 text-[12px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl
            options={MODE_OPTIONS}
            value={mode}
            onChange={setMode}
            ariaLabel="导入导出模式"
          />
          <SegmentedControl
            options={FORMAT_OPTIONS}
            value={format}
            onChange={setFormat}
            ariaLabel="配置格式"
          />
        </div>

        {mode === "import" ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span
                  className="block text-[11.5px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  导入至分组（可选）
                </span>
                <select
                  value={groupId}
                  onChange={(e) => setGroupId(e.target.value)}
                  className="w-full rounded-lg border px-2.5 py-1.5 text-[12px] outline-none"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                >
                  <option value="">不指定分组</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </label>

              <div className="flex items-end pb-1">
                <label className="flex cursor-pointer items-center gap-2 text-[12px]">
                  <input
                    type="checkbox"
                    checked={overwriteExisting}
                    onChange={(e) => setOverwriteExisting(e.target.checked)}
                    className="size-3.5 accent-[var(--accent)]"
                  />
                  <span style={{ color: "var(--text-primary)" }}>
                    覆盖同名或同地址主机
                  </span>
                </label>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span
                  className="text-[11.5px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {format === "ssh_config"
                    ? "OpenSSH Config 内容"
                    : "JSON 主机配置"}
                </span>
                <label className="cds-ghost-btn inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-[11px]">
                  <Upload className="size-3" />
                  <span>从文件读取</span>
                  <input
                    type="file"
                    accept=".conf,.config,.txt,.json"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      void file.text().then((txt) => setImportContent(txt));
                    }}
                  />
                </label>
              </div>
              <textarea
                rows={8}
                value={importContent}
                onChange={(e) => setImportContent(e.target.value)}
                placeholder={
                  format === "ssh_config"
                    ? "Host prod-web\n  HostName 10.0.1.12\n  User deploy\n  Port 22"
                    : '[{"title": "prod-web", "host": "10.0.1.12", "port": 22, "username": "deploy"}]'
                }
                className="w-full rounded-lg border p-2.5 font-mono text-[11.5px] outline-none"
                style={{
                  backgroundColor: "var(--bg-code)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              />
            </div>

            {importWarnings.length > 0 && (
              <div
                className="rounded-lg border px-3 py-2 text-[11.5px]"
                style={{
                  backgroundColor: "var(--warning-soft)",
                  borderColor:
                    "color-mix(in srgb, var(--warning) 30%, transparent)",
                  color: "var(--warning)",
                }}
              >
                {importWarnings.map((w, idx) => (
                  <div key={`warn-${idx}`}>{w}</div>
                ))}
              </div>
            )}
          </>
        ) : (
          <div className="space-y-3">
            {selectedHostIds.length > 0 && (
              <label className="flex cursor-pointer items-center gap-2 text-[12px]">
                <input
                  type="checkbox"
                  checked={exportOnlySelected}
                  onChange={(e) => setExportOnlySelected(e.target.checked)}
                  className="size-3.5 accent-[var(--accent)]"
                />
                <span style={{ color: "var(--text-primary)" }}>
                  仅导出当前已选中的 {selectedHostIds.length} 台主机
                </span>
              </label>
            )}

            <div
              className="rounded-lg border px-3 py-2 text-[11.5px]"
              style={{
                backgroundColor: "var(--bg-code)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              安全保护：导出结果绝不包含密码、私钥原文与私钥口令，可安全分享或备份。
            </div>

            {exportContent ? (
              <div className="space-y-1">
                <div
                  className="text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  已生成 {exportCount ?? 0} 台主机配置（已脱敏）：
                </div>
                <textarea
                  readOnly
                  rows={9}
                  value={exportContent}
                  className="w-full rounded-lg border p-2.5 font-mono text-[11.5px] outline-none"
                  style={{
                    backgroundColor: "var(--bg-code)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>
            ) : (
              <div
                className="rounded-lg border border-dashed px-4 py-6 text-center text-[12px]"
                style={{
                  borderColor: "var(--border-default)",
                  color: "var(--text-muted)",
                }}
              >
                点击下方「生成导出内容」即可预览并复制脱敏配置
              </div>
            )}
          </div>
        )}
      </div>
    </FormDialog>
  );
}
