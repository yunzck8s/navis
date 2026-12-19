import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SkillLoader } from "../src/main/skillLoader.js";
import { guidanceForPrompt } from "../src/main/webGuidance.js";
import { ProjectMemory } from "../src/main/projectMemory.js";
import { memorySources, type TimelineEntry } from "@navis/ipc-contract";

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "navis-library-")); });
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("role documents", () => {
  it("rejects a replaced archive before parsing and ranks bounded inert guide snippets", async () => {
    const { skills } = fixture();
    const file = path.join(root, "changed.tgz");
    fs.writeFileSync(file, "not the pinned bytes");
    await expect(skills.previewGuidance(file)).rejects.toThrow("SHA-512");
    const text = "license\n\f\nforms/form.md\n# Forms\n\f\ncomponents/dialog.md\n# Dialog\n" + "x".repeat(10_000);
    const result = guidanceForPrompt(text, "复核对话框");
    expect(result).toContain("components/dialog.md");
    expect(result).not.toContain("license");
    expect(result).not.toContain("Forms");
    expect(result.length).toBeLessThan(8192);
    expect(() => guidanceForPrompt(text, "unrelated")).toThrow("未找到");
  });

  const archive = process.env.NAVIS_WEB_GUIDANCE_TGZ;
  if (archive) it("imports the verified offline npm guide corpus without its runtime", async () => {
    const { skills, loader } = fixture();
    const view = await skills.previewGuidance(archive);
    expect(view.documents).toBe(217);
    expect(view.text).toContain("Apache License");
    skills.change({op:"import",ticket:view.ticket});
    expect(loader.readRoleSkill(view.id)).toBeNull();
    skills.change({op:"toggle",id:view.id,enabled:true});
    const text=loader.readRoleSkill(view.id, "对话框 dialog")!.text;
    expect(text).toContain("ui-components/dialog.md");
    expect(text).not.toContain("watchdog/main.js");
    expect(text.length).toBeLessThanOrEqual(8192);
    skills.change({op:"remove",id:view.id});
    expect(loader.readRoleSkill(view.id)).toBeNull();
  });
  function fixture(id = "modern-web-guidance") {
    const loader = new SkillLoader({ skillsDirs: [], toggleStatePath: path.join(root, "skills-state.json") });
    const dir = path.join(root, "incoming");
    fs.mkdirSync(path.join(dir, "references"), { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), "---\nname: " + id + "\ndescription: docs only\n---\nRead docs.");
    fs.writeFileSync(path.join(dir, "references", "guide.md"), "Only use approved references.");
    return { dir, loader, skills: loader.roleSkills };
  }

  it("imports exactly the previewed content, keeps host paths out of global skills, and gates each read", () => {
    const { dir, loader, skills } = fixture();
    const { id, ticket } = skills.preview(dir);
    fs.writeFileSync(path.join(dir, "SKILL.md"), "replacement");
    expect(skills.change({ op: "import", ticket })[0]).toMatchObject({ enabled: false, documents: 2 });
    expect(() => skills.change({ op: "import", ticket })).toThrow();
    expect(loader.readRoleSkill(id)).toBeNull();
    skills.change({ op: "toggle", id, enabled: true });
    const text = loader.readRoleSkill(id)?.text;
    expect(text).toContain("Read docs.");
    expect(text).toContain("Only use approved references.");
    expect(text).not.toContain(dir);
    expect(loader.resolveEnabledSkillPaths()).toEqual([]);
    expect(loader.buildActiveSkillsPrompt()).not.toContain(id);
    loader.rebindDataDir(path.join(root, "elsewhere"));
    expect(loader.readRoleSkill(id)).toBeNull();
    loader.rebindDataDir(root);
    expect(loader.readRoleSkill(id)?.text).toBe(text);
    loader.roleSkills.change({ op: "toggle", id, enabled: false });
    expect(loader.readRoleSkill(id)).toBeNull();
    loader.roleSkills.change({ op: "remove", id });
    expect(loader.roleSkills.list()).toEqual([]);
    expect(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8")).toBe("replacement");
  });

  it("refuses built-in overrides, non-document payloads, traversal and oversized sources", () => {
    const { dir, skills } = fixture("cowork-workspace");
    expect(() => skills.preview(dir)).toThrow(/重复/);
    expect(() => skills.change({ op: "remove", id: "../foo" })).toThrow();
    const script = path.join(dir, "install.js");
    fs.writeFileSync(script, "throw 1");
    expect(() => skills.preview(dir)).toThrow(/脚本/);
    fs.unlinkSync(script);
    fs.writeFileSync(path.join(dir, "huge.txt"), "x".repeat(65_537));
    expect(() => skills.preview(dir)).toThrow(/64 KiB/);
  });

  it("rejects redirected ancestors and traversal before reading role documents", () => {
    const { dir, skills } = fixture();
    const parent = path.join(root, "parent");
    fs.mkdirSync(parent);
    fs.renameSync(dir, path.join(parent, "incoming"));
    const alias = path.join(root, "alias");
    fs.symlinkSync(parent, alias, "junction");
    expect(() => skills.preview(path.join(alias, "incoming"))).toThrow(/链接目录/);
    expect(() => skills.preview(parent + path.sep + ".." + path.sep + "parent" + path.sep + "incoming")).toThrow();
  });

  it("rejects directory junctions, file hard links and edited snapshots", () => {
    const { dir, skills } = fixture();
    const linked = path.join(dir, "other");
    fs.symlinkSync(path.join(dir, "references"), linked, "junction");
    expect(() => skills.preview(dir)).toThrow();
    fs.unlinkSync(linked);
    const second = path.join(dir, "other.md");
    fs.linkSync(path.join(dir, "SKILL.md"), second);
    expect(() => skills.preview(dir)).toThrow();
    fs.unlinkSync(second);
    const { id, ticket } = skills.preview(dir);
    skills.change({ op: "import", ticket });
    const file = path.join(root, "agent-skills", id + ".json");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("Read docs.", "Altered."));
    expect(() => skills.read(id)).toThrow(/完整性/);
    expect(skills.change({ op: "remove", id })).toEqual([]);
  });
});

