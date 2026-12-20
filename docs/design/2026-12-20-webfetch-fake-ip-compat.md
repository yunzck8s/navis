# 设计方案：`webfetch` 兼容代理 Fake-IP（`198.18.0.0/15`）

> **状态**：Approved (方案 A) · 已按 Astra 评审意见修订并放行实施  
> **日期**：2026-12-20  
> **基线**：Navis Cowork `0.0.4`（`HEAD 158aa8f`），对齐既有安全基线 **R04 / R05**

### Astra 评审裁决（已锁定）
1. **范围取舍**：采用 **方案 A**，暂不引入直连 `198.18.0.0/15` 的方案 B。
2. **目标站 HTTPS 证书策略**：沿用现有证书策略（不在目标站请求上覆盖 `ca`）；**DoH 通道本身**仍强制 `ca: [...tls.rootCertificates]` + `checkServerIdentity(resolver.ip, cert)` + 省略 TLS SNI。
3. **HTTP 支持**：允许经 DoH 公网 IP 校验的 `http://`（与正常公网 DNS 路径一致）。
4. **安全边界修正**：补充透明代理 `override-destination`（L7 嗅探按 SNI / Host 改写目的地址）边界说明与对应验证。
5. **统一 DoH 失败切换规则**：以穷尽的双层错误分类消除切换规则歧义。
6. **全量校验后截断**：对 `Answer` 中**全部** A/AAAA 记录先做全量校验，全部通过后再去重并截断至最多 8 条。

## 1. 背景与问题边界

### 1.1 现状与复现
- [webFetch.ts](../../apps/desktop/src/workers/pi/webFetch.ts) 在 `defaultTransportGet` 连接阶段通过 `publicLookup` 调用 `dns.lookup(host, { all: true })`，并硬拒绝 `198.18.0.0/15`（RFC 2544 保留段）。
- 当宿主机处于透明代理 / TUN **Fake-IP** 环境（如 ImmortalWrt OpenClash / Mihomo / Sing-box / Clash Verge TUN），系统 DNS（甚至被网关劫持的出站 UDP/53）会将**所有公网域名**解析到 `198.18.x.x`，导致：
  1. `webfetch` 工具 100% 失败（`域名解析到保留网段，可能启用了代理 Fake-IP，无法验证公网地址`）；
  2. `bash` 中受控公网命令（`controlledWebCommand`，见 [navisToolsFactory.ts](../../apps/desktop/src/workers/pi/navisToolsFactory.ts)）同步失败；
  3. 设置页「沙箱网络代理」（`proxyMode`，见 [ipcHandlers.ts](../../apps/desktop/src/main/ipcHandlers.ts) 与 [CoworkTab.tsx](../../apps/desktop/src/renderer/src/components/settings/tabs/CoworkTab.tsx)）仅作用于 Micro-VM，不影响运行在 `agentRuntimeWorker` 宿主侧的 `webfetch`。
- 现场实测（Windows 宿主机，网关 `192.168.50.1` / `ImmortalWrt.lan`，`ProxyEnable: 0`）：
  - `Resolve-DnsName example.com -Server 192.168.50.1` → `198.18.5.17`（TTL=1）
  - `Resolve-DnsName example.com -Server 223.5.5.5` → `198.18.5.17`（TTL=1，出站 UDP/53 被路由器透明劫持）
  - `curl.exe -sI https://example.com` → `HTTP/1.1 200 OK`

### 1.2 为什么不能直接照搬 `managedSearch.ts` 的 `exaAddress`
[managedSearch.ts](../../apps/desktop/src/main/managedSearch.ts) 允许对 `198.18.0.0/15` 直接建连，前提是**目标域名硬编码为单一受信 SaaS（`mcp.exa.ai`）**，模型无法指定任意 URL。

