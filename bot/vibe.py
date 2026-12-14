#!/usr/bin/env python3
"""Grok bot 调 relay 的唯一工具。只用 Python 3 标准库。

配置（二选一）：
  环境变量 RELAY_BASE、RELAY_BOT_TOKEN
  或文件 ~/.vibe-relay.env（同名两行 KEY=VALUE，chmod 600）

每个子命令打印一段 JSON 到 stdout，退出码 0 = 成功，非 0 = 失败（stderr 有原因）。
说明见 bot/tools.md。
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

CST = timezone(timedelta(hours=8))  # 宿舍和计划都用北京时间

# 软上限：只拦明显写错的数（比如 2000 ml）。真正的硬上限在固件 config.h，bot 无法越过。
# 【假设】水泵流量未实测，下面两个数等实测后按 facts 更新。
SOFT_MAX_ML_PER_EVENT = 60
SOFT_MAX_ML_PER_DAY = 400
OUTAGE = ("00:00", "06:00")  # 断电断网时段（facts #2）
STALE_MIN = 10               # 非断网时段遥测超过这么久没更新 = 设备离线


def load_config():
    base = os.environ.get("RELAY_BASE")
    tok = os.environ.get("RELAY_BOT_TOKEN")
    f = Path.home() / ".vibe-relay.env"
    if (not base or not tok) and f.is_file():
        for line in f.read_text().splitlines():
            k, _, v = line.strip().partition("=")
            if k == "RELAY_BASE" and not base:
                base = v.strip()
            if k == "RELAY_BOT_TOKEN" and not tok:
                tok = v.strip()
    if not base or not tok:
        die("缺少 RELAY_BASE / RELAY_BOT_TOKEN（环境变量或 ~/.vibe-relay.env）")
    return base.rstrip("/"), tok


def die(msg, code=1):
    print(json.dumps({"ok": False, "error": msg}, ensure_ascii=False), file=sys.stderr)
    sys.exit(code)


def out(obj):
    print(json.dumps(obj, ensure_ascii=False, indent=2))


def call(method, path, body=None, raw=False, retries=3):
    base, tok = load_config()
    data = json.dumps(body).encode() if body is not None else None
    last = None
    for i in range(retries):
        req = urllib.request.Request(base + path, data=data, method=method)
        req.add_header("Authorization", "Bearer " + tok)
        if data is not None:
            req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                b = r.read()
                return b if raw else json.loads(b)
        except urllib.error.HTTPError as e:
            msg = e.read().decode(errors="replace")[:300]
            if e.code < 500:
                die(f"HTTP {e.code} {method} {path}: {msg}")
            last = f"HTTP {e.code}: {msg}"
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            last = f"网络错误: {e}"
        time.sleep(2 * (i + 1))
    die(f"{method} {path} 重试 {retries} 次仍失败（{last}）。relay 可能不可达，不要连续重复下发命令。")


def parse_ts(s):
    return datetime.fromisoformat(s) if s else None


def in_outage(t):
    hm = t.astimezone(CST).strftime("%H:%M")
    return OUTAGE[0] <= hm < OUTAGE[1]


def to_cst(s):
    t = parse_ts(s)
    return t.astimezone(CST).strftime("%m-%d %H:%M:%S") if t else None


# ---------------- 子命令 ----------------

def cmd_state(a):
    s = call("GET", "/api/state")
    now = parse_ts(s["server_ts"])
    tel = s.get("telemetry")
    age = round((now - parse_ts(tel["ts"])).total_seconds() / 60, 1) if tel else None
    pending = [c for c in s["recent_commands"] if c["status"] in ("pending", "delivered")]
    warn = []
    if tel is None:
        warn.append("relay 里还没有任何遥测")
    elif age > STALE_MIN and not in_outage(now):
        warn.append(f"设备离线：遥测已 {age} 分钟没更新（不在断网时段）")
    if pending:
        warn.append(f"{len(pending)} 条命令还没执行完：{[c['id'] for c in pending]}")
    out({
        "now_cst": now.astimezone(CST).strftime("%Y-%m-%d %H:%M:%S"),
        "in_outage_window": in_outage(now),
        "telemetry_age_min": age,
        "warnings": warn,
        "telemetry": tel and {**tel, "ts_cst": to_cst(tel["ts"])},
        "latest_photo": s.get("photo") and {**s["photo"], "ts_cst": to_cst(s["photo"]["ts"])},
        "plan": s["plan"],
        "recent_commands": [
            {"id": c["id"], "cst": to_cst(c["ts"]), "command": c["command"], "status": c["status"], "result": c["result"]}
            for c in s["recent_commands"]
        ],
    })


def cmd_history(a):
    rows = call("GET", f"/api/telemetry?limit={a.limit}")
    rows = list(reversed(rows))  # 旧 -> 新
    if a.fields:
        keep = ["ts"] + a.fields.split(",")
        rows = [{k: r.get(k) for k in keep} for r in rows]
    for r in rows:
        r["ts"] = to_cst(r["ts"])
    out({"count": len(rows), "order": "old->new", "tz": "CST(UTC+8)", "rows": rows})


def cmd_photo(a):
    name = a.name or "latest"
    data = call("GET", f"/api/photos/{name}", raw=True)
    dest = Path(a.out).expanduser()
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)
    meta = call("GET", "/api/photos")
    info = next((p for p in meta if name == "latest" or p["url"].endswith(name)), None)
    out({"saved": str(dest), "bytes": len(data), "taken_cst": info and to_cst(info["ts"]),
         "hint": "用读图能力打开这个文件再做判断"})


def cmd_photos(a):
    rows = call("GET", "/api/photos")[: a.limit]
    out([{"name": p["url"].rsplit("/", 1)[1], "cst": to_cst(p["ts"]), "bytes": p["bytes"]} for p in rows])


def cmd_plan_get(a):
    out(call("GET", "/api/plan"))


HM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


def validate_plan(p):
    errs, warns = [], []
    if p.get("schema") != 1:
        errs.append('需要 "schema": 1')
    for i, w in enumerate(p.get("light", [])):
        if not (isinstance(w, list) and len(w) == 2 and all(isinstance(x, str) and HM.match(x) for x in w)):
            errs.append(f"light[{i}] 应为 [\"HH:MM\", \"HH:MM\"]")
        elif w[0] >= w[1]:
            errs.append(f"light[{i}] 开始必须早于结束，且不跨零点")
        elif w[0] < OUTAGE[1]:
            warns.append(f"light[{i}] 落在 00:00–06:00 断电时段，会吃充电宝电量")
    total = 0
    for i, w in enumerate(p.get("water", [])):
        if not (isinstance(w, dict) and isinstance(w.get("at"), str) and HM.match(w["at"])):
            errs.append(f"water[{i}].at 应为 \"HH:MM\"")
            continue
        ml = w.get("ml")
        if not isinstance(ml, (int, float)) or ml <= 0:
            errs.append(f"water[{i}].ml 应为正数")
            continue
        if ml > SOFT_MAX_ML_PER_EVENT:
            errs.append(f"water[{i}].ml={ml} 超过单次软上限 {SOFT_MAX_ML_PER_EVENT} ml，拆成多次")
        total += ml
    if total > SOFT_MAX_ML_PER_DAY:
        errs.append(f"每日计划浇水 {total} ml 超过软上限 {SOFT_MAX_ML_PER_DAY} ml")
    if not isinstance(p.get("reason"), str) or len(p["reason"].strip()) < 2:
        errs.append('需要 "reason"：一句话说明为什么这么定')
    return errs, warns, total


def cmd_plan_set(a):
    p = json.loads(Path(a.file).read_text() if a.file else a.json)
    errs, warns, total = validate_plan(p)
    if errs:
        die("计划没写入：" + "；".join(errs), 2)
    if a.dry_run:
        return out({"dry_run": True, "valid": True, "warnings": warns, "daily_water_ml": total})
    r = call("PUT", "/api/plan", p)
    out({**r, "warnings": warns, "daily_water_ml": total,
         "note": "设备下次上报遥测时（≤1 个上报周期）才会拉到新计划"})


def send_command(body, wait):
    s = call("GET", "/api/state")
    busy = [c for c in s["recent_commands"]
            if c["status"] in ("pending", "delivered") and c["command"].get("action") == body["action"]]
    if busy:
        die(f"已有同类命令 {[c['id'] for c in busy]} 还没执行完，先等它们的结果，不要重复下发", 3)
    r = call("POST", "/api/command", body)
    cid = r["id"]
    if in_outage(parse_ts(s["server_ts"])):
        return out({"id": cid, "status": "pending",
                    "note": "现在是 00:00–06:00 断网时段，命令会在 06:00 后才被设备取走"})
    deadline = time.time() + wait
    while time.time() < deadline:
        time.sleep(5)
        for c in call("GET", "/api/state")["recent_commands"]:
            if c["id"] == cid and c["status"] in ("done", "failed"):
                return out({"id": cid, "status": c["status"], "result": c["result"]})
    out({"id": cid, "status": "pending_or_delivered",
         "note": f"{wait}s 内没收到 ack。下次醒来用 state 查这条命令，不要重发"})


def cmd_water(a):
    if a.ml <= 0 or a.ml > SOFT_MAX_ML_PER_EVENT:
        die(f"ml 必须在 1–{SOFT_MAX_ML_PER_EVENT} 之间", 2)
    if not a.reason:
        die("需要 --reason", 2)
    send_command({"action": "water", "ml": a.ml, "reason": a.reason}, a.wait)


def cmd_light(a):
    if not a.reason:
        die("需要 --reason", 2)
    body = {"action": "light", "on": a.state == "on", "minutes": a.minutes, "reason": a.reason}
    send_command(body, a.wait)


def cmd_snap(a):
    send_command({"action": "photo", "reason": a.reason or "bot 需要新照片"}, a.wait)


def cmd_log(a):
    body = {"kind": a.kind, "summary": a.summary}
    if a.observation:
        body["observation"] = a.observation
    if a.decision:
        body["decision"] = a.decision
    if a.reason:
        body["reason"] = a.reason
    out(call("POST", "/api/log", body))


def cmd_logs(a):
    rows = call("GET", "/api/log")[: a.limit]
    for r in rows:
        r["ts"] = to_cst(r["ts"])
    out(rows)


def main():
    ap = argparse.ArgumentParser(prog="vibe.py", description="Grok bot 的 relay 工具，说明见 bot/tools.md")
    sp = ap.add_subparsers(dest="cmd", required=True)

    sp.add_parser("state", help="一次看全：最新遥测/照片/计划/命令 + 告警").set_defaults(f=cmd_state)

    p = sp.add_parser("history", help="历史遥测（旧->新）")
    p.add_argument("--limit", type=int, default=48)
    p.add_argument("--fields", help="只保留这些字段，逗号分隔，如 soil1,soil2,temp_c")
    p.set_defaults(f=cmd_history)

    p = sp.add_parser("photo", help="下载照片到本地文件，之后用读图能力看")
    p.add_argument("--name", help="照片文件名，默认 latest")
    p.add_argument("--out", default="~/vibe/photos/latest.jpg")
    p.set_defaults(f=cmd_photo)

    p = sp.add_parser("photos", help="列出最近的照片")
    p.add_argument("--limit", type=int, default=10)
    p.set_defaults(f=cmd_photos)

    sp.add_parser("plan-get", help="读当前计划").set_defaults(f=cmd_plan_get)

    p = sp.add_parser("plan-set", help="校验并写入新计划（版本号自动 +1）")
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--json")
    g.add_argument("--file")
    p.add_argument("--dry-run", action="store_true", help="只校验不写入")
    p.set_defaults(f=cmd_plan_set)

    p = sp.add_parser("water", help="立即浇水（两盆共用一个水泵）")
    p.add_argument("--ml", type=float, required=True)
    p.add_argument("--reason", required=True)
    p.add_argument("--wait", type=int, default=90, help="等 ack 的秒数")
    p.set_defaults(f=cmd_water)

    p = sp.add_parser("light", help="临时开/关灯，minutes 到期后回到计划")
    p.add_argument("state", choices=["on", "off"])
    p.add_argument("--minutes", type=int, default=60)
    p.add_argument("--reason", required=True)
    p.add_argument("--wait", type=int, default=90)
    p.set_defaults(f=cmd_light)

    p = sp.add_parser("snap", help="让设备现在拍一张照片")
    p.add_argument("--reason")
    p.add_argument("--wait", type=int, default=90)
    p.set_defaults(f=cmd_snap)

    p = sp.add_parser("log", help="写决策日志（每次醒来至少一条）")
    p.add_argument("--kind", choices=["check", "decision", "alert", "note"], default="check")
    p.add_argument("--summary", required=True)
    p.add_argument("--observation")
    p.add_argument("--decision")
    p.add_argument("--reason")
    p.set_defaults(f=cmd_log)

    p = sp.add_parser("logs", help="读最近的决策日志（新->旧）")
    p.add_argument("--limit", type=int, default=20)
    p.set_defaults(f=cmd_logs)

    a = ap.parse_args()
    a.f(a)


if __name__ == "__main__":
    main()
