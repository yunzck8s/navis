# #3 本地鉴权 WebSocket 数据面 + xterm.js 终端流

- **Issue**：https://github.com/yunzck8s/navis/issues/3
- **分支**：`feat/3-data-plane`（叠在 #2 分支之上，#2 合并后改基 main）

## 步骤

- [x] `internal/transport`：仅监听 `127.0.0.1:0`，256-bit 随机 sessionToken（常量时间比较），握手校验 Token（query 参数，浏览器无法给 WS 设自定义头）+ Origin 白名单 → 验证：Go 测试覆盖缺失/错误 Token(401)、外部与仿冒 Origin(403)、loopback 监听
- [x] 演示流 `/ws/demo/logs?lines=N`：模拟 `kubectl logs -f`，~64 KiB 批量二进制帧 → 验证：测试收到恰好 50,000 行且全部为 binary 帧
- [x] `TransportService.DataPlane()` 私有 Binding 下发 `{baseUrl, token}`；前端 `lib/ws-client.ts`（`binaryType = arraybuffer`） → 验证：数据面不经过 Wails JSON/Base64
- [x] `LogStreamPane`：xterm.js + WebGL addon（失败回落 DOM 渲染）+ fit → 验证：生产二进制与 `wails3 dev` 中均实测 5 万行推送完成

## 评审与结果记录

- 实测（Windows 11 26H2）：生产包 50,000 行 / 4.9 MB / 0.23 s；`wails3 dev` 0.22 s；Go 进程工作集约 50 MB。
- 踩坑：`wails3 dev` 下 Origin 为 `wails.localhost:<vite端口>`，初版白名单只含 `wails.localhost` 导致 1006；已加 `wails.localhost:*` 并补测试。握手被拒时记录日志便于排查。
- 帧率/内存的系统化压测（20 标签、macOS WKWebView、CJK IME）属于 #4。