而 `webfetch` 面对的是**模型（可能受 Prompt Injection 操纵）可控的任意 URL**，且在 `auto` 模式下不经人工弹窗即可自动执行（[toolRiskPolicy.ts](../../apps/desktop/src/workers/pi/toolRiskPolicy.ts)）。若直接放行 `198.18.0.0/15` 建连，会引入三类 SSRF 回退：
1. **明文 HTTP SSRF**：`http://192-168-50-1.nip.io/` → 路由器先返 `198.18.x.x`，建连时代理回源到路由器管理页 / 内网 / 云元数据 `169.254.169.254`，无证书校验直接泄露内网页面。
2. **持公共 CA 证书的内网 HTTPS SSRF（Let's Encrypt DNS-01）**：即使强制 HTTPS + `tls.rootCertificates`，家庭实验室与企业内网普遍通过 DNS-01 为 `nas.myhome.com` / `argocd.corp.io` 签发真实公共根 CA 证书；仅靠公钥证书无法证明该域名没有指向 `192.168.x.x` / `10.x.x.x`。
3. **盲 TCP/443 + TLS ClientHello 探测信标**：即便 TLS 证书校验失败、零 HTTP 字节发出，路由器仍已向目标内网 IP:443 发起 TCP 握手，产生基于报错/时延的内网端口探测面。

---

## 2. 安全不变量（不可破坏）

1. **零 SSRF 防线退化（核心目标）**：任何情况下禁止向私网、回环、链路本地、保留段、云元数据及混合解析地址发起 TCP 连接；防 DNS Rebinding（单次解析钉死 IP，无二次解析）。
2. **完整保留 R05**：默认端口 `80/443`、无凭据 URL/Query、禁 `.local/.internal/.example` 等保留后缀、禁 HTTPS→HTTP 降级、每跳重定向先过 `validatePublicWebUrl` 与跨源 `authorizeRedirectHop`（拒批时 Origin B 收到 0 请求）。
3. **完整保留 R04**：`agentRuntimeWorker` 不读取/不接收含凭据的代理配置；不改变 [workerEnv.ts](../../apps/desktop/src/shared/workerEnv.ts) 最小环境变量白名单。
4. **正常网络零副作用**：非 Fake-IP 环境下仍仅走系统 `dns.lookup`，**不发任何第三方 DoH 请求**，零额外延迟与域名外泄。
5. **Fail-Closed**：DoH 解析失败、证书异常、返回非公网/混合/NXDOMAIN 时一律硬拒，绝不静默降级直连 `198.18.0.0/15`。

---

## 3. 候选方案对比

| 维度 | 方案 A（推荐）：Fake-IP 触发 → 独立公网 DoH 解析 → 钉死真实公网 IP 直连 | 方案 B（备选）：允许直连 `198.18.0.0/15` + 强制 HTTPS / 公共 CA / 人工审批或显式开关 | 方案 C（分阶段）：先落方案 A，仅按需二期追加受控方案 B |
|---|---|---|---|
| **明文 HTTP SSRF** | 对非 Split-Horizon 域名完全免疫（建连前即被 DoH 拦截，0 包出站）；Split-Horizon + `override-destination` 边界见 4.5 | 需硬禁 `http://` | 同 A（二期可选受控降级） |
| **内网 Let's Encrypt HTTPS（DNS-01）** | 对非 Split-Horizon 域名完全免疫（DoH 返私网或 NXDOMAIN 直接拒连）；若上游透明代理启用 L7 嗅探 `override-destination: true` 且目标为 Split-Horizon 域名，属代理信任边界（见 4.5） | **存在残余风险**（仅靠公共 CA 无法区分） | Phase 1 同 A |
| **内网 TCP/443 盲探测** | 对非 Split-Horizon 域名完全免疫（0 包发往 `198.18.x.x`）；Split-Horizon + `override-destination` 边界见 4.5 | **存在残余风险** | Phase 1 同 A |
| **兼容全流量 TUN / TPROXY Fake-IP 路由器** | **已实测通过**（国内外站点均 `200 OK`） | 通过 | Phase 1 通过 |
| **兼容 Fake-IP-only 分流 / 禁外网 DoH 企业网** | 不覆盖（Fail-Closed 给出清晰提示） | 覆盖（走代理自身 Fake-IP 路由） | Phase 2 按需覆盖 |
| **UX / 配置复杂度** | 零新开关、零 IPC 改动、`auto` 模式无额外弹窗 | 需新增设置开关或 `auto` 模式下强制弹窗降级 | Phase 1 极简 |

**推荐结论**：优先落地 **方案 A**（若 Astra 认可，直接作为终态或方案 C 的 Phase 1）。

---

## 4. 方案 A 详细设计

### 4.1 解析与连接流程

