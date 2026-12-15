import { Blocks } from "lucide-react";
import { localizeSkill } from "../../lib/modelConfig";
import { useAppStore } from "../../store/useAppStore";
import { ToggleSwitch } from "../ToggleSwitch";

export function SkillsSection({
  hideHeader = false,
  compact = false,
}: {
  hideHeader?: boolean;
  compact?: boolean;
}) {
  const skills = useAppStore((s) => s.skills);
  const toggleSkill = useAppStore((s) => s.toggleSkill);

  return (
    <section className="space-y-3.5">
      {!hideHeader && (
        <div className="flex items-center gap-2">
          <Blocks className="size-4" style={{ color: "var(--accent)" }} />
          <h2
            className="text-[14px] font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            协作技能包
          </h2>
        </div>
      )}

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
        <div
          className={
            compact
              ? "divide-y border-y"
              : "grid grid-cols-1 gap-3 md:grid-cols-2"
          }
          style={
            compact
              ? { borderColor: "var(--border-hairline)" }
              : undefined
          }
        >
          {skills.map((raw) => {
            const skill = localizeSkill(raw);
            if (compact) {
              return (
                <div
                  key={skill.id}
                  className="flex items-start justify-between gap-4 py-3"
                  style={{ borderColor: "var(--border-hairline)" }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        className="text-[13.5px] font-medium"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {skill.name}
                      </span>
                      <span
                        className="rounded px-1.5 py-0.5 text-[10.5px]"
                        style={{
                          backgroundColor: "var(--bg-hover)",
                          color: "var(--text-muted)",
                        }}
                      >
                        {skill.category}
                      </span>
                    </div>
                    <p
                      className="mt-1 text-[12.5px] leading-relaxed"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {skill.description}
                    </p>
                  </div>
                  <div className="shrink-0 pt-0.5">
                    <ToggleSwitch
                      checked={skill.enabled}
                      onChange={(next) => void toggleSkill(skill.id, next)}
                      ariaLabel={`开关技能 ${skill.name}`}
                    />
                  </div>
                </div>
              );
            }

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
  );
}
