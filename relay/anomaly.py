"""异常检测：只比对数字，不做任何种植决定；发现异常就用 webhook 叫醒 Grok bot。

relay 的接法（v0.3）：
    WATCH = AnomalyWatcher(emit=lambda level, type_, summary, detail: EVENTS.emit("server", level, type_, summary, detail),
                           light_expected=lambda now: light_should_be_on(commands, plan, plan_exec, now))
    TEL.live(body) 之后调用 WATCH.on_telemetry(body)；housekeeping 每 15 s 调用 WATCH.tick()。
环境变量 GROK_WEBHOOK_URL / GROK_WEBHOOK_KEY，不设则只检测、写事件，不叫醒。

只有"刚出现"和"持续未恢复满 REPEAT_S"的异常才叫醒，两次叫醒至少隔 WAKE_GAP_S，期间的新异常合并成一次，
所以不会反复消耗 bot 额度。阈值都是【假设】，空跑后按真实数据调整。
"""
import json
import os
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from datetime import datetime, timedelta, timezone

CST = timezone(timedelta(hours=8))

OFFLINE_S = 300              # 多久没遥测算离线（热点短暂抖动不报）
CONFIRM = 2                  # 状态类异常连续几条遥测才算数，恢复同理
TEMP_LOW, TEMP_HIGH = 8.0, 32.0
TEMP_JUMP, RH_JUMP = 3.0, 15.0       # JUMP_WINDOW_S 内的变化
SOIL_JUMP = 1500                     # 平时噪声约 ±100
JUMP_WINDOW_S = 600
LIT_MIN_LUX = 5.0            # 灯该亮却低于它：灯没电、线松，或光照传感器被挡
WATER_QUIET_S = 1800         # 浇水后这段时间内土壤变湿是正常的
REBOOTS, REBOOT_WINDOW_S = 3, 1800
REPEAT_S = 3600              # 一直没恢复时，隔多久再叫一次
WAKE_GAP_S = 300
MAX_WAKES_PER_DAY = 24       # 防止阈值不合适时把 bot 额度耗光

SENSORS = {"temp_c": "气温", "rh_pct": "空气湿度", "lux": "光照", "soil1_raw": "1 号土壤", "soil2_raw": "2 号土壤"}


def _num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def light_should_be_on(commands, plan, plan_exec, now):
    """按 bot 的意图推算灯现在该不该亮；推不出来返回 None。

    commands: [{"ts_s", "command", "status"}]，顺序不限。人从控制台关灯（source=human/dashboard）不改变 bot 的意图，
    所以仍会报异常，让 bot 知道。
    """
    cmds = sorted((c for c in commands if c["status"] == "done" and c["command"].get("action") == "light"
                   and c["command"].get("source") not in ("human", "dashboard")), key=lambda c: c["ts_s"])
    if cmds:
        last = cmds[-1]
        minutes = _num(last["command"].get("minutes")) or 60
        if now < last["ts_s"] + minutes * 60:
            return bool(last["command"].get("on"))
    if not plan_exec:
        return False if cmds else None
    hm = datetime.fromtimestamp(now, CST).strftime("%H:%M")
    return any(a <= hm < b for a, b in (plan or {}).get("light", []))


