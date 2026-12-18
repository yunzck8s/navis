import { createHash } from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";
import { getNativeBridge } from "./nativeBridge.js";
import { OMITTED, redactEvidenceText } from "../shared/evidenceRedaction.js";

const integrity =
  "/v3qjzCq5qJJT2WfILhMpBGwmkcYTYPW7RiXvdasHzjaAOZyhzdy7aVUb3/PxL43AcT8VJEIDnG1WE6YSyxqfQ==";
const prefix = "package/skills/modern-web-guidance/guides/";
export const guidanceSource = "GoogleChrome/modern-web-guidance@1.0.5";

// The archive is pinned before decompression. Read only regular guide/notice
// records from this exact distribution. Nothing is extracted to disk or run.
export async function guidanceArchive(file: string) {
  if (!path.isAbsolute(file) || (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(file)))
    throw new Error("请选择本地 tgz 文件");
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 10_000_000) throw new Error("指南文件无效");
  const data = getNativeBridge().readSafeFile(path.dirname(file), path.basename(file), 10_000_000);
  if (createHash("sha512").update(data).digest("base64") !== integrity)
    throw new Error("指南包 SHA-512 不匹配，仅接受 modern-web-guidance@1.0.5 原始 npm 包");
  const tar = await promisify(gunzip)(data, { maxOutputLength: 20_000_000 });
  const docs: string[] = [],
    notices: string[] = [];
  for (let offset = 0; offset + 512 <= tar.length; ) {
    const field = (index: number, length: number) =>
      tar.toString("utf8", offset + index, offset + index + length).split("\0")[0];
    const name = [field(345, 155), field(0, 100)].filter(Boolean).join("/");
    if (!name) break;
    const length = Number.parseInt(field(124, 12), 8);
    const regular = tar[offset + 156] === 48;
    const start = offset + 512;
    if (!Number.isSafeInteger(length) || length < 0 || start + length > tar.length)
      throw new Error("指南记录无效");
    offset = start + Math.ceil(length / 512) * 512;
    if (!regular) continue;
    if (name === "package/LICENSE" || name === "package/THIRD_PARTY_NOTICES")
      notices.push(tar.toString("utf8", start, start + length));
    if (name.startsWith(prefix) && name.endsWith(".md")) {
      docs.push(name.slice(prefix.length) + "\n" + tar.toString("utf8", start, start + length));
    }
  }
  if (docs.length !== 217 || notices.length !== 2) throw new Error("指南目录不完整");
  const attribution = [
    guidanceSource,
    "https://github.com/GoogleChrome/modern-web-guidance",
    ...notices,
  ].join("\n");
  return {
    id: "modern-web-guidance",
    source: guidanceSource,
    description: "离线 Web 指南，按问题关键词选取 Markdown 片段",
    documents: docs.length,
    text: [attribution, ...docs].join("\n\f\n"),
  };
}

const synonyms: Record<string, string> = {
  弹窗: "dialog",
  对话框: "dialog",
  无障碍: "accessibility",
  表单: "form",
  动画: "animation",
  滚动: "scroll",
  布局: "layout",
  折叠: "accordion",
  图片: "image",
  性能: "performance",
  深色: "dark",
  缓存: "cache",
  表格: "table",
};

export function guidanceForPrompt(text: string, prompt: string) {
  const words = new Set(
    prompt
      .toLowerCase()
      .match(/[a-z][a-z0-9-]{2,48}/g)
      ?.slice(0, 32) ?? [],
  );
  for (const [zh, en] of Object.entries(synonyms)) if (prompt.includes(zh)) words.add(en);
  const docs = text
    .split("\n\f\n")
    .slice(1)
    .map((doc) => {
      const name = doc.slice(0, doc.indexOf("\n")).toLowerCase();
      const title = doc.slice(0, 240).toLowerCase();
      let score = 0;
      for (const word of words)
        score += name.endsWith("/" + word + ".md")
          ? 10
          : name.includes(word)
            ? 5
            : title.includes(word)
              ? 1
              : 0;
      return { doc, score };
    })
    .filter((d) => d.score > 0)
    .sort((a, b) => b.score - a.score);
  const snippets = docs
    .map((d) => d.doc.slice(0, 2600))
    .filter((s) => redactEvidenceText(s) !== OMITTED)
    .slice(0, 3);
  if (!snippets.length)
    throw new Error("未找到可用的指南，请在问题中提供具体 Web API 或英文主题词");
  return [guidanceSource + " · 文档节选", ...snippets].join("\n\n");
}
