# 待办与搁置

记「知道要做、但还没做」的东西。做完的删掉；新发现的加进来。细节设计写在设计文档里，这里只管清单。
每条后面的「在哪」是起点，不是全部。来干活先读 [CLAUDE.md](CLAUDE.md)。

## 刚做完、待实战检验（用的时候留意，出问题记下来）

- **装备槽 + 徒手打击**（`src/sheet/slots.ts`、`app/pages/SheetItems.tsx`、`tests/sheet/slots.test.ts`、`tests/combat/unarmed-oa.test.ts`）：
  槽位：右手、左手（双手武器占两只）、头部、手部、脚部、身体、腿部、随身（不限件数），可加自定义槽（`char.customSlots`）。
  老卡只有 `equipped` 的按种类自动放（护甲 → 身体、盾牌 → 左手、近战武器先上手），放不下的算背包；起始装备不再靠手写名单。
  攻击栏列出**所有**武器（攻击时能顺手拔），手上的标 `held`；借机攻击和触及范围只看手上的，手上没有近战武器就用通用动作「徒手打击」（`core.unarmedStrike`）。
  已知简化：穿戴物（头盔、靴子）按名字猜部位；武器不能放自定义槽；背包里的魔法武器没装备，同调效果不算。

- **备团页（DM 面板第一、二步 + 网站分屏）**（顶栏「备团」/ 顶栏「分屏」/ 独立窗口 `?notes=1` / 战斗页「备团」抽屉，`app/App.tsx`、`app/pages/Notes.tsx`、`app/lib/notes.ts`、`app/pages/notes/`、`app/pages/Combat.tsx`、`src/notes/`、`tests/notes/`）：把本地 Markdown 文件夹导进浏览器（IndexedDB，不上传）看：
  目录树、标签页（双击置顶）、Ctrl+K 搜索、右边大纲、「只看这一节」+ ← → 翻同级、`[[双链]]` / 相对链接 / `` `路径.md` `` 都能点、悬停预览（按 Ctrl 固定成可拖动浮窗，可开多个）、
  人物 / 地点名自动链接（看文件头 `type`、`aliases`）、`> [!note]` 说明框、`[建议]` 小标签；战斗页右侧可拖宽度抽屉（目录收进下拉框，不抢地图方向键）、顶栏「分屏」左右分屏（左看人物卡 / 战斗等、右常驻备团，中间拖动 / 双击均分）、弹出成独立窗口（双屏）、资料夹绑到战役、回到页面时静默比对刷新。范本是 `claude_campaign_gemini`（它的 `方法/格式约定.md`）。
  **没实际点过的**：「关联文件夹」「刷新」和回到页面自动刷新（`showDirectoryPicker` / `queryPermission` 要真人选文件夹）、进战役遭遇自动切到绑定的资料夹（需后端登录 + 战役）、把文件夹拖进页面、PDF 显示。

- 动作实例第一期（`tests/combat/action-instance.test.ts`，COMBAT-DESIGN §16.11）：`action.*`、豁免结果窗口、`mark` / `runBranch` / `refund`、
  非攻击伤害的修正（写了 `on.spell` 的）。强力戏法、强效塑能、德鲁伊 / 牧师强力施法改成了不问人。区域每次生效也压实例（区域伤害算法术伤害，记号跨回合记在区域上，`tests/combat/zone-instance.test.ts`）。

- 战斗中改先攻（`tests/combat/initiative.test.ts`）：DM 在先攻条 / 参与者列表里拖动排序；右键「移出先攻」「改先攻值…」「掷先攻加入」「填先攻加入…」；
  战斗中加的怪物 / 角色自动掷先攻、按数值插队（召唤物照旧跟着主人）。已知：顺序被手动打乱后，按数值插队只看「第一个比它低的人」，位置可能不直观。
- 战争迷雾（地图工具「迷雾」，只有 DM 有）：按格子揭开 / 盖上，玩家那边没揭开的全黑、迷雾里别人的棋子不显示，DM 看到半透明的。
  已知简化：不算光照和视线（全靠 DM 手刷）；迷雾数据和棋子位置照样发给玩家的浏览器（只是不画），懂行的人能从开发者工具里看到；
  先攻条、参与者列表里迷雾中的怪物照样显示（要藏就用原来的「藏起」）。
