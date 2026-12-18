# Wiki 索引

每个文档一行。新增或删除文档必须同步这里（CI 会检查）。

## 总览
- [goal.md](goal.md) —— 目标、T0 定义、成功判据、人类允许做什么
- [team.md](team.md) —— 分工与交接面
- [architecture.md](architecture.md) —— 系统架构、relay 接口、已知缺口

## Playbook（照着做）
- [playbook/00-startup-roadmap.md](playbook/00-startup-roadmap.md) —— 到 12-27 的逐日路线图
- [playbook/01-hardware-smoke-test.md](playbook/01-hardware-smoke-test.md) —— 硬件冒烟测试
- [playbook/02-wiring-and-breadboard.md](playbook/02-wiring-and-breadboard.md) —— 开发板接口定位与面包板接线指南
- [playbook/03-full-rebuild-and-control-guide.md](playbook/03-full-rebuild-and-control-guide.md) —— 全套硬件重装与控制逻辑指南
- [playbook/04-shelf-assembly.md](playbook/04-shelf-assembly.md) —— 上架安装：传感器、板子、水路的位置（含标注图）
- [playbook/05-water-path.md](playbook/05-water-path.md) —— 浇水水路：左盘打孔管滴灌 + 右盘底部浸灌，扬程测试、溢流口、调节

## Verified facts（实测事实）
- [verified-facts/facts.md](verified-facts/facts.md) —— 实测事实表 + 待测清单

## Inventory（物料）
- [inventory/README.md](inventory/README.md) —— 入库规则
- [inventory/inventory.md](inventory/inventory.md) —— 物料清单（含图片）

## Decisions（ADR）
- [decisions/0000-template.md](decisions/0000-template.md) —— 模板
- [decisions/0001-docs-and-collaboration.md](decisions/0001-docs-and-collaboration.md) —— 文档与协作机制
- [decisions/0002-cloud-relay.md](decisions/0002-cloud-relay.md) —— 云端中转放哪（已接受：腾讯云）
- [decisions/0003-ads1115-and-actuator-wiring.md](decisions/0003-ads1115-and-actuator-wiring.md) —— 采用 ADS1115 采集土壤湿度与混合执行器接线方案
- [decisions/0004-pump-bench-firmware.md](decisions/0004-pump-bench-firmware.md) —— 扬程测试用单独的台架固件，正式上限不变
- [decisions/0005-dashboard-console.md](decisions/0005-dashboard-console.md) —— 网页控制台：公开只读 + 二级密码接管、统一事件日志、固件计划执行与补传
- [decisions/0006-anomaly-wake.md](decisions/0006-anomaly-wake.md) —— 服务器比对异常、webhook 叫醒 bot，与 bot 自己的监控互补
- [decisions/0007-pump-seconds-and-cap.md](decisions/0007-pump-seconds-and-cap.md) —— bot 直接指定抽几秒，单次上限 3 s 改为 30 s，每日 60 s 不变

## Logs
- [logs/README.md](logs/README.md) —— 种植日志规则

## 其他目录
- `firmware/` 固件（`smoke_test/config.h`、`cam_test/config.h` 为引脚唯一真源）
- `hardware/` 结构设计 v1（OpenSCAD、图纸、离线 3D 页面）
- `relay/` 云端中转服务（Python 标准库，部署说明见 `relay/README.md`）
- `web/` 网页控制台源码（Vite + React + three.js，构建到 `relay/web/dist/`，说明见 `web/README.md`）
- `bot/` Grok bot 的工具（`vibe.py`、`tools.md`）与系统提示词（`system_prompt.md`）
