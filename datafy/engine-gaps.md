# 引擎缺口清单：按能解锁的条数排序

> 只读分析的产物（2026-11-26，没改任何代码和数据）。目的：决定下一波先补哪些引擎能力。
> 同一天补了 D / H / A / C / L / G，第二天补了 E（一部分）/ O / K / M / I / P（总表「状态」列标了「已补」，以及还差的部分），对应的写法在说明书里；数据还没按新写法重写。
> 归类是按关键词对「缺口原因」做的，条数是**估计值（约 ±10%）**，不是精确账；每条数据只算进它「主要卡在」的那一类。

## 0. 范围和口径

- 现在的规则数据共 1541 条，`automation` 不是 full 的有 988 条（已排除手动审查里标 `manual-ok` 的「本来就不用自动化」条目，以及第二～六轮已经升到 full 的）。
- 缺口原因取自：`redo-instance/collect.md` 跳过一节（185 条）、`redo-instance/list.json` 的 why、`manual-audit/answers/*.json` 的 `need`、`datafy/notes.md`、条目 `text` 里「需手动处理」的句子、`BACKLOG.md`。
- **「主要」** = 归到这一类的条数（每条只算一次）；**「涉及」** = 缺口原因里提到这一类的条数（一条可能同时卡几处，所以补完一类不一定解锁这么多，要看它还卡不卡别的）。
- 先把「现在就能写」的 58 条挑出来（见第 3 节），它们不算进下面任何缺口。另有 243 条没记缺口原因或只是「叙事 / 探索 / DM 裁定」类（阅读文字、水下呼吸、祈愿术…），不算引擎缺口，见第 4 节。
- 引擎现状以 `src/combat/types.ts`、`src/combat/audit.ts`（窗口表）、`src/factory/spec.ts` 为准：已经有 `restore`、`chooseTargets` / `allocate` / `repeatAction`、`retype` / `trimDamage`、`modifyCast`、`grantAction`、`effect.grants`、`actionMods`、`cancelUnlessSave` / `unlessSave`、`pool.from: spells | attacks`、`enteredReach` / `moved` / `summoned` / `effectApplied` 窗口、`maxDice`、`setD20`、`zone`（`difficult` / `while` / `moveZone`）、`summon`。很多旧的「引擎不支持」理由已经过期。

## 1. 总表（按「主要」条数从多到少）

