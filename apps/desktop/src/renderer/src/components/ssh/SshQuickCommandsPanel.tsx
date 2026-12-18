import type { SshQuickCommand, SshQuickCommandExecMode } from "@navis/ipc-contract";
import { Edit3, Folder, Play, Plus, Search, ShieldAlert, Terminal, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { navisToast } from "../../lib/feedback/toast";
import { getNavisApi } from "../../lib/navisClient";
import { parseSshError } from "../../lib/sshError";
import {
  type QuickCommandParamSpec,
  extractQuickCommandParams,
  mergeQuickParamHistory,
  previewQuickCommand,
  renderQuickCommand,
} from "../../lib/sshQuickCommandEngine";
import { useSshStore } from "../../store/useSshStore";
import { Button, ConfirmDialog, EmptyState, FormDialog, IconButton, SegmentedControl } from "../ui";

export interface SshQuickCommandsPanelProps {
  hostId?: string;
  isProdHost?: boolean;
  onSendCommand: (cmd: string, mode: "fill" | "paste" | "exec") => void;
}

const EXEC_MODE_OPTIONS = [
  { value: "fill" as const, label: "填入终端" },
  { value: "paste" as const, label: "粘贴内容" },
  { value: "exec" as const, label: "直接执行" },
];

function matchesInitialsOrKeyword(text: string, query: string): boolean {
  if (text.toLowerCase().includes(query)) return true;
  const initials = text.split(/[\s\-_/]+/).filter(Boolean).map((p) => p[0]?.toLowerCase() ?? "").join("");
  return initials.includes(query);
}

interface EditCommandForm {
  id?: string;
  groupId: string;
  name: string;
  content: string;
  execMode: SshQuickCommandExecMode;
  note: string;
}

export function SshQuickCommandsPanel({ isProdHost = false, onSendCommand }: SshQuickCommandsPanelProps) {
  const groups = useSshStore((s) => s.groups);

  const [commands, setCommands] = useState<SshQuickCommand[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [selectedGroupId, setSelectedGroupId] = useState<string>("__all__");
  const [editOpen, setEditOpen] = useState(false);
  const [editForm, setEditForm] = useState<EditCommandForm>({ groupId: "", name: "", content: "", execMode: "fill", note: "" });
  const [paramModal, setParamModal] = useState<{
    cmd: SshQuickCommand;
    mode: SshQuickCommandExecMode;
    specs: QuickCommandParamSpec[];
    values: Record<string, string>;
    clipboardText: string;
  } | null>(null);
  const [prodExecConfirm, setProdExecConfirm] = useState<{ cmd: SshQuickCommand; rendered: string; preview: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SshQuickCommand | null>(null);

  const loadCommands = useCallback(async () => {
    const api = getNavisApi().ssh;
    if (!api?.listQuickCommands) {
      setCommands([]);
      return;
    }
    setLoading(true);
    try {
      const list = await api.listQuickCommands();
      setCommands(Array.isArray(list) ? list : []);
    } catch (err) {
      const parsed = parseSshError(err);
      navisToast.error(parsed.title, {
        id: "navis:ssh:quick-commands:load",
        description: parsed.message,
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCommands();
  }, [loadCommands]);

  const groupNameById = useMemo(() => new Map(groups.map((g) => [g.id, g.name])), [groups]);

  const filteredCommands = useMemo(() => {
    const q = search.trim().toLowerCase();
    return commands.filter((cmd) => {
      if (selectedGroupId === "__ungrouped__" && cmd.groupId) return false;
      if (selectedGroupId !== "__all__" && selectedGroupId !== "__ungrouped__" && cmd.groupId !== selectedGroupId) return false;
      if (!q) return true;
      return matchesInitialsOrKeyword(cmd.name, q) || cmd.content.toLowerCase().includes(q) || cmd.note.toLowerCase().includes(q);
    });
  }, [commands, search, selectedGroupId]);

  const dispatchResolved = (cmd: SshQuickCommand, mode: SshQuickCommandExecMode, rendered: string, preview: string) => {
    if (isProdHost && mode === "exec") {
      setProdExecConfirm({ cmd, rendered, preview });
      return;
    }
    onSendCommand(rendered, mode);
  };

  const triggerCommand = async (cmd: SshQuickCommand, requestedMode: SshQuickCommandExecMode) => {
    const specs = extractQuickCommandParams(cmd.content);
    let clipboardText = "";
    if (cmd.content.includes("clipboard")) {
      try {
        clipboardText = (await navigator.clipboard?.readText()) ?? "";
      } catch {
        clipboardText = "";
      }
    }
    if (specs.length > 0) {
      const initialValues: Record<string, string> = {};
      for (const spec of specs) {
        const recent = spec.sensitive ? "" : (cmd.paramHistory[spec.name]?.[0] ?? "");
        initialValues[spec.name] = recent || spec.defaultValue;
      }
      setParamModal({ cmd, mode: requestedMode, specs, values: initialValues, clipboardText });
      return;
    }
    dispatchResolved(
      cmd,
      requestedMode,
      renderQuickCommand(cmd.content, { clipboardText }),
      previewQuickCommand(cmd.content, { clipboardText }),
    );
  };

  const handleParamSubmit = async () => {
    if (!paramModal) return;
    const { cmd, mode, values, clipboardText } = paramModal;
    const rendered = renderQuickCommand(cmd.content, { values, clipboardText });
    const preview = previewQuickCommand(cmd.content, { values, clipboardText });
    const nextHistory = mergeQuickParamHistory(cmd.paramHistory, values);
    const api = getNavisApi().ssh;
    if (api?.saveQuickCommand) {
      try {
        const updated = await api.saveQuickCommand({
          id: cmd.id,
          groupId: cmd.groupId,
          name: cmd.name,
          content: cmd.content,
          execMode: cmd.execMode,
          note: cmd.note,
          paramHistory: nextHistory,
          sortOrder: cmd.sortOrder,
        });
        setCommands((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      } catch {
        // non-fatal history update
      }
    }
    dispatchResolved(cmd, mode, rendered, preview);
    return { ok: true };
  };

  const handleSaveCommand = async () => {
    if (!editForm.name.trim()) return { ok: false, error: "请输入命令名称" };
    if (!editForm.content.trim()) return { ok: false, error: "请输入命令模板内容" };
    try {
      const saved = await getNavisApi().ssh.saveQuickCommand({
        ...(editForm.id ? { id: editForm.id } : {}),
        groupId: editForm.groupId || null,
        name: editForm.name.trim(),
        content: editForm.content,
        execMode: editForm.execMode,
        note: editForm.note.trim(),
      });
      setCommands((prev) => (prev.some((c) => c.id === saved.id) ? prev.map((c) => (c.id === saved.id ? saved : c)) : [saved, ...prev]));
      navisToast.success(`已保存快捷命令「${saved.name}」`, {
        id: `navis:ssh:quick-command:${saved.id}`,
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: parseSshError(err).message };
    }
  };

  const inputStyle = { backgroundColor: "var(--bg-canvas)", borderColor: "var(--border-default)", color: "var(--text-primary)" };

  return (
    <div data-testid="ssh-quick-commands-panel" className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-2 border-b p-2.5" style={{ borderColor: "var(--border-hairline)" }}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <Terminal className="size-3.5 shrink-0" style={{ color: "var(--accent)" }} />
            <span className="truncate text-[12.5px] font-semibold" style={{ color: "var(--text-primary)" }}>快捷命令</span>
          </div>
          <Button
            size="xs"
            variant="primary"
            data-testid="ssh-qc-new-btn"
            onClick={() => {
              setEditForm({ groupId: selectedGroupId.startsWith("__") ? "" : selectedGroupId, name: "", content: "", execMode: "fill", note: "" });
              setEditOpen(true);
            }}
            leftIcon={<Plus className="size-3" />}
          >
            新建
          </Button>
        </div>

        <div className="flex items-center gap-1.5 rounded-lg border px-2 py-1" style={{ backgroundColor: "var(--bg-canvas)", borderColor: "var(--border-subtle)" }}>
          <Search className="size-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
          <input
            type="text"
            aria-label="搜索快捷命令"
            data-testid="ssh-qc-search-input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="关键词或首字母搜索…"
            className="w-full bg-transparent text-[12px] outline-none"
            style={{ color: "var(--text-primary)" }}
          />
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {[{ id: "__all__", label: "全部" }, ...groups.map((g) => ({ id: g.id, label: g.name })), { id: "__ungrouped__", label: "未分组" }].map((g) => {
            const active = selectedGroupId === g.id;
            return (
              <button
                key={g.id}
                type="button"
                onClick={() => setSelectedGroupId(g.id)}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] transition-colors"
                style={active ? { backgroundColor: "var(--bg-active)", color: "var(--text-primary)", fontWeight: 500 } : { color: "var(--text-secondary)" }}
              >
                {g.id !== "__all__" && <Folder className="size-2.5" />}
                <span>{g.label}</span>
              </button>
            );
          })}
        </div>

        {isProdHost && (
          <div data-testid="ssh-qc-prod-hint" className="flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px]" style={{ backgroundColor: "var(--danger-soft)", borderColor: "color-mix(in srgb, var(--danger) 30%, transparent)", color: "var(--danger)" }}>
            <ShieldAlert className="size-3 shrink-0" />
            <span>PROD 主机保护：双击默认填入终端，直接执行需二次确认</span>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
        {loading && commands.length === 0 ? (
          <div className="py-10 text-center text-[12px]" style={{ color: "var(--text-muted)" }}>加载中…</div>
        ) : filteredCommands.length === 0 ? (
          <EmptyState icon={<Terminal className="size-5" aria-hidden="true" />} title={commands.length === 0 ? "暂无快捷命令" : "未找到匹配的快捷命令"} description="支持 ${{param}} 参数占位符及 ${{date:YYYY-MM-DD}} 等动态变量。" />
        ) : (
          <div className="space-y-1.5" data-testid="ssh-qc-list">
            {filteredCommands.map((cmd) => {
              const hasParams = extractQuickCommandParams(cmd.content).length > 0;
              const dblClickMode: SshQuickCommandExecMode = isProdHost ? "fill" : cmd.execMode;
              return (
                <div
                  key={cmd.id}
                  data-testid={`ssh-qc-item-${cmd.id}`}
                  onDoubleClick={() => void triggerCommand(cmd, dblClickMode)}
                  className="rounded-xl border p-2.5 transition-colors"
                  style={{ backgroundColor: "var(--bg-elevated)", borderColor: "var(--border-subtle)" }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-medium" style={{ color: "var(--text-primary)" }}>{cmd.name}</span>
                        {hasParams && <span className="shrink-0 rounded px-1 py-0.5 font-mono text-[10px]" style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}>参数</span>}
                        {cmd.groupId && groupNameById.has(cmd.groupId) && <span className="truncate text-[10.5px]" style={{ color: "var(--text-muted)" }}>{groupNameById.get(cmd.groupId)}</span>}
                      </div>
                      <div className="mt-1 truncate font-mono text-[11px]" style={{ color: "var(--text-secondary)" }}>{cmd.content}</div>
                      {cmd.note && <div className="mt-0.5 truncate text-[11px]" style={{ color: "var(--text-muted)" }}>{cmd.note}</div>}
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <IconButton size="xs" variant="ghost" aria-label={`填入 ${cmd.name}`} data-testid={`ssh-qc-fill-${cmd.id}`} onClick={() => void triggerCommand(cmd, "fill")} icon={<Terminal className="size-3" />} />
                      <IconButton size="xs" variant="ghost" aria-label={`执行 ${cmd.name}`} data-testid={`ssh-qc-exec-${cmd.id}`} onClick={() => void triggerCommand(cmd, "exec")} icon={<Play className="size-3" />} />
                      <IconButton size="xs" variant="ghost" aria-label={`编辑 ${cmd.name}`} onClick={() => { setEditForm({ id: cmd.id, groupId: cmd.groupId ?? "", name: cmd.name, content: cmd.content, execMode: cmd.execMode, note: cmd.note }); setEditOpen(true); }} icon={<Edit3 className="size-3" />} />
                      <IconButton size="xs" variant="danger-ghost" aria-label={`删除 ${cmd.name}`} onClick={() => setDeleteTarget(cmd)} icon={<Trash2 className="size-3" />} />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <FormDialog open={paramModal !== null} onClose={() => setParamModal(null)} onSubmit={handleParamSubmit} title={paramModal ? `填写参数 · ${paramModal.cmd.name}` : "填写参数"} subtitle="敏感参数（如 password / token）不会被保存到历史记录" submitLabel={paramModal?.mode === "exec" ? "发送执行" : "填入终端"}>
        {paramModal && (
          <div className="space-y-3 text-[12.5px]">
            {paramModal.specs.map((spec) => {
              const recents = spec.sensitive ? [] : (paramModal.cmd.paramHistory[spec.name] ?? []);
              return (
                <div key={spec.name} className="space-y-1">
                  <label className="block">
                    <span className="font-mono text-[12px]" style={{ color: "var(--text-primary)" }}>{spec.name}</span>
                    {spec.sensitive && <span className="ml-1.5 text-[11px]" style={{ color: "var(--warning)" }}>(不落盘历史)</span>}
                    <input
                      type={spec.sensitive ? "password" : "text"}
                      aria-label={spec.name}
                      data-testid={`ssh-qc-param-${spec.name}`}
                      value={paramModal.values[spec.name] ?? ""}
                      onChange={(e) => setParamModal((cur) => (cur ? { ...cur, values: { ...cur.values, [spec.name]: e.target.value } } : null))}
                      className="mt-1 h-8 w-full rounded-lg border px-2.5 font-mono text-[12px] outline-none"
                      style={inputStyle}
                    />
                  </label>
                  {recents.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {recents.slice(0, 5).map((val) => (
                        <button key={val} type="button" onClick={() => setParamModal((cur) => (cur ? { ...cur, values: { ...cur.values, [spec.name]: val } } : null))} className="cds-ghost-btn rounded-md border px-1.5 py-0.5 font-mono text-[10.5px]" style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}>
                          {val}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            <div className="space-y-1">
              <div className="text-[11px] font-medium" style={{ color: "var(--text-muted)" }}>命令预览（敏感字段自动掩码）</div>
              <pre data-testid="ssh-qc-param-preview" className="overflow-x-auto rounded-lg border p-2 font-mono text-[11.5px] whitespace-pre-wrap break-all" style={{ backgroundColor: "var(--bg-code)", borderColor: "var(--border-hairline)", color: "var(--text-primary)" }}>
                {previewQuickCommand(paramModal.cmd.content, { values: paramModal.values, clipboardText: paramModal.clipboardText })}
              </pre>
            </div>
          </div>
        )}
      </FormDialog>

      <FormDialog open={editOpen} onClose={() => setEditOpen(false)} onSubmit={handleSaveCommand} title={editForm.id ? "编辑快捷命令" : "新建快捷命令"} subtitle="支持 ${{param}} 自定义参数与 ${{date:YYYY-MM-DD}} / ${{uuid}} 动态变量" submitLabel="保存命令">
        <div className="space-y-3 text-[12.5px]">
          <label className="block space-y-1">
            <span style={{ color: "var(--text-secondary)" }}>名称</span>
            <input type="text" aria-label="快捷命令名称" data-testid="ssh-qc-name-input" value={editForm.name} onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))} placeholder="例如：查看 Nginx 错误日志" className="h-8 w-full rounded-lg border px-2.5 text-[12.5px] outline-none" style={inputStyle} />
          </label>
          <label className="block space-y-1">
            <span style={{ color: "var(--text-secondary)" }}>命令内容</span>
            <textarea aria-label="快捷命令内容" data-testid="ssh-qc-content-input" rows={3} value={editForm.content} onChange={(e) => setEditForm((f) => ({ ...f, content: e.target.value }))} placeholder="journalctl -u ${{service:nginx}} -n ${{lines:200}} --no-pager" className="w-full rounded-lg border p-2 font-mono text-[12px] outline-none" style={inputStyle} />
          </label>
          <div className="space-y-1">
            <span style={{ color: "var(--text-secondary)" }}>默认触发模式</span>
            <div><SegmentedControl options={EXEC_MODE_OPTIONS} value={editForm.execMode} onChange={(m) => setEditForm((f) => ({ ...f, execMode: m }))} ariaLabel="快捷命令默认触发模式" /></div>
          </div>
          <label className="block space-y-1">
            <span style={{ color: "var(--text-secondary)" }}>备注（可选）</span>
            <input type="text" aria-label="快捷命令备注" value={editForm.note} onChange={(e) => setEditForm((f) => ({ ...f, note: e.target.value }))} className="h-8 w-full rounded-lg border px-2.5 text-[12px] outline-none" style={inputStyle} />
          </label>
        </div>
      </FormDialog>

      <ConfirmDialog
        open={prodExecConfirm !== null}
        onClose={() => setProdExecConfirm(null)}
        tone="warning"
        title="在 PROD 主机立即执行快捷命令"
        description="当前会话为生产环境（PROD）。请核对即将发送执行的命令预览："
        impactNote={prodExecConfirm?.preview}
        confirmLabel="确认立即执行"
        onConfirm={() => {
          if (prodExecConfirm) onSendCommand(prodExecConfirm.rendered, "exec");
          return { ok: true };
        }}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        tone="danger"
        title="删除快捷命令"
        target={deleteTarget ? { kind: "Quick Command", name: deleteTarget.name } : undefined}
        confirmLabel="确认删除"
        onConfirm={async () => {
          if (!deleteTarget) return;
          try {
            await getNavisApi().ssh.deleteQuickCommand({ commandId: deleteTarget.id });
            setCommands((prev) => prev.filter((c) => c.id !== deleteTarget.id));
            return { ok: true };
          } catch (err) {
            return { ok: false, error: parseSshError(err).message };
          }
        }}
      />
    </div>
  );
}
