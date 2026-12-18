#!/usr/bin/env python3
"""Vibe planting 最小 relay：ESP32 与 Grok bot 之间唯一的数据中心。

只用 Python 标准库（http.server + sqlite3），服务器上不用 pip。
配置从环境变量读（systemd 用 EnvironmentFile=.env）：
  RELAY_PORT          默认 8000
  RELAY_DATA_DIR      默认 ./data（SQLite 和照片放这里）
  RELAY_DEVICE_TOKEN  ESP32 用
  RELAY_BOT_TOKEN     Grok bot 用
请求头：Authorization: Bearer <token>
"""
import json
import os
import re
import sqlite3
import threading
import time
import traceback
from contextlib import contextmanager
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

PORT = int(os.environ.get("RELAY_PORT", "8000"))
DATA_DIR = Path(os.environ.get("RELAY_DATA_DIR", "./data")).resolve()
DEVICE_TOKEN = os.environ.get("RELAY_DEVICE_TOKEN", "")
BOT_TOKEN = os.environ.get("RELAY_BOT_TOKEN", "")
MAX_JSON = 64 * 1024
MAX_PHOTO = 2 * 1024 * 1024
PHOTO_DIR = DATA_DIR / "photos"

DB_LOCK = threading.Lock()


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


@contextmanager
def db():
    """提交（或出错回滚）后立刻关闭。sqlite3 自己的 with 不关连接，会一直占着文件句柄。"""
    conn = sqlite3.connect(DATA_DIR / "relay.db", check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def init_db():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    PHOTO_DIR.mkdir(parents=True, exist_ok=True)
    with DB_LOCK, db() as c:
        c.executescript(
            """
            CREATE TABLE IF NOT EXISTS telemetry(id INTEGER PRIMARY KEY, ts TEXT, body TEXT);
            CREATE TABLE IF NOT EXISTS photos(id INTEGER PRIMARY KEY, ts TEXT, name TEXT, bytes INTEGER);
            CREATE TABLE IF NOT EXISTS plans(version INTEGER PRIMARY KEY, ts TEXT, body TEXT);
            CREATE TABLE IF NOT EXISTS commands(
                id INTEGER PRIMARY KEY, ts TEXT, body TEXT,
                status TEXT DEFAULT 'pending', delivered_ts TEXT, ack_ts TEXT, result TEXT);
            CREATE TABLE IF NOT EXISTS logs(id INTEGER PRIMARY KEY, ts TEXT, body TEXT);
            """
        )


def q(sql, args=(), one=False):
    with DB_LOCK, db() as c:
        cur = c.execute(sql, args)
        rows = cur.fetchall()
        return (rows[0] if rows else None) if one else rows


def ex(sql, args=()):
    with DB_LOCK, db() as c:
        return c.execute(sql, args).lastrowid


def latest_plan():
    r = q("SELECT version, ts, body FROM plans ORDER BY version DESC LIMIT 1", one=True)
    if not r:
        return {"version": 0, "ts": None, "plan": None}
    return {"version": r["version"], "ts": r["ts"], "plan": json.loads(r["body"])}


def cmd_dict(r):
    return {
        "id": r["id"], "ts": r["ts"], "command": json.loads(r["body"]), "status": r["status"],
        "delivered_ts": r["delivered_ts"], "ack_ts": r["ack_ts"],
        "result": json.loads(r["result"]) if r["result"] else None,
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "vibe-relay/0.2"
    timeout = 30   # 手机网络断掉的半开连接到点释放，不然线程和句柄越积越多

    # ---------- helpers ----------
    def send_json(self, code, obj):
        data = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def role(self):
        auth = self.headers.get("Authorization", "")
        tok = auth[7:] if auth.startswith("Bearer ") else ""
        if tok and DEVICE_TOKEN and tok == DEVICE_TOKEN:
            return "device"
        if tok and BOT_TOKEN and tok == BOT_TOKEN:
            return "bot"
        return None

    def need(self, *roles):
        r = self.role()
        if r in roles:
            return r
        self.send_json(401, {"error": "unauthorized"})
        return None

    def body(self, limit):
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            self.send_json(413, {"error": "too large", "limit": limit})
            return None
        data = self.rfile.read(n) if n else b""
        if len(data) < n:            # 设备传到一半断了：不能把半截照片存下来
            self.close_connection = True
            self.send_json(400, {"error": "incomplete body", "got": len(data), "expected": n})
            return None
        return data

    def json_body(self):
        raw = self.body(MAX_JSON)
        if raw is None:
            return None
        try:
            obj = json.loads(raw or b"{}")
        except ValueError:
            self.send_json(400, {"error": "bad json"})
            return None
        if not isinstance(obj, dict):
            self.send_json(400, {"error": "json object expected"})
            return None
        return obj

    def log_message(self, fmt, *args):
        print(f"{now_iso()} {self.client_address[0]} {fmt % args}", flush=True)

    def handle_route(self, fn):
        """出错时回 500 并把原因打进日志，而不是直接断开连接。"""
        try:
            fn()
        except (ConnectionError, TimeoutError):
            raise
        except Exception as e:
            traceback.print_exc()
            self.send_json(500, {"error": f"internal: {type(e).__name__}"})

    def do_GET(self):
        self.handle_route(self.route_get)

    def do_POST(self):
        self.handle_route(self.route_post)

    def do_PUT(self):
        self.handle_route(self.route_put)

    # ---------- routes ----------
    def route_get(self):
        u = urlparse(self.path)
        p, qs = u.path, parse_qs(u.query)
        if p in ("/", "/dash"):
            data = (Path(__file__).resolve().parent / "dashboard.html").read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(data)
            return
        if p == "/health":
            return self.send_json(200, {"ok": True, "ts": now_iso()})
        if p == "/api/plan":
            if self.need("device", "bot"):
                self.send_json(200, latest_plan())
            return
        if p == "/api/command/next":
            if not self.need("device"):
                return
            with DB_LOCK, db() as c:
                r = c.execute("SELECT * FROM commands WHERE status='pending' ORDER BY id LIMIT 1").fetchone()
                if r:
                    c.execute("UPDATE commands SET status='delivered', delivered_ts=? WHERE id=?", (now_iso(), r["id"]))
            if not r:
                return self.send_json(200, {"command": None})
            return self.send_json(200, {"id": r["id"], "command": json.loads(r["body"])})
        if p == "/api/state":
            if not self.need("bot"):
                return
            t = q("SELECT ts, body FROM telemetry ORDER BY id DESC LIMIT 1", one=True)
            ph = q("SELECT ts, name, bytes FROM photos ORDER BY id DESC LIMIT 1", one=True)
            cmds = q("SELECT * FROM commands ORDER BY id DESC LIMIT 10")
            return self.send_json(200, {
                "server_ts": now_iso(),
                "telemetry": {"ts": t["ts"], **json.loads(t["body"])} if t else None,
                "photo": {"ts": ph["ts"], "url": f"/api/photos/{ph['name']}", "bytes": ph["bytes"]} if ph else None,
                "plan": latest_plan(),
                "recent_commands": [cmd_dict(r) for r in cmds],
            })
        if p == "/api/telemetry":
            if not self.need("bot"):
                return
            limit = min(int(qs.get("limit", ["100"])[0]), 2000)
            rows = q("SELECT ts, body FROM telemetry ORDER BY id DESC LIMIT ?", (limit,))
            return self.send_json(200, [{"ts": r["ts"], **json.loads(r["body"])} for r in rows])
        if p == "/api/photos":
            if not self.need("bot"):
                return
            rows = q("SELECT ts, name, bytes FROM photos ORDER BY id DESC LIMIT 50")
            return self.send_json(200, [{"ts": r["ts"], "url": f"/api/photos/{r['name']}", "bytes": r["bytes"]} for r in rows])
        m = re.fullmatch(r"/api/photos/(latest|[0-9TZ_-]+\.jpg)", p)
        if m:
            if not self.need("bot"):
                return
            name = m.group(1)
            if name == "latest":
                r = q("SELECT name FROM photos ORDER BY id DESC LIMIT 1", one=True)
                if not r:
                    return self.send_json(404, {"error": "no photo"})
                name = r["name"]
            f = PHOTO_DIR / name
            if not f.is_file():
                return self.send_json(404, {"error": "not found"})
            data = f.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if p == "/api/log":
            if not self.need("bot"):
                return
            rows = q("SELECT ts, body FROM logs ORDER BY id DESC LIMIT 100")
            return self.send_json(200, [{"ts": r["ts"], **json.loads(r["body"])} for r in rows])
        self.send_json(404, {"error": "not found"})

    def route_post(self):
        p = urlparse(self.path).path
        if p == "/api/telemetry":
            if not self.need("device"):
                return
            obj = self.json_body()
            if obj is None:
                return
            i = ex("INSERT INTO telemetry(ts, body) VALUES(?, ?)", (now_iso(), json.dumps(obj)))
            return self.send_json(200, {"ok": True, "id": i, "plan_version": latest_plan()["version"]})
        if p == "/api/photo":
            if not self.need("device"):
                return
            data = self.body(MAX_PHOTO)
            if data is None:
                return
            if not data.startswith(b"\xff\xd8"):
                return self.send_json(400, {"error": "jpeg expected"})
            name = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S_%fZ") + ".jpg"
            (PHOTO_DIR / name).write_bytes(data)
            ex("INSERT INTO photos(ts, name, bytes) VALUES(?, ?, ?)", (now_iso(), name, len(data)))
            return self.send_json(200, {"ok": True, "url": f"/api/photos/{name}", "bytes": len(data)})
        if p == "/api/command":
            if not self.need("bot"):
                return
            obj = self.json_body()
            if obj is None:
                return
            if not isinstance(obj.get("action"), str):
                return self.send_json(400, {"error": "field 'action' required"})
            i = ex("INSERT INTO commands(ts, body) VALUES(?, ?)", (now_iso(), json.dumps(obj)))
            return self.send_json(200, {"ok": True, "id": i})
        m = re.fullmatch(r"/api/command/(\d+)/ack", p)
        if m:
            if not self.need("device"):
                return
            obj = self.json_body()
            if obj is None:
                return
            with DB_LOCK, db() as c:
                n = c.execute("UPDATE commands SET status=?, ack_ts=?, result=? WHERE id=?",
                              ("done" if obj.get("ok", True) else "failed", now_iso(), json.dumps(obj), int(m.group(1)))).rowcount
            return self.send_json(200 if n else 404, {"ok": bool(n)})
        if p == "/api/log":
            if not self.need("bot"):
                return
            obj = self.json_body()
            if obj is None:
                return
            i = ex("INSERT INTO logs(ts, body) VALUES(?, ?)", (now_iso(), json.dumps(obj)))
            return self.send_json(200, {"ok": True, "id": i})
        self.send_json(404, {"error": "not found"})

    def route_put(self):
        if urlparse(self.path).path != "/api/plan":
            return self.send_json(404, {"error": "not found"})
        if not self.need("bot"):
            return
        obj = self.json_body()
        if obj is None:
            return
        with DB_LOCK, db() as c:
            v = (c.execute("SELECT COALESCE(MAX(version), 0) FROM plans").fetchone()[0]) + 1
            c.execute("INSERT INTO plans(version, ts, body) VALUES(?, ?, ?)", (v, now_iso(), json.dumps(obj)))
        self.send_json(200, {"ok": True, "version": v})


def main():
    if not DEVICE_TOKEN or not BOT_TOKEN:
        raise SystemExit("RELAY_DEVICE_TOKEN 和 RELAY_BOT_TOKEN 都必须设置（见 .env.example）")
    init_db()
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print(f"{now_iso()} vibe-relay listening on :{PORT}, data={DATA_DIR}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