- 区域 / 困难地形的 AI 数据重做（`datafy/redo-zones/`）合并了 39 条：用上 difficult / while / fully / create / moveZone / `flags.ignores`，没经过人逐条审。
- 地图区域（法术留下的 + DM 画的，自动 / 每次问 DM）、借机攻击（+ 威胁范围框）、推离 / 拉近、「某人开始 / 结束回合时」的触发器。
  已知简化：借机攻击发生时棋子已经在终点（打倒了才退回停下的格子）；
  DM 按住 Shift 拖棋子 = 纯摆位置，不触发借机攻击和区域（「待在里面才有」的效应等那人下次开始 / 结束回合时对账）。
- 区域引擎扩充（`tests/combat/zone-engine.test.ts`）：区域记住施法时的 `vars`；`on` 加了 `create`（出现 / 挪过来时已在里面）、`leave`、`move`（在里面每走 5 尺）；
  `while`（待在里面才有的效应，离开 / 区域消失自动摘）、`applyEffect.whileInZone`；`moveZone` 节点和命令（挪过去压到的人算进入）。
  已改成新写法的数据：月华之光、匕首之云（移动）、蛛网术（离开解除束缚）、沉默术、哈达之欲（待在里面）、荆棘丛生（每 5 尺）。
  区域缺省按「占到任何一格」算在里面，`fully: true` = 每一格都在里面才算（沉默术、哈达之欲的目盲）。
- 困难地形：区域标 `difficult`，走进那些格子每格多扣 5 尺（引擎 `move` 按路径算，地图拖动预览、「本回合 N 尺」同一个算法 `difficultExtra`）；
  被推拉不算；效应 `flags.ignores: ['difficultTerrain']` 不多花。DM 对话框能勾「困难地形」（这个勾选框没在界面上实际点过）。
  已标的数据：蛛网术、荆棘丛生、哈达之欲、艾伐黑触手、冰风暴、雪雨暴、疫病虫群、油腻术；炽焰法球改成「法球周围 5 尺」的区域 + 附赠动作挪动。
- 撤销把棋子放回去（`server/encounters.ts` 的 `undoMoves`）。
- 战役资料库：启用的书、本团内容、遭遇里「更新本团规则」（DATA-HUB.md「已做（第 2 步）」）。
- 自带密钥 AI 工具（DATA-HUB.md「已做（第 3 步）」）：**还没用真模型跑过**，只用本地假接口走过流程。
  要验：DeepSeek / OpenAI / OpenRouter 允不允许浏览器直接调用（跨域）、一条大概多少钱、写出来的质量。
- 物品第 4 波外包的 277 条（`data/dyn/ai/items.json`，未审）；人物卡新算的物品固定效果（属性定值 / 加值、抗性、免疫、速度）。
- **德鲁伊荒野形态（2024 RAW）**：变身融合野兽属性/体型/速度/AC/攻击/豁免/感官/特质并保留原技能/豁免熟练、月德鲁伊护甲与虚假生命、失能自动解除、原力蛮击/月辉形态、变身期间施法限制（月德法术与 18 级野兽法术除外）、快速换形界面与图鉴过滤。
- **召唤 / 随从 / 魔宠系统**：执行树新增 `summon` 节点与动态数值缩放（Upcast）、入场邻接放置棋子、先攻继承施法者紧随其后行动、专注联动断开即退场、游侠伴侣单例替换与0生命值直接阵亡、9大2024召唤法术/魔宠/游侠原初伴侣数据化与 UI 快捷召唤。
- **方便查看棋子身上的状态**：地图棋子直观显示倒地角标（`倒`）与专注虚线金环/角标（`专`），SVG 状态角标与各面板（右键菜单、先攻栏、底部动作栏、详情抽屉）统一接入 `<Term>` 悬浮提示，法术附带状态（如电爪的「不能借机攻击」）直接指向原法术/特性词条。
- **短休与战斗中花生命骰**：战斗引擎新增 `spendHitDie` 命令与短休资源/契约法术位恢复，详情抽屉支持花生命骰回血、手动点选生命骰与短休/长休，同步写回人物卡 `hitDiceSpent`。
- **日志回放**：日志栏支持开启「回放」模式，通过 `Session.replayTo(n)` 重放到任意历史事务步，支持首步/上一步/下一步单步浏览及点击任意日志跳转，地图棋子与战斗状态同步还原至当时快照。

