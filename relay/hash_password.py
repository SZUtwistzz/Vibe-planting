#!/usr/bin/env python3
"""生成控制台二级密码的加盐哈希（PBKDF2-SHA256，60 万次迭代），只用标准库。

用法（在服务器上）：
  python3 hash_password.py
按提示输两遍密码，把输出的那一行追加到 relay/.env：
  DASH_ADMIN_PASSWORD_HASH=pbkdf2_sha256$600000$...$...
然后 sudo systemctl restart vibe-relay。密码本身不落盘，也不要提交 .env。
"""
import getpass
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from relay import hash_password  # noqa: E402

pw = getpass.getpass("新的控制台二级密码（至少 10 位）：")
if len(pw) < 10:
    sys.exit("太短了，至少 10 位")
if getpass.getpass("再输一遍：") != pw:
    sys.exit("两次不一致")
print("DASH_ADMIN_PASSWORD_HASH=" + hash_password(pw))
