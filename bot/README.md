# bot/

Grok bot 的工具和提示词。

| 文件 | 给谁看 | 内容 |
|---|---|---|
| `system_prompt.md` | Grok（贴进系统提示词） | 角色、目标、每次唤醒的流程、决策原则、什么时候找人、硬规则 |
| `tools.md` | Grok + 写固件的人 | `vibe.py` 每个子命令的用法；计划 / 命令 / 遥测格式（也是固件的接口契约） |
| `vibe.py` | Grok 的云电脑 | 调 relay 的唯一工具，只用 Python 3 标准库，带校验 |

部署步骤见 `tools.md` 的"安装"一节。token 由 young 单独给 Grok，不入库。

本地自测（Mac 上，token 在仓库外的文件里）：
```bash
export $(grep -E '^RELAY_(BASE|BOT_TOKEN)=' ~/vibe-relay-tokens.txt | xargs)
python3 bot/vibe.py state
```