```text
validatePublicWebUrl(raw)        # 仍提前拒绝字面量 IP 198.18.0.1、非默认端口、凭据、保留 TLD
        │
        ▼
defaultTransportGet(url, signal)
  └─ createPublicLookup(expectedHost, signal, dohResolve)
        │
        ├─ 1. 系统 dns.lookup(host, { all: true })
        │     ├─ 全部通过 isPublicAddress() ──► 正常网络快路径，直接返回（0 DoH 请求）
        │     ├─ 含私网/回环/混合记录（非纯 Fake-IP）──► 立即 Fail-Closed 拒绝
        │     └─ 全部为 IPv4 且落入 198.18.0.0/15（且 isIP(host) === 0）
        │           │
        │           ▼
        ├─ 2. 触发公网 DoH（直连硬编码公网 IPv4，绕过路由器 UDP/53 劫持）
        │     顺序：1.1.1.1 (/dns-query) ──[仅 DohTransientError 切换]──► 8.8.8.8 (/resolve)
        │     ├─ 查 A 记录；若 Status=0 且无 A 记录，再查同解析器 AAAA 记录
        │     ├─ 权威否定 / 校验拒绝（DohRejectionError）──► 立即 Fail-Closed（不切下一解析器）
        │     ├─ Answer 中全部 A/AAAA 记录均先通过 isIP + isPublicAddress() 全量校验
        │     └─ 全部校验通过后，再去重并按上限 8 条截断 ──► 回调返回给 net.connect 钉死建连
        │
        ▼
3. Node http.get / https.get 使用上述已校验真实公网 IP 建立 TCP
   - 目标站 HTTPS 沿用现有证书策略（不覆盖 ca），TLS SNI 自动为 url.hostname，Host 头自动为 url.host
   - 无二次 DNS 查询（零 Rebinding）；允许已校验公网 IP 的 http:// 与 https://
   - R05 重定向循环每一跳重复上述 1–3 步
```

### 4.2 为什么 DoH 解析器仅选 `1.1.1.1` → `8.8.8.8`（不含 `223.5.5.5`）
本机在 ImmortalWrt Fake-IP（`192.168.50.1` 劫持 UDP/53）下的实测结果：
- `1.1.1.1`（`tls.rootCertificates` + `checkServerIdentity("1.1.1.1")` 通过）：
  - `www.google.com` → `142.251.154.119` → 直连 HTTPS `200 OK`（737 ms）
  - `github.com` → `172.182.252.133` → 直连 HTTPS `200 OK`（842 ms）
  - `www.douyin.com` → `163.181.246.195` 等 8 条公网 IP → 直连 HTTPS `200 OK`（1150 ms）
  - `127-0-0-1.nip.io` → `127.0.0.1` → 被 `isPublicAddress` 拦截，0 发包
- `8.8.8.8`（`tls.rootCertificates` + `checkServerIdentity("8.8.8.8")` 通过）：`example.com`、`www.douyin.com` 均返回真实公网 IP。
- **`223.5.5.5`（AliDNS）排除原因**：实测查询 `www.google.com` 返回 `157.240.7.20`（Meta/Facebook IP，上游 DNS 污染），会导致 HTTPS 证书失配或 HTTP 连向错误主机，因此**不纳入默认解析器列表**。

### 4.3 DoH 通道安全契约（防投毒 / 防 MITM / 防资源耗尽）
- **硬编码常量解析器**（不可由模型、URL 或环境变量指定）：
  - `{ ip: "1.1.1.1", path: "/dns-query" }`
  - `{ ip: "8.8.8.8", path: "/resolve" }`
- **纯 IPv4 字面量建连 + 严格公共根 CA 钉扎**：
  - 使用 `https.request({ host: resolver.ip, port: 443, agent: false, ca: [...tls.rootCertificates], rejectUnauthorized: true, checkServerIdentity: (_h, cert) => tls.checkServerIdentity(resolver.ip, cert), ... })`。
  - **不设置 `servername`**（遵循 RFC 6066 避免 IP SNI 与 Node `DEP0123` 警告），证书身份校验依靠 `checkServerIdentity(resolver.ip, cert)` 验证叶子证书的 IP SAN。
  - 显式传入 `ca: [...tls.rootCertificates]`，**完全忽略 `NODE_EXTRA_CA_CERTS` 与系统根证书库**，阻止任何本地/企业自签 CA 劫持 DoH 响应。
  - `agent: false`，不继承任何 `HTTP_PROXY`/`HTTPS_PROXY` 环境变量。
