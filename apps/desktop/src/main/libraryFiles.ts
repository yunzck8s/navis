import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getNativeBridge } from "./nativeBridge.js";

// Only host-generated filenames are accepted. Each JSON snapshot is replaced
// atomically, with no stale backup from which a revoked fact could resurface.
export class LibraryFiles {
  constructor(private readonly root: string, private readonly limit = 2_000_000) {}

  private resolve(name: string): string {
    if (!/^[a-z0-9-]+\.json$/.test(name)) throw new Error("资料文件名无效。");
    const target = path.join(this.root, name);
    for (const entry of [this.root, target]) {
      const stat = fs.lstatSync(entry, { throwIfNoEntry: false });
      if (!stat) continue;
      if (entry === this.root ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) {
        throw new Error("资料库中存在链接或特殊文件。");
      }
    }
    return target;
  }

  names(): string[] {
    this.resolve("index.json");
    return fs.existsSync(this.root)
      ? fs.readdirSync(this.root).filter((name) => name.endsWith(".json"))
      : [];
  }

  read(name: string): unknown {
    const file = this.resolve(name);
    if (!fs.existsSync(file)) return undefined;
    return JSON.parse(getNativeBridge().readSafeFile(this.root, name, this.limit).toString("utf8"));
  }

  write(name: string, value: unknown): void {
    const file = this.resolve(name);
    const body = Buffer.from(JSON.stringify(value));
    if (body.length > this.limit) throw new Error("本地资料已满，请先清理。");
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const tmp = path.join(this.root, randomUUID() + ".tmp");
    try {
      fs.writeFileSync(tmp, body, { flag: "wx", mode: 0o600, flush: true });
      fs.renameSync(tmp, file);
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
  }

  remove(name: string): void {
    const file = this.resolve(name);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
}
