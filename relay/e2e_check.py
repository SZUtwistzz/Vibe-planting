#!/usr/bin/env python3
"""对 relay 走一遍完整链路（模拟 ESP32 + bot）。
用法：python3 e2e_check.py http://host:8000 <device_token> <bot_token>
"""
import json
import sys
import urllib.request

BASE, DEV, BOT = sys.argv[1].rstrip("/"), sys.argv[2], sys.argv[3]


def call(method, path, token=None, body=None, ctype="application/json"):
    data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode()
    req = urllib.request.Request(BASE + path, data=data, method=method)
    if token:
        req.add_header("Authorization", "Bearer " + token)
    if data is not None:
        req.add_header("Content-Type", ctype)
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            raw, code = r.read(), r.status
    except urllib.error.HTTPError as e:
        raw, code = e.read(), e.code
    try:
        return code, json.loads(raw)
    except ValueError:
        return code, raw


def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond:
        sys.exit(1)


check("health", call("GET", "/health")[0] == 200)
check("无 token 被拒", call("GET", "/api/state")[0] == 401)
check("device 不能读 state", call("GET", "/api/state", DEV)[0] == 401)
code, r = call("PUT", "/api/plan", BOT, {"light": [["06:00", "22:00"]], "note": "e2e"})
check("bot 写计划", code == 200)
ver = r["version"]
code, r = call("POST", "/api/telemetry", DEV, {"t": 22.5, "rh": 60, "rssi": -40, "src": "e2e"})
check("device 上报遥测，回带计划版本", code == 200 and r["plan_version"] == ver)
check("device 读计划", call("GET", "/api/plan", DEV)[1]["version"] == ver)
jpeg = b"\xff\xd8\xff\xe0" + b"0" * 1000 + b"\xff\xd9"
code, r = call("POST", "/api/photo", DEV, jpeg, "image/jpeg")
check("device 传照片", code == 200)
code, r = call("POST", "/api/command", BOT, {"action": "light", "on": True, "src": "e2e"})
cid = r["id"]
code, r = call("GET", "/api/command/next", DEV)
check("device 取到命令", r.get("id") == cid)
check("device ack", call("POST", f"/api/command/{cid}/ack", DEV, {"ok": True, "detail": "e2e"})[0] == 200)
code, s = call("GET", "/api/state", BOT)
check("bot 读 state：遥测/照片/命令结果都在",
      code == 200 and s["telemetry"]["src"] == "e2e" and s["photo"]
      and s["recent_commands"][0]["status"] == "done")
code, img = call("GET", "/api/photos/latest", BOT)
check("bot 取最新照片", code == 200 and img == jpeg)
print("ALL PASS")
