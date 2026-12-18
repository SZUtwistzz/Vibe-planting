# web —— 网页控制台源码

Vite + TypeScript + React + React Three Fiber（three.js）+ uPlot + Tailwind。构建产物写到 `../relay/web/dist/`，由 relay 用标准库提供在 `/dash/`。设计取舍见 `docs/decisions/0005-dashboard-console.md`。

```bash
cd web
npm ci
npm run dev                                   # 本地开发，默认用 10 天模拟数据
VITE_RELAY=http://127.0.0.1:8000 npm run dev  # 把 /api 代理到本地 relay，看真实数据
npm run build                                 # 类型检查 + 构建到 relay/web/dist（改完前端要提交这个目录）
```

线上页面加 `?mock=1` 也能看模拟数据（页面会标"模拟数据"）；`?noboot` 跳过开场动画。

## 目录
| 路径 | 内容 |
|---|---|
| `src/config/rig.ts` | 数字孪生的全部尺寸（毫米）、管路走向、镜头预设。**实测尺寸不同时只改这里** |
| `src/config/site.ts` | T0、时区、断电时段、土壤标定值（`SOIL_CAL`，标定后改 `calibrated: true`）、轮询间隔 |
| `src/api/` | 接口类型、真实客户端、模拟数据 |
| `src/lib/` | 数据钩子（轮询、回放快照）、格式化、部件说明 |
| `src/panels/` | 读数、计划、趋势、日志中心、管理控制 |
| `src/twin/` | 3D 场景（懒加载，首屏不下载 three.js） |
| `src/components/` | 状态栏、时间轴、照片查看器、开场动画 |

## 约定
- 不显示任何没有传感器的数据：水箱液位、充电宝电量显示"未接入"。3D 里的苗是示意。
- 颜色：绿色 = 正常，琥珀 = 警告 / 人工接管，红 = 错误 / 离线。
- 快捷键：`1`–`4` 镜头预设，空格 回放播放/暂停，`/` 搜索日志，`Esc` 关闭。
