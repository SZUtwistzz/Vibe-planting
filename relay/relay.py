#!/usr/bin/env python3
"""Vibe planting relay：ESP32 与 Grok bot 之间唯一的数据中心，同时提供公开只读控制台。

只用 Python 标准库（http.server + sqlite3），服务器上不用 pip。
配置从环境变量读（systemd 用 EnvironmentFile=.env），完整列表见 .env.example：
  RELAY_PORT                 默认 8000
  RELAY_DATA_DIR             默认 ./data（SQLite、归档库和照片放这里）
  RELAY_DEVICE_TOKEN         ESP32 用
  RELAY_BOT_TOKEN            Grok bot 用
  DASH_ADMIN_PASSWORD_HASH   控制台二级密码的加盐哈希（hash_password.py 生成），不设则不能解锁控制
请求头：Authorization: Bearer <token>。/api/public/* 和 /dash 不需要 token。
接口表见 docs/architecture.md，设计取舍见 docs/decisions/0005-dashboard-console.md。
"""
import base64
import gzip
import hashlib
import hmac
import json
import mimetypes
import os
import re
import secrets
import shutil
import signal
import sqlite3
import sys
import threading
import time
import traceback
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
from anomaly import AnomalyWatcher, light_should_be_on  # noqa: E402  ADR-0006

VERSION = "0.3"
HERE = Path(__file__).resolve().parent
PORT = int(os.environ.get("RELAY_PORT", "8000"))
DATA_DIR = Path(os.environ.get("RELAY_DATA_DIR", "./data")).resolve()
DEVICE_TOKEN = os.environ.get("RELAY_DEVICE_TOKEN", "")
BOT_TOKEN = os.environ.get("RELAY_BOT_TOKEN", "")
ADMIN_HASH = os.environ.get("DASH_ADMIN_PASSWORD_HASH", "")
WEB_DIST = Path(os.environ.get("RELAY_WEB_DIST", str(HERE / "web" / "dist"))).resolve()
T0 = os.environ.get("RELAY_T0", "2026-12-17T00:00:00+08:00")
STALE_S = int(os.environ.get("RELAY_STALE_S", "180"))            # 超过这么久没收到遥测 = 断档
SESSION_IDLE_S = int(os.environ.get("DASH_SESSION_IDLE_MIN", "30")) * 60
HOUSEKEEPING_S = float(os.environ.get("RELAY_HOUSEKEEPING_S", "15"))
EVENTS_HOT_DAYS = int(os.environ.get("RELAY_EVENTS_HOT_DAYS", "14"))  # debug 事件超过这么多天移到归档库
MAX_JSON = 64 * 1024
MAX_BATCH_JSON = 512 * 1024
MAX_PHOTO = 2 * 1024 * 1024
PHOTO_DIR = DATA_DIR / "photos"
CST = timezone(timedelta(hours=8))

# 固件没上报上限时的兜底值，必须与 firmware/smoke_test/config.h 一致；界面上会标"未经设备确认"。
DEFAULT_CAPS = {"run_ms": 30000, "day_ms": 60000, "flow_ml_s": 5.0}   # 固件 config.h（ADR-0007）

DB_LOCK = threading.Lock()
STARTED_MS = int(time.time() * 1000)
LEVELS = ("debug", "info", "warn", "error")
SOURCES = ("server", "bot", "esp", "human")
SENSITIVE_KEYS = {"token", "password", "secret", "authorization", "cookie", "ip", "client_ip",
                  "hash", "ssid", "bssid", "pass", "device_token", "bot_token"}
TELEMETRY_FIELDS = ("temp_c", "rh_pct", "lux", "soil1_raw", "soil2_raw", "soil1_pct", "soil2_pct",
                    "rssi", "light_on", "pump_today_ms", "uptime_s", "heap", "plan_version")


def now_ms():
    return int(time.time() * 1000)


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def ms_to_iso(ms):
    return datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat(timespec="seconds")


def cst_day_start_ms(ms=None):
    d = datetime.fromtimestamp((ms or now_ms()) / 1000, CST)
    return int(d.replace(hour=0, minute=0, second=0, microsecond=0).timestamp() * 1000)


