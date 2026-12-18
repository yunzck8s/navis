import { useEffect, useRef, useState } from "react";
import { BookOpen, FolderPlus, Library } from "lucide-react";
import {
  memorySources, type CoworkSession, type LibraryApi, type LibraryPreview,
  type LibrarySkill, type MemoryView,
} from "@navis/ipc-contract";
import { getNavisApi } from "../lib/navisClient";
import { useAppStore } from "../store/useAppStore";
import { Button, ConfirmDialog } from "./ui";
import { ToggleSwitch } from "./ToggleSwitch";

const details = "text-xs leading-5 text-[var(--text-secondary)] break-words";
const field = "w-full min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[13px]";
const row = "flex items-center gap-2";
const panel = "space-y-3 rounded-xl border border-[var(--border-default)] p-4";
const error = (reason: unknown) => useAppStore.getState().showToast(
  reason instanceof Error ? reason.message : String(reason),
);

export function ImportedSkills() {
  const [skills, setSkills] = useState<LibrarySkill[]>([]);
  const [preview, setPreview] = useState<LibraryPreview | null>(null);
  const [page, setPage] = useState(0);
  const pages = preview?.text.split("\n\f\n") ?? [];
  const [remove, setRemove] = useState("");
  useEffect(() => { void getNavisApi().library.listSkills().then(setSkills).catch(error); }, []);
  const change = async (req: Parameters<LibraryApi["changeSkill"]>[0]) => {
    setSkills(await getNavisApi().library.changeSkill(req));
    setPreview(null);
  };
  return (
    <section className="space-y-3">
      <div className={row}>
        <Library size={16} />
        <h2 className="flex-1 text-sm font-semibold">本地导入的技能</h2>
        <Button onClick={() => {
          setPage(0);
          void getNavisApi().library.previewSkill("modern-web-guidance").then(setPreview).catch(error);
        }}>导入 Web 指南</Button>
        <Button leftIcon={<FolderPlus size={14} />} onClick={() =>
          void getNavisApi().library.previewSkill().then(setPreview).catch(error)
        }>选择目录</Button>
      </div>
      <p className={details}>
        普通目录需含 SKILL.md，最多 32 篇文档，共 64 KiB。Web 指南请选 modern-web-guidance-1.0.5.tgz，通过完整性校验后仅导入指南和许可，按问题选取片段。导入后默认停用。
        启用后可在专业角色中按名称引用，每项最多向模型投递前 8192 个字符。仅提供只读文本，不安装 CLI 或运行脚本。
      </p>
      {preview && (
        <div className={panel}>
          <h3 className="text-sm font-medium">预览 · {preview.id} · {preview.documents} 篇</h3>
          {pages.length>1 && <select className={field} aria-label="预览指南" value={page} onChange={e=>setPage(Number(e.target.value))}>
            {pages.map((doc,i)=><option key={String(i)+doc.slice(0,64)} value={i}>{i===0?"来源与许可":doc.split("\n")[0]}</option>)}
          </select>}
          <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all text-xs">{pages[page]??pages[0]}</pre>
          <div className={row}>
            <Button variant="primary" onClick={() => void change({ op: "import", ticket: preview.ticket }).catch(error)}>
              确认导入
            </Button>
            <Button variant="ghost" onClick={() => setPreview(null)}>取消</Button>
          </div>
        </div>
      )}
      {skills.map((skill) => (
        <div key={skill.id} className={row + " rounded-xl border border-[var(--border-default)] px-4 py-3"}>
          <div className="min-w-0 flex-1">
            <h3 className="break-all text-[13px] font-semibold">{skill.id}</h3>
            <p className={details}>{skill.description}</p>
            <p className={details} title={skill.digest}>
              {skill.source} · {skill.documents} 篇 · SHA-256 {skill.digest.slice(0, 12)}
            </p>
          </div>
          <Button variant="danger-ghost" onClick={() => setRemove(skill.id)}>移除</Button>
          <ToggleSwitch checked={skill.enabled} ariaLabel={"启用 " + skill.id}
            onChange={(enabled) => void change({ op: "toggle", id: skill.id, enabled }).catch(error)} />
        </div>
      ))}
      <ConfirmDialog open={!!remove} onClose={() => setRemove("")} tone="danger"
        title={"移除 " + remove + "？"} description="将删除本地副本，原始目录保持不变。"
        confirmLabel="移除" onConfirm={() => change({ op: "remove", id: remove })} />
    </section>
  );
}

type Change = Parameters<LibraryApi["memory"]>[0];
type Fact = MemoryView["facts"][number];

