import { useState } from "react";
import { Blocks, Plug, Plus, Trash2 } from "lucide-react";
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

export function SkillsMcpView() {
  const skills = useAppStore((s) => s.skills);
  const mcpServers = useAppStore((s) => s.mcpServers);
  const toggleSkill = useAppStore((s) => s.toggleSkill);
  const addMcpServer = useAppStore((s) => s.addMcpServer);
  const removeMcpServer = useAppStore((s) => s.removeMcpServer);
  const toggleMcpServer = useAppStore((s) => s.toggleMcpServer);

  const [showAddMcp, setShowAddMcp] = useState(false);
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<"stdio" | "http">("stdio");
  const [command, setCommand] = useState("npx");
  const [argsText, setArgsText] = useState("");
  const [url, setUrl] = useState("");

  const handleAdd = async () => {
    if (!name.trim()) return;
    await addMcpServer({
      name: name.trim(),
      transport,
      ...(transport === "stdio"
        ? {
            command: command.trim(),
            args: argsText.trim().split(/\s+/).filter(Boolean),
          }
        : { url: url.trim() }),
    });
    setName("");
    setArgsText("");
    setUrl("");
    setShowAddMcp(false);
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
            按需启用协作技能包，并管理内置与外部 MCP 工具服务。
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

        {/* MCP Servers Section */}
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
                onClick={() => setShowAddMcp(true)}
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

          <div className="space-y-2.5">
            {mcpServers.map((srv) => (
              <div
                key={srv.id}
                className="flex items-center justify-between gap-4 rounded-xl border px-4 py-3.5"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="text-[13.5px] font-semibold"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {srv.name === "Navis Built-in MCP"
                        ? "Navis 内置 MCP"
                        : srv.name}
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
                    {srv.builtIn && (
                      <span
                        className="rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
                        style={{
                          backgroundColor: "var(--accent-soft)",
                          color: "var(--accent)",
                        }}
                      >
                        内置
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

                <div className="flex shrink-0 items-center gap-3">
                  <span
                    className="rounded-full px-2.5 py-0.5 text-[11px] font-medium"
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
                  >
                    {formatMcpStatus(srv.status)}
                    {srv.toolCount > 0 ? ` · ${srv.toolCount} 个工具` : ""}
                  </span>

                  {!srv.builtIn && (
                    <>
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
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>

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
                  onClick={() => setShowAddMcp(false)}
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