@contextmanager
def db(path=None):
    """提交（或出错回滚）后立刻关闭。sqlite3 自己的 with 不关连接，会一直占着文件句柄。"""
    conn = sqlite3.connect(path or (DATA_DIR / "relay.db"), check_same_thread=False, timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def columns(c, table):
    return {r[1] for r in c.execute(f"PRAGMA table_info({table})")}


def init_db():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    PHOTO_DIR.mkdir(parents=True, exist_ok=True)
    with DB_LOCK, db() as c:
        c.execute("PRAGMA journal_mode=WAL")
        c.executescript(
            """
            CREATE TABLE IF NOT EXISTS telemetry(id INTEGER PRIMARY KEY, ts TEXT, body TEXT);
            CREATE TABLE IF NOT EXISTS photos(id INTEGER PRIMARY KEY, ts TEXT, name TEXT, bytes INTEGER);
            CREATE TABLE IF NOT EXISTS plans(version INTEGER PRIMARY KEY, ts TEXT, body TEXT);
            CREATE TABLE IF NOT EXISTS commands(
                id INTEGER PRIMARY KEY, ts TEXT, body TEXT,
                status TEXT DEFAULT 'pending', delivered_ts TEXT, ack_ts TEXT, result TEXT);
            CREATE TABLE IF NOT EXISTS logs(id INTEGER PRIMARY KEY, ts TEXT, body TEXT);
            CREATE TABLE IF NOT EXISTS events(
                id INTEGER PRIMARY KEY, ts_ms INTEGER NOT NULL, source TEXT NOT NULL,
                level TEXT NOT NULL, type TEXT NOT NULL, summary TEXT, detail TEXT);
            """
        )
        # v0.3 迁移：给旧表补毫秒时间列（时间范围查询走索引），命令补来源列。旧数据就地回填。
        for table in ("telemetry", "photos", "logs", "commands"):
            if "ts_ms" not in columns(c, table):
                c.execute(f"ALTER TABLE {table} ADD COLUMN ts_ms INTEGER")
                c.execute(f"UPDATE {table} SET ts_ms = CAST(strftime('%s', ts) AS INTEGER) * 1000 WHERE ts_ms IS NULL")
        if "source" not in columns(c, "commands"):
            c.execute("ALTER TABLE commands ADD COLUMN source TEXT")
            c.execute("UPDATE commands SET source = CASE WHEN json_extract(body, '$.source') = 'dashboard' "
                      "THEN 'human' ELSE 'bot' END WHERE source IS NULL")
        c.executescript(
            """
            CREATE INDEX IF NOT EXISTS ix_telemetry_ts ON telemetry(ts_ms);
            CREATE INDEX IF NOT EXISTS ix_photos_ts ON photos(ts_ms);
            CREATE INDEX IF NOT EXISTS ix_logs_ts ON logs(ts_ms);
            CREATE INDEX IF NOT EXISTS ix_commands_ts ON commands(ts_ms);
            CREATE INDEX IF NOT EXISTS ix_commands_status ON commands(status, id);
            CREATE INDEX IF NOT EXISTS ix_events_ts ON events(ts_ms);
            CREATE INDEX IF NOT EXISTS ix_events_source_ts ON events(source, ts_ms);
            CREATE INDEX IF NOT EXISTS ix_events_type_ts ON events(type, ts_ms);
            CREATE INDEX IF NOT EXISTS ix_events_level_ts ON events(level, ts_ms);
            """
        )


def q(sql, args=(), one=False):
    with DB_LOCK, db() as c:
        rows = c.execute(sql, args).fetchall()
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


def scrub(obj, depth=0):
    """公开接口出口统一过一遍：去掉 token / 密码 / IP / SSID 之类的键。"""
    if depth > 6:
        return None
    if isinstance(obj, dict):
        return {k: scrub(v, depth + 1) for k, v in obj.items() if str(k).lower() not in SENSITIVE_KEYS}
    if isinstance(obj, list):
        return [scrub(v, depth + 1) for v in obj[:200]]
    if isinstance(obj, str):
        return obj[:2000]
    return obj


# ---------------------------------------------------------------- events
class EventSink:
    """统一事件表的写入口。先进内存队列，后台线程每 0.5 s 批量落盘，请求线程不等磁盘。"""

    def __init__(self):
        self.buf = []
        self.lock = threading.Lock()

    def emit(self, source, level, type_, summary, detail=None, ts_ms=None):
        if level not in LEVELS:
            level = "info"
        row = (int(ts_ms or now_ms()), source, level, str(type_)[:64], str(summary or "")[:500],
               json.dumps(detail, ensure_ascii=False, default=str)[:16000] if detail is not None else None)
        with self.lock:
            self.buf.append(row)
            if len(self.buf) > 5000:   # 磁盘卡住时别把内存吃光
                del self.buf[:1000]

    def flush(self):
        with self.lock:
            rows, self.buf = self.buf, []
        if not rows:
            return
        try:
            with DB_LOCK, db() as c:
                c.executemany("INSERT INTO events(ts_ms, source, level, type, summary, detail) VALUES(?,?,?,?,?,?)", rows)
        except Exception:
            traceback.print_exc()
            with self.lock:
                self.buf[:0] = rows[-2000:]

    def run(self, stop):
        while not stop.wait(0.5):
            self.flush()
        self.flush()


EVENTS = EventSink()


def event_dict(r):
    return {"id": r["id"], "ts_ms": r["ts_ms"], "source": r["source"], "level": r["level"],
            "type": r["type"], "summary": r["summary"],
            "detail": scrub(json.loads(r["detail"])) if r["detail"] else None}


# ---------------------------------------------------------------- telemetry ingest
class TelemetryState:
    """记住最近一条遥测，用来推导事件（重启、开关灯）和检测断档。"""

    def __init__(self):
        self.lock = threading.Lock()
        self.last_rx_ms = 0        # 服务器最后一次收到实时遥测的时间
        self.last_body = None
        self.last_ts_ms = 0
        self.in_gap = False
        self.gap_since_ms = 0

    def load(self):
        r = q("SELECT ts_ms, body FROM telemetry ORDER BY ts_ms DESC, id DESC LIMIT 1", one=True)
        if r:
            self.last_rx_ms = self.last_ts_ms = r["ts_ms"] or 0
            self.last_body = json.loads(r["body"])

    def derive(self, prev, cur, ts_ms):
        """比较前后两条遥测，推导出 esp 事件。prev 可以是 None。"""
        if prev is None:
            return
        pu, cu = prev.get("uptime_s"), cur.get("uptime_s")
        if isinstance(pu, (int, float)) and isinstance(cu, (int, float)) and cu + 5 < pu:
            EVENTS.emit("esp", "warn", "esp.reboot_detected",
                        f"设备重启过：uptime {int(pu)} s → {int(cu)} s",
                        {"prev_uptime_s": pu, "uptime_s": cu, "fw": cur.get("fw")}, ts_ms)
        pl, cl = prev.get("light_on"), cur.get("light_on")
        if isinstance(pl, bool) and isinstance(cl, bool) and pl != cl:
            EVENTS.emit("esp", "info", "light.state", "灯带开" if cl else "灯带关",
                        {"light_on": cl, "lux": cur.get("lux")}, ts_ms)
        pc, cc = prev.get("cam_ok"), cur.get("cam_ok")
        if pc is True and cc is False:
            EVENTS.emit("esp", "error", "esp.camera_lost", "相机初始化失败或掉线", {"fw": cur.get("fw")}, ts_ms)

    def live(self, body, http_ms=None):
        ts = now_ms()
        with self.lock:
            prev = self.last_body
            self.derive(prev, body, ts)
            if self.in_gap:
                dur = (ts - self.gap_since_ms) / 1000
                EVENTS.emit("server", "info", "telemetry.gap_end",
                            f"遥测恢复，断档 {fmt_dur(dur)}",
                            {"from_ms": self.gap_since_ms, "to_ms": ts, "duration_s": round(dur)}, ts)
                self.in_gap = False
            self.last_rx_ms, self.last_ts_ms, self.last_body = ts, ts, body
        EVENTS.emit("esp", "debug", "esp.heartbeat",
                    f"遥测 · rssi {body.get('rssi', '—')} · uptime {body.get('uptime_s', '—')} s",
                    {k: v for k, v in body.items() if not isinstance(v, (dict, list))}, ts)
        return ts

    def check_gap(self):
        with self.lock:
            if self.in_gap or not self.last_rx_ms:
                return
            if now_ms() - self.last_rx_ms > STALE_S * 1000:
                self.in_gap, self.gap_since_ms = True, self.last_rx_ms
                EVENTS.emit("server", "warn", "telemetry.gap_start",
                            f"超过 {STALE_S // 60} 分钟没收到遥测（最后一条 {fmt_cst(self.last_rx_ms)}）",
                            {"last_rx_ms": self.last_rx_ms, "detected_ms": now_ms(), "stale_s": STALE_S},
                            self.last_rx_ms)


TEL = TelemetryState()


def light_expected(now_s):
    """给异常检测用：按 bot 的意图（最近的开关灯命令 + 当前计划）推算灯现在该不该亮。"""
    rows = q("SELECT ts_ms, body, status FROM commands WHERE json_extract(body, '$.action') = 'light' "
             "ORDER BY id DESC LIMIT 20")
    cmds = []
    for r in rows:
        body = json.loads(r["body"])
        if r["status"] == "done" and body.get("source") == "dashboard":
            body["source"] = "human"
        cmds.append({"ts_s": (r["ts_ms"] or 0) / 1000, "command": body, "status": r["status"]})
    plan = latest_plan()["plan"]
    plan_exec = bool((TEL.last_body or {}).get("plan_exec"))
    return light_should_be_on(cmds, plan, plan_exec, now_s)


# 异常检测（relay/anomaly.py，ADR-0006）：异常写进同一张事件表，GROK_WEBHOOK_URL 设了才叫醒 bot
WATCH = AnomalyWatcher(emit=lambda level, type_, summary, detail: EVENTS.emit("server", level, type_, summary, detail),
                       light_expected=light_expected)


def fmt_dur(s):
    s = int(s)
    if s < 120:
        return f"{s} s"
    if s < 7200:
        return f"{s // 60} min"
    return f"{s // 3600} h {s % 3600 // 60} min"


def fmt_cst(ms):
    return datetime.fromtimestamp(ms / 1000, CST).strftime("%m-%d %H:%M")


def device_caps(body):
    """水泵上限以设备上报为准（来自 config.h），没报就用兜底值并标明。"""
    body = body or {}
    if all(k in body for k in ("cap_run_ms", "cap_day_ms", "flow_ml_s")):
        return {"run_ms": body["cap_run_ms"], "day_ms": body["cap_day_ms"], "flow_ml_s": body["flow_ml_s"],
                "flow_calibrated": bool(body.get("flow_calibrated", False)), "source": "device"}
    return {**DEFAULT_CAPS, "flow_calibrated": False, "source": "default"}


# ---------------------------------------------------------------- admin auth
def hash_password(pw, iterations=600_000, salt=None):
    salt = salt or secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt, iterations)
    b64 = lambda b: base64.b64encode(b).decode()
    return f"pbkdf2_sha256${iterations}${b64(salt)}${b64(dk)}"


