import { imageMimeType } from "./imageAttachments.js";

export function isPlaceholderTitle(title: string) {
  return title === "新任务" || title === "New Cowork Session";
}

// Limit the model input and remove common credential formats and pasted logs.
export function titleContext(text: string): string {
  return text.trim().split(/[\r\n]/, 1)[0]
    .replace(/(?:password|passwd|secret|token|bearer|authorization|api[_ -]?key|密钥|密码|令牌|-----BEGIN)[\s\S]*/i, "")
    .replace(/https?:\/\/\S+|[a-z0-9_.+/=-]{24,}/gi, "")
    .replace(/^(?:麻烦你|请你|请|帮我|你帮我|能不能|可以|一下|\s)+/u, "")
    .replace(/\s+/g, " ").trim().slice(0, 400);
}

export function fallbackTitle(text: string, attachments?: readonly string[]) {
  if (!text.trim() && attachments?.some(imageMimeType)) return "图片对话";
  const title = Array.from(titleContext(text)).slice(0, 24).join("");
  return !title || isPlaceholderTitle(title) ? "未命名对话" : title;
}

export function parseGeneratedTitle(text: string) {
  const title = text.trim().replace(/^标题[：:]\s*/, "").replace(/^[「『“"《]+|[」』”"》。！？]+$/g, "");
  if (!title || title.length > 36 || /[\r\n<>#]/.test(title) || isPlaceholderTitle(title)) return;
  return titleContext(title) === title ? title : undefined;
}
