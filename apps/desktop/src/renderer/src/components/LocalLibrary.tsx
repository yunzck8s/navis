import { useEffect, useState } from "react";
import { FolderPlus, Library } from "lucide-react";
import type { LibraryApi, LibraryPreview, LibrarySkill } from "@navis/ipc-contract";
import { getNavisApi } from "../lib/navisClient";
import { useAppStore } from "../store/useAppStore";
import { Button, ConfirmDialog } from "./ui";
import { ToggleSwitch } from "./ToggleSwitch";

const details = "text-xs leading-5 text-[var(--text-secondary)] break-words";
const row = "flex items-center gap-2";
const panel = "space-y-3 rounded-xl border border-[var(--border-default)] p-4";
const error = (reason: unknown) =>
  useAppStore.getState().showToast(reason instanceof Error ? reason.message : String(reason));

export function ImportedSkills() {
  const [skills, setSkills] = useState<LibrarySkill[]>([]);
  const [preview, setPreview] = useState<LibraryPreview | null>(null);
  const [page, setPage] = useState(0);
  const pages = preview?.text.split("\n\f\n") ?? [];
  const [remove, setRemove] = useState("");
  useEffect(() => {
    void getNavisApi().library.listSkills().then(setSkills).catch(error);
  }, []);
  const change = async (req: Parameters<LibraryApi["changeSkill"]>[0]) => {
    setSkills(await getNavisApi().library.changeSkill(req));
    setPreview(null);
  };
  return (
    <section className="space-y-3">
      <div className={row}>
        <Library size={16} />
        <h2 className="flex-1 text-sm font-semibold">本地导入的技能</h2>
        <Button
          onClick={() => {
            setPage(0);
            void getNavisApi()
              .library.previewSkill("modern-web-guidance")
              .then(setPreview)
              .catch(error);
          }}
        >
          导入 Web 指南
        </Button>
        <Button
          leftIcon={<FolderPlus size={14} />}
          onClick={() =>
            void getNavisApi().library.previewSkill().then(setPreview).catch(error)
          }
        >
          选择目录
        </Button>
      </div>
      <p className={details}>
        普通目录需含 SKILL.md，最多 32 篇文档，共 64 KiB。Web 指南请选
        modern-web-guidance-1.0.5.tgz，通过完整性校验后仅导入指南和许可，按问题选取片段。导入后默认停用。
      </p>
      {preview && (
        <div className={panel}>
          <div className={row}>
            <strong className="flex-1 text-sm">{preview.id}</strong>
            <span className={details}>{preview.documents} 篇文档</span>
          </div>
          <p className={details}>{preview.description}</p>
          <p className={details}>
            来源：{preview.source} · SHA-256：{preview.digest}
          </p>
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--bg-canvas)] p-3 text-xs">
            {pages[page]}
          </pre>
          {pages.length > 1 && (
            <div className={row}>
              <Button disabled={!page} onClick={() => setPage((p) => p - 1)}>
                上一篇
              </Button>
              <span className={details}>
                {page + 1} / {pages.length}
              </span>
              <Button
                disabled={page + 1 >= pages.length}
                onClick={() => setPage((p) => p + 1)}
              >
                下一篇
              </Button>
            </div>
          )}
          <div className={row}>
            <Button
              variant="primary"
              onClick={() =>
                void change({ op: "import", ticket: preview.ticket }).catch(error)
              }
            >
              确认导入
            </Button>
            <Button onClick={() => setPreview(null)}>取消</Button>
          </div>
        </div>
      )}
      {skills.map((skill) => (
        <div className={panel} key={skill.id}>
          <div className={row}>
            <strong className="flex-1 text-sm">{skill.id}</strong>
            <ToggleSwitch
              checked={skill.enabled}
              ariaLabel={"启用 " + skill.id}
              onChange={(enabled) =>
                void change({ op: "toggle", id: skill.id, enabled }).catch(error)
              }
            />
            <Button variant="danger-ghost" onClick={() => setRemove(skill.id)}>
              移除
            </Button>
          </div>
          <p className={details}>{skill.description}</p>
          <p className={details}>
            {skill.documents} 篇文档 · 来源：{skill.source} · SHA-256：
            {skill.digest}
          </p>
        </div>
      ))}
      <ConfirmDialog
        open={!!remove}
        onClose={() => setRemove("")}
        tone="danger"
        title={"移除「" + remove + "」？"}
        description="移除后使用此技能的只读调查将被停止。"
        confirmLabel="移除"
        onConfirm={() => change({ op: "remove", id: remove })}
      />
    </section>
  );
}