- **最小信息外发**：
  - 仅发送严格校验后的 ASCII 域名（`/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i`，≤ 253 字节，单 label ≤ 63 字节），且强制断言 `host.toLowerCase() === expectedHost.toLowerCase()`。
  - 零 Cookie、零路径、零查询串、零会话标识。
- **严格响应与取消边界**：
  - 仅接受 `statusCode === 200`（含 3xx 重定向、429、5xx 均视作瞬态故障）、`content-type` 为 `application/dns-json` 或 `application/json`、`res.complete === true`、UTF-8 `fatal: true` 解码、合法 JSON、`Status` 为整数、字节上限 **`16 KiB`**、禁止跟随重定向。
  - 单解析器超时 **`3500 ms`**，通过 `AbortSignal.any([signal, AbortSignal.timeout(3500)])` 联动外层单跳 `20 s` 超时与用户中止信号；中止立即销毁底层 Socket。必须区分外部 `signal.aborted`（绝不切换）与单解析器内部超时（`DohTransientError`，允许切换）。
  - 不做跨请求全局 DNS 缓存（避免引入陈旧记录 / Rebinding 状态复杂度）。
- **全量校验后截断**：
  - 遍历 `Answer` 数组中**所有**条目：凡 `type === 1`（A）或 `type === 28`（AAAA），无论是否超出 8 条上限、无论是否为当前查询族，均先验证 `data` 为字符串且 `isIP(addr) === entryFamily && isPublicAddress(addr)`；任一失败立即抛 `DohRejectionError`（禁止截断掩盖污染/私网记录）。
  - 全部条目通过后，才筛选 `expectedFamily`、去重并截断为最多 **`8`** 条（`MAX_DOH_ADDRESSES`）。

### 4.4 精确的 Fake-IP 判定与统一 DoH 失败切换规则
- **Fake-IP 触发条件**：使用独立 `BlockList` 匹配 `198.18.0.0/15`（替代当前正则 `/^198\.(18|19)\./`），并要求：
  - `isIP(host) === 0`（仅域名触发，URL 中的字面量 IP 仍在 `validatePublicWebUrl` 阶段拦截）；
  - `records.length > 0 && records.every((r) => r.family === 4 && fakeIpV4.check(r.address, "ipv4"))`；
  - **不豁免 IPv6 `fc00::/7`**（防止与内网 ULA 重叠）。
- **统一两层失败切换状态机**（无歧义、穷尽所有情况）：

| 分类 | 触发条件 | 动作 |
|---|---|---|
| **外部取消（Abort）** | 外部 `signal.aborted === true` | 立即抛出 `AbortError`（或 `signal.reason`），**不切换** |
| **立即拒绝（`DohRejectionError`）** | 主机名非法；`Status !== 0` 且非 `2`/`5`（含 `3 NXDOMAIN`、`1 FORMERR`、`4 NOTIMP` 及其他非零 RCODE）；`A` 与 `AAAA` 均为 `Status === 0` 空响应（权威 NODATA）；`Answer` 中任意 A/AAAA 记录非字符串 / 非法 IP / 族不匹配 / 非公网（含私网、回环、链路本地、`198.18.0.0/15`） | 立即抛出 `"无法解析为公开网络地址"`，**不切换** |
| **瞬态故障（`DohTransientError`）** | 网络/TLS 错误；单解析器 `3500 ms` 超时（且外部 `signal` 未中止）；HTTP 状态码 `!== 200`（含 3xx/429/5xx）；`Content-Type` 不符；`Content-Length` 或实收字节 `> 16 KiB`；流截断（`!res.complete`）；UTF-8 / JSON 解析失败；顶层响应非对象或 `Status` 非整数；`Answer` 非数组；`Status === 2`（`SERVFAIL`）或 `Status === 5`（`REFUSED`） | **允许切换**到下一个硬编码解析器（`1.1.1.1` → `8.8.8.8`） |
| **全部解析器瞬态耗尽** | `1.1.1.1` 与 `8.8.8.8` 均触发 `DohTransientError` | 抛出 `"域名解析到保留网段（Fake-IP），且公网 DoH 校验不可达，已拒绝连接"`（Fail-Closed） |