| # | 缺的引擎能力 | 主要 | 涉及 | 难度 | 状态 | 例子（键） |
|---|---|---:|---:|---|---|---|
| N1 | 光照 / 视线 / 掩护 / 躲藏 / 感官判定 **（暂时不做）** | 86 | 86 | 大 | 暂不做；BACKLOG 已有 | `FRHoF:spell:密斯特拉圣星`<br>`FRHoF:spell:咒火闪焰`<br>`FRHoF:spell:厄难黑潮` |
| A | 「用了某个动作」的窗口 + 本回合动作史 | 56 | 116 | 中 | **已补**（`self.usedThisTurn` / `attackedThisTurn` / `hitThisTurn` / `damagedThisTurn`、`action.tags`；`actionDone` 窗口原来就有）；额外回合没做 | `XGE:武僧:热能袭:6`<br>`XGE:武僧:酣醉若狂:17`<br>`XGE:游侠:闪现打击:11` |
| N3 | 三维：飞行 / 悬浮 / 游泳 / 攀爬 / 跳跃 / 多层地图 **（暂时不做）** | 47 | 50 | 大 | 暂不做；BACKLOG 已有 | `FRHoF:圣武士:巨灵贵胄:20`<br>`XPHB:战士:灵力跃动:7`<br>`XPHB:spell:飞行术` |
| E | 状态语义细节 + 控制他人行动 | 43 | 75 | 中 | **已补一部分**（`flags.cannot: heal`、`flags.onlyOne` 三选一）；命令术 / 支配这类强迫别人行动没做（还是 note + DM）；魅惑者的社交检定优势没做 | `XPHB:condition:魅惑`<br>`XPHB:擒抱者`<br>`FRHoF:spell:制敌术` |
| F | 召唤物改写 / 随从指令 / 地图实体 | 41 | 117 | 大 | BACKLOG 已有（物件当目标、召唤相关） | `AU:法师:裂分召唤:14`<br>`XGE:德鲁伊:全能牧者:6`<br>`AU:魔契师:契灵伙伴:3` |
| N2 | 传送 / 换位（地图上点选落点） **（暂时不做）** | 40 | 42 | 中 | 暂不做；BACKLOG 已有 | `AU:法师:王车易位:3`<br>`FRHoF:游荡者:嗜血:3`<br>`XPHB:游荡者:心灵传送:9` |
| B | 区域扩充：墙 / 弹道 / 单向 / 随身区域 / 永久地形 | 39 | 128 | 大 | BACKLOG 已有（区域界面、还没改的区域数据） | `XPHB:spell:火墙术`<br>`XGE:spell:水墙术`<br>`XPHB:spell:石墙术` |
| C | 改写施法参数：射程 / 时长 / 成分 / 免专注 / 免位 / 指定受保护目标 | 36 | 44 | 中 | **已补**（`modifyCast` 的 `noConcentration` / `durationMult`，`chooseTargets` 的 `addTo: 'spare'`）；射程（选目标前就定了）、成分没做 | `XPHB:法师:法术塑形:6`<br>`XPHB:精妙法术`<br>`XPHB:延效法术` |
| D | 判定上下文谓词：熟练项 / 是否法术 / 对抗检定 / 信息查询 | 35 | 46 | 小 | **已补**（`roll.proficient` / `expertise` / `spell`、`damage.spell`、`contest`、`reveal` 节点） | `XPHB:游荡者:可靠才能:7`<br>`XPHB:游荡者:灵振诀窍:3`<br>`XPHB:法师:法术抗性:14` |
| H | 伤害骰修正 + 按类型无视抗性 | 32 | 38 | 小 | **已补**（`rerollDamage` 的 `below` / `keep: 'higher'`、`ignores: resistance:类型`、`loseResist`）；换骰面：rollMod `dieSize`（武艺骰） | `XPHB:凶蛮打手`<br>`XGE:弗莱格索斯之焰`<br>`XPHB:武僧:武艺骰:1` |
| L | 武器上下文读取 + 临时武器 / 武器附魔 | 28 | 52 | 中 | **已补**（`attack.props` / `magic`、效应的 `weaponMods`）；凭空出现的新武器没做 | `AU:穿梭弹`<br>`XPHB:双持客`<br>`XPHB:饮命者` |
| G | 强制位移 / 协同移动 / 移动触发 | 26 | 139 | 中 | **已补**（`move` 的 `mode: 'walk'` 免费移动、`moved` 的 `event.near`）；指定 / 随机方向、穿过敌人、携带盟友没做 | `XPHB:吟游诗人:灵感织衣:3`<br>`XGE:吟游诗人:推击剑舞:3`<br>`XPHB:野蛮人:凶蛮打击:9` |
| V | 变形 / 体型 / 属性值 / 生命值上限的临时修改 | 26 | 47 | 中 | 新写；荒野形态 BACKLOG 已做 | `XPHB:spell:变形术`<br>`XGE:spell:群体变形术`<br>`XPHB:spell:变巨/缩小术` |
| I | 灵光：半径 / 授予静态 / 动态半径 / 随从为源点 | 19 | 33 | 小 | **已补**（触发器按半径、灵光给的 statics、半径写表达式）；以随从为中心没做 | `XPHB:圣武士:迅捷灵光:7`<br>`TCE:圣武士:哨卫灵光:7`<br>`XPHB:圣武士:勇气灵光:10` |
| O | 治疗 / 伤害结算的窗口：治疗骰、获得临时生命值、造成伤害之后 | 18 | 22 | 中 | **已补**（`healIncoming` / `tempHpIncoming` before 窗口：addToRoll、rerollDamage；`healed` after；`damageTaken` 的 actor 一侧原来就能读 damage.amount） | `XGE:术士:强效治疗:6`<br>`XPHB:医疗师`<br>`FRHoF:生机勃发之恩惠` |
| Q | 法术池 / 储存 / 接管：动态法术池、储存法术、反弹 / 吸收 / 窃取、即死拦截 | 18 | 25 | 大 | 新写 | `XDMG:item:艾恩石, 储法`<br>`XDMG:item:魔咒法杖（3环）`<br>`XPHB:spell:守卫刻文` |
| J | 物品：弹药 / 剂量 / 充能 / 冷却 / 计数 | 17 | 28 | 中 | 新写 | `XGE:spell:烈焰箭矢`<br>`XDMG:item:飞翼斗篷`<br>`XDMG:item:卡夫统灵药` |
| K | 状态来源绑定 / 压制 / 转移 / 按状态清除 | 17 | 29 | 中 | **已补**（效应 `suppresses` 压制、`transferEffect` 节点、`removeEffect` 的 `match.implies`）；「同一个施加者只留一个」没做 | `XPHB:spell:脆弱诅咒`<br>`XPHB:spell:安定心神`<br>`XGE:魔契师:巫咒大师:14` |
| R | 战场存续：移出战场 / 放逐 + 死亡流程 | 17 | 30 | 中 | 新写 | `XPHB:spell:放逐术`<br>`XPHB:spell:闪现术`<br>`XPHB:spell:迷宫术` |
| M | 动态资源池：生命骰 / 法术作用域计数 / 混合代价 | 15 | 77 | 中 | **已补**（`hitDie` 节点、`self.hitDiceLeft()`、代价 `anyOf` 二选一）；法术作用域的临时计数（魂灵提灯）没做 | `AU:塑能专家`<br>`AU:死灵专家`<br>`XPHB:医疗师` |
| P | 随机表 / 掷表分支 | 10 | 14 | 中 | **已补**（`table` 节点） | `XPHB:术士:狂野魔法浪涌:3`<br>`TCE:野蛮人:狂野浪潮:3`<br>`FRHoF:迷锁触碰` |
| S | 转嫁 / 重新结算 / 链式追加 | 10 | 31 | 中 | 新写 | `XGE:武僧:借力打力:6`<br>`XGE:游荡者:误导:13`<br>`XPHB:spell:闪电箭矢` |
| T | 跨条目补丁：给别的能力加选项 / 改它的动作 | 9 | 27 | 中 | 新写 | `XPHB:武僧:生死之触:6`<br>`XPHB:灭世魔刃`<br>`XPHB:游荡者:淬毒武器:13` |
| U | 物件当目标 | 2 | 18 | 中 | BACKLOG 已有 | `XDMG:item:纠缠绳`<br>`XPHB:spell:活化物件`<br>`XPHB:spell:石墙术` |

合计「主要」约 687 条（其中暂时不做的光照 / 传送 / 三维 173 条）。

**先补哪些划算**（只看条数 / 难度，不替你做决定）：

- 条数多、难度中或小：A 「用了某个动作」的窗口 + 本回合动作史（56，中）；E 状态语义细节 + 控制他人行动（43，中）；C 改写施法参数（36，中）；D 判定上下文谓词（35，小）；H 伤害骰修正 + 按类型无视抗性（32，小）；L 武器上下文读取 + 临时武器（28，中）。
- 条数多但难度大：F 召唤物改写（41）；B 区域扩充（39）；Q 法术池（18）。
- 改一处引擎、立刻见效的小项：D（判定谓词）、H（伤害骰修正 + 按类型无视抗性）、I（灵光半径 / 静态授予，BACKLOG 里就是已知 bug）。

