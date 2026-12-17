# ADR-0005 网页控制台：公开只读 + 二级密码接管，统一事件日志，前端静态产物由 relay 直接提供

- 状态：提议（代码和测试已完成，等 young 确认后部署）
- 日期：2026-12-17
- 提出人：young

## 背景
原来的 `/dash` 是 T0 前的测试工作台：要输入 bot token 才能看，能直接浇水开灯，没有日志中心。课堂 Demo 和团队日常需要一个"任务控制中心"：任何人打开就能看数字孪生、数据、日志和照片；人工操作要难开、要留痕，因为本项目的目标是"T0 后 100% 无人干预"，每一次人类干预都要能被数出来。

## 决定
1. **访问分两级**
   - 只读（孪生、看板、日志、照片、计划、命令状态）免登录，走新的 `/api/public/*`。这些接口只返回白名单字段，事件详情统一过 `scrub()`，不出现 token、密码哈希、IP、WiFi 名。
   - 控制默认锁定（"观察模式 · AI 自主运行中"）。用**二级密码**解锁，不用 token。服务器只存加盐哈希 `DASH_ADMIN_PASSWORD_HASH`（PBKDF2-SHA256，60 万次），用 `relay/hash_password.py` 生成。
   - 解锁后发 HttpOnly + SameSite=Strict 的会话 cookie（只在 `/api/admin` 路径下发送），30 分钟无操作过期。管理接口还要求请求头 `X-Vibe-Admin: 1`，跨站表单带不了这个头。
   - 输错限流：同一来源 15 分钟内 5 次、全局 20 次，超过锁 15 分钟。
   - 每条人工命令 `source: human`，写 `human.command` 事件；`/api/public/state.human_interventions` 给出总次数（T0 之后，不含加水和重烧固件）。
   - 原有 device / bot token 接口完全不变。
2. **统一事件表** `events(ts_ms, source, level, type, summary, detail)`，source 为 `server / bot / esp / human`。
   - server：启动/停止、每个非公开 API 请求、鉴权失败、异常、磁盘和库大小、遥测断档和恢复、异常检测（ADR-0006 的 `anomaly.*`）。
   - bot：`/api/log` 的每条决策同步成 `bot.<kind>`，每次读写都有 `http.request`。
   - esp：固件 v0.2 主动上报（开机原因、WiFi 断连、计划应用、浇水、上限触发、补传完成等），relay 也从遥测里推导（重启、灯状态变化、相机掉线）。
   - 调试级事件保留 14 天，之后移到 `archive.db`，主库保持小而快。
3. **固件 v0.2 执行计划 + 掉线缓存补传**：计划存 NVS，掉线照常执行；遥测写 LittleFS，恢复后经 `POST /api/telemetry/batch` 补传；计划里的浇水和即时命令一样按 `seconds`（或 `ml`）执行，都经过 `runPump`，硬上限按 ADR-0007（单次 30 s、每日 60 s）。
4. **前端**：Vite + TypeScript + React + R3F（three.js）+ uPlot。构建产物提交到 `relay/web/dist`，relay 用标准库直接提供（带 MIME、gzip、长缓存）。所有字体和脚本都在本地，不依赖国外 CDN。数据只轮询，不用 SSE/WebSocket（标准库实现简单、断线自愈）。
5. 旧工作台保留在 `/dash/legacy`，dist 缺失时 `/dash` 自动退回旧版。

## 备选方案及为什么不选
| 选项 | 为什么不选 |
|---|---|
| 控制也用 bot token 登录 | token 会被复制到浏览器，泄露后 bot 的权限一起丢；也分不清"人"和"bot" |
| 只读页也要登录 | 课堂 Demo 和队友查看都要先发密码，麻烦；只读数据本身不敏感 |
| 前端放 CDN / 单独的 Node 服务 | 国内访问国外 CDN 不稳定；多一个进程多一个故障点 |
| SSE 推送 | ThreadingHTTPServer 长连接会占线程；2–10 s 轮询对种植数据足够 |
| 用 GLTF 模型做孪生 | 尺寸要和 `hardware/` 一致、随实测调整；代码按毫米参数生成更好改 |

## 后果
- 服务器 `.env` 多一个 `DASH_ADMIN_PASSWORD_HASH`（不配就不能解锁，只读照常）。
- 现在是明文 HTTP：二级密码和会话 cookie 在网络上可被嗅探。上 HTTPS 的步骤见 `relay/README.md`，上了以后设 `DASH_COOKIE_SECURE=1`。
- 部署顺序有要求：先 relay v0.3，再让主控 bot 写一份真实计划，最后烧固件 v0.2（固件一上电就会执行 relay 里的计划）。
- 孪生里的苗是示意，长势以相机照片为准；水箱液位、充电宝电量没有传感器，页面显示"未接入"，不做估算。
- 前端改动后要在 `web/` 里 `npm run build` 再提交 `relay/web/dist`。
