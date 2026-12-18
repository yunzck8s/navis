import { McpServersSection } from "./shared/McpServersSection";
import { SkillsSection } from "./shared/SkillsSection";
import { ImportedSkills, MemoryReview } from "./LocalLibrary";
import { useAppStore } from "../store/useAppStore";

export function SkillsMcpView() {
  const session = useAppStore((s) => s.activeSession);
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

        <SkillsSection />
        <ImportedSkills />
        {session ? <MemoryReview key={session.id} session={session} /> : (
          <p className="text-[13px] text-[var(--text-secondary)]">打开一个协作会话后，可在这里管理项目记忆。</p>
        )}
        <McpServersSection />
      </div>
    </div>
  );
}