## 2. 每项细说

### N1　光照 / 视线 / 掩护 / 躲藏 / 感官判定（暂时不做）

- **缺什么**：躲藏、隐形、黑暗 / 昏暗、掩护、盲视 / 真视的判断全靠视线和光照，引擎没有墙、门、光源。
- **大致怎么加**（猜测）：要先有墙 / 门 / 光源的地图数据，再给表达式加 `canSee(a,b)`、`cover(a,b)`、`light(cell)`；和战争迷雾、多层地图一起做。
- **条数 / 难度**：主要 86，涉及 86；难度「大」；暂不做；BACKLOG 已有。
- **例子**：`FRHoF:spell:密斯特拉圣星`、`FRHoF:spell:咒火闪焰`、`FRHoF:spell:厄难黑潮`、`FRHoF:旭日骄阳之恩惠`、`XPHB:游荡者:极效潜行:9`、`XPHB:隐伏者`、`XPHB:spell:云雾术`、`XPHB:武僧:黑暗术:3`

### A　「用了某个动作」的窗口 + 本回合动作史

- **缺什么**：`actionUsed` 只是个能被 `endsOn` 监听的事件，不是窗口，触发器挂不上；也读不到「本回合已经打过谁 / 用过什么」。热能袭、酣醉若狂、瞬息打击、醉拳技巧、流星步靠它。
- **大致怎么加**（猜测）：把 `actionUsed` 加进 `WINDOW_EVENTS`（带 `action.key / name / economy / tags`）；`Economy` 旁加一份本回合日志（用过的动作键、打过的目标 id），表达式里 `turn.attacked(target)`、`turn.used(key)`；额外回合（生死流转）单独做一个 `extraTurn` 命令。
- **条数 / 难度**：主要 56，涉及 116；难度「中」；新写；部分 BACKLOG 有。
- **例子**：`XGE:武僧:热能袭:6`、`XGE:武僧:酣醉若狂:17`、`XGE:游侠:闪现打击:11`、`XGE:武僧:醉拳技巧:3`、`XPHB:武僧:流星步:11`、`XPHB:吟游诗人:灵巧打击:3`、`XGE:战士:生死流转:18`、`XGE:游荡者:瞬息打击:17`

### N3　三维：飞行 / 悬浮 / 游泳 / 攀爬 / 跳跃 / 多层地图（暂时不做）

- **缺什么**：只能显示飞行 / 游泳速度（`speeds`），移动规则、高度、坠落、爬墙、跳跃距离都不算。
- **大致怎么加**（猜测）：棋子加 z 坐标和速度种类，`space.ts` 的路径、触及、区域改三维；先做「飞行速度 = 步行速度」这类最小半步。
- **条数 / 难度**：主要 47，涉及 50；难度「大」；暂不做；BACKLOG 已有。
- **例子**：`FRHoF:圣武士:巨灵贵胄:20`、`XPHB:战士:灵力跃动:7`、`XPHB:spell:飞行术`、`XPHB:spell:浮空术`、`XGE:术士:异界光翼:14`、`XGE:术士:清风之灵:18`、`XPHB:spell:蛛行术`、`XGE:spell:地缚`

### E　状态语义细节 + 控制他人行动

- **缺什么**：魅惑者对你的社交检定有优势、擒抱者移动拖人、恐慌不能靠近、颤栗之触「不能恢复生命」、制敌术 / 塔莎心灵鞭「动作 / 附赠 / 移动三选一」；命令术、支配、强迫术要强制别人的行为。
- **大致怎么加**（猜测）：`Flags` 加 `cannot: ['heal']`、`oneOf: ['action','bonus','move']`；`rules-2024.json` 的魅惑 / 擒抱条目补 rollMods；强制行为做成一个决定类型 `forceAct`（弹窗要 DM 替那个生物选一个动作 / 方向）。
- **条数 / 难度**：主要 43，涉及 75；难度「中」；BACKLOG 已有（「状态细节」）。
- **例子**：`XPHB:condition:魅惑`、`XPHB:擒抱者`、`FRHoF:spell:制敌术`、`TCE:spell:塔莎心灵鞭`、`XPHB:spell:颤栗之触`、`XPHB:spell:命令术`、`XPHB:spell:支配类人`、`XPHB:spell:强迫术`

### F　召唤物改写 / 随从指令 / 地图实体

- **缺什么**：`summon` 已能召唤，但：召唤数量 / 生命上限不能在施法时改（裂分召唤、全能牧者）、随从不能共享法术 / 用反应、不能以随从为源点施法 / 当灵光中心；还有一类不是参与者的地图实体（灵体武器、魔邓肯之剑、大手、分身、陷阱、传感器）。
- **大致怎么加**（猜测）：`summoned` 窗口里加 `modify: setCount / setHpMax`；`Participant.companion` 加 `commandable`；新增 `Marker`（有坐标、可移动、可当源点、可被攻击但不入先攻，复用 Zone 的存储）。
- **条数 / 难度**：主要 41，涉及 117；难度「大」；BACKLOG 已有（物件当目标、召唤相关）。
- **例子**：`AU:法师:裂分召唤:14`、`XGE:德鲁伊:全能牧者:6`、`AU:魔契师:契灵伙伴:3`、`AU:魔宠密友`、`FRHoF:spell:咒唤机群`、`XPHB:spell:魔邓肯之剑`、`XPHB:spell:灵体武器`、`XPHB:牧师:召现分身:3`

### N2　传送 / 换位（地图上点选落点）（暂时不做）