- **斯翠海文（SCC）的数据**（`datafy/batch-w3-scc/`，Sonnet 写的，标 AI 未审）：银光锐语（全自动：别人检定成功时反应重骰取低，再挑一个人给优势；
  先攻不触发、自己的检定不问）、动力短行、涡旋翘曲（部分）、借鉴才学（手动）、专长「斯翠海文苑像」（部分）。实战里留意银光锐语问得太勤的话，用行动栏「资源 / 触发」里的开关关掉。
- **英雄激励**：卡面名字下面的「☆ 英雄激励」点亮 = 有；进战斗后掷出任何 d20 都会问要不要花掉重骰，用掉写回卡；长休只有人类（适应力）会再得到。
  战斗里别人给的，先在「详情 / 资源」里手动把它调回来。
- **决定弹窗上面的「刚才发生了什么」只列相关的事**（`Decision.context`）：只改了「要使用以下能力吗」这类窗口触发的决定，别的决定照旧列整笔事务的最后 8 行。
- **共享音乐自动重连**（`app/lib/music.ts`）：玩家这边断了隔 1 / 2 / 4 / 8 / 15 / 30 秒自动向 DM 重新要，都不行才报错并给「重新连接」按钮；DM 每 30 秒喊一声。
  **只过了类型检查，没有两个浏览器实际断线测过**。
- **DM 共享音乐**（战役遭遇顶栏「♪ 共享音乐」，WebRTC 点对点，`app/lib/music.ts`、`server/encounters.ts` 的 `/rtc`）：
  只在本机两个账号之间测过（用合成的音代替选标签页）。要实战看：跨国连不连得上、延迟、音质。
  连不上（对称 NAT、某些手机网络）就要在服务器上装 TURN 中转（coturn），把地址加进 `music.ts` 的 `ICE`。
- **日志「重问」**（`Session.redoLast`，`tests/combat/redo.test.ts`）：把最后一步重新结算一遍，骰子和回答照旧，可选能力全部重新问
  （连「不问我」关掉的也问；DM 按 = 所有人的，玩家按 = 只问自己的）。这次选的和上次不一样，从那里往后的骰子重新掷、问题重新问。
  已知简化：① 「和上次一样不一样」按选项序号比，关掉的能力插进同一个弹窗时序号会变，会被当成不一样（后面多掷一次骰子）；
  ② 战役遭遇里重问一步带位移的操作（推离、借机攻击打倒退回），原来那次挪过的棋子不会自动放回去；③ 只在本地遭遇里点过，战役遭遇没实测。
- **动作栏改成按「花什么」分三列 + 快捷栏**（`app/pages/combat/Hotbar.tsx`、`app/lib/hotpin.ts`，方案样子在 `mockups/hotbar.html`，没进 git）：
  动作 / 附赠 / 反应·其他 三列，用掉的那列变灰；通用动作、时机能力收进折叠；武器在反应列以「借机」再出现一次（取代原来的「用反应攻击」勾选）；
  额外攻击打到一半，武器按钮显示「再打 · 剩 N」。上面一条可收起的快捷栏：右键钉 / 拿掉，数字键 1～9 触发，按角色名存在浏览器里；同一条显示当前目标（✕ 去掉）。
  只用怪物（地精咒术师）在战役遭遇里点过；施法者（法术多、升环）、玩家视角、窄屏没实测。
  第二版：左下单独的人物框（生命值、经济、法术位、资源、效应；「展开详情」= 贴左边整个高度的角色详情，工具条让开）；
  快捷栏常驻，下面的全部动作可收起；行动栏高度、人物框高宽、详情宽、三列列宽都能拖边改（存在浏览器里）；战斗页滚动条改细。
