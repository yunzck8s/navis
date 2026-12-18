/// <reference types="vite/client" />
import { createHash } from "node:crypto";
import exa from "../../managed/web/exa.js?raw";
import lens from "../../managed/lens/lens.js?raw";

export function sha256(source: string) {
  return createHash("sha256").update(source).digest("hex");
}

// These are inert UTF-8 strings in app.asar, never modules in the host JS realm.
export const guests = {
  search: {
    id: "pi-web-access",
    version: "0.49.0",
    code: exa.replaceAll("\r\n", "\n"),
    digest: "6e518ed357aa6ef07bd8a20f145fa1bc0a8aafdec109cb1265ee2a0bfa5d8301",
    capability: "Exa 公开搜索 · 每次确认，仅返回标题、网址和摘要",
  },
  diagnose: {
    id: "pi-lens",
    version: "4.6.2",
    code: lens.replaceAll("\r\n", "\n"),
    digest: "52c68d29de8f0a2223a738a81926ee75fd900e41d2c62fd6a7314fd7be10f957",
    capability: "本地单文件静态检查 · 无联网、安装或自动修复",
  },
} as const;

export function verifiedGuest(action: keyof typeof guests) {
  const guest = guests[action];
  if (!guest || sha256(guest.code) !== guest.digest) throw new Error("受管模块完整性验证失败");
  return guest;
}

export type GuestJob =
  | { action: "search"; query: string; response: string }
  | { action: "diagnose"; name: string; text: string };
