"""Fail if any docs/**/*.md is not linked from docs/INDEX.md, or INDEX links a missing file."""
import pathlib, re, sys
from urllib.parse import unquote

root = pathlib.Path(__file__).resolve().parent.parent
docs = root / "docs"
index = docs / "INDEX.md"
linked = {unquote(m) for m in re.findall(r"\]\(([^)#]+\.md)\)", index.read_text(encoding="utf-8"))}
linked_paths = {(docs / l).resolve() for l in linked}
actual = {p.resolve() for p in docs.rglob("*.md") if p != index}
missing = sorted(str(p.relative_to(docs)) for p in actual - linked_paths)
dead = sorted(str(p) for p in linked_paths - actual if not p.exists())
for m in missing:
    print(f"未登记到 INDEX.md: docs/{m}")
for d in dead:
    print(f"INDEX.md 指向不存在的文件: {d}")
sys.exit(1 if missing or dead else 0)
