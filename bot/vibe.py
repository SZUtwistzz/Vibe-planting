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
SOFT_WARN_ML_PER_EVENT = 60   # 只提醒不拦截：数值是流量实测前的假设，决定权在 bot
SOFT_WARN_ML_PER_DAY = 400
PUMP_CAP_RUN_S = 30           # 固件硬上限（firmware/smoke_test/config.h，ADR-0007），这里只用来提醒
PUMP_CAP_DAY_S = 60
STALE_MIN = 10                # 遥测超过这么久没更新 = 设备离线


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
    elif age > STALE_MIN:
        warn.append(f"设备离线：遥测已 {age} 分钟没更新")
    if pending:
        warn.append(f"{len(pending)} 条命令还没执行完：{[c['id'] for c in pending]}")
    out({
        "now_cst": now.astimezone(CST).strftime("%Y-%m-%d %H:%M:%S"),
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
    total = 0      # ml 条目合计
    total_s = 0    # seconds 条目合计（ADR-0007：推荐用秒数）
    for i, w in enumerate(p.get("water", [])):
        if not (isinstance(w, dict) and isinstance(w.get("at"), str) and HM.match(w["at"])):
            errs.append(f"water[{i}].at 应为 \"HH:MM\"")
            continue
        sec, ml = w.get("seconds"), w.get("ml")
        if sec is not None:
            if not isinstance(sec, (int, float)) or sec <= 0 or sec > 600:
                errs.append(f"water[{i}].seconds 应为 0–600 之间的正数（固件单次上限 {PUMP_CAP_RUN_S} s，超出部分会被截断）")
                continue
            if sec > PUMP_CAP_RUN_S:
                warns.append(f"water[{i}].seconds={sec} 超过固件单次上限 {PUMP_CAP_RUN_S} s，只会抽 {PUMP_CAP_RUN_S} s")
            total_s += sec
            continue
        if not isinstance(ml, (int, float)) or ml <= 0:
            errs.append(f"water[{i}] 需要 seconds（推荐）或 ml，且为正数")
            continue
        if ml > SOFT_WARN_ML_PER_EVENT:
            warns.append(f"water[{i}].ml={ml} 超过 {SOFT_WARN_ML_PER_EVENT} ml（参考值，未实测）；固件硬上限仍会截断")
        total += ml
    if total > SOFT_WARN_ML_PER_DAY:
        warns.append(f"每日计划浇水 {total} ml 超过 {SOFT_WARN_ML_PER_DAY} ml（参考值，未实测）；固件硬上限仍会截断")
    if total_s > PUMP_CAP_DAY_S:
        warns.append(f"每日计划抽水 {total_s} s 超过固件每日上限 {PUMP_CAP_DAY_S} s，超出部分当天不会执行")
    if not isinstance(p.get("reason"), str) or len(p["reason"].strip()) < 2:
        errs.append('需要 "reason"：一句话说明为什么这么定')
    return errs, warns, total, total_s


def cmd_plan_set(a):
    p = json.loads(Path(a.file).read_text() if a.file else a.json)
    errs, warns, total, total_s = validate_plan(p)
    if errs:
        die("计划没写入：" + "；".join(errs), 2)
    if a.dry_run:
        return out({"dry_run": True, "valid": True, "warnings": warns, "daily_water_ml": total, "daily_water_s": total_s})
    r = call("PUT", "/api/plan", p)
    out({**r, "warnings": warns, "daily_water_ml": total, "daily_water_s": total_s,
         "note": "设备下次上报遥测时（≤1 个上报周期）才会拉到新计划"})


def send_command(body, wait):
    s = call("GET", "/api/state")
    busy = [c for c in s["recent_commands"]
            if c["status"] in ("pending", "delivered") and c["command"].get("action") == body["action"]]
    if busy:
        die(f"已有同类命令 {[c['id'] for c in busy]} 还没执行完，先等它们的结果，不要重复下发", 3)
    r = call("POST", "/api/command", body)
    wait_for(r["id"], wait)


def find_command(cid):
    for c in call("GET", "/api/state")["recent_commands"]:
        if c["id"] == cid:
            return c
    return None


def finished(c):
    res = {"id": c["id"], "status": c["status"], "result": c["result"], "cst": to_cst(c["ts"]),
           "ack_cst": to_cst(c.get("ack_ts"))}
    photo = (c["result"] or {}).get("photo")
    if photo:
        res["photo_name"] = photo.rsplit("/", 1)[-1]
        res["next"] = f"python3 ~/vibe/vibe.py photo --name {res['photo_name']}"
    return res


def wait_for(cid, wait):
    deadline = time.time() + wait
    while True:
        c = find_command(cid)
        if c and c["status"] in ("done", "failed"):
            return out(finished(c))
        if time.time() >= deadline:
            break
        time.sleep(5)
    out({"id": cid, "status": c["status"] if c else "unknown",
         "note": f"{wait}s 内没收到 ack。命令仍在排队，设备恢复后会自动执行；"
                 f"之后用 `vibe.py command {cid}` 查结果，不要重发"})


def cmd_command(a):
    c = find_command(a.id)
    if not c:
        die(f"最近 10 条命令里没有 #{a.id}，用 state 看 recent_commands", 1)
    if c["status"] in ("done", "failed") or a.wait <= 0:
        return out(finished(c) if c["status"] in ("done", "failed")
                   else {"id": c["id"], "status": c["status"], "cst": to_cst(c["ts"])})
    wait_for(a.id, a.wait)


def cmd_water(a):
    if (a.seconds if a.ml is None else a.ml) <= 0:
        die("seconds / ml 必须是正数", 2)
    if a.ml and a.ml > SOFT_WARN_ML_PER_EVENT:
        print(json.dumps({"warning": f"{a.ml} ml 超过 {SOFT_WARN_ML_PER_EVENT} ml 参考值（未实测），照常下发；固件硬上限仍会截断"}, ensure_ascii=False), file=sys.stderr)
    if not a.reason:
        die("需要 --reason", 2)
    amount = {"seconds": a.seconds} if a.ml is None else {"ml": a.ml}
    send_command({"action": "water", **amount, "reason": a.reason}, a.wait)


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
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--seconds", type=float, help="水泵运行几秒，由 bot 决定，超过固件硬上限会被截断")
    g.add_argument("--ml", type=float, help="按估算流量换算成秒数")
    p.add_argument("--reason", required=True)
    p.add_argument("--wait", type=int, default=90, help="等 ack 的秒数")
    p.set_defaults(f=cmd_water)

    p = sp.add_parser("light", help="临时开/关灯，minutes 到期后回到计划")
    p.add_argument("state", choices=["on", "off"])
    p.add_argument("--minutes", type=int, default=60)
    p.add_argument("--reason", required=True)
    p.add_argument("--wait", type=int, default=90)
    p.set_defaults(f=cmd_light)

    p = sp.add_parser("command", help="查一条命令的执行结果（可选再等一会儿）")
    p.add_argument("id", type=int)
    p.add_argument("--wait", type=int, default=0)
    p.set_defaults(f=cmd_command)

    p = sp.add_parser("snap", help="让设备现在拍一张照片；ack 里带这张照片的文件名")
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
