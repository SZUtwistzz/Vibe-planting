#!/usr/bin/env python3
"""relay 的标准库测试：公开只读接口、事件表、登录与人工控制、补传、断档检测、静态文件、旧库迁移。

运行：python3 -m unittest discover -s relay/tests -v
每个测试类起一个独立的 relay 子进程（临时数据目录、随机端口），不碰任何真实服务器。
"""
import gzip
import json
import os
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

RELAY_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RELAY_DIR))
import relay as relay_mod  # noqa: E402  只用里面的 hash_password

DEV, BOT, PASSWORD = "dev-token-test", "bot-token-test", "correct horse battery"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class RelayProc:
    def __init__(self, data_dir, web_dist=None, **env):
        self.port = free_port()
        self.base = f"http://127.0.0.1:{self.port}"
        e = dict(os.environ, RELAY_PORT=str(self.port), RELAY_DATA_DIR=str(data_dir),
                 RELAY_DEVICE_TOKEN=DEV, RELAY_BOT_TOKEN=BOT,
                 DASH_ADMIN_PASSWORD_HASH=relay_mod.hash_password(PASSWORD, iterations=1000),
                 RELAY_HOUSEKEEPING_S="0.3", RELAY_STALE_S="2", RELAY_T0="2026-01-01T00:00:00+08:00",
                 RELAY_WEB_DIST=str(web_dist or (Path(data_dir) / "no-dist")))
        e.update({k: str(v) for k, v in env.items()})
        self.p = subprocess.Popen([sys.executable, str(RELAY_DIR / "relay.py")], env=e,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        for _ in range(100):
            try:
                urllib.request.urlopen(self.base + "/health", timeout=1)
                return
            except OSError:
                time.sleep(0.05)
        raise RuntimeError("relay did not start: " + self.p.stderr.read().decode(errors="replace"))

    def stop(self):
        self.p.terminate()
        self.p.wait(5)
        self.p.stderr.close()


def call(base, method, path, token=None, body=None, headers=None, raw=False):
    data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode()
    req = urllib.request.Request(base + path, data=data, method=method)
    if token:
        req.add_header("Authorization", "Bearer " + token)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            payload, code, hdrs = r.read(), r.status, r.headers
    except urllib.error.HTTPError as e:
        payload, code, hdrs = e.read(), e.code, e.headers
    if raw:
        return code, payload, hdrs
    try:
        return code, json.loads(payload), hdrs
    except ValueError:
        return code, payload, hdrs


class Base(unittest.TestCase):
    env = {}
    web = False

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        dist = None
        if cls.web:
            dist = Path(cls.tmp.name) / "dist"
            (dist / "assets").mkdir(parents=True)
            (dist / "index.html").write_text("<!doctype html><title>console</title>" + "x" * 2000)
            (dist / "assets" / "app-abc123.js").write_text("console.log('hi');" * 200)
        cls.r = RelayProc(cls.tmp.name, dist, **cls.env)
        cls.base = cls.r.base

    @classmethod
    def tearDownClass(cls):
        cls.r.stop()
        cls.tmp.cleanup()

    def call(self, *a, **kw):
        return call(self.base, *a, **kw)

    def events(self, **params):
        qs = "&".join(f"{k}={v}" for k, v in params.items())
        code, body, _ = self.call("GET", "/api/public/events?" + qs)
        self.assertEqual(code, 200)
        return body["events"]


class PublicApiTest(Base):
    def test_public_endpoints_need_no_token_and_leak_nothing(self):
        self.call("POST", "/api/telemetry", DEV, {"temp_c": 21.5, "rh_pct": 55, "lux": 40, "soil1_raw": 15000,
                                                  "light_on": True, "uptime_s": 100, "ssid": "my-phone", "ip": "1.2.3.4"})
        self.call("POST", "/api/log", BOT, {"kind": "decision", "summary": "浇 10 ml", "token": "x"})
        for path in ("/api/public/state", "/api/public/telemetry", "/api/public/photos", "/api/public/plans",
                     "/api/public/commands", "/api/public/events", "/api/public/timeline"):
            code, body, _ = self.call("GET", path)
            self.assertEqual(code, 200, path)
            text = json.dumps(body)
            for secret in (DEV, BOT, "my-phone", "1.2.3.4", "pbkdf2"):
                self.assertNotIn(secret, text, f"{path} leaks {secret}")
        code, s, _ = self.call("GET", "/api/public/state")
        self.assertEqual(s["telemetry"]["temp_c"], 21.5)
        self.assertTrue(s["device"]["online"])
        self.assertEqual(s["caps"]["source"], "default")
        self.assertIn("tank_level", s["unavailable"])

    def test_old_authenticated_endpoints_still_require_tokens(self):
        self.assertEqual(self.call("GET", "/api/state")[0], 401)
        self.assertEqual(self.call("GET", "/api/state", DEV)[0], 401)
        self.assertEqual(self.call("GET", "/api/state", BOT)[0], 200)
        self.assertEqual(self.call("POST", "/api/command", None, {"action": "photo"})[0], 401)
        self.assertEqual(self.call("GET", "/api/photos/latest")[0], 401)

    def test_auth_failure_logged(self):
        self.call("GET", "/api/state", "wrong")
        evs = self.events(type="server.auth_fail", limit=5)
        self.assertTrue(evs)
        self.assertEqual(evs[0]["level"], "warn")
        self.assertNotIn("wrong", json.dumps(evs))

    def test_telemetry_series_downsamples(self):
        for i in range(30):
            self.call("POST", "/api/telemetry", DEV, {"temp_c": 20 + i, "light_on": i % 2 == 0})
        code, full, _ = self.call("GET", "/api/public/telemetry?points=1000")
        self.assertGreaterEqual(len(full["t"]), 30)
        self.assertEqual(full["bucket_ms"], 0)
        code, small, _ = self.call("GET", "/api/public/telemetry?points=10&since=0")
        self.assertLessEqual(len(small["t"]), 11)
        self.assertGreater(small["bucket_ms"], 0)


class IncompleteBodyTest(Base):
    def test_half_uploaded_photo_is_rejected_and_not_stored(self):
        port = int(self.base.rsplit(":", 1)[1])
        with socket.create_connection(("127.0.0.1", port), timeout=5) as sk:
            sk.sendall((f"POST /api/photo HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {DEV}\r\n"
                        "Content-Type: image/jpeg\r\nContent-Length: 5000\r\n\r\n").encode() + b"\xff\xd8" + b"x" * 1000)
            sk.shutdown(socket.SHUT_WR)   # 模拟热点断线：只传了一部分
            resp = b""
            while chunk := sk.recv(4096):
                resp += chunk
        self.assertIn(b" 400 ", resp.split(b"\r\n", 1)[0])
        self.assertIn(b"incomplete body", resp)
        self.assertEqual(self.call("GET", "/api/public/photos")[1]["photos"], [])


class EventsTest(Base):
    def test_request_log_and_filters(self):
        self.call("GET", "/api/plan", BOT)
        evs = self.events(source="server", type="http.request", limit=50)
        self.assertTrue(any(e["detail"]["path"] == "/api/plan" and e["detail"]["role"] == "bot" for e in evs))
        e = evs[0]
        for k in ("id", "ts_ms", "source", "level", "type", "summary", "detail"):
            self.assertIn(k, e)
        # 公开接口只计数，不逐条记
        self.call("GET", "/api/public/state")
        evs = self.events(type="http.request", q="public", limit=50)
        self.assertFalse(any("/api/public/" in x["detail"]["path"] for x in evs))

    def test_incremental_after_id(self):
        latest = self.call("GET", "/api/public/events?limit=1")[1]["latest_id"]
        self.call("POST", "/api/log", BOT, {"kind": "alert", "summary": "设备离线 12 分钟"})
        code, body, _ = self.call("GET", f"/api/public/events?after_id={latest}&source=bot")
        self.assertEqual(body["order"], "asc")
        alerts = [e for e in body["events"] if e["type"] == "bot.alert"]
        self.assertEqual(len(alerts), 1)
        self.assertEqual(alerts[0]["level"], "warn")
        self.assertEqual(alerts[0]["detail"]["summary"], "设备离线 12 分钟")

    def test_device_events_and_forced_source(self):
        code, body, _ = self.call("POST", "/api/events", DEV, {"events": [
            {"type": "boot", "level": "warn", "summary": "开机：看门狗复位", "detail": {"reset_reason": "TASK_WDT"}},
            {"type": "esp.wifi_disconnected", "summary": "WiFi 断开", "age_s": 30, "source": "human"},
        ]})
        self.assertEqual(body["stored"], 2)
        evs = self.events(source="esp", type="esp.", limit=20)
        types = {e["type"] for e in evs}
        self.assertIn("esp.boot", types)
        self.assertIn("esp.wifi_disconnected", types)
        self.assertTrue(all(e["source"] == "esp" for e in evs))
        self.assertEqual(self.call("POST", "/api/events", None, {"events": []})[0], 401)

    def test_command_lifecycle_events_and_water_accounting(self):
        cid = self.call("POST", "/api/command", BOT, {"action": "water", "ml": 30, "reason": "test"})[1]["id"]
        nxt = self.call("GET", "/api/command/next", DEV)[1]
        self.assertEqual(nxt["id"], cid)
        self.call("POST", f"/api/command/{cid}/ack", DEV, {"ok": True, "requested_ms": 6000, "ran_ms": 3000,
                                                           "est_ml": 15.0, "detail": "pump ran, truncated by firmware cap"})
        types = [e["type"] for e in self.events(limit=50)]
        for t in ("bot.command", "esp.command_delivered", "esp.command_ack", "water.run", "esp.pump_cap"):
            self.assertIn(t, types)
        s = self.call("GET", "/api/public/state")[1]
        self.assertGreaterEqual(s["today"]["count"], 1)
        self.assertGreaterEqual(s["today"]["est_ml"], 15.0)
        tl = self.call("GET", "/api/public/timeline?since=0")[1]
        self.assertTrue(any(m["type"] == "water.run" for m in tl["markers"]))

    def test_derived_reboot_and_light_events(self):
        self.call("POST", "/api/telemetry", DEV, {"uptime_s": 5000, "light_on": False})
        self.call("POST", "/api/telemetry", DEV, {"uptime_s": 12, "light_on": True})
        types = [e["type"] for e in self.events(source="esp", limit=20)]
        self.assertIn("esp.reboot_detected", types)
        self.assertIn("light.state", types)


class AnomalyIntegrationTest(Base):
    def test_anomaly_events_land_in_event_table_and_timeline(self):
        for _ in range(3):
            self.call("POST", "/api/telemetry", DEV, {"light_on": True, "lux": 0.5, "temp_c": 20})
        evs = self.events(type="anomaly.light_dark", limit=5)
        self.assertTrue(evs, "灯开着但很暗应记一条 anomaly.light_dark")
        self.assertEqual(evs[0]["source"], "server")
        tl = self.call("GET", "/api/public/timeline?since=0")[1]
        self.assertTrue(any(m["type"].startswith("anomaly.") for m in tl["markers"]))


class BackfillAndGapTest(Base):
    def test_batch_backfill_keeps_sample_time_and_latest_stays_latest(self):
        self.call("POST", "/api/telemetry", DEV, {"temp_c": 25.0, "uptime_s": 1000})
        now = int(time.time() * 1000)
        rows = [{"ts_ms": now - 600_000 + i * 30_000, "temp_c": 18.0 + i, "uptime_s": 400 + i * 30} for i in range(5)]
        rows.append({"age_s": 60, "temp_c": 19.5})
        rows.append({"temp_c": 1})   # 没时间信息，丢弃
        code, body, _ = self.call("POST", "/api/telemetry/batch", DEV, {"rows": rows})
        self.assertEqual(body["stored"], 6)
        st = self.call("GET", "/api/state", BOT)[1]
        self.assertEqual(st["telemetry"]["temp_c"], 25.0, "补传的旧数据不能顶掉最新遥测")
        series = self.call("GET", f"/api/public/telemetry?since={now - 700_000}")[1]
        self.assertEqual(series["t"], sorted(series["t"]))
        self.assertIn(18.0, series["fields"]["temp_c"])
        self.assertTrue(self.events(type="esp.backfill"))

    def test_gap_detection(self):
        self.call("POST", "/api/telemetry", DEV, {"temp_c": 22})
        time.sleep(3.2)
        s = self.call("GET", "/api/public/state")[1]
        self.assertFalse(s["device"]["online"])
        self.assertTrue(s["gap"]["active"])
        self.assertTrue(self.events(type="telemetry.gap_start"))
        self.call("POST", "/api/telemetry", DEV, {"temp_c": 22})
        self.assertTrue(self.events(type="telemetry.gap_end"))
        tl = self.call("GET", "/api/public/timeline?since=0")[1]
        self.assertTrue(any(o["to_ms"] for o in tl["offline"]))


class AdminTest(Base):
    def login(self, pw=PASSWORD):
        code, body, hdrs = self.call("POST", "/api/admin/login", body={"password": pw})
        return code, body, hdrs.get("Set-Cookie", "")

    def test_login_cookie_flags_and_session(self):
        code, body, cookie = self.login()
        self.assertEqual(code, 200)
        for flag in ("HttpOnly", "SameSite=Strict", "Max-Age=1800", "Path=/api/admin"):
            self.assertIn(flag, cookie)
        tok = cookie.split(";")[0]
        s = self.call("GET", "/api/admin/session", headers={"Cookie": tok})[1]
        self.assertTrue(s["active"])
        self.assertGreater(s["expires_in_s"], 1700)
        self.assertFalse(self.call("GET", "/api/admin/session")[1]["active"])
        self.call("POST", "/api/admin/logout", headers={"Cookie": tok})
        self.assertFalse(self.call("GET", "/api/admin/session", headers={"Cookie": tok})[1]["active"])

    def test_human_command_requires_session_and_is_marked_human(self):
        hdr = {"X-Vibe-Admin": "1"}
        self.assertEqual(self.call("POST", "/api/admin/command", body={"action": "photo"}, headers=hdr)[0], 401)
        tok = self.login()[2].split(";")[0]
        hdr["Cookie"] = tok
        self.assertEqual(self.call("POST", "/api/admin/command", body={"action": "photo"},
                                   headers={"Cookie": tok})[0], 403)
        # 按秒数（ADR-0007）：默认单次上限 30 s
        code, body, _ = self.call("POST", "/api/admin/command", body={"action": "water", "seconds": 31}, headers=hdr)
        self.assertEqual((code, body["error"], body["max_seconds"]), (400, "over_cap", 30))
        self.assertEqual(self.call("POST", "/api/admin/command", body={"action": "water", "seconds": True}, headers=hdr)[0], 400)
        code, body, _ = self.call("POST", "/api/admin/command", body={"action": "water", "ml": 999}, headers=hdr)
        self.assertEqual((code, body["error"], body["max_ml"]), (400, "over_cap", 150.0))
        code, body, _ = self.call("POST", "/api/admin/command", body={"action": "water", "seconds": 10, "reason": "演示"},
                                  headers=hdr)
        self.assertEqual(code, 200)
        cid = body["id"]
        nxt = self.call("GET", "/api/command/next", DEV)[1]
        self.assertEqual(nxt["command"]["source"], "human")
        self.assertEqual(nxt["command"]["seconds"], 10)
        c = self.call("GET", f"/api/public/commands/{cid}")[1]
        self.assertEqual(c["source"], "human")
        self.assertEqual(c["status"], "delivered")
        s = self.call("GET", "/api/public/state")[1]
        self.assertGreaterEqual(s["human_interventions"], 1)
        evs = self.events(source="human", limit=10)
        self.assertTrue(any(e["type"] == "human.command" for e in evs))
        self.assertTrue(any(e["type"] == "human.login" for e in evs))

    def test_legacy_dashboard_commands_count_as_human(self):
        cid = self.call("POST", "/api/command", BOT, {"action": "photo", "source": "dashboard"})[1]["id"]
        self.assertEqual(self.call("GET", f"/api/public/commands/{cid}")[1]["source"], "human")


class LockoutTest(Base):
    def test_rate_limit_and_lockout(self):
        codes = [self.call("POST", "/api/admin/login", body={"password": "nope"})[0] for _ in range(5)]
        self.assertEqual(codes[:4], [401] * 4)
        self.assertEqual(codes[4], 429)
        code, body, hdrs = self.call("POST", "/api/admin/login", body={"password": PASSWORD})
        self.assertEqual(code, 429, "锁定期间正确密码也不放行")
        self.assertIn("Retry-After", hdrs)
        self.assertTrue(self.events(type="server.login_fail"))


class NotConfiguredTest(Base):
    env = {"DASH_ADMIN_PASSWORD_HASH": ""}

    def test_login_disabled_without_hash(self):
        self.assertEqual(self.call("POST", "/api/admin/login", body={"password": "x"})[0], 503)
        self.assertFalse(self.call("GET", "/api/public/state")[1]["admin"]["configured"])


class StaticTest(Base):
    web = True

    def test_dash_serves_spa_with_gzip_and_cache(self):
        code, body, hdrs = self.call("GET", "/dash/", headers={"Accept-Encoding": "gzip"}, raw=True)
        self.assertEqual(code, 200)
        self.assertEqual(hdrs["Content-Encoding"], "gzip")
        self.assertIn("text/html", hdrs["Content-Type"])
        self.assertEqual(hdrs["Cache-Control"], "no-cache")
        self.assertIn(b"console", gzip.decompress(body))
        code, body, hdrs = self.call("GET", "/dash/assets/app-abc123.js", raw=True)
        self.assertEqual(code, 200)
        self.assertIn("javascript", hdrs["Content-Type"])
        self.assertIn("immutable", hdrs["Cache-Control"])
        etag = hdrs["ETag"]
        self.assertEqual(self.call("GET", "/dash/assets/app-abc123.js", headers={"If-None-Match": etag}, raw=True)[0], 304)
        self.assertEqual(self.call("GET", "/dash/assets/missing.js", raw=True)[0], 404)
        self.assertIn(b"console", self.call("GET", "/dash/logs", raw=True)[1])   # SPA 路由回退
        self.assertEqual(self.call("GET", "/dash/../relay.py", raw=True)[0] in (200, 404), True)
        self.assertNotIn(b"DEVICE_TOKEN", self.call("GET", "/dash/../relay.py", raw=True)[1])

    def test_legacy_route(self):
        code, body, _ = self.call("GET", "/dash/legacy", raw=True)
        self.assertEqual(code, 200)
        self.assertIn("测试工作台".encode(), body)


class FallbackTest(Base):
    def test_dash_falls_back_to_legacy_without_dist(self):
        code, body, _ = self.call("GET", "/dash/", raw=True)
        self.assertEqual(code, 200)
        self.assertIn("测试工作台".encode(), body)


class MigrationTest(unittest.TestCase):
    """v0.2 的旧库（没有 ts_ms / source / events）启动 v0.3 后能直接用。"""

    def test_migrate_old_db(self):
        with tempfile.TemporaryDirectory() as d:
            con = sqlite3.connect(Path(d) / "relay.db")
            con.executescript("""
                CREATE TABLE telemetry(id INTEGER PRIMARY KEY, ts TEXT, body TEXT);
                CREATE TABLE photos(id INTEGER PRIMARY KEY, ts TEXT, name TEXT, bytes INTEGER);
                CREATE TABLE plans(version INTEGER PRIMARY KEY, ts TEXT, body TEXT);
                CREATE TABLE commands(id INTEGER PRIMARY KEY, ts TEXT, body TEXT, status TEXT DEFAULT 'pending',
                                      delivered_ts TEXT, ack_ts TEXT, result TEXT);
                CREATE TABLE logs(id INTEGER PRIMARY KEY, ts TEXT, body TEXT);
                INSERT INTO telemetry(ts, body) VALUES('2026-12-17T03:00:00+00:00', '{"temp_c": 20.5}');
                INSERT INTO commands(ts, body, status) VALUES('2026-12-17T03:00:00+00:00',
                    '{"action":"light","on":true,"source":"dashboard"}', 'done');
            """)
            con.commit()
            con.close()
            r = RelayProc(d)
            try:
                s = call(r.base, "GET", "/api/public/state")[1]
                self.assertEqual(s["telemetry"]["temp_c"], 20.5)
                self.assertEqual(s["telemetry"]["ts_ms"], 1797476400000)
                self.assertEqual(s["human_interventions"], 1)
                self.assertEqual(call(r.base, "GET", "/api/state", BOT)[1]["telemetry"]["temp_c"], 20.5)
            finally:
                r.stop()


class E2ECheckTest(Base):
    def test_existing_e2e_check_passes(self):
        out = subprocess.run([sys.executable, str(RELAY_DIR / "e2e_check.py"), self.base, DEV, BOT],
                             capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
        self.assertIn("ALL PASS", out.stdout)


if __name__ == "__main__":
    unittest.main()
