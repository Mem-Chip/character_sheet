# 跑团沙盒（实战测试）

单元测试只测一项能力；D&D 的毛病常出在组合上（狂暴 + 擒抱 + 借机攻击、专注法术 + 受伤 + 倒地……）。
这里用命令行「坐上桌」：真的人物卡（`tests/fixtures/chars.json` 或自己的卡文件）、真的 2024 怪物（XMM 图鉴）、
和网页本地遭遇同一份规则书（`RULE_FILES`），一条命令一步，按回合打完一场。

```bash
npx tsx tools/playtest/table.ts help          # 全部子命令
npx tsx tools/playtest/table.ts 桌名 new
npx tsx tools/playtest/table.ts 桌名 pc fighter5-plate 2 2 --id f
npx tsx tools/playtest/table.ts 桌名 pc wizard3-evoker 1 3 --id w --spells "魔法飞弹,护盾术,燃烧之手,火焰箭"
npx tsx tools/playtest/table.ts 桌名 monster 地精武者 6 2 --n 3
npx tsx tools/playtest/table.ts 桌名 start
npx tsx tools/playtest/table.ts 桌名 actions w
npx tsx tools/playtest/table.ts 桌名 act w 燃烧之手 --at 4,2
npx tsx tools/playtest/table.ts 桌名 decide 1
npx tsx tools/playtest/table.ts 桌名 next
```

- 桌面存在 `.playtest/<桌名>.json`（不进 git）；每次调用都是读档重放 → 一条命令 → 存档，一次约 4 秒。几条命令可以用 `&&` 串在一次 shell 调用里。
- 地图是方格，1 格 5 尺，坐标 `x y` 是棋子左上角那格。移动、借机攻击、射程、范围法术和战役遭遇（服务器）同一套算法。
- 骰子默认随机；`dice 20 3` 指定接下来两颗骰子的点数，用来造特定情况（暴击、豁免失败、专注检定…）。
- 输出里「（网页会拦：…）」是界面层会挡住的操作，沙盒照样发给引擎（看引擎自己的处理）。
- 测试卡大多没准备法术，`pc … --spells "…"` 给（写的是站点中文名）。

## 找到问题怎么记

报告写在 `.playtest/reports/<你的名字>.md`，每条：

```
### [严重|一般|轻微] 一句话说问题
- 场景：谁、在什么情况下（桌名 + 能复现的命令序列，越短越好）
- 实际：引擎 / 日志给了什么（贴输出）
- 应该：按 2024 规则应该怎样（引 `text <名字>` 查到的原文要点，一两句）
- 判断：引擎 bug / 规则数据写错（给出键，`entry <键>` 看过）/ 没自动化（只该提示 DM 的）/ 沙盒工具自己的问题
```

「没自动化、只能手动处理」本身不是 bug（`monster` 会列出需要 DM 手动处理的能力）；但**自动化了却算错**、
**该问没问 / 不该问却问**、**资源扣错 / 没扣 / 不恢复**、**状态没生效 / 没结束**、**日志说的和实际不一样**、**崩溃 / 规则出错（‼）** 都是。