- **动作按钮改成图标格**（博德之门式，只有图标，悬停看名字、代价、原文）：图标来自 game-icons.net（CC BY 3.0，行动栏右下写了出处），
  Sonnet 按 `datafy/icons/README.md` 给 0～5 环法术、武器、通用动作、职业 / 种族 / 专长的动作配了图（`datafy/icons/answers/`），`npx tsx tools/icons/build.ts` 打包成 `app/generated/icons.json`（约 830 KB，打开战斗页才加载）。
  6 环以上法术、新数据按伤害类型 / 学派 / 职业兜底（`app/lib/icons.ts`）。框是中性色，图标颜色按伤害类型；图标下面写名字（设置里可关）。
  同一条能力里的后续动作（移动匕首之云、龙息术：喷吐、收起飞翼）：前置条件不成立就不列；法术的后续动作没写条件的，只在这个法术还有效果时列（`Actor.tsx` 的 `actionsFor`）。
  专注 = 「正在施这道法术」的状态：专注效应自动给施法者这道法术的后续动作；效应模板写 `grants` 能把动作给别人（龙息术的喷吐给被施法的盟友，手写覆盖在 `data/dyn/spells.json`）。
  在战役遭遇里实测过龙息术（施法者没有喷吐、盟友有）。不专注的法术还靠「法术留下的东西还在不在」猜。
  已知：龙息术的喷吐用的是**喷吐者自己**的法术 DC（`self.spell.dc`），应该是施法者的；其他写成「给别人用」的法术也要查一遍（AI 数据里大多没写 grants）。
  只在战役遭遇里看过 6 级术士（深色主题）；浅色主题、怪物、玩家视角没看。哪张图不像：改 answers 里那一条再跑 build；实在没有的写 `{"draw": …}`，手画的放 `data/icons-hand.json`。
- **力竭加减**：详情「效应与状态」里力竭那行有「N 级 − ＋」；`/cond 力竭 2` 加两级、`/uncond 中毒` 去掉状态（这两条指令没在界面上敲过）。
- **飞行 / 攀爬 / 游泳 / 掘穴速度进战斗**：只显示在详情的速度下面，移动规则不变（界面没找到带飞行速度的卡实测）。
  要启动的物品（飞翼之靴、飞翼斗篷、药水…）不再算常驻速度 —— 是按原文猜的（`src/sheet/pipeline.ts` 的 `needsUse`），猜错了在那里改。

## 小的（一个 worktree 一两天能做完）

- **战斗里换武器**：人物卡的装备槽决定开战时手上拿什么（`AttackRow.held`），但战斗中用背包里的武器攻击后，它不会变成「拿在手上」，
  借机攻击也就还用不了它；也没有「收起 / 拔出武器」的操作。要做的话：攻击时顺手拔（2024：每次攻击可拔或收一把）、物品交互换武器，写回人物卡的槽位。
  在哪：`src/combat/exec.ts`（`weaponAction`）、`src/bridge/from-sheet.ts`（`syncLiveToChar`）、`app/pages/combat/Actor.tsx`。

- **战斗视图里的特殊资源**：「详情」抽屉的「资源」表能记术法点、气这类次数池，但底部动作栏里看不到，用起来不方便。待确认要怎么改（先问用户）。
  在哪：`app/pages/combat/Hotbar.tsx`、`app/lib/hotres.ts`。
- **冰刃**：攻击 + 爆开的范围伤害（要范围预览）。在哪：`data/dyn/spells.json`、`app/lib/area.ts`。
- **状态名缩写**：`/cond`、`/uncond` 现在要写全名（中毒、力竭），想能写缩写。在哪：`app/lib/commands.ts`、`app/lib/combat.ts`（`batch`）。
- **英雄激励重骰任何骰子**：规则上是任何骰子（伤害骰也行），现在只接了 d20（`XPHB:rule:英雄激励` 挂在 `d20Rolled`）。
  要先有「伤害骰掷出后」能重骰其中一颗的窗口操作。在哪：`src/combat/damage.ts`、`data/dyn/features.json`。