- **缺什么**：`move` 节点的 teleport 只提示人手动拖；没有「点地图选空格」的决定类型，也没有携带别人一起传、与别人互换。
- **大致怎么加**（猜测）：加决定类型 `pickCell`（范围、要空、要可见），`move` 的 teleport 用它；再加 `swap`、`carry`（携带自愿盟友）。落点可见要等视线。
- **条数 / 难度**：主要 40，涉及 42；难度「中」；暂不做；BACKLOG 已有。
- **例子**：`AU:法师:王车易位:3`、`FRHoF:游荡者:嗜血:3`、`XPHB:游荡者:心灵传送:9`、`XPHB:术士:扭曲爆裂:18`、`TCE:游侠:群逸逃散:15`、`XPHB:spell:任意门`

### B　区域扩充：墙 / 弹道 / 单向 / 随身区域 / 永久地形

- **缺什么**：区域只有「格子集合 + 进入 / 回合开始 / 回合结束 / 离开 / 每 5 尺」。缺：线 / 墙带朝向（火墙术单向伤害）、阻挡弹道 / 穿过的远程攻击劣势、跟着施法者走的区域、区域内施法打断、自由塑形、永久改地形。
- **大致怎么加**（猜测）：`Zone` 加 `shape: wall`、`blocks: ['projectile']`、`side`（朝向）、`follow: self`；`spellCast` before 窗口加「在区域里」的筛法；地形改写另做一份底图层。
- **条数 / 难度**：主要 39，涉及 128；难度「大」；BACKLOG 已有（区域界面、还没改的区域数据）。
- **例子**：`XPHB:spell:火墙术`、`XGE:spell:水墙术`、`XPHB:spell:石墙术`、`XGE:spell:守护之风`、`XGE:spell:自然之怒`、`XGE:spell:转化岩石`、`FRHoF:spell:咒火风暴`、`AU:spell:埋骨墓地`

### C　改写施法参数：射程 / 时长 / 成分 / 免专注 / 免位 / 指定受保护目标

- **缺什么**：`modifyCast` 只能改 DC、攻击加值、伤害类型、环阶增量、取消。法术射手、强化幻术、精妙法术、延效法术、法术塑形都改的是别的参数。
- **大致怎么加**（猜测）：`modifyCast` 加 `rangeBonus / rangeMult`、`duration`、`dropComponents: [V,S,M]`、`noConcentration`、`spareTargets`（这些目标自动豁免成功且不受伤）、`restoreSlot`；`Action.requires` 里相应加成分判断。
- **条数 / 难度**：主要 36，涉及 44；难度「中」；新写；「复杂代价」「打断施法」是 BACKLOG 的近亲。
- **例子**：`XPHB:法师:法术塑形:6`、`XPHB:精妙法术`、`XPHB:延效法术`、`XPHB:法术射手`、`XPHB:法师:强化幻术:3`、`XPHB:魔契师:玄奥秘法:11`、`XPHB:法师:预言专家:6`、`XPHB:魔能长枪`

### D　判定上下文谓词：熟练项 / 是否法术 / 对抗检定 / 信息查询

- **缺什么**：表达式读不到「这次检定有没有熟练」「这次伤害 / 豁免是不是法术来的」「豁免对谁」；没有双方对抗检定的节点；没有「把目标的抗性念给玩家」的节点。现在都靠 `ask()` 问人。
- **大致怎么加**（猜测）：给 `roll` 加 `roll.proficient`，给 `damage` / `save` 加 `isSpell`；新节点 `contest`（双方各掷一个检定比大小，分支 onWin / onLose）、`revealInfo`（日志里列出目标的抗性 / 免疫 / 易伤）。
- **条数 / 难度**：主要 35，涉及 46；难度「小」；新写。
- **例子**：`XPHB:游荡者:可靠才能:7`、`XPHB:游荡者:灵振诀窍:3`、`XPHB:法师:法术抗性:14`、`XGE:游荡者:潇洒气质:9`、`XGE:游荡者:战术洞悉:3`、`XGE:游侠:猎手感知:3`、`XPHB:战士:料敌机先:7`

### H　伤害骰修正 + 按类型无视抗性

- **缺什么**：只有「重掷最小的几颗」和 `maxDice`（挂在掷骰者身上）。缺：掷两次取高、1 点重骰、改骰面（武艺骰、诗人痛击）、治疗骰最大化挂在受治疗者身上（永生者赠礼）；`flags.ignores` 只有「所有伤害无视抗性」，不能写「寒冷伤害无视抗性」或剥夺目标的抗性。
- **大致怎么加**（猜测）：`Modify` 加 `rerollDamage.keep: 'higher'`、`rerollOnes`、`setDie`；`RollFilter` 加 `holder: 'target'`；`flags.ignores` 接受 `'resistance:寒冷'`，新效应修正 `stripResist`。
- **条数 / 难度**：主要 32，涉及 38；难度「小」；BACKLOG 已有（伤害骰重骰、maxDice 跨角色）。
- **例子**：`XPHB:凶蛮打手`、`XGE:弗莱格索斯之焰`、`XPHB:武僧:武艺骰:1`、`XPHB:吟游诗人:诗人痛击:3`、`XGE:永生者赠礼`、`XPHB:毒师`、`AU:法师:坟冢之力:6`、`XGE:spell:元素灾厄`、`FRHoF:游侠:冻原探索者:3`

### L　武器上下文读取 + 临时武器 / 武器附魔