export function MemoryDraftPicker({ sessionId, onClaim }: {
  sessionId: string;
  onClaim: (text: string) => void;
}) {
  const [view, setView] = useState<MemoryView>();
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const epoch = useRef(0);
  useEffect(() => {
    let current = true;
    void getNavisApi().library.memory({ op: "approved", sessionId })
      .then((data) => { if (current) setView(data); })
      .catch((e) => { if (current) error(e); });
    return () => { current = false; epoch.current++; };
  }, [sessionId]);
  if (!view?.enabled || !view.facts.length) return null;
  const { facts, scopeId } = view;
  const insert = async () => {
    const request = ++epoch.current;
    const target = useAppStore.getState().activeSession;
    if (target?.id !== sessionId || target.readOnlySession) return;
    setPending(true);
    setFailure("");
    try {
      // Send references only. The main process resolves the current project,
      // review versions, revocation and expiry again at the point of delivery.
      const records = facts.filter((f) => selected.includes(f.id)).map(({ id, version }) => ({ id, version }));
      const text = await getNavisApi().library.selectMemory({ sessionId, scopeId, records });
      const active = useAppStore.getState().activeSession;
      if (request !== epoch.current || active?.id !== sessionId || active.readOnlySession ||
        active.activeLeafId !== target.activeLeafId) return;
      onClaim(text);
      setSelected([]);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "无法投递，请重新打开面板。");
    } finally {
      if (request === epoch.current) setPending(false);
    }
  };
  return (
    <details className={panel}>
      <summary className="cursor-pointer text-[13px] font-medium">
        引用已批准的记忆 · {view.projects[0]?.name ?? "仅此会话"}
      </summary>
      <p className={details}>最多选取 3 条、共 800 字。仅追加到聊天草稿，确认发送后模型才会收到。</p>
      <div className="max-h-48 space-y-2 overflow-y-auto">
        {facts.map((fact) => (
          <label key={fact.id} className="flex items-start gap-2 break-words text-[13px]">
            <input type="checkbox" className="mt-1" checked={selected.includes(fact.id)}
              disabled={pending || (selected.length >= 3 && !selected.includes(fact.id))}
              onChange={() => setSelected((old) => old.includes(fact.id)
                ? old.filter((id) => id !== fact.id) : [...old, fact.id])} />
            <span className="min-w-0">{fact.text}
              <span className={"block " + details}>来源 {fact.sessionId} · 版本 {fact.version}</span>
            </span>
          </label>
        ))}
      </div>
      <Button disabled={!selected.length} loading={pending} onClick={() => void insert()}>
        加入聊天草稿 · {selected.length}/3
      </Button>
      {failure && <p role="alert" className={details}>{failure}</p>}
    </details>
  );
}

function FactRow({ fact, checked, onSelect, onApprove, onRevoke, onDelete }: {
  fact: Fact;
  checked: boolean;
  onSelect: () => void;
  onApprove: (text: string) => void;
  onRevoke: () => void;
  onDelete: () => void;
}) {
  const [text, setText] = useState(fact.text);
  const approved = fact.state === "approved";
  const revoked = fact.state === "revoked";
  const status = revoked ? "已撤销" : fact.expired ? "已过期" : approved ? "已批准" : "待审核";
  const canReview = !revoked && (approved || !fact.expired);
  return (
    <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
      <div className={row}>
        {approved && !fact.expired && (
          <input type="checkbox" aria-label={"选取 " + fact.text} checked={checked}
            onChange={onSelect} disabled={text !== fact.text} />
        )}
        <span className="text-xs font-semibold">{status}</span>
        <span className={details}>版本 {fact.version} · {new Date(fact.expiresAt).toLocaleDateString()} 到期</span>
      </div>
      {canReview ? (
        <textarea className={field} value={text} aria-label="编辑事实" maxLength={600}
          onChange={(e) => { if (checked) onSelect(); setText(e.target.value); }} />
      ) : <p className={details}>{fact.text}</p>}
      <p className={details}>来源 {fact.sessionId} / {fact.entryId} · {new Date(fact.createdAt).toLocaleDateString()}</p>
      <div className={row}>
        {canReview && <Button disabled={!text.trim()} onClick={() => onApprove(text)}>
          {approved ? "更新并复核" : "批准 90 天"}
        </Button>}
        {!revoked && <Button onClick={onRevoke}>{approved ? "撤销" : "驳回"}</Button>}
        <Button variant="danger-ghost" onClick={onDelete}>删除</Button>
      </div>
    </div>
  );
}