- **状态细节**：魅惑者对你的社交检定有优势；擒抱者移动时拖着被擒的人；恐慌时地图上禁止靠近恐惧源。
  在哪：`data/rules-2024.json`（状态）、`src/combat/space.ts`（移动）。（审查报告里「状态语义」这一类 18 条）
- **跨轮记住选择 / 数据**：比如「第一次用时选元素，之后每轮沿用」，现在只能每轮重新问一次。先看看 `effect.state` / `vars` 够不够用。
  在哪：`src/combat/types.ts`（`applyEffect` 的 `state`）、`src/combat/exec.ts`、`src/combat/effects.ts`。
- **数据里「给别人英雄激励」的能力改成自动**：人物卡和战斗里现在有英雄激励了（资源 `英雄激励`，上限 1，「用掉 1」= 没有），
  但 AI 数据里十来条还写着「请在人物卡上手动记录」（鼓舞之曲、重整姿态、勇战英豪、激励打击…，在 `data/dyn/ai/` 里搜「英雄激励」）。
  要先有一个「把某人的某项资源恢复 N」的效果节点（现在只有 `refund`，只退这次动作花的），再重写这些条目。
  在哪：`src/combat/types.ts` / `exec.ts`（新节点）、`src/factory/lint.ts`、`audit.ts`、`spec.ts`。
## 中的

界面重排的依据见 [UX-SCENARIOS.md](UX-SCENARIOS.md)（按使用场景列操作、对照现状，末尾有排好先后的改动表）。


- **棋子自由移动**（像 Foundry 那样）：棋子能停在任意位置，不强制吸附格子。现在位置是格子坐标（`tokens[id] = { x, y }` 整数），
  距离、触及、区域、困难地形都按格子算，改成自由坐标牵涉面大；可以先做成遭遇的一个开关（吸附 / 自由），自由时距离按中心点连线算。
  在哪：`app/pages/combat/MapView.tsx`、`src/combat/space.ts`、`server/encounters.ts`（`token` 动作、`undoMoves`）。
- **地图工具栏重新设计**：现在是想到一个加一个（移动 / 测距 / 形状 / 画笔 / 橡皮 / 迷雾 + 适应 / 底图），要从头理一遍交互。
  已知的一条：「擦掉我画的 / 全部擦掉」在画笔的条上，应该在橡皮那边（或反过来，统一就行）。动手前先出几个方案给用户挑。
  在哪：`app/pages/combat/MapView.tsx`（`map-rail`、各工具的 `map-bar`）。
  在哪：`app/pages/combat/Hotbar.tsx`、`Manage.tsx`、`app/lib/hotres.ts`。
- **日志整理**：① 明骰 / 暗骰的上色不直观；② 聊天、`/` 指令和游戏事件登记的先后有时会乱，聊天插不到对的位置 —— 可以给每条加时间戳按时间排
  （和游戏无关的条目能不能拖动，待定）；③ 颜色编码：攻击 / 法术 / 特性这些动作类型分清楚，伤害按类型上色。
  在哪：`app/pages/combat/Log.tsx`、`app/lib/events.ts`（`describe` 的 `tone`）、`server/encounters.ts`（聊天怎么进记录）。
- **房规系统重新梳理**：现在的操作流程不直观（卡上的家规、账户资料库、挂到战役、遭遇里「更新本团规则」几处各管一段）。
  先从需求分析起：谁在什么时候想改什么、改完在哪生效，再定交互。在哪：[LIBRARY.md](LIBRARY.md)、`app/pages/SheetData.tsx`、`DataPanel.tsx`、`CampaignHub.tsx`。

- **按动作实例 / 菜单选择重写数据**（引擎都有了，COMBAT-DESIGN §16.11；已经重写的样板：偷袭 + 诡诈打击、维持生命、横扫攻击、
  强效 / 转化 / 孪生 / 谨慎 / 升阶法术、强力戏法、强效塑能、强力施法，都在 `data/dyn/features.json`）：
  **外包包已出**：`datafy/redo-instance/`（462 条，60 批，审查里要动作实例 / 卡在菜单选择 / 现在就能写的全在里面），说明看它的 README；
  收回来跑 `npx tsx tools/factory/batch.ts collect datafy/redo-instance`（会顺带删掉 reviewed.json 里被取代的同键条目）。
  另有 15 条手写数据也在审查名单上、工具不出题，要人改：README 末尾列着。
  注意：手写的盖 AI 的是**逐字段合并**，要去掉 AI 那份的触发器得显式写 `triggers: []`。
