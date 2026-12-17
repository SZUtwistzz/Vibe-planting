# relay

ESP32 与 Grok bot 之间唯一的数据中心，同时提供网页控制台。只用 Python 3 标准库，服务器上不需要 pip。接口见 `docs/architecture.md`，设计取舍见 ADR-0005、ADR-0006。

| 文件 | 作用 |
|---|---|
| `relay.py` | 服务本体（v0.3） |
| `anomaly.py` | 异常检测（ADR-0006），被 `relay.py` 导入，同进程运行 |
| `web/dist/` | 网页控制台的构建产物（源码在仓库根目录 `web/`） |
| `dashboard.html` | 旧测试工作台，现在在 `/dash/legacy` |
| `hash_password.py` | 生成二级密码哈希 |
| `e2e_check.py` | 链路自检 |
| `tests/` | 单元测试：`python3 -m unittest discover -s relay/tests` |

## 首次部署（Ubuntu 服务器）
```bash
mkdir -p ~/vibe-relay && cd ~/vibe-relay
# 拷过来：relay.py、anomaly.py、dashboard.html、hash_password.py、e2e_check.py、vibe-relay.service、.env.example、整个 web/dist/
cp .env.example .env   # 填两个随机 token，chmod 600 .env
sudo cp vibe-relay.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now vibe-relay
journalctl -u vibe-relay -f
```
数据在 `RELAY_DATA_DIR`（SQLite `relay.db`、`archive.db` 和 `photos/`）。

## 从 v0.1/v0.2 升级到 v0.3
> **T0 稳定之前不要升级。** 升级只在 young 明确同意后做。

顺序很重要：
1. **先停掉独立的异常检测服务**（如果服务器上有）：v0.3 已经在 relay 进程里跑 `AnomalyWatcher`，两边同时跑会重复叫醒主控 bot。
   ```bash
   sudo systemctl disable --now vibe-anomaly
   systemctl is-active vibe-anomaly   # 应该输出 inactive
   ```
   `.env` 里的 `GROK_WEBHOOK_URL`、`GROK_WEBHOOK_KEY` 保留，v0.3 直接读它们。
2. 备份：`cp ~/vibe-relay/relay.py ~/vibe-relay/relay.py.v02.bak && cp ~/vibe-relay/data/relay.db ~/vibe-relay/relay.db.bak`（路径按 `RELAY_DATA_DIR` 调整）。
3. 拷新文件：`relay.py`、`anomaly.py`、`hash_password.py`、`web/dist/`（整个目录覆盖）。
4. 设置二级密码（见下一节），把 `DASH_ADMIN_PASSWORD_HASH=...` 写进 `.env`。按需加 `RELAY_T0=2026-12-17T..+08:00`（T0 的北京时间，控制台的 Day N 从这里算）。
5. `sudo systemctl restart vibe-relay`，然后检查：
   ```bash
   curl -s http://127.0.0.1:8000/health          # web_dist: true, admin_configured: true
   curl -s http://127.0.0.1:8000/api/public/state | head -c 300
   python3 e2e_check.py http://127.0.0.1:8000 <device_token> <bot_token>
   ```
   第一次启动会自动迁移数据库（加 `events` 表和 `ts_ms` 列），旧数据不丢。
6. 让主控 bot（vibe-planting主控）用 `plan-set` 写一份**真实**计划，覆盖掉测试时留下的 e2e 计划。
7. 最后才烧固件 `firmware/vibe_main` v0.2：它一联网就拉计划并开始执行，所以第 6 步必须先做。

e2e 自检会写入一条测试计划、测试命令和一张假照片（`src: e2e`），正式运行期间不要跑。

## 二级密码（控制台人工接管）
```bash
cd ~/vibe-relay && python3 hash_password.py    # 输入两次，至少 10 位
# 输出一行 DASH_ADMIN_PASSWORD_HASH=pbkdf2_sha256$600000$...，整行追加到 .env
sudo systemctl restart vibe-relay
```
- 只存加盐哈希，明文密码不进服务器、不进仓库。换密码就重新生成一行替换。
- 不设这一项时控制台只读，"人工接管"按钮显示"服务器未设置二级密码"。
- 解锁 30 分钟无操作自动锁回（`DASH_SESSION_IDLE_MIN` 可改）。输错 5 次锁 15 分钟。
- 每条人工命令记为"人类干预"（`source: human`），控制台右上角显示总次数。

## 网页控制台
- `http://<服务器>:8000/dash/`：任务控制台（孪生、看板、日志、照片免登录；控制要二级密码）。
- `http://<服务器>:8000/dash/?mock=1`：10 天模拟数据（演示用，页面会标"模拟数据"，不读真实设备）。
- `http://<服务器>:8000/dash/legacy`：旧测试工作台（要 bot token）。

**更新前端**：在本地 `cd web && npm ci && npm run build`（产物写到 `relay/web/dist`），提交后把 `relay/web/dist/` 整个拷到服务器 `~/vibe-relay/web/dist/`，不用重启 relay（index 不缓存，资源文件名带哈希）。

**回滚到旧控制台**：把服务器上的 `~/vibe-relay/web/dist` 改名（`mv web/dist web/dist.off`）即可，`/dash` 会自动退回旧工作台；旧版一直可以在 `/dash/legacy` 打开。回滚整个 relay：恢复第 2 步的 `relay.py.v02.bak` 并重启（v0.3 加的表和列旧版会忽略）。

## 明文 HTTP 的风险和上 HTTPS
现在是 `http://IP:8000`，二级密码、会话 cookie、两个 token 都是明文传输，同一网络里的人能抓到。课堂演示前建议上 HTTPS（需要一个域名指向服务器）。以下步骤只是说明，**这个 PR 没有改服务器**：

Caddy（最省事，自动申请证书）：
```bash
sudo apt install -y caddy
echo 'vibe.example.com {
  reverse_proxy 127.0.0.1:8000
}' | sudo tee /etc/caddy/Caddyfile
sudo systemctl reload caddy
```
nginx + certbot：
```nginx
server {
  server_name vibe.example.com;
  location / { proxy_pass http://127.0.0.1:8000; proxy_set_header X-Forwarded-For $remote_addr; }
}
```
然后 `sudo certbot --nginx -d vibe.example.com`。

上了 HTTPS 之后：`.env` 加 `DASH_COOKIE_SECURE=1`；腾讯云防火墙关掉 8000 端口对外（只留 80/443）；ESP32 `secrets.h` 和 bot 的 `RELAY_BASE` 改成新地址（ESP32 走 HTTPS 需要再验证内存和证书，没验证前可以保留 8000 给设备、只在防火墙限制来源）。
