# relay

ESP32 与 Grok bot 之间唯一的数据中心。只用 Python 3 标准库，服务器上不需要 pip。接口见 `docs/architecture.md`。

## 部署（Ubuntu 服务器）
```bash
mkdir -p ~/vibe-relay && cd ~/vibe-relay
# 把 relay.py、vibe-relay.service、.env.example 拷过来
cp .env.example .env   # 填两个随机 token，chmod 600 .env
sudo cp vibe-relay.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now vibe-relay
journalctl -u vibe-relay -f
```
数据在 `RELAY_DATA_DIR`（SQLite `relay.db` + `photos/`）。

## 自检
```bash
python3 e2e_check.py http://127.0.0.1:8000 <device_token> <bot_token>
```
自检会写入一条测试计划、测试命令和一张假照片（`src: e2e`）。