- **缺什么**：引擎读不到「手里这把武器的伤害骰 / 词条 / 是不是契约武器 / 副手」（双持客、穿梭弹、饮命者、根击千钧都靠 `ask`）；魔化武器、魔石术、元素武器、橡棍术、涂毒要给「某把武器」临时改数。
- **大致怎么加**（猜测）：`AttackRow` 加 `props: string[]`（轻型 / 重型 / 灵巧…）、`die`、`bonded`；表达式 `attack.props`、`attack.die`；效应加 `weaponMods: [{ target: 'held'|'item:xx', bonus, extraDamage, ability, damageType }]`，`viewFromSheet` 叠到攻击行上。
- **条数 / 难度**：主要 28，涉及 52；难度「中」；BACKLOG 已有（临时武器和武器附魔）。
- **例子**：`AU:穿梭弹`、`XPHB:双持客`、`XPHB:饮命者`、`XPHB:野蛮人:根击千钧:10`、`XGE:spell:魔石术`、`XPHB:spell:魔化武器`、`XPHB:spell:元素武器`、`XPHB:spell:橡棍术`、`XDMG:item:淬毒匕首`

### G　强制位移 / 协同移动 / 移动触发

- **缺什么**：`move` 只有推 / 拉 / 传送。缺：反应让盟友走一段（灵感织衣）、携带自愿盟友（升阶专注）、命中后跟进移动（推击剑舞、凶蛮打击）、指定 / 随机方向（强迫术、虫群孳生）、路过生物触发（四象神通）、穿过敌人空间（幽影斗篷）。
- **大致怎么加**（猜测）：`move` 加 `mode: 'walk'`（带 `who`、`ft`、`provoke`）、`direction`、`carry: true`；`moved` 窗口里给 `event.path` 列出路过的生物；`flags.moveThrough`。
- **条数 / 难度**：主要 26，涉及 139；难度「中」；新写；「触发窗口里正规地花反应」BACKLOG 已记。
- **例子**：`XPHB:吟游诗人:灵感织衣:3`、`XGE:吟游诗人:推击剑舞:3`、`XPHB:野蛮人:凶蛮打击:9`、`XPHB:武僧:升阶专注:10`、`XPHB:spell:强迫术`、`XGE:spell:虫群孳生`、`XPHB:武僧:四象神通:17`、`XPHB:武僧:幽影斗篷:17`

### V　变形 / 体型 / 属性值 / 生命值上限的临时修改

- **缺什么**：变形术、群体变形术、形体变化要整张属性面板替换；变巨 / 缩小术、歌利亚要改体型；巨人之力药水「力量变成 21」；援助术、英雄宴「生命值上限 +N 并同步当前值」；重伤术、高等复原术「降低 / 恢复上限」。
- **大致怎么加**（猜测）：荒野形态的 form 机制抽成通用 `transform` 节点；`StaticMod` 加 `abilitySet`、`size`；`hpMax` 加 `healCurrent: true`；`reduceHpMax / restoreHpMax` 节点。
- **条数 / 难度**：主要 26，涉及 47；难度「中」；新写；荒野形态 BACKLOG 已做。
- **例子**：`XPHB:spell:变形术`、`XGE:spell:群体变形术`、`XPHB:spell:变巨/缩小术`、`XPHB:歌利亚`、`XDMG:item:风暴巨人之力药水`、`XPHB:spell:援助术`、`XPHB:spell:英雄宴`、`XPHB:spell:重伤术`

### I　灵光：半径 / 授予静态 / 动态半径 / 随从为源点

- **缺什么**：`aura.grant.triggers` 不查半径；`aura.grant.statics` 不被读（勇气灵光的免疫是死数据）；半径只能写数字（18 级变 30 尺不行）；不能压制已有状态（奉献灵光）；灵光不能以随从为中心。
- **大致怎么加**（猜测）：`triggers.ts` 走 `auraGate`；`effectiveView` 读 `grant.statics`；`Aura.radius` 改 `ExprSrc`；`aura.suspend: ['魅惑']`；`Aura.origin: 'companion'`。
- **条数 / 难度**：主要 19，涉及 33；难度「小」；BACKLOG 已有。
- **例子**：`XPHB:圣武士:迅捷灵光:7`、`TCE:圣武士:哨卫灵光:7`、`XPHB:圣武士:勇气灵光:10`、`FRHoF:圣武士:元素守御灵光:7`、`AU:魔契师:契灵神威:6`、`XGE:野蛮人:风暴之盾:10`

### O　治疗 / 伤害结算的窗口：治疗骰、获得临时生命值、造成伤害之后

- **缺什么**：治疗骰没有 `before` 窗口（强效治疗、医疗师要重骰）；获得临时生命值没有拦截窗口（生机勃发之恩惠 +5）；受治疗后没有 after（超凡强韧之恩惠）；造成伤害后的 after 只开给承受者一侧，按「伤害量」回血 / 反噬 / 追加要读 `damage.amount`。
- **大致怎么加**（猜测）：`healRolled`（before：reroll / min / add）、`tempHpGained`（before：add）、`healed`（after）升进 `WINDOW_EVENTS`；`damageTaken` 的 scope 补 `damage.amount`、`damage.dealtBy`，role: actor 视角可用。
- **条数 / 难度**：主要 18，涉及 22；难度「中」；新写；BACKLOG「英雄激励重骰」相关。
- **例子**：`XGE:术士:强效治疗:6`、`XPHB:医疗师`、`FRHoF:生机勃发之恩惠`、`XPHB:超凡强韧之恩惠`、`XPHB:牧师:神佑医者:6`、`AU:spell:汲能术`、`XGE:圣武士:救赎使节:20`、`XGE:spell:生命转换`

### Q　法术池 / 储存 / 接管：动态法术池、储存法术、反弹 / 吸收 / 窃取、即死拦截

