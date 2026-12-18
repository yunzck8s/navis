import { describe, expect, it } from "vitest";
import { fallbackTitle, parseGeneratedTitle, titleContext } from "../src/shared/sessionTitle";

describe("session titles", () => {
  it("uses only a short, cleaned first line and omits credentials", () => {
    expect(fallbackTitle(" 请帮我分析集群异常\nlog dump")).toBe("分析集群异常");
    expect(fallbackTitle("新任务")).toBe("未命名对话");
    expect(titleContext("检查接口 Authorization: Bearer sensitive")).toBe("检查接口");
    expect(titleContext("处理 https://internal.invalid/secret")).not.toContain("internal");
  });

  it("accepts concise titles and rejects invalid output", () => {
    expect(parseGeneratedTitle("标题：『排查 Pod 重启』")).toBe("排查 Pod 重启");
    expect(parseGeneratedTitle("排查 Pod 重启\n多余解释")).toBeUndefined();
    expect(parseGeneratedTitle("新任务")).toBeUndefined();
    expect(parseGeneratedTitle("token=secret")).toBeUndefined();
  });
});