### 4.5 透明代理 `override-destination` 安全边界
- **非 Split-Horizon 场景（严格防线生效）**：对于 `127-0-0-1.nip.io`、纯内网域名、或公网 DNS 指向私网/保留段/NXDOMAIN 的域名，DoH 在宿主机发出**任何**目标 TCP / TLS ClientHello / HTTP 请求包之前即 Fail-Closed 拒绝；上游代理没有任何流量可供嗅探或改写。
- **Split-Horizon + `override-destination: true` 边界（显式声明）**：若域名在公网 DoH 返回真实公网 IP，但局域网路由器 DNS 将其覆写为内网 IP，且透明代理开启 L7 嗅探 `override-destination: true`（按 TLS SNI 或 HTTP `Host` 改写目的 IP），则即使客户端已钉死真实公网 IP，代理仍可能把该连接改写回内网 IP。这与**非 Fake-IP 网络**下存在 L7 嗅探透明代理属于同一上游信任边界，仅靠客户端 IP pinning 无法单独阻断；建议在路由器/代理侧通过 `fake-ip-filter` / `skip-domain` / 禁止代理回源私网地址规则收口。
- **DoH 通道防嗅探劫持**：DoH 请求直连硬编码 IPv4 字面量（`1.1.1.1` / `8.8.8.8`），**省略 TLS SNI**（`servername: undefined`），`Host` 头为纯 IP，`ca: [...tls.rootCertificates]` 钉扎公共根 CA 并以 `checkServerIdentity(resolver.ip, cert)` 校验 IP SAN，从根本上阻止代理按域名嗅探劫持 DoH 查询本身。

### 4.6 影响文件与边界
- **主要改动**：
  - [webFetch.ts](../../apps/desktop/src/workers/pi/webFetch.ts)：抽取 `resolvePublicViaDoH` 与 `createPublicLookup`，提供测试注入 seam（如 `FetchPublicTextOptions.resolvePublicAddresses` 或内部可注入依赖，保证单测零真实外网请求）。
  - [webFetch.test.ts](../../apps/desktop/test/webFetch.test.ts)：更新原有 `198.18.0.1` 用例并补齐下方全套安全反例测试。
- **明确不改**：
  - [packages/ipc-contract/](../../packages/ipc-contract/)（零契约变更）；
  - [workerEnv.ts](../../apps/desktop/src/shared/workerEnv.ts)（R04 零变更）；
  - [toolRiskPolicy.ts](../../apps/desktop/src/workers/pi/toolRiskPolicy.ts) / [navisApprovalExtension.ts](../../apps/desktop/src/workers/pi/navisApprovalExtension.ts)（R05 审批状态机零变更）；
  - [services/](../../services/)（Go sidecar 零变更）。
- （可选 UX 顺手优化，不涉及安全边界）：在 [CoworkTab.tsx](../../apps/desktop/src/renderer/src/components/settings/tabs/CoworkTab.tsx) 的「沙箱网络代理」描述文案里补一句说明其仅用于 Micro-VM，避免用户误以为切换直连能改变宿主机 `webfetch`。

---

## 5. 验证与对抗性测试计划