- **缺什么**：`pool.from: spells` 已能从法表挑，但：储存法术再放出（艾恩石储法、魔咒法杖、守卫刻文）、法术书 / 卷册当池子、反制后把法术接管（法术窃贼）或按环阶吸收（吸收权杖、艾恩石）、反弹给施法者（法术反转戒指）、即死类效应的拦截（防死结界）。
- **大致怎么加**（猜测）：`Participant.stored` 存「法术键 + 环阶 + DC」；`spellCast` before 窗口 modify 加 `takeover`（法术改由我施放、选新目标）、`reflect`；效果节点里的 `kill` 变成能被 `damageIncoming` 式窗口拦的 `instantDeath`。
- **条数 / 难度**：主要 18，涉及 25；难度「大」；新写。
- **例子**：`XDMG:item:艾恩石, 储法`、`XDMG:item:魔咒法杖（3环）`、`XPHB:spell:守卫刻文`、`XPHB:游荡者:法术窃贼:17`、`XDMG:item:法术反转戒指`、`XDMG:item:吸收权杖`、`XPHB:spell:防死结界`

### J　物品：弹药 / 剂量 / 充能 / 冷却 / 计数

- **缺什么**：物品只有动作和 `charges` / `recharge` 代价，没有「弹药一发发扣」「药水喝一口少一口」「七天冷却」「同调」；法术附着在物品上（烈焰箭矢）更不行。
- **大致怎么加**（猜测）：资源池支持 `source: item:<物品 id>`，数量 = 卡上物品的数量字段，用掉写回卡；`recharge` 加 `dawn` / `days: N`；`Cost` 加 `{ ammo: n }`。
- **条数 / 难度**：主要 17，涉及 28；难度「中」；新写。
- **例子**：`XGE:spell:烈焰箭矢`、`XDMG:item:飞翼斗篷`、`XDMG:item:卡夫统灵药`、`XDMG:item:火球项链`、`XDMG:item:三愿戒指`、`XDMG:item:瓦尔哈拉号角，白银`、`XDMG:item:光辉头盔`

### K　状态来源绑定 / 压制 / 转移 / 按状态清除

- **缺什么**：受擒不记是谁擒的、魅惑不能指定第三者当魅惑者（欺诈弹）、不能把效应转给另一个生物（脆弱诅咒、巫咒大师）、`removeEffect` 不能按「隐含了魅惑的所有效应」清（意念守护）、不能暂时压制已有状态（安定心神）、不能限制「同一个施加者只留一个」（诡术祝福）。
- **大致怎么加**（猜测）：`EffectInstance` 加 `source`（已有 source 的话就开放给表达式 `effect.source`），`applyEffect.as: <id>` 指定来源；新节点 `transferEffect`、`suspendEffect`；`removeEffect.match.implies`。
- **条数 / 难度**：主要 17，涉及 29；难度「中」；新写。
- **例子**：`XPHB:spell:脆弱诅咒`、`XPHB:spell:安定心神`、`XGE:魔契师:巫咒大师:14`、`XPHB:战士:意念守护:10`、`XPHB:牧师:诡术祝福:3`、`AU:欺诈弹`、`XPHB:圣武士:奉献灵光:7`

### R　战场存续：移出战场 / 放逐 + 死亡流程

- **缺什么**：放逐术、放逐斩 / 放逐弹、闪现术、迷宫术、直坠噩梦、驱逐善恶要把参与者暂时挪出先攻和地图再放回；死亡豁免没窗口（灼光复仇）、没有复活 / 稳定节点（回生术、维生术）、「0 生命值仍不昏迷」（怒不畏死）。
- **大致怎么加**（猜测）：`Participant.offstage`（地图 / 先攻 / 选目标都跳过，返回位置记在效应 state 里）+ 节点 `banish / return`；新窗口 `deathSave`、节点 `revive / stabilize`。
- **条数 / 难度**：主要 17，涉及 30；难度「中」；新写。
- **例子**：`XPHB:spell:放逐术`、`XPHB:spell:闪现术`、`XPHB:spell:迷宫术`、`XPHB:魔契师:直坠噩梦:14`、`XPHB:spell:回生术`、`XPHB:spell:维生术`、`XGE:野蛮人:怒不畏死:14`、`XPHB:魔契师:灼光复仇:14`

### M　动态资源池：生命骰 / 法术作用域计数 / 混合代价

- **缺什么**：生命骰不能当「代价」花、也读不到骰面（塑能专家、死灵专家、医疗师、饮命者）；法术作用域的临时计数（魂灵提灯收灵魂碎片、马友夫微流星）；一次同时花法术位和术法点、两种代价二选一。
- **大致怎么加**（猜测）：`Cost` 加 `{ hitDie: n }`（骰面 → `vars.hd`）、`{ all: Cost[] }` / `{ any: Cost[] }`；效应 `state` 里的计数能被 `cost: { state: 'x' }` 花掉；`restoreSlot` 节点。
- **条数 / 难度**：主要 15，涉及 77；难度「中」；BACKLOG 已有（复杂代价、恢复资源）。
- **例子**：`AU:塑能专家`、`AU:死灵专家`、`XPHB:医疗师`、`XPHB:饮命者`、`AU:spell:魂灵提灯`、`XGE:spell:马友夫微流星`、`TCE:吟游诗人:不竭鼓舞:6`、`XPHB:术士:术法化身:7`

### P　随机表 / 掷表分支

- **缺什么**：狂野魔法浪涌（50 行表）、迷锁触碰、困惑术、虫群孳生的随机方向、万象无常牌，要「掷骰、按点数落进某一行、执行那一行」。现在只能手动查表。
- **大致怎么加**（猜测）：新节点 `table: { dice: '1d8', rows: [{ range: [1,2], do: Node[] }] }`；`lint.ts` / `audit.ts` / `spec.ts` 照新节点流程补；表本身交给 AI 逐行写。
- **条数 / 难度**：主要 10，涉及 14；难度「中」；新写。
- **例子**：`XPHB:术士:狂野魔法浪涌:3`、`TCE:野蛮人:狂野浪潮:3`、`FRHoF:迷锁触碰`、`XPHB:spell:困惑术`、`XGE:spell:虫群孳生`、`XDMG:item:万象无常牌`、`XDMG:item:万法无常帽`

