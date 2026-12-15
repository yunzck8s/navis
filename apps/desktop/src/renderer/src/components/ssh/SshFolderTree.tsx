import type { SshGroup } from "@navis/ipc-contract";
import {
  Folder,
  FolderPlus,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { OPS_ACCENT_PALETTE } from "../../lib/opsTheme";
import { useSshStore } from "../../store/useSshStore";
import { Accordion, ConfirmDialog, FormDialog, IconButton } from "../ui";

interface GroupNode {
  group: SshGroup;
  children: GroupNode[];
  hostCount: number;
}

function buildGroupTree(
  groups: SshGroup[],
  hostCountByGroup: Map<string, number>,
): GroupNode[] {
  const sorted = [...groups].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
  );
  const childrenMap = new Map<string | null, SshGroup[]>();
  for (const g of sorted) {
    const key = g.parentId ?? null;
    const list = childrenMap.get(key) ?? [];
    list.push(g);
    childrenMap.set(key, list);
  }

  const visited = new Set<string>();
  const build = (parentId: string | null): GroupNode[] =>
    (childrenMap.get(parentId) ?? [])
      .filter((g) => !visited.has(g.id))
      .map((g) => {
        visited.add(g.id);
        const kids = build(g.id);
        const own = hostCountByGroup.get(g.id) ?? 0;
        return {
          group: g,
          children: kids,
          hostCount: own + kids.reduce((acc, k) => acc + k.hostCount, 0),
        };
      });

  return build(null);
}

