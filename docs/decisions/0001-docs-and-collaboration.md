# ADR-0001 文档与协作机制

- 状态：已接受
- 日期：2026-12-13
- 提出人：young

## 决定
- 公开仓库（2026-12-13 young 决定），`main` 只通过 PR 合并
- `AGENTS.md` 是唯一的 agent 规则文件；`CLAUDE.md`、`GEMINI.md` 只写一行指向它
- 文档按**目录**分类（playbook / verified-facts / inventory / decisions / logs），不按 git 分支分类
- `docs/INDEX.md` 是 wiki 索引，CI 检查每个文档都已登记

## 为什么
两个人加多个 agent 同时读写，规则文件只要有两份，迟早会出现不一致。按分支存放文档，agent 在 main 上就看不到。