### S　转嫁 / 重新结算 / 链式追加

- **缺什么**：`redirect` 能把攻击改到别人，但改完不会「重新比 AC / 重新结算」；失手的攻击转给另一个人（借力打力）、按范围连锁二次判定（冰刃、闪电箭矢）、远程攻击强制转向自己（引弹盾）、坐骑相关重定向。
- **大致怎么加**（猜测）：`redirect` 加 `reroll: true`（对新目标重新攻击检定）；`repeatAction` 的筛法加 `around: 'target'`（以目标为中心 N 尺）；`AttackInfo.melee` 已有，引弹盾要 `rangedOnly` 过滤。
- **条数 / 难度**：主要 10，涉及 31；难度「中」；新写。
- **例子**：`XGE:武僧:借力打力:6`、`XGE:游荡者:误导:13`、`XPHB:spell:闪电箭矢`、`XDMG:item:引弹盾`、`XPHB:骑乘战斗`

### T　跨条目补丁：给别的能力加选项 / 改它的动作

- **缺什么**：一条能力要往另一条已有能力里「加一个选项」或「改一个数」：生死之触补予命之手 / 夺命之手、灭世魔刃把契约武器额外攻击改成 3 次、淬毒武器往诡诈打击里加一个选项、魔能长枪给选定戏法加射程。现在只能让两条都写进去，或者放弃。
- **大致怎么加**（猜测）：`Entry.patches: [{ target: key, path: 'actions[0].root', op: 'append'|'set', value }]`，规则书合并时应用（和房规层同一套叠加）；`audit.ts` 要能校验补丁路径。
- **条数 / 难度**：主要 9，涉及 27；难度「中」；新写。
- **例子**：`XPHB:武僧:生死之触:6`、`XPHB:灭世魔刃`、`XPHB:游荡者:淬毒武器:13`、`XPHB:毒师`、`XPHB:魔能长枪`、`XPHB:德鲁伊:元素狂怒:15`

### U　物件当目标

- **缺什么**：门、箱子、被活化的物件、绳索有 AC 和生命值，现在不能当目标，也没法被攻击 / 破坏。
- **大致怎么加**（猜测）：`makeView` 支持 `kind: 'object'`（AC、HP、免疫、不入先攻）；目标选择里加「场景物件」；`Marker` 可以当物件用（与 F 合并做）。
- **条数 / 难度**：主要 2，涉及 18；难度「中」；BACKLOG 已有。
- **例子**：`XDMG:item:纠缠绳`、`XPHB:spell:活化物件`、`XPHB:spell:石墙术`

## 3. 其实现在就能写（跳过 / 缺口的理由已经过期，或数据没写好）

下面这些条目的原因在今天的引擎里站不住。核对方式：对照 `types.ts` / 说明书窗口表，**没有逐条试写**，所以每组带「待核实」的要先写一条试试。同一条目也可能还有别的部分写不了（那就写成 partial，把写不了的留在 text 里）。

