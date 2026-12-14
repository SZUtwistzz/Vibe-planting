#!/usr/bin/env python3
"""vp —— Grok bot 调用 relay 的命令行工具（只用 Python 标准库）。

环境变量：
  VP_BASE   relay 地址，如 http://<server>:8000
  VP_TOKEN  bot token
用法：
  vp.py state                      # 最新遥测 + 最新照片 + 当前计划 + 最近 10 条命令
  vp.py telemetry [N]              # 最近 N 条遥测（默认 50）
  vp.py photo [文件名|latest] [-o out.jpg]   # 下载照片（默认最新）
  vp.py photos                     # 最近 50 张照片列表
  vp.py plan                       # 读当前计划
  vp.py plan-set plan.json         # 写新计划（版本号 +1）
  vp.py cmd water PUMP_MS          # 即时浇水（毫秒）
  vp.py cmd light on|off           # 即时开/关灯
  vp.py cmd photo                  # 让设备马上拍一张
  vp.py log "文字" [--kind decision|observation|alert|human]  # 写日志
  vp.py logs                       # 读最近 100 条日志
"""
import json
import os
import sys
import urllib.error
import urllib.request

BASE = os.environ.get("VP_BASE", "").rstrip("/")
TOKEN = os.environ.get("VP_TOKEN", "")


def call(method, path, body=None, raw=False):
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode()
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header("Authorization", "Bearer " + TOKEN)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            payload = r.read()
    except urllib.error.HTTPError as e:
        sys.exit(f"HTTP {e.code}: {e.read().decode(errors='replace')}")
    except urllib.error.URLError as e:
        sys.exit(f"relay 不可达: {e.reason}")
    return payload if raw else json.loads(payload)


def out(obj):
    print(json.dumps(obj, ensure_ascii=False, indent=2))


def main(argv):
    if not BASE or not TOKEN:
        sys.exit("请先设置 VP_BASE 和 VP_TOKEN")
    if not argv:
        sys.exit(__doc__)
    c, a = argv[0], argv[1:]
    if c == "state":
        return out(call("GET", "/api/state"))
    if c == "telemetry":
        return out(call("GET", f"/api/telemetry?limit={int(a[0]) if a else 50}"))
    if c == "photos":
        return out(call("GET", "/api/photos"))
    if c == "photo":
        name = a[0] if a and not a[0].startswith("-") else "latest"
        dest = a[a.index("-o") + 1] if "-o" in a else "latest.jpg"
        data = call("GET", f"/api/photos/{name}", raw=True)
        with open(dest, "wb") as f:
            f.write(data)
        return print(f"saved {dest} ({len(data)} bytes)")
    if c == "plan":
        return out(call("GET", "/api/plan"))
    if c == "plan-set":
        with open(a[0], encoding="utf-8") as f:
            plan = json.load(f)
        return out(call("PUT", "/api/plan", plan))
    if c == "cmd":
        if not a:
            sys.exit("cmd water PUMP_MS | cmd light on|off | cmd photo")
        if a[0] == "water":
            body = {"action": "water", "pump_ms": int(a[1])}
        elif a[0] == "light":
            body = {"action": "light", "on": a[1] == "on"}
        elif a[0] == "photo":
            body = {"action": "photo"}
        else:
            sys.exit(f"未知命令 {a[0]}")
        return out(call("POST", "/api/command", body))
    if c == "log":
        kind = a[a.index("--kind") + 1] if "--kind" in a else "decision"
        return out(call("POST", "/api/log", {"kind": kind, "text": a[0]}))
    if c == "logs":
        return out(call("GET", "/api/log"))
    sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
