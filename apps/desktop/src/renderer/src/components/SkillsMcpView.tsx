import { useState } from "react";
import { Blocks, Plug, Plus, Trash2 } from "lucide-react";
import { useAppStore } from "../store/useAppStore";

export function SkillsMcpView() {
  const skills = useAppStore((s) => s.skills);
  const mcpServers = useAppStore((s) => s.mcpServers);
  const toggleSkill = useAppStore((s) => s.toggleSkill);
  const addMcpServer = useAppStore((s) => s.addMcpServer);
  const removeMcpServer = useAppStore((s) => s.removeMcpServer);
  const toggleMcpServer = useAppStore((s) => s.toggleMcpServer);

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
            args: argsText
              .trim()
              .split(/\s+/)
              .filter(Boolean),
          }
        : { url: url.trim() }),
    });
    setName("");
    setArgsText("");
    setUrl("");
  };

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto px-8 py-6"
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      <div className="mx-auto max-w-4xl space-y-8">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Skills &amp; MCP Servers
          </h1>
          <p className="mt-1 text-xs" style={{ color: "var(--fg-secondary)" }}>
            Enable domain skill packs injected at session initialization, and supervise external stdio/HTTP MCP tool servers.
          </p>
        </div>

        {/* Bundled Skills */}
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Blocks className="size-4" style={{ color: "var(--accent)" }} />
            <h2 className="text-sm font-semibold">Cowork Skill Packs</h2>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {skills.map((skill) => (
              <div
                key={skill.id}
                className="flex flex-col justify-between rounded-xl border p-4 text-xs"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold">{skill.name}</span>
                    <input
                      type="checkbox"
                      checked={skill.enabled}
                      onChange={(e) => void toggleSkill(skill.id, e.target.checked)}
                      className="size-4 accent-[#df7d5b]"
                      aria-label={`Toggle ${skill.name}`}
                    />
                  </div>
                  <p className="mt-1.5 leading-relaxed" style={{ color: "var(--fg-secondary)" }}>
                    {skill.description}
                  </p>
                </div>
                <div className="mt-3 flex items-center gap-2 text-[10px]" style={{ color: "var(--fg-muted)" }}>
                  <span className="rounded px-1.5 py-0.5 uppercase" style={{ backgroundColor: "var(--bg-elevated)" }}>
                    {skill.tier}
                  </span>
                  <span className="rounded px-1.5 py-0.5 uppercase" style={{ backgroundColor: "var(--bg-elevated)" }}>
                    {skill.category}
                  </span>
                  <span className="ml-auto font-mono">{skill.entry}</span>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* MCP Servers */}
        <section className="space-y-3 pb-6">
          <div className="flex items-center gap-2">
            <Plug className="size-4" style={{ color: "var(--accent)" }} />
            <h2 className="text-sm font-semibold">MCP Tool Servers</h2>
          </div>

          <div className="space-y-2.5">
            {mcpServers.map((srv) => (
              <div
                key={srv.id}
                className="flex items-center justify-between rounded-xl border p-3.5 text-xs"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div className="min-w-0 flex-1 pr-3">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-semibold">{srv.name}</span>
                    <span
                      className="rounded px-1.5 py-0.5 font-mono text-[10px] uppercase"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        color: "var(--fg-muted)",
                      }}
                    >
                      {srv.transport}
                    </span>
                    {srv.builtIn && (
                      <span
                        className="rounded px-1.5 py-0.5 text-[10px]"
                        style={{
                          backgroundColor: "var(--accent-soft)",
                          color: "var(--accent)",
                        }}
                      >
                        Built-in
                      </span>
                    )}
                  </div>
                  <div className="mt-1 truncate font-mono text-[11px]" style={{ color: "var(--fg-muted)" }}>
                    {srv.transport === "http"
                      ? srv.url
                      : `${srv.command ?? ""} ${(srv.args ?? []).join(" ")}`}
                  </div>
                  {srv.lastError && (
                    <div className="mt-1 text-[11px]" style={{ color: "var(--danger)" }}>
                      {srv.lastError}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-3">
                  <span
                    className="rounded-full px-2 py-0.5 text-[11px] font-medium"
                    style={{
                      backgroundColor:
                        srv.status === "connected"
                          ? "rgba(76, 195, 138, 0.14)"
                          : srv.status === "error"
                            ? "rgba(229, 100, 100, 0.14)"
                            : "var(--bg-elevated)",
                      color:
                        srv.status === "connected"
                          ? "var(--success)"
                          : srv.status === "error"
                            ? "var(--danger)"
                            : "var(--fg-muted)",
                    }}
                  >
                    {srv.status}
                    {srv.toolCount > 0 ? ` · ${srv.toolCount} tools` : ""}
                  </span>

                  {!srv.builtIn && (
                    <>
                      <input
                        type="checkbox"
                        checked={srv.enabled}
                        onChange={(e) =>
                          void toggleMcpServer(srv.id, e.target.checked)
                        }
                        className="size-4 accent-[#df7d5b]"
                      />
                      <button
                        type="button"
                        onClick={() => void removeMcpServer(srv.id)}
                        className="rounded p-1 hover:bg-red-500/15 hover:text-red-400"
                        title="Remove MCP server"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Add External MCP Server */}
          <div
            className="rounded-xl border border-dashed p-4 text-xs"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
            }}
          >
            <div className="mb-3 font-semibold">Add External MCP Server</div>
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-4">
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Server name (e.g. github)"
                className="rounded-lg border px-2.5 py-1.5 outline-none select-text"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-subtle)",
                }}
              />
              <select
                value={transport}
                onChange={(e) =>
                  setTransport(e.target.value as "stdio" | "http")
                }
                className="rounded-lg border px-2.5 py-1.5 outline-none"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <option value="stdio">stdio subprocess</option>
                <option value="http">Streamable HTTP</option>
              </select>

              {transport === "stdio" ? (
                <>
                  <input
                    type="text"
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    placeholder="Command (e.g. npx)"
                    className="rounded-lg border px-2.5 py-1.5 font-mono outline-none select-text"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-subtle)",
                    }}
                  />
                  <input
                    type="text"
                    value={argsText}
                    onChange={(e) => setArgsText(e.target.value)}
                    placeholder="Args (space-separated)"
                    className="rounded-lg border px-2.5 py-1.5 font-mono outline-none select-text"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-subtle)",
                    }}
                  />
                </>
              ) : (
                <input
                  type="text"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://mcp.example.com/mcp"
                  className="md:col-span-2 rounded-lg border px-2.5 py-1.5 font-mono outline-none select-text"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-subtle)",
                  }}
                />
              )}
            </div>
            <button
              type="button"
              onClick={() => void handleAdd()}
              disabled={!name.trim() || (transport === "http" && !url.trim())}
              className="mt-3 flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium text-white disabled:opacity-40"
              style={{ backgroundColor: "var(--accent)" }}
            >
              <Plus className="size-3.5" />
              Add MCP Server
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