- **疾风连击里换徒手打击的剩下两条**（数据，引擎够用）：予命之手已经做了（疾风连击开头问换不换，`data/dyn/features.json`）；
  还剩 11 级生杀予夺（每一次都能换成予命之手、命中附带免费夺命之手）、AU 精通秘法战斗风格（两次换一道 1～2 环术士法术）。照疾风连击里那个 choose 的写法加选项就行。
- **批量 AI 数据化**：从启用的书里勾一批条目，排队跑单条的 AI 循环，失败的列出来、可以重试；结果进账户资料库（或某个战役）。
  在哪：`app/lib/ai.ts`（`partsJobForKey`、`checkParts`）、`src/factory/ai.ts`、`app/pages/CampaignHub.tsx`（战役页「资料」）。
- **临时武器和武器附魔**（神圣武器、魔石术、幽影刃，改用施法属性攻击）：物品栏有了，规则还没接。
  在哪：`src/bridge/from-sheet.ts`（攻击行）、相关法术的动态数据。
- **复杂代价**：一次同时花法术位和术法点（超魔）、两种代价二选一。在哪：`src/combat/types.ts`（Cost）、`src/combat/tx.ts`（能不能付、怎么付）。
- **物件当目标**（门、箱子，有 AC 和生命值）。在哪：`makeView`（`src/combat/view.ts`）、目标选择。
- **困难地形还缺的**：底图本身（不是法术区域）的困难地形只能靠 DM 画一块「困难地形」区域。
- **打断施法 / 让正在施展的法术失效**（法术反制这类，审查报告 6 条）：先确认 `modify.cancel`（带 `refundSlot`）够不够 ——
  它现在主要用于伤害包；施法窗口只有 after、没有 before，得先加一个施法前的拦截窗口。
  在哪：`src/combat/audit.ts`（窗口表）、`src/combat/exec.ts`（施法流程）、`src/factory/spec.ts`（补说明书）。
- **按手动审查报告重新数据化**：`datafy/manual-audit/` 那次审查（830 条：21 条当年就能写、50 条本来就不用自动化、760 条卡在接口上）已经过时 —— 之后引擎补了 `summon`、`zone`、`leftReach`、反应里的 `modify`、`evasion` / `halveDamage` / `cancel`、`redirect` / `absorb`、`maxDice` 等，那批里约 250 条现在能写了。
  - **这一大类已经收口**（[round2](datafy/manual-audit/round2/README.md) 53 条、[round3](datafy/manual-audit/round3/README.md) 40 条、[round4](datafy/manual-audit/round4/README.md) 26 + 9 条，共 **128 条**）：
    流程是「子代理写 → 每个自检（结构 + 审计 + 小遭遇试算）→ 另派代理独立复核（拿 5etools 原文逐条比）→ 只合并复核通过的 → 剩下的带证据修完」。
    复核挑出的问题数：38 → 34 → 5 → 4，说明在收敛。
  - **下一个大类「重骰 / 加骰 / 改判定」也做了一轮**（[round5/README.md](datafy/manual-audit/round5/README.md)）：52 条里合并 34 条（7 条升到 full），
    顺手修了两个引擎问题（「黯蚀 / 暗蚀」两种写法归一、`minD20` 也抬自然值）；还缓着 16 条（8 条有证据在 [round5/suspects.md](datafy/manual-audit/round5/suspects.md) + `r5-02` 整批 8 条没复核）。
  - **接着做剩下的类别**：反应里改结算（20）、免伤（15）、物品消耗（12）、次数池（12）、改目标 / 替盟友挨打（9）、推拉（7）、骰子取最大（6）。
    逐条的 `key` / `gap` / `need` 在 `datafy/manual-audit/answers/*.json`。
  - 测试：`tests/combat/zone-data.test.ts`、`tests/combat/summon-data.test.ts`（真数据跑遭遇）。
  - **剩下几个大类也做了一轮**（[round6/README.md](datafy/manual-audit/round6/README.md)）：92 条**全部处理完**（55 条一次通过 + 35 条复核意见逐条修 + 2 条在手写文件里单独同步），10 条从 partial 升到 full；
    顺手修了「`damageTaken` 只开窗口不发事件」——效应的 `endsOn: [{ event: 'damageTaken' }]` 以前从来没生效过（数据里约 26 处）。
  - 检查器已经补上：`reach` / `melee` / `ranged` / `finesse` 写数字会报、`attack != null` 会报（改用 `ask('这次伤害来自一次攻击吗？')`）。
  - **还剩下的**：审查报告里还有 **约 433 条**没铺到（都在**别的**类别里：condition 63、timing 61、resource 56、other 49、reactModify 44、move 40、choice 29、item 26…），
    另有 80 条属于「暂时不做」（视线 / 传送 / 三维 / 困难地形）。这 433 条里很多要新引擎概念（移出战场、改变体型、链式跳跃、阻挡弹道、生命骰池…），一次做不完，按类别一轮一轮来。