def verify_password(pw, stored):
    try:
        algo, it, salt, dk = stored.split("$")
        if algo != "pbkdf2_sha256":
            return False
        got = hashlib.pbkdf2_hmac("sha256", pw.encode(), base64.b64decode(salt), int(it))
        return hmac.compare_digest(got, base64.b64decode(dk))
    except (ValueError, TypeError):
        return False


class AdminAuth:
    """二级密码登录：内存会话 + 失败限速。relay 重启后会话全部失效（需要重新输密码）。"""
    MAX_FAILS = 5            # 同一来源 15 分钟内最多失败 5 次
    WINDOW_S = 15 * 60
    LOCK_S = 15 * 60
    GLOBAL_MAX_FAILS = 20    # 所有来源合计，防止换 IP 猜

    def __init__(self):
        self.lock = threading.Lock()
        self.sessions = {}   # token -> {"created": s, "last": s}
        self.fails = {}      # key -> [timestamps]
        self.locked_until = {}

    def _prune(self, key, now):
        self.fails[key] = [t for t in self.fails.get(key, []) if now - t < self.WINDOW_S]

    def check_locked(self, client):
        now = time.time()
        with self.lock:
            for key in (client, "*"):
                until = self.locked_until.get(key, 0)
                if until > now:
                    return int(until - now)
        return 0

    def record_fail(self, client):
        now = time.time()
        with self.lock:
            locked = False
            for key, limit in ((client, self.MAX_FAILS), ("*", self.GLOBAL_MAX_FAILS)):
                self._prune(key, now)
                self.fails[key].append(now)
                if len(self.fails[key]) >= limit:
                    self.locked_until[key] = now + self.LOCK_S
                    self.fails[key] = []
                    locked = True
            return locked

    def create(self):
        tok = secrets.token_urlsafe(32)
        now = time.time()
        with self.lock:
            self.sessions = {k: v for k, v in self.sessions.items() if now - v["last"] < SESSION_IDLE_S}
            self.sessions[tok] = {"created": now, "last": now}
        return tok

    def get(self, tok, touch=False):
        if not tok:
            return None
        now = time.time()
        with self.lock:
            s = self.sessions.get(tok)
            if not s:
                return None
            if now - s["last"] >= SESSION_IDLE_S:
                self.sessions.pop(tok, None)
                return None
            if touch:
                s["last"] = now
            return {"expires_in_s": int(SESSION_IDLE_S - (now - s["last"])), "created": s["created"]}

    def drop(self, tok):
        with self.lock:
            self.sessions.pop(tok, None)


ADMIN = AdminAuth()


