# AGENTS.md — 所有 AI agent 的唯一入口（Codex / Claude / Antigravity / Grok 通用）

> 这是本仓库**唯一的** agent 规则文件。`CLAUDE.md`、`GEMINI.md` 只指向这里。改规则只改这一份。

## 项目一句话
Vibe planting：播种完成、水箱加满、系统上电（T0）之后，浇水、补光等全部由 Grok bot 决策和控制，
豌豆苗与萝卜苗在 Day 10 达标（见 `docs/goal.md`）。人类在 T0 之后只允许给水箱加水。

## 开工前必读（按顺序）
1. `docs/INDEX.md` —— 全部文档的索引，先找到相关文档再读
2. `docs/goal.md` —— 目标、T0 定义、成功判据、人类允许动作
3. `docs/architecture.md` —— 系统怎么连起来
4. 与任务相关的 `docs/playbook/*` 和 `docs/verified-facts/facts.md`

## 硬规则
- **事实分级**：写进 `docs/verified-facts/facts.md` 的必须是实测过的，带日期、测量人、证据（照片/日志/命令输出）。
  没测过的写成"假设"放在对应 playbook 或 ADR 里，不得冒充事实。
- **索引同步**：新增或删除 `docs/` 下任何 `.md`，同一个 PR 里必须更新 `docs/INDEX.md`。CI（`scripts/check_index.py`）会拦。
- **决策留痕**：改架构、换硬件、换引脚、换云服务 → 在 `docs/decisions/` 新增一份 ADR（复制 `0000-template.md`）。
- **物料**：每件物料 = `docs/inventory/images/<物料名>.jpg` + `docs/inventory/inventory.md` 里一行。图片文件名就是物料名。
- **引脚只有一处真源**：`firmware/*/config.h`。文档引用它，不复制引脚表。
- **安全**：固件里水泵单次运行和每日总量必须有硬上限（见 `config.h`），任何 agent 不得删除或调大而不写 ADR。
- **不提交密钥**：WiFi 密码、API key 放 `secrets.h` / `.env`（已在 `.gitignore`），只提交 `*.example`。
- **仓库是公开的**：不提交地址、手机号、订单号、学号、真实姓名等个人信息；截图入库前先裁掉。
- **协作流程**：`main` 受保护，所有改动走分支 + PR（分支名 `feat/…`、`fix/…`、`docs/…`）。PR 模板里的勾选项要填。
- 文档用中文，代码标识符用英文。

## 分工（详见 `docs/team.md`）
- young：软件（固件逻辑、云端中转、Grok bot 工具与提示词、数据与看板）
- 队友：硬件（结构搭建、接线焊接、水路、实测与拍照入库）
