import { describe, expect, it } from "vitest";
import {
  extractQuickCommandParams,
  isDynamicQuickVar,
  isSensitiveQuickParam,
  mergeQuickParamHistory,
  previewQuickCommand,
  renderQuickCommand,
} from "./sshQuickCommandEngine";

describe("sshQuickCommandEngine", () => {
  it("extracts custom params with defaults while skipping built-in dynamic vars", () => {
    const tpl =
      "mysqldump -u ${{user:root}} -p${{password}} ${{db}} > /tmp/${{db}}-${{date:YYYYMMDD}}-${{random:6}}.sql";
    const specs = extractQuickCommandParams(tpl);

    expect(specs).toEqual([
      { name: "user", defaultValue: "root", sensitive: false },
      { name: "password", defaultValue: "", sensitive: true },
      { name: "db", defaultValue: "", sensitive: false },
    ]);
    expect(isDynamicQuickVar("date")).toBe(true);
    expect(isDynamicQuickVar("clipboard")).toBe(true);
    expect(isSensitiveQuickParam("password")).toBe(true);
    expect(isSensitiveQuickParam("api_token")).toBe(true);
    expect(isSensitiveQuickParam("service")).toBe(false);
  });

  it("expands dynamic date/time/timestamp/uuid/random/clipboard vars and masks sensitive params in preview", () => {
    const fixedNow = new Date(2026, 11, 15, 9, 5, 7);
    const tpl =
      "echo ${{date:YYYY-MM-DD}} ${{time:HH:mm:ss}} ${{timestamp}} ${{uuid}} ${{random:10}} ${{clipboard}} token=${{api_token}} svc=${{service:nginx}}";

    const rendered = renderQuickCommand(tpl, {
      now: fixedNow,
      clipboardText: "clip-val",
      values: { api_token: "super-secret-999", service: "payments" },
    });
    expect(rendered).toContain("2026-12-15 09:05:07");
    expect(rendered).toContain(String(Math.floor(fixedNow.getTime() / 1000)));
    expect(rendered).toContain("clip-val");
    expect(rendered).toContain("token=super-secret-999");
    expect(rendered).toContain("svc=payments");

    const preview = previewQuickCommand(tpl, {
      now: fixedNow,
      clipboardText: "clip-val",
      values: { api_token: "super-secret-999", service: "payments" },
    });
    expect(preview).toContain("token=••••••••");
    expect(preview).not.toContain("super-secret-999");
  });

  it("never persists password, passphrase, token, or secret params into paramHistory", () => {
    const merged = mergeQuickParamHistory(
      {
        service: ["nginx", "redis"],
        password: ["leaked-old-value"],
      },
      {
        service: "postgres",
        password: "my-prod-password",
        api_token: "tok-123",
        db_secret: "sec-456",
      },
    );

    expect(merged.service).toEqual(["postgres", "nginx", "redis"]);
    expect(merged.password).toBeUndefined();
    expect(merged.api_token).toBeUndefined();
    expect(merged.db_secret).toBeUndefined();
  });
});
