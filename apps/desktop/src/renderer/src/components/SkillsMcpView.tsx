import { useState } from "react";
import {
  Blocks,
  ChevronDown,
  ChevronRight,
  Plug,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { localizeSkill } from "../lib/modelConfig";
import { useAppStore } from "../store/useAppStore";
import { ToggleSwitch } from "./ToggleSwitch";

function formatMcpStatus(status: string): string {
  switch (status) {
    case "connected":
      return "已连接";
    case "starting":
      return "启动中";
    case "error":
      return "连接异常";
    default:
      return "已停止";
  }
}

function parseEnvText(raw: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (key) {
      out[key] = val;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function SkillsMcpView() {
  const skills = useAppStore((s) => s.skills);
  const mcpServers = useAppStore((s) => s.mcpServers);
  const toggleSkill = useAppStore((s) => s.toggleSkill);
  const addMcpServer = useAppStore((s) => s.addMcpServer);
  const removeMcpServer = useAppStore((s) => s.removeMcpServer);
  const toggleMcpServer = useAppStore((s) => s.toggleMcpServer);
  const reloadMcpServer = useAppStore((s) => s.reloadMcpServer);

  const [showAddMcp, setShowAddMcp] = useState(false);
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<"stdio" | "http">("stdio");
  const [command, setCommand] = useState("npx");
  const [argsText, setArgsText] = useState("");
  const [url, setUrl] = useState("");
  const [envText, setEnvText] = useState("");
  const [showEnvInput, setShowEnvInput] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [expandedToolsIds, setExpandedToolsIds] = useState<Record<string, boolean>>({});

  const externalServers = mcpServers.filter((srv) => !srv.builtIn);

  const toggleToolsExpanded = (id: string) => {
    setExpandedToolsIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleAdd = async () => {
    if (!name.trim()) return;
    setAddError(null);
    try {
      const env = parseEnvText(envText);
      await addMcpServer({
        name: name.trim(),
        transport,
        ...(transport === "stdio"
          ? {
              command: command.trim(),
              args: argsText.trim().split(/\s+/).filter(Boolean),
            }
          : { url: url.trim() }),
        ...(env ? { env } : {}),
      });
      setName("");
      setArgsText("");
      setUrl("");
      setEnvText("");
      setShowEnvInput(false);
      setShowAddMcp(false);
    } catch (err) {
      setAddError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto px-8 py-6"
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      <div className="mx-auto max-w-[820px] space-y-9 pb-10">
        <div>
          <h1
            className="text-[20px] font-semibold tracking-tight"
            style={{ color: "var(--text-primary)" }}
          >
            技能与工具
          </h1>
          <p
            className="mt-1 text-[13px]"
            style={{ color: "var(--text-secondary)" }}
          >
            按需启用协作技能包，并管理外部 MCP 连接器与本地工具服务。
          </p>
        </div>

        {/* Skills Section */}
        <section className="space-y-3.5">
          <div className="flex items-center gap-2">
            <Blocks className="size-4" style={{ color: "var(--accent)" }} />
            <h2
              className="text-[14px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              协作技能包
            </h2>
          </div>

          {skills.length === 0 ? (
            <div
              className="rounded-xl border border-dashed px-4 py-8 text-center text-[13px]"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--text-muted)",
              }}
            >
              暂无已加载的技能包。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {skills.map((raw) => {
                const skill = localizeSkill(raw);
                return (
                  <div
                    key={skill.id}
                    className="flex flex-col justify-between rounded-xl border p-4"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-3">
                        <span
                          className="text-[13.5px] font-semibold"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {skill.name}
                        </span>
                        <ToggleSwitch
                          checked={skill.enabled}
                          onChange={(next) => void toggleSkill(skill.id, next)}
                          ariaLabel={`开关技能 ${skill.name}`}
                        />
                      </div>
                      <p
                        className="mt-2 text-[12.5px] leading-relaxed"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {skill.description}
                      </p>
                    </div>

                    <div
                      className="mt-3.5 flex items-center gap-2 text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <span
                        className="rounded-md px-2 py-0.5"
                        style={{ backgroundColor: "var(--bg-hover)" }}
                      >
                        {skill.tier}
                      </span>
                      <span
                        className="rounded-md px-2 py-0.5"
                        style={{ backgroundColor: "var(--bg-hover)" }}
                      >
                        {skill.category}
                      </span>
                      <span className="ml-auto truncate font-mono text-[10.5px]">
                        {skill.entry}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* External MCP Servers Section */}
        <section className="space-y-3.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Plug className="size-4" style={{ color: "var(--accent)" }} />
              <h2
                className="text-[14px] font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                MCP 工具服务
              </h2>
            </div>

            {!showAddMcp && (
              <button
                type="button"
                onClick={() => {
                  setAddError(null);
                  setShowAddMcp(true);
                }}
                data-testid="add-external-mcp-btn"
                className="navis-row-hover flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12.5px] font-medium"
                style={{
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              >
                <Plus className="size-3.5" />
                <span>添加外部 MCP</span>
              </button>
            )}
          </div>

          {externalServers.length === 0 && !showAddMcp ? (
            <div
              data-testid="mcp-empty-state"
              className="rounded-xl border border-dashed px-5 py-7 text-center"
              style={{
                borderColor: "var(--border-default)",
                backgroundColor: "var(--bg-elevated)",
              }}
            >
              <p
                className="text-[13px] font-medium"
                style={{ color: "var(--text-primary)" }}
              >
                尚未配置外部 MCP 工具服务
              </p>
              <p
                className="mx-auto mt-1.5 max-w-[520px] text-[12px] leading-relaxed"
                style={{ color: "var(--text-muted)" }}
              >
                可接入 GitHub、Notion、数据库或自建 HTTP/stdio MCP 服务。所有外部服务均在宿主机隔离代理中运行，凭据不会写入沙箱或临时配置文件。
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {externalServers.map((srv) => {
                const tools = srv.tools ?? [];
                const toolsExpanded = Boolean(expandedToolsIds[srv.id]);

                return (
                  <div
                    key={srv.id}
                    data-testid={`mcp-server-card-${srv.name}`}
                    className="rounded-xl border px-4 py-3.5"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="text-[13.5px] font-semibold"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {srv.name}
                          </span>
                          <span
                            className="rounded-md px-1.5 py-0.5 font-mono text-[10.5px] uppercase"
                            style={{
                              backgroundColor: "var(--bg-hover)",
                              color: "var(--text-muted)",
                            }}
                          >
                            {srv.transport}
                          </span>
                          {srv.envKeys.length > 0 && (
                            <span
                              className="rounded-md px-1.5 py-0.5 text-[10.5px]"
                              style={{
                                backgroundColor: "var(--bg-hover)",
                                color: "var(--text-muted)",
                              }}
                            >
                              {srv.envKeys.length} 项变量
                            </span>
                          )}
                        </div>
                        <div
                          className="mt-1 truncate font-mono text-[11.5px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {srv.transport === "http"
                            ? srv.url
                            : `${srv.command ?? ""} ${(srv.args ?? []).join(" ")}`}
                        </div>
                        {srv.lastError && (
                          <div
                            className="mt-1 text-[11.5px]"
                            style={{ color: "var(--danger)" }}
                          >
                            {srv.lastError}
                          </div>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => {
                            if (tools.length > 0) toggleToolsExpanded(srv.id);
                          }}
                          disabled={tools.length === 0}
                          className="flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-opacity disabled:cursor-default"
                          style={{
                            backgroundColor:
                              srv.status === "connected"
                                ? "var(--success-soft)"
                                : srv.status === "error"
                                  ? "var(--danger-soft)"
                                  : "var(--bg-hover)",
                            color:
                              srv.status === "connected"
                                ? "var(--success)"
                                : srv.status === "error"
                                  ? "var(--danger)"
                                  : "var(--text-muted)",
                          }}
                          title={
                            tools.length > 0
                              ? "点击展开/收起工具列表"
                              : undefined
                          }
                        >
                          <span>
                            {formatMcpStatus(srv.status)}
                            {srv.toolCount > 0 ? ` · ${srv.toolCount} 个工具` : ""}
                          </span>
                          {tools.length > 0 &&
                            (toolsExpanded ? (
                              <ChevronDown className="size-3" />
                            ) : (
                              <ChevronRight className="size-3" />
                            ))}
                        </button>

                        <button
                          type="button"
                          onClick={() => void reloadMcpServer(srv.id)}
                          className="navis-row-hover rounded-md p-1.5"
                          style={{ color: "var(--text-muted)" }}
                          title="重连 MCP 服务"
                          aria-label={`重连 MCP 服务 ${srv.name}`}
                        >
                          <RefreshCw className="size-3.5" />
                        </button>

                        <ToggleSwitch
                          checked={srv.enabled}
                          onChange={(next) =>
                            void toggleMcpServer(srv.id, next)
                          }
                          ariaLabel={`开关 MCP 服务 ${srv.name}`}
                        />

                        <button
                          type="button"
                          onClick={() => void removeMcpServer(srv.id)}
                          className="rounded-md p-1.5 transition-colors hover:bg-red-500/10"
                          style={{ color: "var(--text-muted)" }}
                          title="移除 MCP 服务"
                          aria-label={`移除 MCP 服务 ${srv.name}`}
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                    </div>

                    {toolsExpanded && tools.length > 0 && (
                      <div
                        className="mt-3 space-y-1.5 border-t pt-2.5"
                        style={{ borderColor: "var(--border-hairline)" }}
                      >
                        <div
                          className="text-[11px] font-medium"
                          style={{ color: "var(--text-muted)" }}
                        >
                          已发现工具（{tools.length}）
                        </div>
                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                          {tools.map((tool) => (
                            <div
                              key={tool.name}
                              className="rounded-lg border px-2.5 py-1.5"
                              style={{
                                backgroundColor: "var(--bg-canvas)",
                                borderColor: "var(--border-hairline)",
                              }}
                            >
                              <div
                                className="truncate font-mono text-[11.5px] font-medium"
                                style={{ color: "var(--text-primary)" }}
                              >
                                {tool.name}
                              </div>
                              {tool.description && (
                                <div
                                  className="mt-0.5 line-clamp-1 text-[11px]"
                                  style={{ color: "var(--text-muted)" }}
                                >
                                  {tool.description}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {showAddMcp && (
            <div
              className="rounded-xl border p-4"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-default)",
              }}
            >
              <div
                className="mb-3 text-[13px] font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                添加外部 MCP 服务
              </div>

              {addError && (
                <div
                  className="mb-3 rounded-lg border px-3 py-2 text-[12px]"
                  style={{
                    borderColor: "var(--danger)",
                    backgroundColor: "var(--danger-soft)",
                    color: "var(--danger)",
                  }}
                >
                  {addError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="服务名称（如 github）"
                  className="rounded-lg border px-3 py-1.5 text-[12.5px] outline-none select-text"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                />
                <select
                  value={transport}
                  onChange={(e) =>
                    setTransport(e.target.value as "stdio" | "http")
                  }
                  className="rounded-lg border px-3 py-1.5 text-[12.5px] outline-none"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                >
                  <option value="stdio">本地子进程（stdio）</option>
                  <option value="http">远程 HTTP（Streamable）</option>
                </select>

                {transport === "stdio" ? (
                  <>
                    <input
                      type="text"
                      value={command}
                      onChange={(e) => setCommand(e.target.value)}
                      placeholder="启动命令（如 npx）"
                      className="rounded-lg border px-3 py-1.5 font-mono text-[12px] outline-none select-text"
                      style={{
                        backgroundColor: "var(--bg-canvas)",
                        borderColor: "var(--border-default)",
                        color: "var(--text-primary)",
                      }}
                    />
                    <input
                      type="text"
                      value={argsText}
                      onChange={(e) => setArgsText(e.target.value)}
                      placeholder="启动参数（空格分隔）"
                      className="rounded-lg border px-3 py-1.5 font-mono text-[12px] outline-none select-text"
                      style={{
                        backgroundColor: "var(--bg-canvas)",
                        borderColor: "var(--border-default)",
                        color: "var(--text-primary)",
                      }}
                    />
                  </>
                ) : (
                  <input
                    type="text"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="https://mcp.example.com/mcp"
                    className="rounded-lg border px-3 py-1.5 font-mono text-[12px] outline-none select-text md:col-span-2"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-default)",
                      color: "var(--text-primary)",
                    }}
                  />
                )}
              </div>

              <div className="mt-3">
                <button
                  type="button"
                  onClick={() => setShowEnvInput((v) => !v)}
                  className="flex items-center gap-1 text-[11.5px] font-medium transition-opacity hover:opacity-80"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {showEnvInput ? (
                    <ChevronDown className="size-3.5" />
                  ) : (
                    <ChevronRight className="size-3.5" />
                  )}
                  <span>环境变量 / 鉴权配置（可选，每行 KEY=VALUE）</span>
                </button>
                {showEnvInput && (
                  <textarea
                    rows={3}
                    value={envText}
                    onChange={(e) => setEnvText(e.target.value)}
                    placeholder={
                      transport === "stdio"
                        ? "GITHUB_PERSONAL_ACCESS_TOKEN=ghp_xxx"
                        : "AUTHORIZATION=Bearer xxx"
                    }
                    className="mt-2 w-full rounded-lg border px-3 py-2 font-mono text-[11.5px] outline-none select-text"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-default)",
                      color: "var(--text-primary)",
                    }}
                  />
                )}
              </div>

              <div className="mt-3.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleAdd()}
                  disabled={!name.trim() || (transport === "http" && !url.trim())}
                  className="navis-accent-btn flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12.5px] font-medium"
                >
                  <Plus className="size-3.5" />
                  <span>确认添加</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAddError(null);
                    setShowAddMcp(false);
                  }}
                  className="navis-row-hover rounded-lg border px-3 py-1.5 text-[12.5px]"
                  style={{
                    borderColor: "var(--border-default)",
                    color: "var(--text-secondary)",
                  }}
                >
                  取消
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
