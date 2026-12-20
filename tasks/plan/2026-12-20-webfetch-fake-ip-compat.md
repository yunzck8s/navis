# 实施计划：`webfetch` 兼容代理 Fake-IP（方案 A）

- **设计文档**：[2026-12-20-webfetch-fake-ip-compat.md](../../docs/design/2026-12-20-webfetch-fake-ip-compat.md)
- **状态**：已完成（Astra 已审核放行并全量验证通过）
- **锁定决策**：
  - 仅落地 **方案 A**（Fake-IP 触发 → 独立公网 DoH → 钉死真实公网 IP），暂不引入方案 B。
  - 目标站 HTTPS 沿用现有证书策略（不在目标站请求覆盖 `ca`）；DoH 通道本身强制 `ca: [...tls.rootCertificates]` + `checkServerIdentity(resolver.ip, cert)` + 无 `servername`。
  - 允许经 DoH 公网 IP 校验的 `http://` 与 `https://`（与正常网络一致）。
  - 修正透明代理 `override-destination` 安全边界并补充验证。
  - 统一 DoH 失败切换规则（瞬态故障切换，权威否定 / 校验拒绝 / 外部取消立即失败不切换）。
  - 全量校验 `Answer` 中所有 A/AAAA 地址后再去重并截断为最多 8 条。

## 执行步骤

- [x] **1. 修订设计文档与任务跟踪**
  - 更新 [docs/design/2026-12-20-webfetch-fake-ip-compat.md](../../docs/design/2026-12-20-webfetch-fake-ip-compat.md) 的审核状态、锁定决策、`override-destination` 安全边界、统一 DoH 失败切换规则、全量校验后截断及对应测试计划。
  - 在 [tasks/todo.md](../todo.md) 添加进行中条目。
  - 验证：人工核对设计文档与 Astra 评审结论完全一致。
- [x] **2. 在 `apps/desktop/src/workers/pi/webFetch.ts` 实现方案 A**
  - 引入 `fakeIpV4`（`198.18.0.0/15`）、`DohRejectionError` / `DohTransientError`、`normalizeDohHostname`、`parseDohAnswerRecords`（先全量校验再截断 8 条）、`defaultQueryDohJson`（`https.request` 纯 IPv4 字面量、无 SNI、`rootCertificates` + `checkServerIdentity`、16 KiB 上限、3.5 s 超时、提前 `close` 守卫）、`resolvePublicViaDoH`、`createPublicLookup`、`createDefaultTransportGet`。
  - 目标站 HTTPS 不覆盖 `ca`；保持 R04/R05 契约与 `FetchPublicTextOptions` 向后兼容（仅新增可选 `dohQuery` 注入 seam）。
  - 验证：`typecheck` 无错误。
- [x] **3. 更新 `CoworkTab.tsx` 代理说明文案**
  - 在「沙箱网络代理」描述中明确其仅作用于 Micro-VM，不影响宿主机 `WebFetch`。
  - 验证：文案清晰、不破坏现有测试。
- [x] **4. 在 `apps/desktop/test/webFetch.test.ts` 补齐单元与对抗性测试**
  - 覆盖正常 DNS 零 DoH、非 Fake-IP 私网/混合/ULA 零 DoH、字面量 Fake-IP 预拒、Fake-IP→DoH 钉死（HTTPS 与 HTTP，且目标 HTTPS `ca === undefined`）、全量校验后截断（第 10 条含私网/Fake-IP/跨类型私网 IPv6）、完整 DoH 切换矩阵、IPv6-only DoH、`override-destination` 边界（DoH 无 SNI + 公共 CA 钉扎 + 非 Split-Horizon 零 TCP `connect`/`secureConnect` 且 `bytesWritten - writableLength === 0`）、R05 跨源重定向联动。
  - 验证：`npm run test --workspace @navis/desktop -- test/webFetch.test.ts test/piPhase0Core.test.ts` 全绿（105/105）。
- [x] **5. 全量检查与本机实测验收**
  - 运行 `npm run check`（exit 0）。
  - 在当前 ImmortalWrt Fake-IP 宿主机网络下实测 `https://example.com/`、`http://example.com/`、`https://github.com/robots.txt`、`https://www.douyin.com/robots.txt` 成功，`https://127-0-0-1.nip.io/` 与 `http://127-0-0-1.nip.io/` 被拒绝。
- [x] **6. 收尾归档**
  - 将验证结果追加到本计划文件末尾，勾选完成并更新 [tasks/todo.md](../todo.md) 至「已完成 → 2026-12」。

## 验证结果（2026-12-20）

- **定向单测**：`npm run test --workspace @navis/desktop -- test/webFetch.test.ts test/piPhase0Core.test.ts` → **2 files / 105 tests passed**（`webFetch.test.ts` 73/73，`piPhase0Core.test.ts` 32/32）。
- **全量检查**：`npm run check` → **exit 0**
  - `biome lint`：424 files checked, no issues
  - `typecheck`：`@navis/ipc-contract` + `@navis/desktop`（node + web）passed
  - `test`：`@navis/ipc-contract` 2 files / 15 tests passed；`@navis/desktop` 100 files / 697 tests passed
  - `check:skills`、`check:fuses`、`check:guards`、`vet:go`、`test:go`、`check:go-fresh` 全部通过
- **本机 ImmortalWrt Fake-IP 实测**（Node v24.13.1 直接转译运行 `apps/desktop/src/workers/pi/webFetch.ts`，无 `DEP0123` 警告）：
  - `HTTPS example.com` → `ok: true`, HTTP `200`, `186` chars, `1295 ms`
  - `HTTP example.com` → `ok: true`, HTTP `200`, `186` chars, `1137 ms`
  - `HTTPS github.com/robots.txt` → `ok: true`, HTTP `200`, `30190` chars, `1537 ms`
  - `HTTPS www.douyin.com/robots.txt` → `ok: true`, HTTP `200`, `1044` chars, `1832 ms`
  - `BLOCK HTTPS 127-0-0-1.nip.io` → `ok: false`, `"无法解析为公开网络地址"`, `658 ms`
  - `BLOCK HTTP 127-0-0-1.nip.io` → `ok: false`, `"无法解析为公开网络地址"`, `679 ms`
- **备注**：本机已安装的 `D:\Programs\Navis Cowork\Navis Cowork.exe`（`0.0.4`）仍为旧包，需重新打包安装后才会生效。