class AnomalyWatcher:
    def __init__(self, emit, light_expected=lambda now: None, url=None, key=None, post=None, clock=time.time):
        self.emit, self.light_expected, self.clock = emit, light_expected, clock
        self.url = os.environ.get("GROK_WEBHOOK_URL", "") if url is None else url
        self.key = os.environ.get("GROK_WEBHOOK_KEY", "") if key is None else key
        self.post = post or self._post
        self.lock = threading.Lock()
        self.hist = deque()          # (ts, body)，只留 JUMP_WINDOW_S
        self.active = {}             # kind -> {"since", "notified", "summary", "detail"}
        self.streak = {}             # kind -> 连续异常（正数）/ 正常（负数）条数
        self.reboots = deque()
        self.pending = {}            # 等着合并发出去的异常
        self.wakes = deque()
        self.last_rx = clock()
        self.seen = set()
        self.last_uptime = None
        self.last_pump = None
        self.last_water = None
        self.retry_at = 0
        self.capped = False

    # ---------- 检测 ----------
    def on_telemetry(self, body):
        now = self.clock()
        with self.lock:
            self.last_rx = now
            self._state("offline", False, "", {}, now, confirm=1)
            self._track_device(body, now)

            lux, on, want = _num(body.get("lux")), body.get("light_on"), self.light_expected(now)
            self._state("light_off", want is True and on is False, "灯应该亮着，但已经关了", {"lux": lux}, now)
            self._state("light_dark", on is True and lux is not None and lux < LIT_MIN_LUX,
                        f"灯显示开着，但光照只有 {lux} lux", {"lux": lux, "threshold": LIT_MIN_LUX}, now)
            t = _num(body.get("temp_c"))
            if t is not None:
                self._state("temp_range", not TEMP_LOW <= t <= TEMP_HIGH, f"气温 {t} °C 超出 {TEMP_LOW:g}–{TEMP_HIGH:g} °C",
                            {"value": t, "low": TEMP_LOW, "high": TEMP_HIGH}, now)
            self.seen |= {f for f in SENSORS if _num(body.get(f)) is not None}
            for f, name in SENSORS.items():
                self._state(f"sensor_{f}", f in self.seen and _num(body.get(f)) is None, f"{name}读不到了", {"field": f}, now)
            self._state("reboots", len(self.reboots) >= REBOOTS,
                        f"{REBOOT_WINDOW_S // 60} 分钟内重启了 {len(self.reboots)} 次", {"count": len(self.reboots)}, now, confirm=1)

            watered = self.last_water is not None and now - self.last_water < WATER_QUIET_S
            self._jump("temp_c", TEMP_JUMP, body, now)
            self._jump("rh_pct", RH_JUMP, body, now)
            for f in ("soil1_raw", "soil2_raw"):
                self._jump(f, SOIL_JUMP, body, now, ignore_drop=watered)
            self.hist.append((now, {f: body.get(f) for f in SENSORS}))
            while now - self.hist[0][0] > JUMP_WINDOW_S:
                self.hist.popleft()

    def _track_device(self, body, now):
        up = _num(body.get("uptime_s"))
        if up is not None:
            if self.last_uptime is not None and up + 5 < self.last_uptime:
                self.reboots.append(now)
            self.last_uptime = up
        while self.reboots and now - self.reboots[0] > REBOOT_WINDOW_S:
            self.reboots.popleft()
        pump = _num(body.get("pump_today_ms"))
        if pump is not None:
            if self.last_pump is not None and pump > self.last_pump:
                self.last_water = now
            self.last_pump = pump

    def _state(self, kind, bad, summary, detail, now, confirm=CONFIRM):
        """会持续的异常：连续 confirm 条才成立，也要连续 confirm 条才算恢复。"""
        s = self.streak.get(kind, 0)
        s = max(s, 0) + 1 if bad else min(s, 0) - 1
        self.streak[kind] = s
        a = self.active.get(kind)
        if bad and not a and s >= confirm:
            self.active[kind] = {"since": now, "notified": now}
            self._raise(kind, summary, detail, now)
        elif bad and a and now - a["notified"] >= REPEAT_S:
            a["notified"] = now
            self._raise(kind, f"{summary}（已持续 {int((now - a['since']) / 60)} 分钟）", detail, now)
        elif not bad and a and -s >= confirm:
            del self.active[kind]
            self.pending.pop(kind, None)
            self.emit("info", f"anomaly.{kind}_resolved", f"恢复正常，持续了 {int((now - a['since']) / 60)} 分钟", {})

    def _jump(self, field, limit, body, now, ignore_drop=False):
        """突变：和窗口内的旧读数比。报过一次就以新读数为基准，不会反复报同一次突变。"""
        v = _num(body.get(field))
        old = [(_num(b.get(field)), ts) for ts, b in self.hist if now - ts <= JUMP_WINDOW_S and _num(b.get(field)) is not None]
        if v is None or not old:
            return
        ref = max((x for x, _ in old), key=lambda x: abs(v - x))
        if abs(v - ref) < limit:
            return
        for _, b in self.hist:
            b[field] = None
        if ignore_drop and v < ref:
            return
        self._raise(f"{field}_jump", f"{SENSORS[field]}突变：{ref:g} → {v:g}", {"from": ref, "value": v, "threshold": limit}, now)

    def _raise(self, kind, summary, detail, now):
        self.emit("warn", f"anomaly.{kind}", summary, detail)
        self.pending[kind] = {"kind": kind, "summary": summary, "detail": detail,
                              "cst": datetime.fromtimestamp(now, CST).strftime("%m-%d %H:%M:%S")}

    # ---------- 叫醒 ----------
    def tick(self):
        """由后台线程定期调用：检查离线，并把攒着的异常合并成一次 webhook。"""
        now = self.clock()
        with self.lock:
            gap = now - self.last_rx
            if gap > OFFLINE_S:
                self._state("offline", True, f"设备已 {int(gap / 60)} 分钟没有上报", {"gap_s": int(gap)}, now, confirm=1)
            if not self.pending or not (self.url and self.key):
                if not (self.url and self.key):
                    self.pending.clear()
                return
            while self.wakes and now - self.wakes[0] > 86400:
                self.wakes.popleft()
            if now < self.retry_at or (self.wakes and now - self.wakes[-1] < WAKE_GAP_S):
                return
            if len(self.wakes) >= MAX_WAKES_PER_DAY:
                if not self.capped:
                    self.capped = True
                    self.emit("error", "server.wake_capped", f"24 小时内已叫醒 bot {MAX_WAKES_PER_DAY} 次，暂停叫醒", {})
                return
            self.capped = False
            batch = dict(self.pending)
        payload = {"source": "vibe-relay", "anomalies": list(batch.values())}
        t0 = time.time()
        status = self.post(payload)          # 不占锁：网络慢时不能挡住遥测
        ok = isinstance(status, int) and 200 <= status < 300
        with self.lock:
            if ok:
                self.wakes.append(now)
                for k, v in batch.items():
                    if self.pending.get(k) is v:
                        del self.pending[k]
            else:
                self.retry_at = now + 60
        self.emit("info" if ok else "error", "server.wake_bot",
                  f"叫醒 bot {'成功' if ok else '失败，60 秒后重试'}：{'、'.join(batch)}",
                  {"status": status, "ms": int((time.time() - t0) * 1000), "kinds": list(batch)})

    def _post(self, payload):
        """返回 HTTP 状态码，或错误类型名。绝不带出网址和密钥。"""
        if not self.url.startswith("https://"):
            return "url_not_https"
        req = urllib.request.Request(self.url, data=json.dumps(payload, ensure_ascii=False).encode(), method="POST")
        req.add_header("Authorization", "Bearer " + self.key)
        req.add_header("Content-Type", "application/json")
        req.add_header("User-Agent", "vibe-relay/1.0")   # 默认的 Python-urllib 会被对方网关 403
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status
        except urllib.error.HTTPError as e:
            return e.code
        except Exception as e:
            return type(e).__name__