- **灵光（aura）的两个引擎缺口**（第二轮复核实测出来的）：① aura 授予的触发器**不检查半径**（`src/combat/triggers.ts` 没走 auraGate）—— 至圣光轮 30 尺、迅捷灵光 10 尺，实测 60 尺 / 20 尺外照样生效；数据侧暂时可以补 `when: 'dist(source, self) <= N'` 兜。
  ② `aura.grant.statics` **根本没被读取**（`effectiveView` 只看 rollMods / triggers）—— 勇气灵光授予的「免疫恐慌」、净化灵光的毒素抗性是死数据（第五轮又实测了一次）。在哪：`src/combat/triggers.ts`、`src/combat/effects.ts`（要把 `aurasCovering` 挪出来或抽成独立模块才能给 `effectiveView` 用）。
- **触发窗口里正规地花反应**：`leftReach` 这类窗口里数据写 `cost: [{ economy: 'reaction' }]` 不扣反应（实测反应 0 也能用、还能反复花）；另外 `flags.cannot: ['provoke']` 的效应活到**回合结束**而不是「这次移动结束」，数据要配 `endsOn: moved` 才对（散兵战术踩过）。在哪：`src/combat/tx.ts`（payCosts / canPay）、`src/combat/effects.ts`（disengaged）、`triggers.ts`。
- **区域的界面操作**：引擎已经有 `moveZone` 命令（玩家能挪 / 撤自己放下的，服务器查过），地图上还不能拖区域、不能编辑区域、DM 对话框没有 `while` / 预设。在哪：`app/pages/combat/MapView.tsx`、`ZoneDialog.tsx`。
- **还没改成新区域写法的数据**：炽焰法球「撞进生物空间」那次豁免还是手动动作（区域挪过去压到周围 5 尺的人不算）、自然庇护、黑暗术 / 云雾术（遮蔽要视线机制）、埋骨墓地、扩散孢子等；`data/dyn/ai/` 里写着「区域不能移动 / 请手动拖」的条目按 `src/factory/spec.ts` 第 32 条重写。
- **第三轮复核又挖出的引擎语义缺口**（写召唤数据时踩到的）：
  1. ✅ **已修**：独立存续的召唤物原来「按召唤者」互相顶替，第二次召唤任何独立召唤物都会误删前一只（坐骑 + 魔宠不能共存）。
     现在按**组**顶替：缺省是这次动作（同一道法术再施展一次 = 换一只），跨条目同一效果的写 `group: 'steed'`（寻获坐骑 / 信实坐骑）。见 `tests/combat/summon-replace.test.ts`。
  2. ✅ **已修**：`spellCast` 窗口原来拿不到目标（`target` 落在施法者身上）。现在 `target` = 被施法的那个、`attacker` = 施法者，
     `event.targets` 是全部目标；`role: 'target'` 因此可用（「当有人对你施法时」写得出来了）。见 `tests/combat/window-scope.test.ts`。
     注意：原来靠旧语义写 `when: 'target.side != self.side'` 的数据要改成 `attacker.side`（现有数据里没人这么写，只有测试里有）。
  3. ❌ **待确认**：`modify.maxDice` 挂在掷骰者身上 —— 治疗骰的场景里施法者与承受者不是同一个，`maximize` 取不到那包骰子（永生者赠礼这类写不出来）。
  4. ℹ️ **不是 bug，是约定**：`reducedTo0` 里 `self` = 挂这条能力的人、`target` = 倒下的那个（和别的窗口一致）；
     数据写 `self.hp` 读到的是能力拥有者。已用 `tests/combat/window-scope.test.ts` 把语义钉住，写数据时照它来。
  5. ✅ **已修**：区域里的 `applyEffect` 每个触发点挂一份 —— 现在**状态（condition）刷新而不是叠**（区域每回合触发、同一道法术再施加都只有一份）；
     非状态的效应照旧可以共存（祝福术两份：取最近的，golden #12 就是这么设计的）。见 `tests/combat/effect-stack.test.ts`。
  6. ✅ **已修**：条目顶层 `resources` 声明的池子不进战斗（`Entry` 类型里压根没这个字段，引擎也从不读）。
     现在 `effectiveView` 会把条目声明的池子并进参与者的资源池（上限按 `formula` 在战斗作用域里求值），`cost: [{ resource }]` 可以花了。见 `tests/combat/entry-resources.test.ts`。
  7. ✅ **复核那条是误报**：`leftReach` 这类窗口里数据写 `cost: [{ economy: 'reaction' }]` **是会扣的**（`fire()` 走 `payCosts`），扣完就不再触发。
     已加 `tests/combat/window-cost.test.ts` 钉住；如果数据里没扣，多半是写成了 `activation: 'none'` 的动作而不是触发器。
  在哪：`src/combat/exec.ts`（summon / applyEffect）、`src/combat/effects.ts`（`effectiveView` / 状态刷新）、`src/combat/damage.ts`（`maxDiceFor`）、`src/combat/types.ts`（`Entry.resources`、`summonGroup`）、`src/combat/triggers.ts`。