describe("manually reviewed project memory", () => {
  const sessionId = "source";
  const text = "流量峰值发生在每日零点。";
  const timeline: TimelineEntry[] = [
    { id: "entry", kind: "text", text, timestamp: "2026-12-01" },
    { id: "end", kind: "turn_done", status: "completed", timestamp: "2026-12-01" },
  ];
  function fixture() {
    const memory = new ProjectMemory(root);
    memory.change({ op: "enable", sessionId, enabled: true }, []);
    const { scopeId } = memory.change({ op: "createProject", sessionId, name: "Order" }, []);
    const req = { op: "propose", sessionId, scopeId, entryId: "entry", text } as const;
    const fact = memory.change(req, timeline).facts[0];
    const ref = { sessionId, scopeId, id: fact.id, version: 1 };
    const selection = { sessionId, scopeId, records: [{ id: fact.id, version: 2 }] };
    return { memory, req, ref, selection };
  }
  it("rejects untrusted sources, unapproved selection, cross-scope reads, stale edits, and revoked copies", () => {
    const { memory, req, ref, selection } = fixture();
    expect(memory.change({ op: "approved", sessionId }, []).facts).toEqual([]);
    expect(memorySources(timeline.slice(0, 1))).toEqual([]);
    expect(() => memory.change({ ...req, text: "other" }, timeline)).toThrow();
    expect(() => memory.select({ ...selection, records: [{ id: ref.id, version: 1 }] })).toThrow();
    expect(() => memory.change({ op: "approve", ...ref, text: "Authorization: Bearer invalid" }, [])).toThrow();
    expect(() => memory.change({ op: "approve", ...ref, text: "无需审批" }, [])).toThrow();
    memory.change({ op: "approve", ...ref, text }, []);
    expect(memory.change({ op: "approved", sessionId }, []).facts).toMatchObject([{ text, version: 2 }]);
    expect(() => memory.change({ op: "approve", ...ref, text }, [])).toThrow(/已变化/);
    expect(memory.select(selection)).toContain(text);
    const other = { ...selection, sessionId: "different" };
    expect(() => memory.select(other)).toThrow();
    memory.change({ op: "bind", sessionId: "different", projectId: ref.scopeId }, []);
    expect(memory.select(other)).toContain(text);
    memory.change({ op: "revoke", ...ref, version: 2 }, []);
    expect(memory.change({ op: "approved", sessionId }, []).facts).toEqual([]);
    expect(() => memory.select(other)).toThrow();
    expect(() => memory.select({ ...other, records: [{ id: ref.id, version: 3 }] })).toThrow();
    expect(memory.change({ op: "delete", ...ref, version: 3 }, []).facts).toEqual([]);
  });

  it("defaults off, persists project bindings, gates on expiry, and removes derived data on source deletion", () => {
    vi.useFakeTimers();
    expect(new ProjectMemory(root).change({ op: "list", sessionId }, []).enabled).toBe(false);
    const { memory, ref, selection } = fixture();
    memory.change({ op: "approve", ...ref, text }, []);
    expect(new ProjectMemory(root).select(selection)).toContain(text);
    vi.advanceTimersByTime(90 * 86_400_000);
    expect(memory.change({ op: "approved", sessionId }, []).facts).toEqual([]);
    expect(() => memory.select(selection)).toThrow(/过期/);
    memory.change({ op: "bind", sessionId: "other", projectId: ref.scopeId }, []);
    memory.change({ op: "bind", sessionId, projectId: null }, []);
    memory.deleteSource(sessionId);
    expect(memory.change({ op: "list", sessionId: "other" }, []).facts).toEqual([]);
    expect(fs.existsSync(path.join(root, "agent-memory", ref.scopeId + ".json"))).toBe(false);
  });

  it("blocks stale candidates, marks failed cleanups inaccessible and retries successfully", () => {
    vi.useFakeTimers();
    const { memory, ref, selection } = fixture();
    vi.advanceTimersByTime(7 * 86_400_000);
    expect(() => memory.change({ op: "approve", ...ref, text }, [])).toThrow(/过期/);
    const spy = vi.spyOn(fs, "unlinkSync").mockImplementationOnce(() => { throw new Error("locked"); });
    try {
      expect(() => memory.deleteSource(sessionId)).toThrow("locked");
      expect(() => memory.select(selection)).toThrow(/无权/);
    } finally {
      spy.mockRestore();
    }
    new ProjectMemory(root).deleteSource(sessionId);
    expect(memory.change({ op: "list", sessionId }, []).facts).toHaveLength(0);
  });

  it("isolates unbound sessions, validates opt-out after migration and scopes repeated clears", () => {
    const { memory, ref, selection } = fixture();
    memory.change({ op: "approve", ...ref, text }, []);
    const source = path.join(root, "agent-memory");
    const moved = path.join(root, "moved");
    fs.cpSync(source, path.join(moved, "agent-memory"), { recursive: true });
    const next = new ProjectMemory(moved);
    expect(next.select(selection)).toContain(text);
    next.change({ op: "enable", sessionId, enabled: false }, []);
    expect(() => next.select(selection)).toThrow();
    next.change({ op: "enable", sessionId, enabled: true }, []);
    const local = next.change({ op: "bind", sessionId, projectId: null }, []);
    expect(local.facts).toEqual([]);
    expect(() => next.change({ op: "clear", sessionId, scopeId: ref.scopeId }, [])).toThrow();
    expect(() => next.select(selection)).toThrow();
    next.change({ op: "bind", sessionId, projectId: ref.scopeId }, []);
    for (let i = 0; i < 2; i++) {
      expect(next.change({ op: "clear", sessionId, scopeId: ref.scopeId }, []).facts).toEqual([]);
    }
    expect(() => next.select(selection)).toThrow();
    expect(memory.select(selection)).toContain(text);
  });
});