1. **单元测试（纯离线注入，0 真实外网请求）**：
   - **正常网络回归**：`dns.lookup` 返回公网 IP → 断言 DoH 解析器被调用 **0 次**，行为不变。
   - **非 Fake-IP 私有/混合拦截**：`[1.1.1.1, 127.0.0.1]`、`[198.18.0.1, 127.0.0.1]`、`[198.18.0.1, 1.1.1.1]`、`[fc00::1]` → 断言 DoH 被调用 **0 次**且立即拒绝。
   - **URL 字面量 Fake-IP**：`https://198.18.0.1/` → `validatePublicWebUrl` 预拒，DNS/DoH 均 **0 次**。
   - **Fake-IP → DoH 成功钉死（HTTPS 与 HTTP）**：`dns.lookup` 返 `198.18.5.15`，mock DoH 返 `["93.184.216.34"]` → 断言 `net.connect` / `lookup` 回调（`all: true` 与 `all: false`）收到真实公网 IP，目标站 HTTPS `options.ca === undefined`（沿用现有证书策略），`https://` 与 `http://` 均成功。
   - **全量校验后截断**：
     - 9 条公网 IPv4 + 第 10 条 `127.0.0.1` 或 `198.18.0.2` → 立即拒绝且不切备用解析器；
     - `type=A` 响应夹带 `type=28` 私网 IPv6（`::1`） → 立即拒绝且不切备用解析器；
     - 10 条合法公网 IPv4（含重复项） → 全量校验后去重并截断为 8 条。
   - **统一 DoH 失败切换矩阵**：
     - 立即拒绝（不切 `8.8.8.8`）：`Status: 3`（NXDOMAIN）、`Status: 1`（FORMERR）、`Status: 4`（NOTIMP）、其他非零 RCODE、权威 NODATA（`A` 与 `AAAA` 均为 `Status: 0` 空响应）、私网/保留 IP（`127.0.0.1`、`192.168.50.1`、`169.254.169.254`、`198.18.0.2`）；
     - 瞬态切换（`1.1.1.1` → `8.8.8.8`）：`Status: 2`（SERVFAIL）、`Status: 5`（REFUSED）、HTTP 502/429/302、错误 `Content-Type`、超 16 KiB、截断流（`complete: false`）、非法 UTF-8 / JSON、Socket 错误、单解析器超时（外部 `signal` 未中止）、`A` 空 + `AAAA` 瞬态故障；主备均故障抛含 `Fake-IP` 的 Fail-Closed 错误；
     - 外部 `AbortSignal` 中止 → 立即抛 `AbortError`，不切 `8.8.8.8`。
   - **IPv6-only DoH**：`type=A` 返回 `Status=0` 空 Answer → 自动查同解析器 `type=AAAA` 并通过 `globalV6 && !blocked` 校验；返回 `fc00::1` 或 `::1` 则拒绝不切换。
   - **`override-destination` 安全边界验证**：
     - 断言真实 `defaultQueryDohJson` 发起的 `https.request`：`host === "1.1.1.1"`、`port === 443`、`servername === undefined`、`headers.Host === "1.1.1.1"`、`agent === false`、`rejectUnauthorized === true`、`ca` 等于 `[...rootCertificates]`，且 `checkServerIdentity` 通过 `tls.checkServerIdentity("1.1.1.1", cert)` 拒绝不匹配证书；
     - 非 Split-Horizon 域名（`127-0-0-1.nip.io` / NXDOMAIN）在 Fake-IP 环境下触发拒绝时，断言 0 次 TCP `connect`/`secureConnect` 事件、`remoteAddress === undefined`、`localAddress === undefined`、`bytesWritten - writableLength === 0`（Node `TLSSocket` 中 `bytesWritten` 含未发出的 JS 缓冲 `writableLength`，差值为 0 证明 0 字节刷入 OS 套接字）、`bytesRead === 0`、`connecting === false`、`destroyed === true`、`readyState === "closed"`。
   - **取消与超时**：`AbortSignal` 触发时立即中断在途 DoH 请求，无泄漏句柄。
   - **R05 跨源重定向 + `controlledWebCommand` 联动**：Fake-IP 环境下 `a.example.com → b.example.com` 仍严格执行逐跳 `authorizeRedirectHop`（拒绝时 Origin B 收到 0 HTTP 请求且 0 DoH 请求）。
2. **本机实测验收**：
   - 运行 `npm run test --workspace @navis/desktop -- test/webFetch.test.ts test/piPhase0Core.test.ts` 与 `npm run check`；
   - 在当前 ImmortalWrt Fake-IP 网络下对 `https://example.com/`、`http://example.com/`、`https://github.com/robots.txt`、`https://www.douyin.com/robots.txt` 与 `https://127-0-0-1.nip.io/`、`http://127-0-0-1.nip.io/` 做端到端实测验证（前四个成功、后两个被拦截）。

---

## 6. 审核裁决记录

1. **范围取舍**：已锁定 **方案 A**，暂不引入直连 `198.18.0.0/15` 的方案 B。
2. **目标站 HTTPS 证书策略**：已锁定沿用现有证书策略（不覆盖目标站 `ca`）；DoH 查询通道强制 `ca: [...tls.rootCertificates]` + `checkServerIdentity(resolver.ip, cert)`。
3. **Fake-IP 触发路径下的 `http://`**：已锁定允许经过 DoH 公网 IP 校验的 `http://`（与正常公网 DNS 路径一致）。