export function MemoryReview({ session }: { session: CoworkSession }) {
  const sessionId = session.id;
  const [view, setView] = useState<MemoryView>();
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [sources, setSources] = useState<ReturnType<typeof memorySources>>([]);
  const [entryId, setEntryId] = useState("");
  const [excerpt, setExcerpt] = useState("");
  const [removal, setRemoval] = useState<Change>();
  const refresh = async (request: Change) => {
    const result = await getNavisApi().library.memory(request);
    setView(result);
    setSelected([]);
    setExcerpt("");
    setEntryId("");
    setName("");
  };
  const run = (req: Change) => void refresh(req).catch(error);
  useEffect(() => { run({ op: "list", sessionId }); }, [sessionId]);
  useEffect(() => {
    if (!view?.enabled) return;
    let current = true;
    setSources(memorySources(session.timeline));
    void getNavisApi().cowork.agentRuns({ action: "list", sessionId }).then(({ runs }) => {
      if (current) setSources(memorySources(session.timeline, runs?.filter((r) =>
        r.input.sessionId === sessionId && r.originLeafId === (session.activeLeafId ?? null))));
    }).catch(error);
    return () => { current = false; };
  }, [session, sessionId, view?.enabled]);
  if (!view) return null;
  const { scopeId } = view;
  const copy = async () => {
    const records = view.facts.filter((f) => selected.includes(f.id)).map(({ id, version }) => ({ id, version }));
    const text = await getNavisApi().library.selectMemory({ sessionId, scopeId, records });
    await navigator.clipboard.writeText(text);
    useAppStore.getState().showToast("已复制参考资料，可粘贴到聊天中。");
  };
  return (
    <section className={panel}>
      <div className={row}>
        <BookOpen size={16} />
        <h2 className="flex-1 text-sm font-semibold">人工审核的项目记忆</h2>
        <ToggleSwitch checked={view.enabled} ariaLabel="启用项目记忆"
          onChange={(enabled) => run({ op: "enable", sessionId, enabled })} />
      </div>
      <p className={details}>仅在本机保存。可复制所选事实，或从聊天的「只读调查」中选取已批准的记忆加入草稿。停用不会删除记录。当前会话为「{session.title}」。</p>
      {view.enabled && (
        <>
          <div className={row}>
            <select aria-label="记忆范围" className={field} value={view.projectId ?? ""}
              onChange={(e) => run({ op: "bind", sessionId, projectId: e.target.value || null })}>
              <option value="">仅此会话</option>
              {view.projects.map((p) => <option value={p.id} key={p.id}>{p.name}</option>)}
            </select>
            <input className={field} aria-label="新项目名称" placeholder="新项目名称" value={name} maxLength={60}
              onChange={(e) => setName(e.target.value)} />
            <Button disabled={!name.trim()} onClick={() => run({ op: "createProject", sessionId, name })}>创建并绑定</Button>
          </div>
          <p className={details}>同一项目中绑定的会话共享记录。切换范围不会搬移旧记录。删除来源会话会同步删除派生记忆。</p>
          <select className={field} aria-label="选取结果" value={entryId} onChange={(e) => {
            const id = e.target.value;
            setEntryId(id);
            setExcerpt(sources.find((s) => s.id === id)?.text.trim().split(/\r?\n/)[0]?.slice(0, 600) ?? "");
          }}>
            <option value="">{sources.length ? "选择一条已完成的回复或子任务" : "当前会话暂无可选结果"}</option>
            {sources.map((s) => <option key={s.id} value={s.id}>{s.text.slice(0, 95)}</option>)}
          </select>
          {entryId && (
            <>
              <details className={details}>
                <summary>查看来源，选取单行原文</summary>
                <p className="max-h-36 select-text overflow-auto whitespace-pre-wrap">{sources.find((s) => s.id === entryId)?.text}</p>
              </details>
              <textarea className={field} aria-label="候选原文" value={excerpt} maxLength={600}
                onChange={(e) => setExcerpt(e.target.value)} />
              <Button disabled={!excerpt.trim()} onClick={() => run({ op: "propose", sessionId, scopeId, text: excerpt, entryId })}>
                保存为候选 · 7 天
              </Button>
            </>
          )}
          {view.facts.map((fact) => {
            const ref = { sessionId, scopeId, id: fact.id, version: fact.version };
            return (
              <FactRow key={fact.id + ":" + fact.version} fact={fact} checked={selected.includes(fact.id)}
                onSelect={() => setSelected((old) => old.includes(fact.id)
                  ? old.filter((id) => id !== fact.id) : [...old, fact.id].slice(0, 3))}
                onApprove={(text) => run({ op: "approve", ...ref, text })}
                onRevoke={() => run({ op: "revoke", ...ref })}
                onDelete={() => setRemoval({ op: "delete", ...ref })} />
            );
          })}
          {view.facts.length > 0 && (
            <div className={row}>
              <Button variant="primary" disabled={!selected.length} onClick={() => void copy().catch(error)}>
                复制所选 · {selected.length}/3
              </Button>
              <Button variant="danger-ghost" onClick={() => setRemoval({ op: "clear", sessionId, scopeId })}>
                清空当前范围
              </Button>
            </div>
          )}
          <p className={details}>仅保存不含敏感信息的事实。撤销或删除不会清除已复制或已发送的内容。</p>
          <ConfirmDialog open={!!removal} onClose={() => setRemoval(undefined)} tone="danger"
            title={removal?.op === "clear" ? "删除当前范围内的全部记忆？" : "删除此条记忆？"}
            description="删除后所有绑定该范围的会话都将无法再读取所删记录。"
            confirmLabel="删除" onConfirm={() => removal ? refresh(removal) : undefined} />
        </>
      )}
    </section>
  );
}
