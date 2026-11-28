# 小重写：新补的 5 种写法能解锁的 18 条

引擎这两天补了一大批写法（[engine-gaps.md](../engine-gaps.md) 第 1 节「状态」列标了「已补」的），
这一包是上一波（datafy/redo-gaps）里因为缺「恢复法术位 / 按动作键禁用 / 射程加值 / 持续天数 / 武器 id」跳过或凑合写的 18 条，引擎刚补上这几种写法，重写一遍。

**先完整读一遍 `spec.md`**（这个目录里的，是按现在的代码生成的说明书）。新写法都在里面，下面是速查。

## 新写法速查

| 要做的 | 写法 |
|---|---|
| 「熟练的技能检定」「对抗法术的豁免」 | rollMod `when: 'roll.proficient'`（还有 `roll.expertise`、`roll.spell`）；`on: { kind: 'save', spell: true }` |
| 法术造成的伤害 | 伤害窗口里 `damage.spell` |
| 对抗检定 | `{ kind: 'contest', ability, skill, vs: { ability, skill }, onWin, onLose }`（打平算没赢） |
| 得知目标的抗性 / 免疫 | `{ kind: 'reveal' }`（`what` 可以列 ac / hp / saves…） |
| 伤害骰 1 点重掷、掷两次取高 | damageIncoming before（role: actor）`modify: [{ op: 'rerollDamage', below: 1 }]` / `[{ op: 'rerollDamage', keep: 'higher' }]` |
| 武艺骰这类换骰面 | damage 的 rollMod `op: 'dieSize', value: 8` |
| 只无视某一种抗性 / 让目标失去抗性 | 效应 `flags: { ignores: ['resistance:火焰@spell'] }`；效应 `statics: [{ kind: 'loseResist', values: [...] }]` |
| 本回合做过什么 | `self.usedThisTurn('攻击')`、`self.attackedThisTurn(target)`、`self.hitThisTurn(target)`、`self.damagedThisTurn(target)`；用完动作之后挂 `actionDone` |
| 免专注、持续时间翻倍、护住某些目标 | spellCast before 里 `modifyCast` 的 `noConcentration` / `durationMult`；`chooseTargets` 的 `addTo: 'spare'` |
| 武器词条、魔法武器 | `includes(attack.props, '轻型')`、`attack.magic` |
| 临时改武器（魔化武器、橡棍术、元素武器） | 效应的 `weaponMods`（`weapon` / `names` / `bonus` / `die` / `ability: 'spell'` / `damageType` / `extra`） |
| 让某人现在走一段（不引借机） | `{ kind: 'move', mode: 'walk', ft, to, provoke: false }`；移动经过谁：`moved` after 的 `event.near` |
| 不能恢复生命值、动作 / 附赠 / 移动只能用一样 | 效应 `flags: { cannot: ['heal'] }`、`flags: { onlyOne: ['action', 'bonus', 'move'] }` |
| 治疗骰重掷 / 加量、受到治疗后 | `healIncoming` / `tempHpIncoming` before（addToRoll、rerollDamage）；`healed` after |
| 按造成的伤害回血 | `damageTaken` after，`role: 'actor'`（伤害来源一方），读 `damage.amount` |
| 暂时压制状态 | 效应 `suppresses: ['魅惑', '恐慌']` |
| 转移效应、按状态移除 | `transferEffect` 节点；`removeEffect` 的 `match: { implies: '魅惑' }` |
| 花生命骰 | `{ kind: 'hitDie', to, var: 'hd' }`，掷出的数在 `vars.hd`；还剩几颗 `self.hitDiceLeft()` |
| 两种代价任选一种 | `cost: [{ anyOf: [[...], [...]] }]` |
| 给别人恢复资源（英雄激励） | `{ kind: 'restore', resource: '英雄激励', to: 'target' }` |
| 掷表 | `{ kind: 'table', dice: '1d10', rows: [{ min, max, text, do }] }` |
| 灵光半径随等级变 | `radius: "cond(self.levelOf('圣武士') >= 18, 30, 10)"` |

## 每条要做的

1. 读 `tasks/R0xx.md`：原文、「这次为什么重做」（哪些新写法用得上、以前卡在哪）、**现在的数据**。
2. 在现在的数据上改，把**整条**写进 `answers/R0xx.json`，键和格式照旧。
   - 动作 id、效应名不要改（任务里「接口」一节列出来了，别处按名字引用）。
   - 把 `ask(...)`、note「请手动处理」这些能换的换成新写法；`text` 里对应的「需手动」说明删掉或改掉。全都能自动了，`automation` 改成 `"full"`。
   - 「这次为什么重做」只是提示，以 `spec.md` 和原文为准。提示说的新写法这条用不上，就看看别的新写法能不能用。
   - **不用改**的（现在的写法已经对了、或者新写法也做不到）写 `{ "skip": "不用改：一句原因" }`，现有数据原样保留。
   - 新写法也只能做一部分的：能做的做，剩下的照旧写进 `text`，`automation: "partial"`。
3. 检查：`npx tsx tools/factory/batch.ts lint datafy/redo-small R0xx`。✗ 的照着问题改，最多改 4 轮。

## 注意

- **宁可不改，也不要改错**。对照原文逐句看：触发时机、谁做豁免、DC 用谁的、每回合 / 每次施法限几次、持续多久、射程 / 距离。拿不准写 skip。
- 引擎**还不管**的：视线、遮蔽、光照、掩护、墙、传送落点、飞行 / 高度、召唤物的行动、变形、放逐、强迫别人行动（命令术）、物品弹药。这些照旧写进 `text`。
- 只写 `answers/` 里的文件。觉得引擎还缺什么，记到 `datafy/redo-small/notes/<批号>.md`，写清楚哪一条、缺什么（不要改别的文件）。


## 这一包额外的新写法

| 要做的 | 写法 |
|---|---|
| 恢复已用的法术位 | `{ kind: 'restoreSlot', max: '5' }`（不超过 5 环，几环都用过时让人挑）；`level` = 正好这一环；`n` = 几个 |
| 力竭降一级 | `{ kind: 'removeEffect', match: { name: '力竭' }, from: 'target', levels: '1' }` |
| 不能用某个通用动作 | 效应 `flags: { cannot: ['XPHB:action:撤离'] }`（写动作键；通用动作的 id 都是 use） |
| 射程 +N 尺、只管某几道法术 | 效应 `actionMods: [{ on: { tag: 'spell', names: ['effect.state.spell'] }, rangeBonus: 60 }]` |
| 持续几天 | `duration: { days: 1 }` |
| 只对那一把武器生效 | `attack.weaponRef == effect.state.weapon`（施法 / 涂毒时用 choose 的 `pool: { from: 'attacks' }` 挑武器，var 的值就是 `weapon:<id>`，记进 state） |

## 收尾（由主会话做）

复核后跑 `npx tsx tools/factory/batch.ts collect datafy/redo-small`。
