import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SkillLoader } from "../src/main/skillLoader.js";
import { guidanceForPrompt } from "../src/main/webGuidance.js";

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