# ---------------------------------------------------------------- query helpers
def telemetry_series(since_ms, until_ms, points):
    rows = q("SELECT ts_ms, body FROM telemetry WHERE ts_ms BETWEEN ? AND ? ORDER BY ts_ms", (since_ms, until_ms))
    parsed = []
    for r in rows:
        try:
            parsed.append((r["ts_ms"], json.loads(r["body"])))
        except ValueError:
            continue
    fields = {f: [] for f in TELEMETRY_FIELDS}
    ts = []
    if len(parsed) <= points:
        for t, b in parsed:
            ts.append(t)
            for f in TELEMETRY_FIELDS:
                v = b.get(f)
                fields[f].append(float(v) if isinstance(v, (int, float)) else None)
        return {"t": ts, "fields": fields, "bucket_ms": 0, "raw_rows": len(parsed)}
    # 按时间分桶求平均（灯开关的平均值 = 这个桶里开灯的比例）
    span = max(1, until_ms - since_ms)
    bucket = max(1, span // points)
    acc = {}
    for t, b in parsed:
        k = (t - since_ms) // bucket
        a = acc.setdefault(k, {"n": 0, "t": 0, "sum": {}, "cnt": {}})
        a["n"] += 1
        a["t"] += t
        for f in TELEMETRY_FIELDS:
            v = b.get(f)
            if isinstance(v, (int, float)):
                a["sum"][f] = a["sum"].get(f, 0.0) + float(v)
                a["cnt"][f] = a["cnt"].get(f, 0) + 1
    for k in sorted(acc):
        a = acc[k]
        ts.append(a["t"] // a["n"])
        for f in TELEMETRY_FIELDS:
            c = a["cnt"].get(f)
            fields[f].append(round(a["sum"][f] / c, 3) if c else None)
    return {"t": ts, "fields": fields, "bucket_ms": bucket, "raw_rows": len(parsed)}


def public_command(r):
    body = json.loads(r["body"])
    res = json.loads(r["result"]) if r["result"] else None
    return scrub({
        "id": r["id"], "ts_ms": r["ts_ms"], "action": body.get("action"),
        "params": {k: v for k, v in body.items() if k not in ("action", "source", "reason")},
        "reason": body.get("reason"), "source": r["source"] or "bot", "status": r["status"],
        "delivered_ts": r["delivered_ts"], "ack_ts": r["ack_ts"], "result": res,
    })


def iso_ms(s):
    if not s:
        return None
    try:
        return int(datetime.fromisoformat(s).timestamp() * 1000)
    except ValueError:
        return None


def today_water():
    start = cst_day_start_ms()
    rows = q("SELECT detail FROM events WHERE type='water.run' AND ts_ms >= ?", (start,))
    n, ran, ml = 0, 0, 0.0
    for r in rows:
        d = json.loads(r["detail"] or "{}")
        n += 1
        ran += int(d.get("ran_ms") or 0)
        ml += float(d.get("est_ml") or 0)
    return {"count": n, "ran_ms": ran, "est_ml": round(ml, 1), "day_start_ms": start}


def dir_stats(path):
    n, size = 0, 0
    try:
        with os.scandir(path) as it:
            for e in it:
                if e.is_file():
                    n += 1
                    size += e.stat().st_size
    except OSError:
        pass
    return n, size


def int_arg(qs, name, default=None, lo=None, hi=None):
    try:
        v = int(qs.get(name, [default])[0])
    except (TypeError, ValueError):
        return default
    if lo is not None:
        v = max(lo, v)
    if hi is not None:
        v = min(hi, v)
    return v


# ---------------------------------------------------------------- static files
GZIP_CACHE = {}
GZIP_TYPES = ("text/", "application/javascript", "application/json", "image/svg+xml", "application/wasm")
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("application/json", ".json")
mimetypes.add_type("application/manifest+json", ".webmanifest")


# ---------------------------------------------------------------- handler
class Handler(BaseHTTPRequestHandler):
    server_version = f"vibe-relay/{VERSION}"
    timeout = 30   # 手机网络断掉的半开连接到点释放，不然线程和句柄越积越多
    protocol_version = "HTTP/1.0"

    # ---------- helpers ----------
    def send_response(self, code, message=None):
        self._status = code
        super().send_response(code, message)

    def send_json(self, code, obj, headers=None):
        data = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        if len(data) > 1024 and "gzip" in self.headers.get("Accept-Encoding", ""):
            data = gzip.compress(data, 5)
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def role(self):
        if hasattr(self, "_role"):
            return self._role
        auth = self.headers.get("Authorization", "")
        tok = auth[7:] if auth.startswith("Bearer ") else ""
        r = None
        if tok and DEVICE_TOKEN and hmac.compare_digest(tok, DEVICE_TOKEN):
            r = "device"
        elif tok and BOT_TOKEN and hmac.compare_digest(tok, BOT_TOKEN):
            r = "bot"
        self._role = r
        return r

    def need(self, *roles):
        r = self.role()
        if r in roles:
            return r
        EVENTS.emit("server", "warn", "server.auth_fail",
                    f"鉴权失败：{self.command} {urlparse(self.path).path}（需要 {'/'.join(roles)}）",
                    {"method": self.command, "path": urlparse(self.path).path, "required": list(roles),
                     "had_token": self.headers.get("Authorization", "").startswith("Bearer "), "role": r})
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

    def json_body(self, limit=MAX_JSON):
        raw = self.body(limit)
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

    def client_key(self):
        # 只用于登录限速，不落库。经反向代理时取 X-Forwarded-For 第一个。
        fwd = self.headers.get("X-Forwarded-For", "")
        return fwd.split(",")[0].strip() if fwd else self.client_address[0]

    def cookie(self, name):
        for part in self.headers.get("Cookie", "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == name:
                return v
        return None

    def log_message(self, fmt, *args):
        print(f"{now_iso()} {self.client_address[0]} {fmt % args}", flush=True)

    def handle_route(self, fn):
        """出错时回 500 并把原因写进事件表，而不是直接断开连接。每个带鉴权的 API 请求都记一条。"""
        t0 = time.perf_counter()
        self._status = 0
        path = urlparse(self.path).path
        try:
            fn()
        except (ConnectionError, TimeoutError):
            raise
        except Exception as e:
            traceback.print_exc()
            EVENTS.emit("server", "error", "server.exception", f"{type(e).__name__}: {e}"[:300],
                        {"method": self.command, "path": path, "traceback": traceback.format_exc()[-6000:]})
            if not self._status:
                self.send_json(500, {"error": f"internal: {type(e).__name__}"})
        finally:
            ms = round((time.perf_counter() - t0) * 1000, 1)
            if path.startswith("/api/") and not path.startswith("/api/public/"):
                st = self._status
                level = "error" if st >= 500 else "warn" if st in (401, 403, 413, 429) else "debug"
                role = getattr(self, "_role", None) or ("admin" if path.startswith("/api/admin/") else "anon")
                EVENTS.emit("server", level, "http.request", f"{self.command} {path} → {st} · {ms} ms · {role}",
                            {"method": self.command, "path": path, "status": st, "ms": ms, "role": role})
            else:
                TRAFFIC.count(path)

    def do_GET(self):
        self.handle_route(self.route_get)

    def do_HEAD(self):
        self.handle_route(self.route_get)

    def do_POST(self):
        self.handle_route(self.route_post)

    def do_PUT(self):
        self.handle_route(self.route_put)

    # ---------- static ----------
    def send_file(self, f, cache, ctype=None):
        st = f.stat()
        etag = f'"{st.st_mtime_ns:x}-{st.st_size:x}"'
        if self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", cache)
            self.end_headers()
            return
        ctype = ctype or mimetypes.guess_type(f.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json", "image/svg+xml"):
            ctype += "; charset=utf-8"
        data, enc = None, None
        if any(ctype.startswith(t) for t in GZIP_TYPES) and "gzip" in self.headers.get("Accept-Encoding", ""):
            gz = f.with_name(f.name + ".gz")
            if gz.is_file():
                data = gz.read_bytes()
            else:
                key = (str(f), st.st_mtime_ns)
                data = GZIP_CACHE.get(key)
                if data is None:
                    data = gzip.compress(f.read_bytes(), 9)
                    if len(GZIP_CACHE) > 256:
                        GZIP_CACHE.clear()
                    GZIP_CACHE[key] = data
            enc = "gzip"
        if data is None:
            data = f.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache)
        self.send_header("ETag", etag)
        self.send_header("X-Content-Type-Options", "nosniff")
        if enc:
            self.send_header("Content-Encoding", enc)
            self.send_header("Vary", "Accept-Encoding")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def redirect(self, to, code=302):
        self.send_response(code)
        self.send_header("Location", to)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def serve_dash(self, p):
        legacy = HERE / "dashboard.html"
        if p == "/dash/legacy" or p == "/dash/legacy/":
            return self.send_file(legacy, "no-cache")
        index = WEB_DIST / "index.html"
        if not index.is_file():   # 前端产物还没部署：退回旧工作台，系统照常可用
            return self.send_file(legacy, "no-cache")
        rel = p[len("/dash/"):]
        if rel:
            f = (WEB_DIST / rel).resolve()
            if WEB_DIST in f.parents and f.is_file():
                cache = ("public, max-age=31536000, immutable" if rel.startswith("assets/")
                         else "public, max-age=3600")
                return self.send_file(f, cache)
            if rel.startswith("assets/") or "." in rel.rsplit("/", 1)[-1]:
                return self.send_json(404, {"error": "not found"})
        return self.send_file(index, "no-cache")

    # ---------- routes ----------
    def route_get(self):
        u = urlparse(self.path)
        p, qs = u.path, parse_qs(u.query)
        if p == "/":
            return self.redirect("/dash/")
        if p == "/dash":
            return self.redirect("/dash/", 301)
        if p.startswith("/dash/"):
            return self.serve_dash(p)
        if p == "/health":
            return self.send_json(200, {"ok": True, "ts": now_iso()})
        if p.startswith("/api/public/"):
            return self.route_public(p, qs)
        if p == "/api/admin/session":
            s = ADMIN.get(self.cookie("vibe_admin"))
            return self.send_json(200, {"active": bool(s), "configured": bool(ADMIN_HASH),
                                        "expires_in_s": s["expires_in_s"] if s else 0,
                                        "idle_timeout_s": SESSION_IDLE_S})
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
            body = json.loads(r["body"])
            EVENTS.emit("esp", "info", "esp.command_delivered",
                        f"命令 #{r['id']} {body.get('action')} 已送达设备",
                        {"id": r["id"], "action": body.get("action"), "source": r["source"],
                         "queued_s": round((now_ms() - (r["ts_ms"] or now_ms())) / 1000)})
            return self.send_json(200, {"id": r["id"], "command": body})
        if p == "/api/state":
            if not self.need("bot"):
                return
            t = q("SELECT ts, body FROM telemetry ORDER BY ts_ms DESC, id DESC LIMIT 1", one=True)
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
            limit = int_arg(qs, "limit", 100, 1, 2000)
            rows = q("SELECT ts, body FROM telemetry ORDER BY ts_ms DESC, id DESC LIMIT ?", (limit,))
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
            return self.send_photo(m.group(1), "no-cache")
        if p == "/api/log":
            if not self.need("bot"):
                return
            rows = q("SELECT ts, body FROM logs ORDER BY id DESC LIMIT 100")
            return self.send_json(200, [{"ts": r["ts"], **json.loads(r["body"])} for r in rows])
        self.send_json(404, {"error": "not found"})

    def send_photo(self, name, cache):
        if name == "latest":
            r = q("SELECT name FROM photos ORDER BY id DESC LIMIT 1", one=True)
            if not r:
                return self.send_json(404, {"error": "no photo"})
            name, cache = r["name"], "no-cache"
        f = PHOTO_DIR / name
        if not f.is_file():
            return self.send_json(404, {"error": "not found"})
        return self.send_file(f, cache, "image/jpeg")

    # ---------- public read-only ----------
    def route_public(self, p, qs):
        if p == "/api/public/state":
            return self.send_json(200, public_state())
        if p == "/api/public/telemetry":
            until = int_arg(qs, "until", now_ms())
            since = int_arg(qs, "since", until - 24 * 3600 * 1000)
            points = int_arg(qs, "points", 1500, 10, 5000)
            return self.send_json(200, telemetry_series(since, until, points))
        if p == "/api/public/photos":
            until = int_arg(qs, "until", now_ms() + 60000)
            since = int_arg(qs, "since", 0)
            limit = int_arg(qs, "limit", 5000, 1, 20000)
            rows = q("SELECT ts_ms, name, bytes FROM photos WHERE ts_ms BETWEEN ? AND ? ORDER BY ts_ms DESC LIMIT ?",
                     (since, until, limit))
            return self.send_json(200, {"photos": [{"ts_ms": r["ts_ms"], "name": r["name"], "bytes": r["bytes"]}
                                                   for r in reversed(rows)]})
        m = re.fullmatch(r"/api/public/photos/(latest|[0-9TZ_-]+\.jpg)", p)
        if m:
            return self.send_photo(m.group(1), "public, max-age=31536000, immutable")
        if p == "/api/public/plans":
            limit = int_arg(qs, "limit", 50, 1, 500)
            rows = q("SELECT version, ts, body FROM plans ORDER BY version DESC LIMIT ?", (limit,))
            return self.send_json(200, {"plans": [{"version": r["version"], "ts_ms": iso_ms(r["ts"]),
                                                   "plan": scrub(json.loads(r["body"]))} for r in rows]})
        if p == "/api/public/commands":
            limit = int_arg(qs, "limit", 30, 1, 500)
            rows = q("SELECT * FROM commands ORDER BY id DESC LIMIT ?", (limit,))
            return self.send_json(200, {"commands": [public_command(r) for r in rows]})
        m = re.fullmatch(r"/api/public/commands/(\d+)", p)
        if m:
            r = q("SELECT * FROM commands WHERE id=?", (int(m.group(1)),), one=True)
            return self.send_json(200, public_command(r)) if r else self.send_json(404, {"error": "not found"})
        if p == "/api/public/events":
            return self.send_json(200, query_events(qs))
        if p == "/api/public/timeline":
            return self.send_json(200, timeline(qs))
        self.send_json(404, {"error": "not found"})

    # ---------- writes ----------
    def route_post(self):
        p = urlparse(self.path).path
        if p == "/api/telemetry":
            if not self.need("device"):
                return
            obj = self.json_body()
            if obj is None:
                return
            ts = TEL.live(obj)
            try:
                WATCH.on_telemetry(obj)   # 只喂实时遥测，补传的旧数据不进异常检测
            except Exception:
                traceback.print_exc()
                EVENTS.emit("server", "error", "server.exception", "异常检测出错", {"traceback": traceback.format_exc()[-4000:]})
            i = ex("INSERT INTO telemetry(ts, ts_ms, body) VALUES(?, ?, ?)", (ms_to_iso(ts), ts, json.dumps(obj)))
            return self.send_json(200, {"ok": True, "id": i, "plan_version": latest_plan()["version"],
                                        "server_ms": now_ms()})
        if p == "/api/telemetry/batch":
            # 掉线期间缓存在设备上的遥测补传。每行自带采样时间 ts_ms（设备没对上时也可用 age_s 倒推）。
            if not self.need("device"):
                return
            obj = self.json_body(MAX_BATCH_JSON)
            if obj is None:
                return
            rows = obj.get("rows")
            if not isinstance(rows, list) or not rows:
                return self.send_json(400, {"error": "field 'rows' (non-empty list) required"})
            now = now_ms()
            clean = []
            for row in rows[:500]:
                if not isinstance(row, dict):
                    continue
                ts = row.pop("ts_ms", None)
                age = row.pop("age_s", None)
                if not isinstance(ts, (int, float)) or ts < 1.7e12 or ts > now + 60000:
                    ts = now - int(age * 1000) if isinstance(age, (int, float)) and age >= 0 else None
                if ts is None:
                    continue
                row["buffered"] = True
                clean.append((int(ts), row))
            clean.sort(key=lambda x: x[0])
            prev = None
            for ts, row in clean:
                TEL.derive(prev, row, ts)
                prev = row
            with DB_LOCK, db() as c:
                c.executemany("INSERT INTO telemetry(ts, ts_ms, body) VALUES(?, ?, ?)",
                              [(ms_to_iso(t), t, json.dumps(r)) for t, r in clean])
            if clean:
                EVENTS.emit("esp", "info", "esp.backfill",
                            f"补传掉线期间缓存的遥测 {len(clean)} 条（{fmt_cst(clean[0][0])} – {fmt_cst(clean[-1][0])}）",
                            {"rows": len(clean), "from_ms": clean[0][0], "to_ms": clean[-1][0],
                             "dropped": len(rows) - len(clean)})
            return self.send_json(200, {"ok": True, "stored": len(clean)})
        if p == "/api/events":
            # 设备和 bot 主动上报事件。来源由 token 决定，不信任请求体里的 source。
            role = self.need("device", "bot")
            if not role:
                return
            obj = self.json_body(MAX_BATCH_JSON)
            if obj is None:
                return
            evs = obj.get("events")
            if not isinstance(evs, list):
                return self.send_json(400, {"error": "field 'events' (list) required"})
            src = "esp" if role == "device" else "bot"
            now = now_ms()
            n = 0
            for e in evs[:200]:
                if not isinstance(e, dict) or not isinstance(e.get("type"), str):
                    continue
                ts = e.get("ts_ms")
                if not isinstance(ts, (int, float)) or ts < 1.7e12 or ts > now + 60000:
                    age = e.get("age_s")
                    ts = now - int(age * 1000) if isinstance(age, (int, float)) and age >= 0 else now
                typ = re.sub(r"[^a-z0-9_.]", "", e["type"].lower())[:48] or "event"
                if not typ.startswith(("esp.", "bot.", "water.", "light.", "plan.")):
                    typ = f"{src}.{typ}"
                EVENTS.emit(src, e.get("level", "info"), typ, e.get("summary") or typ, e.get("detail"), int(ts))
                n += 1
            return self.send_json(200, {"ok": True, "stored": n})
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
            ts = now_ms()
            ex("INSERT INTO photos(ts, ts_ms, name, bytes) VALUES(?, ?, ?, ?)", (ms_to_iso(ts), ts, name, len(data)))
            EVENTS.emit("esp", "debug", "esp.photo", f"上传照片 {len(data) // 1024} KB", {"name": name, "bytes": len(data)}, ts)
            return self.send_json(200, {"ok": True, "url": f"/api/photos/{name}", "bytes": len(data)})
        if p == "/api/command":
            if not self.need("bot"):
                return
            obj = self.json_body()
            if obj is None:
                return
            if not isinstance(obj.get("action"), str):
                return self.send_json(400, {"error": "field 'action' required"})
            # 旧工作台 /dash/legacy 用 bot token 但带 source=dashboard，那是人手动点的，算人类干预
            src = "human" if obj.get("source") == "dashboard" else "bot"
            return self.send_json(200, {"ok": True, "id": insert_command(obj, src)})
        m = re.fullmatch(r"/api/command/(\d+)/ack", p)
        if m:
            if not self.need("device"):
                return
            obj = self.json_body()
            if obj is None:
                return
            cid = int(m.group(1))
            with DB_LOCK, db() as c:
                n = c.execute("UPDATE commands SET status=?, ack_ts=?, result=? WHERE id=?",
                              ("done" if obj.get("ok", True) else "failed", now_iso(), json.dumps(obj), cid)).rowcount
                r = c.execute("SELECT body, source FROM commands WHERE id=?", (cid,)).fetchone()
            if n and r:
                ack_events(cid, json.loads(r["body"]), r["source"] or "bot", obj)
            return self.send_json(200 if n else 404, {"ok": bool(n)})
        if p == "/api/log":
            if not self.need("bot"):
                return
            obj = self.json_body()
            if obj is None:
                return
            ts = now_ms()
            i = ex("INSERT INTO logs(ts, ts_ms, body) VALUES(?, ?, ?)", (ms_to_iso(ts), ts, json.dumps(obj)))
            kind = str(obj.get("kind") or "note")
            EVENTS.emit("bot", "warn" if kind == "alert" else "info", f"bot.{re.sub(r'[^a-z]', '', kind)[:16] or 'note'}",
                        obj.get("summary") or obj.get("text") or obj.get("message") or kind, {**obj, "log_id": i}, ts)
            return self.send_json(200, {"ok": True, "id": i})
        if p == "/api/admin/login":
            return self.admin_login()
        if p == "/api/admin/logout":
            tok = self.cookie("vibe_admin")
            if tok and ADMIN.get(tok):
                EVENTS.emit("human", "info", "human.logout", "人工接管结束（手动退出）")
            ADMIN.drop(tok)
            return self.send_json(200, {"ok": True}, {"Set-Cookie": cookie_header("", 0)})
        if p == "/api/admin/command":
            return self.admin_command()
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
        EVENTS.emit("bot", "info", "plan.put", f"bot 写入计划 v{v}：{str(obj.get('reason') or '')[:120]}",
                    {"version": v, "plan": obj})
        self.send_json(200, {"ok": True, "version": v})

    # ---------- admin ----------
    def admin_login(self):
        if not ADMIN_HASH:
            return self.send_json(503, {"error": "not_configured", "message": "服务器没有设置 DASH_ADMIN_PASSWORD_HASH"})
        client = self.client_key()
        wait = ADMIN.check_locked(client)
        if wait:
            EVENTS.emit("server", "warn", "server.login_locked", f"登录被锁定中，剩余 {wait} s", {"retry_after_s": wait})
            return self.send_json(429, {"error": "locked", "retry_after_s": wait}, {"Retry-After": str(wait)})
        obj = self.json_body()
        if obj is None:
            return
        pw = obj.get("password")
        if not isinstance(pw, str) or not pw or len(pw) > 256 or not verify_password(pw, ADMIN_HASH):
            locked = ADMIN.record_fail(client)
            EVENTS.emit("server", "warn", "server.login_fail",
                        "控制台二级密码错误" + ("，已锁定 15 分钟" if locked else ""), {"locked": locked})
            if locked:
                return self.send_json(429, {"error": "locked", "retry_after_s": ADMIN.LOCK_S},
                                      {"Retry-After": str(ADMIN.LOCK_S)})
            return self.send_json(401, {"error": "bad_password"})
        tok = ADMIN.create()
        EVENTS.emit("human", "warn", "human.login", "人工接管开始：控制台已解锁", {"idle_timeout_s": SESSION_IDLE_S})
        return self.send_json(200, {"ok": True, "expires_in_s": SESSION_IDLE_S},
                              {"Set-Cookie": cookie_header(tok, SESSION_IDLE_S)})

    def admin_command(self):
        s = ADMIN.get(self.cookie("vibe_admin"), touch=True)
        if not s:
            EVENTS.emit("server", "warn", "server.auth_fail", "未解锁时尝试人工控制", {"path": "/api/admin/command"})
            return self.send_json(401, {"error": "locked", "message": "控制台未解锁或会话已过期"})
        if self.headers.get("X-Vibe-Admin") != "1":   # 配合 SameSite=Strict 再挡一层跨站请求
            return self.send_json(403, {"error": "missing header"})
        obj = self.json_body()
        if obj is None:
            return
        action = obj.get("action")
        reason = str(obj.get("reason") or "").strip()[:200]
        caps = device_caps(TEL.last_body)
        max_ml = round(caps["run_ms"] / 1000 * caps["flow_ml_s"], 1)
        cmd = {"action": action}
        if action == "water":
            # 按秒数下发（ADR-0007）；ml 保留兼容，按未标定流量换算
            sec, ml = obj.get("seconds"), obj.get("ml")
            max_s = caps["run_ms"] / 1000
            if sec is not None:
                if not isinstance(sec, (int, float)) or isinstance(sec, bool) or sec <= 0:
                    return self.send_json(400, {"error": "seconds must be > 0"})
                if sec > max_s:
                    return self.send_json(400, {"error": "over_cap", "max_seconds": max_s,
                                                "message": f"超过固件单次上限 {max_s:g} 秒"})
                cmd["seconds"] = round(float(sec), 1)
            else:
                if not isinstance(ml, (int, float)) or isinstance(ml, bool) or ml <= 0:
                    return self.send_json(400, {"error": "seconds (or ml) must be > 0"})
                if ml > max_ml:
                    return self.send_json(400, {"error": "over_cap", "max_ml": max_ml,
                                                "message": f"超过固件单次上限（约 {max_ml} ml）"})
                cmd["ml"] = round(float(ml), 1)
        elif action == "light":
            if not isinstance(obj.get("on"), bool):
                return self.send_json(400, {"error": "on must be true/false"})
            cmd["on"] = obj["on"]
            minutes = obj.get("minutes", 60)
            if not isinstance(minutes, int) or not 1 <= minutes <= 1440:
                return self.send_json(400, {"error": "minutes must be 1..1440"})
            cmd["minutes"] = minutes
        elif action == "photo":
            pass
        else:
            return self.send_json(400, {"error": "action must be water/light/photo"})
        cmd["reason"] = "人类干预（控制台）" + (f"：{reason}" if reason else "")
        cmd["source"] = "human"
        cid = insert_command(cmd, "human")
        return self.send_json(200, {"ok": True, "id": cid, "expires_in_s": s["expires_in_s"]})


def cookie_header(tok, max_age):
    # 明文 HTTP 下不能加 Secure（否则浏览器不回传）；上了 HTTPS 以后设 DASH_COOKIE_SECURE=1。
    secure = "; Secure" if os.environ.get("DASH_COOKIE_SECURE") == "1" else ""
    return f"vibe_admin={tok}; Path=/api/admin; Max-Age={max_age}; HttpOnly; SameSite=Strict{secure}"


def insert_command(obj, source):
    ts = now_ms()
    i = ex("INSERT INTO commands(ts, ts_ms, body, source) VALUES(?, ?, ?, ?)", (ms_to_iso(ts), ts, json.dumps(obj), source))
    params = {k: v for k, v in obj.items() if k not in ("action", "source", "reason")}
    label = " ".join(f"{k}={json.dumps(v, ensure_ascii=False)}" for k, v in params.items())
    EVENTS.emit(source, "warn" if source == "human" else "info", f"{source}.command",
                f"{'人类干预' if source == 'human' else 'bot'} 下发 #{i} {obj.get('action')} {label}".strip(),
                {"id": i, "action": obj.get("action"), "params": params, "reason": obj.get("reason")}, ts)
    return i


def ack_events(cid, body, source, ack):
    action = body.get("action")
    ok = ack.get("ok", True)
    detail = str(ack.get("detail") or "")
    EVENTS.emit("esp", "info" if ok else "warn", "esp.command_ack",
                f"命令 #{cid} {action} {'已执行' if ok else '失败'}：{detail}"[:300],
                {"id": cid, "action": action, "source": source, "ack": ack})
    if action == "water":
        ran = ack.get("ran_ms") or 0
        req = ack.get("requested_ms") or 0
        if isinstance(ran, (int, float)) and ran > 0:
            EVENTS.emit("esp", "info", "water.run", f"水泵运行 {ran} ms（估算 {ack.get('est_ml', '?')} ml）",
                        {"ran_ms": ran, "requested_ms": req, "est_ml": ack.get("est_ml"),
                         "flow_calibrated": ack.get("flow_calibrated", False), "trigger": "command",
                         "command_id": cid, "by": source})
        if "cap" in detail or (isinstance(ran, (int, float)) and isinstance(req, (int, float)) and ran < req):
            EVENTS.emit("esp", "warn", "esp.pump_cap", f"固件上限触发：请求 {req} ms，实际 {ran} ms",
                        {"command_id": cid, "requested_ms": req, "ran_ms": ran,
                         "pump_today_ms": ack.get("pump_today_ms"), "detail": detail})


def query_events(qs):
    EVENTS.flush()
    where, args = [], []
    src = [s for s in (qs.get("source", [""])[0]).split(",") if s in SOURCES]
    if src:
        where.append(f"source IN ({','.join('?' * len(src))})")
        args += src
    lv = [s for s in (qs.get("level", [""])[0]).split(",") if s in LEVELS]
    if lv:
        where.append(f"level IN ({','.join('?' * len(lv))})")
        args += lv
    typ = qs.get("type", [""])[0]
    if typ:
        where.append("type LIKE ?")
        args.append(typ.replace("%", "") + "%")
    for name, op in (("since", ">="), ("until", "<=")):
        v = int_arg(qs, name)
        if v is not None:
            where.append(f"ts_ms {op} ?")
            args.append(v)
    text = qs.get("q", [""])[0].strip()[:100]
    if text:
        where.append("(summary LIKE ? OR type LIKE ? OR detail LIKE ?)")
        args += [f"%{text}%"] * 3
    limit = int_arg(qs, "limit", 200, 1, 2000)
    after = int_arg(qs, "after_id")
    before = int_arg(qs, "before_id")
    if after is not None:
        where.append("id > ?")
        args.append(after)
        order = "ASC"
    else:
        if before is not None:
            where.append("id < ?")
            args.append(before)
        order = "DESC"
    sql = "SELECT * FROM events" + (" WHERE " + " AND ".join(where) if where else "") + f" ORDER BY id {order} LIMIT ?"
    rows = q(sql, args + [limit])
    evs = [event_dict(r) for r in rows]
    latest = q("SELECT MAX(id) AS m FROM events", one=True)["m"] or 0
    return {"events": evs, "latest_id": latest, "order": order.lower()}


TIMELINE_TYPES = ("server.wake_bot", "water.run", "light.state", "plan.put", "human.command", "human.login", "bot.decision", "bot.alert",
                  "telemetry.gap_start", "telemetry.gap_end", "esp.reboot_detected", "esp.boot", "esp.pump_cap",
                  "server.start")


def timeline(qs):
    EVENTS.flush()
    since = int_arg(qs, "since", iso_ms(T0) or 0)
    until = int_arg(qs, "until", now_ms())
    rows = q(f"SELECT id, ts_ms, type, summary, detail FROM events WHERE ts_ms BETWEEN ? AND ? "
             f"AND (type IN ({','.join('?' * len(TIMELINE_TYPES))}) OR type LIKE 'anomaly.%') ORDER BY ts_ms LIMIT 20000",
             (since, until, *TIMELINE_TYPES))
    markers, offline, open_gap = [], [], None
    for r in rows:
        d = json.loads(r["detail"] or "{}")
        if r["type"] == "telemetry.gap_start":
            open_gap = r["ts_ms"]
            continue
        if r["type"] == "telemetry.gap_end":
            offline.append({"from_ms": d.get("from_ms", open_gap or r["ts_ms"]), "to_ms": r["ts_ms"]})
            open_gap = None
            continue
        m = {"id": r["id"], "ts_ms": r["ts_ms"], "type": r["type"], "label": r["summary"]}
        if r["type"] == "water.run":
            m["ran_ms"], m["est_ml"], m["by"] = d.get("ran_ms"), d.get("est_ml"), d.get("by") or d.get("trigger")
        if r["type"] == "light.state":
            m["on"] = d.get("light_on")
        markers.append(m)
    if open_gap is not None or TEL.in_gap:
        offline.append({"from_ms": open_gap or TEL.gap_since_ms, "to_ms": None})
    return {"t0_ms": iso_ms(T0), "now_ms": now_ms(), "markers": markers, "offline": offline}


def public_state():
    EVENTS.flush()
    rows = q("SELECT ts_ms, body FROM telemetry ORDER BY ts_ms DESC, id DESC LIMIT 2")
    tel = [{"ts_ms": r["ts_ms"], **scrub(json.loads(r["body"]))} for r in rows]
    ph = q("SELECT ts_ms, name, bytes FROM photos ORDER BY id DESC LIMIT 1", one=True)
    cmds = q("SELECT * FROM commands ORDER BY id DESC LIMIT 12")
    plan = latest_plan()
    # 只数 T0 之后的人工命令（T0 前的测试不算干预）
    humans = q("SELECT COUNT(*) AS n FROM commands WHERE source='human' AND ts_ms >= ?", (iso_ms(T0),), one=True)["n"]
    last_rx = TEL.last_rx_ms
    age = (now_ms() - last_rx) / 1000 if last_rx else None
    caps = device_caps(TEL.last_body)
    return {
        "server_ms": now_ms(), "version": VERSION, "relay_started_ms": STARTED_MS, "t0_ms": iso_ms(T0),
        "device": {"online": age is not None and age <= STALE_S, "last_seen_ms": last_rx or None,
                   "age_s": round(age) if age is not None else None, "stale_after_s": STALE_S,
                   "fw": (TEL.last_body or {}).get("fw")},
        "telemetry": tel[0] if tel else None,
        "prev_telemetry": tel[1] if len(tel) > 1 else None,
        "photo": {"ts_ms": ph["ts_ms"], "name": ph["name"], "bytes": ph["bytes"]} if ph else None,
        "plan": {"version": plan["version"], "ts_ms": iso_ms(plan["ts"]), "plan": scrub(plan["plan"])},
        "today": today_water(),
        "caps": {**caps, "max_ml_per_run": round(caps["run_ms"] / 1000 * caps["flow_ml_s"], 1),
                 "max_ml_per_day": round(caps["day_ms"] / 1000 * caps["flow_ml_s"], 1)},
        "commands": [public_command(r) for r in cmds],
        "gap": {"active": TEL.in_gap, "since_ms": TEL.gap_since_ms if TEL.in_gap else None},
        "human_interventions": humans,
        "admin": {"configured": bool(ADMIN_HASH), "idle_timeout_s": SESSION_IDLE_S},
        "unavailable": ["tank_level", "powerbank_soc"],
    }


# ---------------------------------------------------------------- background jobs
class Traffic:
    """公开页面和静态文件的请求只计数，每 10 分钟汇总成一条事件，免得看板轮询把日志刷爆。"""

    def __init__(self):
        self.lock = threading.Lock()
        self.counts = {}

    def count(self, path):
        key = "/api/public/*" if path.startswith("/api/public/") else "/dash/*" if path.startswith("/dash") else path
        with self.lock:
            self.counts[key] = self.counts.get(key, 0) + 1

    def flush(self):
        with self.lock:
            c, self.counts = self.counts, {}
        if c:
            EVENTS.emit("server", "debug", "server.public_traffic",
                        f"10 min 内公开请求 {sum(c.values())} 次", {"counts": c})


TRAFFIC = Traffic()


def stats_event():
    db_bytes = sum((DATA_DIR / n).stat().st_size for n in ("relay.db", "relay.db-wal") if (DATA_DIR / n).exists())
    arch = DATA_DIR / "archive.db"
    n_photos, photo_bytes = dir_stats(PHOTO_DIR)
    du = shutil.disk_usage(DATA_DIR)
    counts = {t: q(f"SELECT COUNT(*) AS n FROM {t}", one=True)["n"] for t in ("telemetry", "events", "commands", "photos")}
    lvl = "warn" if du.free < 1 << 30 else "info"
    EVENTS.emit("server", lvl, "server.stats",
                f"数据库 {db_bytes / 1e6:.1f} MB · 照片 {n_photos} 张 {photo_bytes / 1e6:.0f} MB · 磁盘剩余 {du.free / 1e9:.1f} GB",
                {"db_bytes": db_bytes, "archive_bytes": arch.stat().st_size if arch.exists() else 0,
                 "photos": n_photos, "photo_bytes": photo_bytes, "disk_free": du.free, "disk_total": du.total,
                 "rows": counts, "uptime_s": round((now_ms() - STARTED_MS) / 1000)})


def archive_old_events():
    """把超过 EVENTS_HOT_DAYS 天的 debug 事件挪到 archive.db，主库保持小而快。info 以上永远留在主库。"""
    cutoff = now_ms() - EVENTS_HOT_DAYS * 86400 * 1000
    arch = DATA_DIR / "archive.db"
    with DB_LOCK, db() as c:
        c.execute("ATTACH DATABASE ? AS arch", (str(arch),))
        c.execute("CREATE TABLE IF NOT EXISTS arch.events(id INTEGER PRIMARY KEY, ts_ms INTEGER, source TEXT, "
                  "level TEXT, type TEXT, summary TEXT, detail TEXT)")
        c.execute("CREATE INDEX IF NOT EXISTS arch.ix_arch_ts ON events(ts_ms)")
        n = c.execute("INSERT OR IGNORE INTO arch.events SELECT * FROM main.events WHERE level='debug' AND ts_ms < ?",
                      (cutoff,)).rowcount
        c.execute("DELETE FROM main.events WHERE level='debug' AND ts_ms < ?", (cutoff,))
    if n:
        EVENTS.emit("server", "info", "server.archive", f"归档 {n} 条 {EVENTS_HOT_DAYS} 天前的 debug 事件",
                    {"moved": n, "cutoff_ms": cutoff})
    return n


def housekeeping(stop):
    last_stats = last_traffic = 0.0
    last_archive = time.time() - 23 * 3600   # 启动约 1 小时后第一次归档
    while not stop.wait(HOUSEKEEPING_S):
        try:
            TEL.check_gap()
            WATCH.tick()   # 离线判定 + 合并后的 webhook 叫醒（最多阻塞 10 s）
            t = time.time()
            if t - last_traffic >= 600:
                TRAFFIC.flush()
                last_traffic = t
            if t - last_stats >= 3600:
                stats_event()
                last_stats = t
            if t - last_archive >= 24 * 3600:
                archive_old_events()
                last_archive = t
        except Exception:
            traceback.print_exc()
            EVENTS.emit("server", "error", "server.exception", "后台任务出错", {"traceback": traceback.format_exc()[-4000:]})


class Server(ThreadingHTTPServer):
    daemon_threads = True


def start(port=PORT, host="0.0.0.0"):
    """启动服务（测试也用它）。返回 (server, stop_event)，调用 shutdown(server, stop) 结束。"""
    init_db()
    TEL.load()
    stop = threading.Event()
    threading.Thread(target=EVENTS.run, args=(stop,), daemon=True, name="events").start()
    threading.Thread(target=housekeeping, args=(stop,), daemon=True, name="housekeeping").start()
    srv = Server((host, port), Handler)
    EVENTS.emit("server", "info", "server.start", f"relay v{VERSION} 启动",
                {"version": VERSION, "pid": os.getpid(), "python": sys.version.split()[0], "port": srv.server_address[1],
                 "web_dist": WEB_DIST.joinpath("index.html").is_file(), "admin_configured": bool(ADMIN_HASH),
                 "stale_s": STALE_S})
    EVENTS.flush()
    return srv, stop


def shutdown(srv, stop, why="stop"):
    EVENTS.emit("server", "info", "server.stop", f"relay 停止（{why}）",
                {"uptime_s": round((now_ms() - STARTED_MS) / 1000)})
    stop.set()
    srv.shutdown()
    srv.server_close()
    EVENTS.flush()


def main():
    if not DEVICE_TOKEN or not BOT_TOKEN:
        raise SystemExit("RELAY_DEVICE_TOKEN 和 RELAY_BOT_TOKEN 都必须设置（见 .env.example）")
    srv, stop = start()
    print(f"{now_iso()} vibe-relay v{VERSION} listening on :{PORT}, data={DATA_DIR}, web={WEB_DIST}", flush=True)
    why = {"v": "stop"}

    def on_signal(sig, _frame):
        why["v"] = signal.Signals(sig).name
        threading.Thread(target=srv.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)
    srv.serve_forever()
    EVENTS.emit("server", "info", "server.stop", f"relay 停止（{why['v']}）",
                {"uptime_s": round((now_ms() - STARTED_MS) / 1000)})
    stop.set()
    EVENTS.flush()


if __name__ == "__main__":
    main()
