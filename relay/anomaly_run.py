#!/usr/bin/env python3
"""把 anomaly.py 作为独立服务运行：每 15 s 读一次本机 relay 的 /api/state，有新遥测就检测。

给还没接入检测的 relay 版本用；relay v0.3 自己接入后要停掉这个服务，否则会重复叫醒。
和 relay 用同一个 .env（RELAY_PORT、RELAY_BOT_TOKEN、GROK_WEBHOOK_URL、GROK_WEBHOOK_KEY）。输出到 journal。
"""
import json
import os
import time
import urllib.request
from datetime import datetime

from anomaly import AnomalyWatcher, light_should_be_on

POLL_S = 15
URL = f"http://127.0.0.1:{os.environ.get('RELAY_PORT', '8000')}/api/state"


def log(level, type_, summary, detail=None):
    print(json.dumps({"level": level, "type": type_, "summary": summary, "detail": detail or {}}, ensure_ascii=False), flush=True)


def fetch():
    req = urllib.request.Request(URL, headers={"Authorization": "Bearer " + os.environ["RELAY_BOT_TOKEN"]})
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.load(r)


def remember(state, seen):
    """relay 只返回最近 10 条命令，开灯命令可能被挤掉，所以自己记住 24 小时内的灯命令。
    人工测试命令（reason 以 [mac-test] 开头）不算 bot 的意图。"""
    for c in state.get("recent_commands") or []:
        if c["command"].get("action") != "light":
            continue
        cmd = dict(c["command"])
        if str(cmd.get("reason") or "").startswith("[mac-test]"):
            cmd["source"] = "human"
        seen[c["id"]] = {"ts_s": datetime.fromisoformat(c["ts"]).timestamp(), "command": cmd, "status": c["status"]}
    for i in [i for i, c in seen.items() if time.time() - c["ts_s"] > 86400]:
        del seen[i]


def main():
    state, seen, last_ts, relay_ok = {}, {}, None, True
    watch = AnomalyWatcher(log, lambda now: light_should_be_on(
        list(seen.values()), (state.get("plan") or {}).get("plan"), bool((state.get("telemetry") or {}).get("plan_exec")), now))
    log("info", "anomaly.start", "异常检测启动", {"webhook": bool(watch.url and watch.key)})
    while True:
        try:
            state = fetch()
            remember(state, seen)
            tel = state.get("telemetry") or {}
            if tel.get("ts") and tel["ts"] != last_ts:
                first, last_ts = last_ts is None, tel["ts"]
                # 刚启动时库里最后一条可能是旧的，不能当成设备在线
                if not first or time.time() - datetime.fromisoformat(last_ts).timestamp() < 120:
                    watch.on_telemetry(tel)
            if not relay_ok:
                log("info", "anomaly.relay_ok", "relay 恢复")
            relay_ok = True
        except Exception as e:
            if relay_ok:
                log("error", "anomaly.relay_unreachable", f"读不到 relay：{type(e).__name__}: {e}")
            relay_ok = False
        watch.tick()
        time.sleep(POLL_S)


if __name__ == "__main__":
    main()