| 引擎里已经有的 | 键 | 说明 |
|---|---|---|
| setD20（d20 直接取某个值） | `XDMG:item:发条护符`<br>`AU:spell:刹时预知` | d20 固定 10 / 改成 20 或 1 |
| choose.pool.from = spells + list（全职业法术池）+ castFrom | `XDMG:item:黑暗碎片护符`<br>`XDMG:item:巫术帽` | 从职业法术表临时挑一道施展 |
| pool.from = attacks（held）+ castFrom.with | `XDMG:item:应答之剑`<br>`XPHB:反击`<br>`XPHB:野蛮人:报偿:10`<br>`XPHB:圣武士:辉煌防御:15`<br>`FRHoF:散塔林会战术` | 反应里用手上的武器反击；装备槽已经上线，「引擎无装备栏」的理由过期了 |
| roll.against（豁免防的是什么状态） | `XPHB:item:抗毒剂`<br>`XDMG:item:矮人腰带`<br>`XPHB:spell:净化灵光` | rollMod 里写 includes(roll.against, '中毒') |
| enteredReach 窗口 | `TCE:警戒`<br>`XPHB:长柄武器大师` | 进入触及时反应 |
| moved before 窗口 + cancel | `FRHoF:新锻臂铠` | 拦下盟友被推拉 |
| summoned 窗口 | `AU:法师:强韧召唤:6` | 召唤物入场时给临时生命值 / 抗性 |
| damage.parts + on.part（偷袭骰单独保底） | `FRHoF:游荡者:恐怖化身:17` | 偷袭骰的 1、2 当 3 |
| damage.isAttack | `XPHB:武僧:拨挡攻击:3` | 分辨伤害是不是来自攻击 |
| effect.grants（把动作给效应的持有者） | `XPHB:德鲁伊:大洋慨赠:14` | 给盟友附赠动作 |
| rollMod maxDice（治疗骰 / 伤害骰取最大） | `XPHB:牧师:极效治疗:17`<br>`XPHB:法师:超限导能:14`<br>`FRHoF:毒手殁心之恩惠`<br>`FRHoF:熠熠生辉之恩惠` | 超限导能的反噬计数仍要手动，其余能全自动 |
| spellCast before + cancelUnlessSave | `XGE:游侠:魔法使的克星:11` | 反应迫使施法者豁免、失败就打断（「传送」那一半不行） |
| refund 节点（spellCast after） | `XPHB:法术溯回之恩惠` | 施法后掷 d4 等于环阶就退还法术位 |
| restore 节点（给别人英雄激励） | `AU:奥法艺术家`<br>`FRHoF:领主联盟特工`<br>`FRHoF:紫龙新兵`<br>`XPHB:战士:勇战英豪:10`<br>`FRHoF:新晋龙巫教徒` | BACKLOG 写的「先要恢复资源节点」已经有了，数据还没重写 |
| 疾风连击里的 choose（BACKLOG 写明数据就够） | `XPHB:武僧:生杀予夺:11`<br>`AU:武僧:精通秘法战斗风格:17` | 每次徒手打击换成予命之手 / 一二环法术 |
| repeatAction / chooseTargets / allocate | `XPHB:游侠:猎杀技艺:3`<br>`XPHB:mastery:横扫`<br>`XPHB:圣武士:鼓舞斩:3` | 灭族者再打 5 尺内另一个、横扫精通、分配临时生命值 |
| retype（改正在结算的伤害类型） | `XPHB:魔契师:心灵法术:3`<br>`XPHB:武僧:元素同调:3` | 伤害类型换成所选的（元素同调的触及加值不行） |
| 效应 state 记施法环阶（火焰刀的写法） | `XPHB:spell:召雷术`<br>`FRHoF:spell:希伦的剧毒灵蛇`<br>`TCE:spell:塔莎酸蚀酿`<br>`TCE:spell:魂灵环绕`<br>`XPHB:spell:灼热金属` | 后续动作 / 触发器读 effect.state 里的环阶 |
| rollMod（数据没写好） | `XDMG:item:白龙鳞甲`<br>`XGE:圣武士:不移胜者:20` | 审查就说现在能写 |
| 区域新写法（zone + difficult + while + moveZone） | `AU:spell:距离失真`<br>`XGE:spell:大漩涡`<br>`XGE:spell:风暴法球`<br>`XPHB:spell:纠缠术`<br>`XPHB:spell:咒唤兽群`<br>`XPHB:spell:咒唤元素` | 进入 / 回合结束豁免 + 困难地形能写，剩下遮蔽 / 视线那部分仍手动 |
| effectApplied 窗口（激活狂暴等联动，窗口是后来加的） | `XPHB:野蛮人:莽驰:7`<br>`XPHB:野蛮人:圣树活力:3`<br>`XPHB:野蛮人:世界树之奇旅:14`<br>`XPHB:野蛮人:无我狂暴:6`<br>`XGE:野蛮人:冻原:14`<br>`XPHB:野蛮人:兽力威能:14` | 进入狂暴时顺带给移动 / 传送 / 清状态；待核实 |
| damageTaken after（role: actor = 伤害来源） | `AU:spell:汲能术` | 「造成伤害后回血一半」：来源方的 after 窗口读 damage，待核实 |
| spellCast after + chooseTargets + heal | `XPHB:德鲁伊:圣杯座:3` | 施展治疗法术后给 30 尺内另一人治疗 |

共 58 条。其中：

- 英雄激励 5 条（奥法艺术家、领主联盟特工、紫龙新兵、勇战英豪、新晋龙巫教徒）、生杀予夺 / 精通秘法战斗风格 2 条是 BACKLOG 里写明「数据就够」的。
- 装备槽上线后，「引擎没有装备栏追踪、武器反击要人工」的理由（辉煌防御、报偿、反击、散塔林会战术）过期了：`pool.from: attacks` + `held` 能列出手上的武器，`castFrom` 能跑。
- 属于 BACKLOG「召唤 / 区域」的旧数据（艾伐黑触手、冰风暴、油腻术、蛛网术…）已经在新写法里，不在这张表里；它们现在是 partial 只因为剩下的遮蔽 / 视线部分。

### 跳过理由写的是「已经做完 / 不用改」的

`collect.md` 的 185 条跳过里，有约 57 条的理由其实是「现有写法已完整 / 已是最佳实践」，并不是引擎缺口（例：R179 导引打击、R340 斗转星移、R343 锐眼斗士、R360 能量抗性之恩惠、R425 战斗激励、R462 指挥官奇袭）。这些条目的 `automation` 仍标 partial，建议复核后把能升 full 的升 full，别再当缺口算。R 编号：R031、R041、R060、R061、R064、R068、R070、R072、R074、R089、R115、R119、R141、R173、R190、R191、R200、R201、R209、R216、R224、R243、R245、R251、R253、R256、R280、R287、R291、R294、R295、R306、R317、R330、R334、R336、R340、R343、R345、R360、R362、R363、R365、R368、R385、R391、R403、R409、R423、R425、R436、R442、R446、R450、R452、R455、R462。

## 4. 不算引擎缺口的

- **没记缺口原因（163 条）或原因里的词没归上（80 条）**：多数是物品（`data/dyn/ai/items.json` 里 partial 但没留原因）和 AI 写的法术（只在 text 里写「需手动处理」）。其中约 60 条是叙事 / 探索 / DM 裁定类（读心、通晓药水、水下呼吸、祈愿术、再生术断肢、魔魂壶），本来就不该自动化。剩下的要逐条看原文才知道卡什么，不好归类。
- **手动审查里标 `manual-ok` 的**（搜索 / 研究 / 影响 / 操作 / 魔法 等通用动作，约 50 条）：本来就是 DM 裁定，已排除。

## 5. 方法的局限

- 归类靠关键词，同一句原因里提到几处缺口时只取优先级高的那类（优先级：暂不做 → 小而明确的窗口 / 修正 → 大而杂的区域 / 召唤 / 移动 → 资源 / 动作联动）。「涉及」那列可以当上限看。
- 审查和外包是几个月前的，引擎之后又补了很多（见第 0 节的清单）。凡原因里写的是旧引擎的限制，我按今天的 `types.ts` 重新判过；没把握的没放进第 3 节，仍留在缺口里。
- 脚本和中间数据在会话临时目录，没进仓库。需要重新算（比如补完一类之后看剩多少），按本文第 0 节的口径重跑即可。