- **自定义整个职业 / 自定义种族「建卡时能选到」**：账户资料库（[LIBRARY.md](LIBRARY.md)）现在支持特性、法术、物品、专长、可选特性、子职的数据化；整个职业（等级表、特性表、施法进度）和自定义种族要接静态层的职业表 / 种族候选，工程量大，先搁着。
  在哪：`src/sheet/`（`class-state.ts` 的职业表、`source.ts` 的候选过滤）、`app/lib/library.ts` 的 `pickable`。
- **易伤（vulnerability）在卡面数据里表达不出来**：`mods` 里只有 `resist` 和 `immune`（`immune` 是这轮补的），
  伤害易伤只有战斗侧的 statics 支持，人物卡不算它。在哪：`src/sheet/abilities.ts`（注册 mod kind）、`src/sheet/pipeline.ts`（把 `vuln` 也 pluck 出来写进 sheet）。

## 大块，暂时不做

- **光照与视线**：躲藏、隐形、黑暗术、掩护（半掩护 / 四分之三掩护）的自动判断。要光照和障碍物。（审查报告里 44 条卡在这）
  用户想要的是基础光照：墙、门、窗，和视线 / 遮蔽 / 战争迷雾一起做（迷雾现在全靠 DM 手刷）；还要想好怎么和下面的多层地图合在一起。
- **多层地图**：一楼 / 二楼分层战斗（立体的地图），实现方式还没定。和光照、视线一起考虑。
- **传送**：要在地图上点目的地（新的决定类型）。现在传送只在日志里提示，手动拖棋子。（审查报告里 41 条）
- **三维**：飞行、悬浮、攀爬、游泳速度，高度，坠落伤害。决定不做。（审查报告里「飞行 / 悬浮 / 游泳 / 攀爬速度」34 条 +「三维高度」5 条）
