# Wiki 索引

每个文档一行。新增或删除文档必须同步这里（CI 会检查）。

## 总览
- [goal.md](goal.md) —— 目标、T0 定义、成功判据、人类允许做什么
- [team.md](team.md) —— 分工与交接面
- [architecture.md](architecture.md) —— 系统架构、relay 接口、已知缺口

## Playbook（照着做）
- [playbook/00-startup-roadmap.md](playbook/00-startup-roadmap.md) —— 到 12-27 的逐日路线图
- [playbook/01-hardware-smoke-test.md](playbook/01-hardware-smoke-test.md) —— 硬件冒烟测试
- [playbook/02-firmware-toolchain.md](playbook/02-firmware-toolchain.md) —— 固件编译与烧录环境（PlatformIO，Mac/Windows）

## Verified facts（实测事实）
- [verified-facts/facts.md](verified-facts/facts.md) —— 实测事实表 + 待测清单

## Inventory（物料）
- [inventory/README.md](inventory/README.md) —— 入库规则
- [inventory/inventory.md](inventory/inventory.md) —— 物料清单（含图片）

## Decisions（ADR）
- [decisions/0000-template.md](decisions/0000-template.md) —— 模板
- [decisions/0001-docs-and-collaboration.md](decisions/0001-docs-and-collaboration.md) —— 文档与协作机制
- [decisions/0002-cloud-relay.md](decisions/0002-cloud-relay.md) —— 云端中转放哪（提议）
- [decisions/0003-firmware-toolchain.md](decisions/0003-firmware-toolchain.md) —— 固件工具链：PlatformIO + Arduino（pioarduino）

## Logs
- [logs/README.md](logs/README.md) —— 种植日志规则

## 其他目录
- `firmware/` 固件（`smoke_test/config.h` 是引脚唯一真源）
- `hardware/` 结构设计 v1（OpenSCAD、图纸、离线 3D 页面）
- `bot/` Grok bot 的工具与提示词（待建）