export function SshFolderTree({
  hostCountByGroup,
}: {
  hostCountByGroup: Map<string, number>;
}) {
  const groups = useSshStore((s) => s.groups);
  const selectedGroupId = useSshStore((s) => s.selectedGroupId);
  const workspaceMode = useSshStore((s) => s.workspaceMode);
  const setSelectedGroupId = useSshStore((s) => s.setSelectedGroupId);
  const setQuickView = useSshStore((s) => s.setQuickView);
  const setWorkspaceMode = useSshStore((s) => s.setWorkspaceMode);
  const saveGroup = useSshStore((s) => s.saveGroup);
  const deleteGroup = useSshStore((s) => s.deleteGroup);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<SshGroup | null>(null);
  const [parentId, setParentId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [color, setColor] = useState<string>(OPS_ACCENT_PALETTE[0].hex);
  const [pendingDelete, setPendingDelete] = useState<SshGroup | null>(null);

  const groupTree = useMemo(
    () => buildGroupTree(groups, hostCountByGroup),
    [groups, hostCountByGroup],
  );

  const openCreate = (nextParent: string | null) => {
    setEditingGroup(null);
    setParentId(nextParent);
    setName("");
    setColor(OPS_ACCENT_PALETTE[groups.length % OPS_ACCENT_PALETTE.length].hex);
    setDialogOpen(true);
  };

  const openRename = (group: SshGroup) => {
    setEditingGroup(group);
    setParentId(group.parentId ?? null);
    setName(group.name);
    setColor(group.color || OPS_ACCENT_PALETTE[0].hex);
    setDialogOpen(true);
  };

  const handleSave = async () => {
    if (!name.trim()) return { ok: false, error: "请输入文件夹名称" };
    const res = await saveGroup({
      ...(editingGroup ? { id: editingGroup.id } : {}),
      name: name.trim(),
      parentId,
      color,
    });
    if (!res.ok) return { ok: false, error: res.error ?? "保存分组失败" };
    return { ok: true };
  };

  const selectGroup = (groupId: string) => {
    setSelectedGroupId(groupId);
    setQuickView("all");
    setWorkspaceMode("home");
  };

  const renderNode = (node: GroupNode, depth: number) => {
    const { group, children, hostCount } = node;
    const isSelected =
      workspaceMode === "home" && selectedGroupId === group.id;
    const dotColor = group.color || OPS_ACCENT_PALETTE[depth % 8].hex;

    const actions = (
      <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/folder:opacity-100">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            openCreate(group.id);
          }}
          className="flex size-5 cursor-pointer items-center justify-center rounded hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--text-muted)" }}
          title="新建子分组"
          aria-label={`在 ${group.name} 下新建子分组`}
        >
          <Plus className="size-3" />
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            openRename(group);
          }}
          className="flex size-5 cursor-pointer items-center justify-center rounded hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--text-muted)" }}
          title="重命名分组"
          aria-label={`重命名分组 ${group.name}`}
        >
          <Pencil className="size-3" />
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setPendingDelete(group);
          }}
          className="flex size-5 cursor-pointer items-center justify-center rounded hover:bg-[var(--danger-soft)]"
          style={{ color: "var(--text-muted)" }}
          title="删除分组"
          aria-label={`删除分组 ${group.name}`}
        >
          <Trash2 className="size-3" />
        </button>
      </div>
    );

    if (children.length > 0) {
      return (
        <div key={group.id} className="group/folder">
          <Accordion
            variant="nav"
            defaultOpen={depth === 0}
            title={
              <span
                onClick={(e) => {
                  e.stopPropagation();
                  selectGroup(group.id);
                }}
                className="flex items-center gap-1.5"
                style={{
                  color: isSelected
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
                  fontWeight: isSelected ? 600 : 500,
                }}
              >
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: dotColor }}
                />
                <span className="truncate">{group.name}</span>
              </span>
            }
            badge={hostCount}
            headerExtra={actions}
          >
            <div className="space-y-0.5">
              {children.map((child) => renderNode(child, depth + 1))}
            </div>
          </Accordion>
        </div>
      );
    }

    return (
      <div
        key={group.id}
        role="button"
        tabIndex={0}
        onClick={() => selectGroup(group.id)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            selectGroup(group.id);
          }
        }}
        className="navis-row-hover group/folder flex h-7 cursor-pointer items-center gap-2 rounded-lg px-2 text-[12.5px]"
        style={
          isSelected
            ? {
                backgroundColor: "var(--bg-active)",
                color: "var(--text-primary)",
                fontWeight: 500,
              }
            : { color: "var(--text-secondary)" }
        }
      >
        <span
          className="size-2 shrink-0 rounded-full"
          style={{ backgroundColor: dotColor }}
        />
        <span className="min-w-0 flex-1 truncate">{group.name}</span>
        {actions}
        <span
          className="shrink-0 font-mono text-[10.5px] tabular-nums"
          style={{ color: "var(--text-muted)" }}
        >
          {hostCount}
        </span>
      </div>
    );
  };

  return (
    <>
      <Accordion
        variant="nav"
        title="主机分组"
        icon={<Folder className="size-3.5" />}
        badge={groups.length}
        defaultOpen
        headerExtra={
          <IconButton
            size="xs"
            variant="ghost"
            aria-label="新建分组"
            title="新建分组"
            onClick={() => openCreate(null)}
            icon={<FolderPlus className="size-3.5" />}
          />
        }
      >
        {groupTree.length === 0 ? (
          <div
            className="px-2 py-1.5 text-[11.5px]"
            style={{ color: "var(--text-muted)" }}
          >
            暂无分组，点击右上角创建
          </div>
        ) : (
          <div className="space-y-0.5">
            {groupTree.map((node) => renderNode(node, 0))}
          </div>
        )}
      </Accordion>

      <FormDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onSubmit={handleSave}
        title={editingGroup ? "重命名主机分组" : "新建主机分组"}
        icon={<FolderPlus className="size-4" />}
        submitLabel="保存分组"
      >
        <div className="space-y-3 text-[12px]">
          <label className="block space-y-1">
            <span
              className="block text-[11.5px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              分组名称 *
            </span>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：生产核心集群 / 华东可用区"
              className="w-full rounded-lg border px-2.5 py-1.5 text-[12px] outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />
          </label>

          <div className="space-y-1.5">
            <span
              className="block text-[11.5px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              矿石标识色
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {OPS_ACCENT_PALETTE.map((swatch) => (
                <button
                  key={swatch.hex}
                  type="button"
                  onClick={() => setColor(swatch.hex)}
                  title={swatch.name}
                  className="size-5 cursor-pointer rounded-full transition-transform hover:scale-110"
                  style={{
                    backgroundColor: swatch.hex,
                    boxShadow:
                      color === swatch.hex
                        ? "0 0 0 2px var(--bg-elevated), 0 0 0 3.5px var(--accent)"
                        : undefined,
                  }}
                />
              ))}
            </div>
          </div>
        </div>
      </FormDialog>

      <ConfirmDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        onConfirm={async () => {
          if (!pendingDelete) return;
          const res = await deleteGroup(pendingDelete.id);
          if (!res.ok) return { ok: false, error: res.error };
          return { ok: true };
        }}
        tone="warning"
        title="删除主机分组"
        description="删除分组不会删除分组内的 SSH 主机，主机将移回未分组目录。"
        target={
          pendingDelete ? { kind: "分组", name: pendingDelete.name } : undefined
        }
        confirmLabel="确认删除"
      />
    </>
  );
}
