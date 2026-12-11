/**
 * 数据化工厂：给模型看的「动态层数据怎么写」说明书。
 *
 * 能从代码生成的部分（类型定义、每个字段能用的名字、参与者的字段与方法、函数、窗口事件）都从代码生成，
 * 不手抄 —— 引擎改了，说明书跟着变，模型不会照着过时的说明写。
 * 纯逻辑，浏览器（自带密钥）和 Node（子代理）共用。
 */
import { tyName, type FnSig, type Ty } from '../expr';
import { EMITTED_EVENTS, WINDOW_EVENTS } from '../combat/audit';
import { REF_SHAPE, scopeDef, type ScopeKind } from '../combat/scope';
import { CREATURE_TYPE_CN } from '../bridge/from-sheet';
import { CHOICE_POOLS, GRANT_KINDS, MOD_KIND_DOC } from '../sheet';

/** 伤害类型（站点 2024 译名） */
export const DAMAGE_TYPES = ['钝击', '穿刺', '挥砍', '火焰', '寒冷', '闪电', '雷鸣', '强酸', '毒素', '黯蚀', '光耀', '心灵', '力场'];
/** 生物类型（`target.type` 的取值） */
export const CREATURE_TYPES = [...new Set(Object.values(CREATURE_TYPE_CN))];
export const SKILLS = ['运动', '体操', '巧手', '隐匿', '奥秘', '历史', '调查', '自然', '宗教', '驯兽', '洞悉', '医药', '察觉', '求生', '欺瞒', '威吓', '表演', '游说'];

export function fmtTy(t: Ty): string {
  if (t.k === 'obj' && t.fields) return `{ ${Object.keys(t.fields).join(', ')} }`;
  return tyName(t);
}

export function fmtSig(name: string, f: FnSig): string {
  const req = f.params.length - (f.optional ?? 0);
  const ps = f.params.map((p, i) => (i < req ? tyName(p) : `${tyName(p)}?`)).join(', ');
  return `\`${name}(${ps})\` → ${tyName(f.returns)}${f.doc ? `　${f.doc}` : ''}`;
}

/** 声明部分的类型定义：types.ts 里「声明」到「运行时对象」之间那一段 */
export function declarationTypes(typesSource: string): string {
  const start = typesSource.indexOf('export type RollKind');
  const marker = typesSource.indexOf(' * 运行时对象');
  const end = marker < 0 ? -1 : typesSource.lastIndexOf('/* ===', marker);
  if (start < 0 || end < 0 || end <= start) throw new Error('types.ts 的结构变了：找不到「声明」那一段');
  return typesSource.slice(start, end).trim();
}

const SCOPE_FIELDS: Array<[ScopeKind, string]> = [
  ['action', 'Action.requires、targeting.count、targeting.filter'],
  ['node', '效果节点里的所有表达式（dice、dc、amount、when、delta、max…）'],
  ['trigger', 'Trigger.when、Action.trigger.when、modify 的 value'],
  ['rollMod', 'RollMod.when、RollMod.value'],
  ['static', 'StaticMod 的 bonus'],
  ['endsOn', 'Duration.endsOn[].when'],
  ['aura', 'Aura.requires'],
];

/** 窗口：引擎在什么时候问「有没有能力要在这时生效」 */
export const WINDOWS: Array<[string, string, string, string, string]> = [
  ['d20Rolled', 'before', '掷骰者 / 攻击检定的目标', 'roll（还没判定；roll.failing = 按现在的结果会失败）、attack', 'reroll、addToRoll、setD20（d20 直接取某个值）、succeed（改成成功 / 命中）、cancel、clearAdv（消掉优势 / 劣势）、adv / disadv（给这次检定加上优势 / 劣势）'],
  ['d20Rolled', 'after', '同上', 'roll（已判定）、attack', '—'],
  ['attackHit', 'before', '攻击者 / 被命中者', 'attack、roll。先问防守方，再问进攻方', '防守方：halveDamage、cancel（改为未命中）、redirect（改攻击目标）；进攻方：doubleDamage，或用 do 里的 addDamage 加伤害'],
  ['attackHit', 'after', '同上', 'attack、roll、damage（已结算）', '—'],
  ['attackMissed', 'after', '攻击者 / 目标', 'attack、roll', '—（do 里能用 runBranch 改跑命中那一支）'],
  ['saveForced', 'after', '迫使豁免的人 / 豁免的人', '—', '—'],
  ['saveSucceeded / saveFailed', 'after', '迫使豁免的人 / 豁免的人（豁免节点的分支已经跑完）', 'roll', '—（do 里能用 runBranch 改跑另一支）'],
  ['damageIncoming', 'before', '伤害来源 / 承受者', 'damage（掷出来的总数）、attack', 'reduceDamage（值可以带骰子，掷一次）、halveDamage、doubleDamage、cancel、evasion、redirect（整包伤害转给自己）、absorb（用自己的临时生命值或生命值替盟友承伤）'],
  ['damageTaken', 'after', '来源 / 承受者', 'damage（damage.amount = 实际受到的；role: actor = 伤害来源那边：「造成伤害后回血一半」）', '—'],
  ['healIncoming / tempHpIncoming', 'before', '治疗的人 / 被治疗的人', 'event.amount（掷出来的量）、event.dice；slot', 'addToRoll（多恢复几点，可以带骰子）、rerollDamage（重掷治疗骰：count / below / keep: higher）'],
  ['healed', 'after', '治疗的人 / 被治疗的人', 'event.amount（实际恢复的）', '—'],
  ['stabilized', 'after', '稳定别人伤势的人 / 被稳定的人（`stabilize` 节点之后；action 是当时的动作，协助动作 = `action.key` 以 `XPHB:action:协助` 开头）', '—', '—'],
  ['reducedTo0', 'before', '来源 / 承受者', 'damage', 'setHp（「改为降到 1」这类）'],
  ['turnStarted / turnEnded', 'after', '回合的主人（触发器里 target 也是他）', '—', '—'],
  ['leftReach', 'after', '走开的人 / 被离开触及范围的人', 'event.provokes（这次移动会不会引发借机攻击：撤离了就是 false）', '—'],
  ['enteredReach', 'after', '走进来的人 / 被进入触及范围的人', 'event.forced（被推进来的也算）', '—（长柄武器大师：反应动作 + castFrom 武器攻击）'],
  ['moved', 'before', '让它动的人（自己走就是自己；推离 / 拉近是推的人）/ 被移动的人', 'event.forced、event.by、event.ft（打算走几尺）', 'cancel（拦下这次移动：「阻止盟友被推离」）'],
  ['moved', 'after', '同上', 'event.forced、event.ft（实际走了几尺）、event.from / event.to', '—（轰雷剑「目标自愿移动 5 尺以上」：role: target、when: !event.forced && event.ft >= 5）'],
  ['summoned', 'after', '召唤者 / 召唤物', 'event.name、event.type；action 就是那道召唤法术', '—（强韧召唤：do 里对 target 给 tempHp、applyEffect 抗性 / 生命上限）'],
  ['effectApplied', 'after', '效应的来源 / 得到效应的人', 'event.name（效应名）、event.key、event.conditions（它带来的状态名，含隐含的：昏迷 → 昏迷、失能、倒地）', '—（「你陷入失能时」：role: \'target\'、when: "includes(event.conditions, \'失能\')"）'],
  ['spellCast', 'before', '施法者（role: \'target\' 是被施法的那个）', 'event.spell、event.key、event.targets；attacker = 施法者，target = 被施法的那个', 'cancel（打断施法，缺省退回法术位；要消耗法术位写 refundSlot: false）'],
  ['spellCast', 'after', '施法者（role: \'target\' 是被施法的那个）', 'event.spell、event.key、event.targets；attacker = 施法者，target = 被施法的那个', '—'],
  ['actionDone', 'after', '用动作的人（只有一个目标时 target 是它）', 'action.*（这次动作的结果：action.hitCount、action.result…）', '—（只开给最外层的动作：反应、窗口里用的动作不再触发）'],
  ['initiativeRolled', 'after', '掷先攻的人', '—', '—'],
  ['restCompleted', 'after', '休息的人', 'event.kind（short / long）', '—'],
];

export interface SpecInput {
  /** src/combat/types.ts 的源码（Node 里 readFileSync，浏览器里 `?raw` 导入） */
  typesSource: string;
  /**
   * `combat`（缺省）= 只写动态层，回答是一个 `Entry`（怪物那种「按名字一条条回答」的流程用这个）；
   * `both` = 卡面 + 战斗都写，回答是 `{ parts: [ { key, name, text, sheet, combat } ] }`（资料库的流程用这个）。
   */
  mode?: 'combat' | 'both';
}

export function buildSpec(input: SpecInput): string {
  const both = input.mode === 'both';
  const scopeRows = SCOPE_FIELDS.map(([k, where]) => {
    const roots = scopeDef(k).roots;
    const names = Object.entries(roots).map(([n, t]) => `\`${n}\`${t.k === 'obj' && t.fields ? fmtTy(t) : `：${fmtTy(t)}`}`);
    return `| ${where} | ${names.join('、')} |`;
  });
  const refFields = Object.entries(REF_SHAPE.fields).map(([n, t]) => `\`${n}\`（${fmtTy(t)}）`).join('、');
  const refMethods = Object.entries(REF_SHAPE.methods).map(([n, f]) => `- ${fmtSig(n, f)}`).join('\n');
  const funcs = Object.entries(scopeDef('node').funcs).map(([n, f]) => `- ${fmtSig(n, f)}`).join('\n');
  const missing = [...WINDOW_EVENTS].filter((e) => !WINDOWS.some(([w]) => w.split(' / ').includes(e)));
  if (missing.length) throw new Error(`说明书的窗口表漏了：${missing.join('、')}`);

  return `# ${both ? '规则数据' : '动态层规则数据'}：写法说明

你要把一条 D&D 2024 规则（职业特性、专长、法术、物品）写成引擎能执行的 JSON。

## 1. 产出什么

${both ? `一个 JSON 对象，里面的 \`parts\` 是**一条或多条条目**：

\`\`\`json
{ "parts": [
  { "key": "XPHB:野蛮人:狂暴:1", "name": "狂暴", "text": "原文摘要（中文，照抄不要编）",
    "sheet": { "mods": [], "grants": [], "choices": [], "resources": [ { "id": "rage", "name": "狂暴", "formula": "cond(level >= 17, 6, 2)", "recovery": "long" } ] },
    "combat": { "name": "狂暴", "actions": [ … ] } }
] }
\`\`\`

- **一个 part = 一条条目（一个键）**。一份资源拆成几条就写几个 part：一个子职 = 每级特性一条，各写自己的键。
- \`key\`：覆盖官方就写任务里给的官方键；**新内容不写 \`key\`**（保存时会自动填 \`HR:<id>\`）。
- \`sheet\` 写这张卡上恒定的东西（第 7 节），\`combat\` 写按时机生效的东西（第 2～6 节，**直接写 Entry 的内容**，
  不要包成 \`{ "entry": … }\`）。两个至少写一个；确实都没有就输出 \`{ "parts": [] }\`。` : `一个 JSON 对象，类型是下面的 \`Entry\`，描述这条规则**在游戏进行中、按时机生效**的部分：
主动使用的动作（actions）、在某个时机触发的能力（triggers）、对检定的修正（rollMods）、灵光（auras）、它施加的效应（effects）。

**不要写静态部分**：属性加值、熟练、授予法术、资源池上限、恒定的 AC / 速度加值，人物卡已经算好了（任务里会列出来）。
条件性的东西才写在这里：「豁免具有优势」「命中时加伤害」「失败时可以重骰」。`}

只输出这个 JSON 对象本身，不要包在别的结构里，不要解释。

**没有可写的就跳过**：这条规则在战斗 / 游戏进行中没有按时机生效的部分（纯静态加值、熟练、授予法术、只在休息或探索时用的、纯叙事），
输出 \`{ "skip": "一句话原因" }\`。有一部分能写、一部分引擎做不到 → 写能写的，\`automation: "partial"\`，在 \`text\` 里说清楚哪部分要人处理。

**同名特性的高等级版本**（同一个职业里名字相同、等级更高，比如 17 级的「动作如潮」）通常只是加强低等级那条：
不要再写一遍动作或触发器（角色两条都有，会出现两份）。加强能用表达式按等级写进低等级那条的，就在这条写 skip 并说明。

**戏法按角色等级变强**（5、11、17 级各加一颗骰）：骰子个数写 \`(1 + floor((self.level + 1) / 6))\`，例如 \`(1 + floor((self.level + 1) / 6))d10\`。

## 2. 类型定义

\`\`\`ts
${declarationTypes(input.typesSource)}
\`\`\`

\`ExprSrc\` = 表达式（字符串；也可以直接写数字或布尔）。\`Ability\` = \`'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha'\`。

## 3. 表达式

写在字符串里：\`"pb + mod.str"\`、\`"(1 + slot.level)d8"\`、\`"target.has('倒地') && roll.failing"\`。

- 运算：\`+ - * /\`、\`< <= > >= == !=\`、\`&& || !\`、括号；数值最后向下取整。
- 骰子：\`2d6\`、\`1d8 + 3\`、\`(slot.level + 1)d8\`（个数可以是表达式）。
- 字符串用**单引号**。没有三元运算符：要分支就用 \`if\` 节点。
- \`classTable('列名')\`：职业等级表当前行的某一列（骰子格直接是骰子，比如武艺骰）。列名见任务。
- 不确定的事实（距离、视线）引擎会去问人；用 \`dist\`、\`within\`、\`allyWithin\`、\`canSee\` 写，不要自己假设。

### 3.1 每个字段能用的名字

| 字段 | 能用的名字 |
|---|---|
${scopeRows.join('\n')}

\`self\` = 持有这条能力 / 效应的人；\`source\` = 效应的来源（谁施加的）；\`target\` = 当前目标；\`attacker\` = 攻击者。
\`mod.str\` 等是调整值；\`slot.level\` 只在消耗法术位的动作里有。\`vars.<名>\` 是 \`number\` 节点选出来的数。

### 3.2 参与者（self / target / source / attacker）

字段：${refFields}

方法：
${refMethods}

### 3.3 函数

${funcs}

## 4. 时机（窗口）

触发器（\`Trigger\`）和带 \`trigger\` 的动作挂在窗口上。\`role\` 决定谁能用：
\`actor\` = 事件的发起者（下表第三列的前者）、\`target\` = 承受者（后者）、\`ally\` / \`enemy\` = 相对承受者的盟友 / 敌人、\`any\`。
\`window\` 缺省是 \`after\`。\`modify\` 只能用在 before 窗口。

| 事件 | 窗口 | 发起者 / 承受者 | 能读到 | 能 modify |
|---|---|---|---|---|
${WINDOWS.map((r) => `| ${r.join(' | ')} |`).join('\n')}

反应类能力想「看到伤害再决定」（直觉闪避）：挂在 \`attackHit\` before，再写 \`deferTo: 'damageIncoming'\`。

**动作实例 \`action\`**：一次动作（施法、武器攻击、用特性）结算期间，**所有**表达式（触发器条件、检定修正、效果节点）都能用 \`action.*\` 读到**正在结算的那次动作**：
\`action.kind\`（spell / weapon / item / feature）、\`action.name\`、\`action.key\`、\`action.by\`（谁用的）、\`action.economy\`（action / bonus / reaction…）、\`action.onMyTurn\`、
\`action.spell.level\`（基础环阶，戏法 0）、\`action.spell.slot\`（实际用的环阶）、\`action.spell.school\`（中文学派名：塑能、防护…）、\`action.spell.lists\`（在哪些职业的法术列表里，用 \`includes(action.spell.lists, '法师')\`）、
\`action.spell.concentration\` / \`ritual\` / \`range\` / \`components\`（'VSM' 的子集）、\`action.attack\`（最近一次攻击的性质）、\`action.targets\`、\`action.targetCount\`、\`action.marks.<名字>\`、\`action.parent\`（外层那次动作）。
**结果**：\`action.result\` = 正在结算的那个目标的结果（\`hit\`、\`crit\`、\`saved\`、\`damage\` 这次对它造成的伤害合计、\`reducedTo0\`、\`killed\`；没攻击 / 没豁免的是 null），
\`action.results\`（每个目标一份，带 \`target\`）、计数 \`action.hitCount\` / \`critCount\` / \`savedCount\` / \`failedCount\` / \`downedCount\`、\`action.damageTotal\`。
**伤害骰**：\`action.damage.dice\`（最近一次伤害的骰子）、\`action.damage.die\`（其中一颗：2d10 → 1d10，「多掷一颗这次的伤害骰」写 \`addDamage\` 的 \`dice: 'action.damage.die'\`、\`type: 'action.damage.type'\`）、\`action.damage.type\`、\`action.damage.total\`。
命中窗口里伤害还没掷，\`dice\` / \`die\` 已经是这次要掷的。**「用完一个动作之后」**挂 \`actionDone\` 窗口（只开给最外层的动作），这时结果都齐了。
区域（\`zone\` 节点放下的）每次生效都算放出它的那道法术的一次结算：区域的 do 里 \`action\` 就是那道法术（\`action.zone\` 不为空），区域伤害也是法术伤害；记号跟着区域走，同一次施法只算一次。
**这包伤害是不是攻击造成的**：伤害窗口（damageIncoming、damageTaken）里用 \`damage.isAttack\`（法术豁免、区域、持续伤害都是 false），不要写 \`attack != null\`，也不用问人。
检定修正（rollMod）里没有 \`damage\`，伤害的类型读 \`action.damage.type\`。\`includes\` 也能查文字：\`includes(action.name, '吐息')\` = 名字里有「吐息」。
**伤害由哪几项组成**：每项伤害记着来源名（加这项伤害的能力的 label，偷袭就是「偷袭」），\`damage.parts\` / \`action.damage.parts\` 是这些名字。
「这次有没有偷袭」写 \`includes(action.damage.parts, '偷袭')\`，不用另做记号（命中窗口里也读得到刚加上的项）。
伤害修正写 \`on: { kind: 'damage', part: '偷袭' }\` 就只管那几项：这次没有偷袭就不生效；\`minDie\` / \`maxDice\` 只改偷袭的骰子（恐怖化身：偷袭骰的 1、2 当 3）。
**检定防的是什么**：\`roll.against\` 是这次检定防的状态名 —— 豁免失败那一支会挂上的（连隐含的：恐惧术的效应隐含恐慌），回合末摆脱效应的豁免就是那个效应带的。
「对抗中毒的豁免有优势」写 rollMod \`when: "includes(roll.against, '中毒')"\`，不用问人。数据照常写，不用另标。
**这次检定有没有熟练 / 是不是法术引起的**：\`roll.proficient\`、\`roll.expertise\`（这项技能 / 豁免熟练、专精没有；人物卡给的熟练表，怪物按总值推），
\`roll.spell\`（法术攻击、法术逼的豁免）。可靠才能写 \`on: { kind: 'check' }, when: 'roll.proficient', op: 'minD20', value: 10\`，不要再 ask；
「对抗法术的豁免有优势」写 \`on: { kind: 'save', spell: true }\`。伤害窗口里也有 \`damage.spell\`（「法术造成的伤害有抗性」：damageIncoming 触发器 \`when: 'damage.spell'\` + halveDamage）。
**状态细节**：效应的 \`flags.cannot\` 写 \`heal\` = 不能恢复生命值（颤栗之触）；\`flags.onlyOne: ['action', 'bonus', 'move']\` = 自己回合里这几样只能用一样（塔莎心灵鞭、缓慢术写 ['action', 'bonus']），引擎替他清零剩下的。
**压制**：效应的 \`suppresses: ['魅惑', '恐慌']\` = 它在身上期间，这几个状态 / 效应不算数，结束就恢复（安定心神；连隐含的也压）。
**本回合做过什么**：\`self.usedThisTurn('攻击')\`（执行过攻击动作；也能写动作名 / 键，或 spell / weapon / bonus / action 这些性质）、
\`self.attackedThisTurn(target)\`、\`self.hitThisTurn(target)\`、\`self.damagedThisTurn(target)\`。「本回合用攻击动作之后可以用附赠动作」写 \`requires: "self.usedThisTurn('攻击')"\`。
动作上的标签在 \`action.tags\`。
不在动作里（回合开始的触发器这类）时 \`action\` 是 null，读它的字段得到空值：\`action.spell.level == 0\` 为假。
触发器的 do 读到的就是**触发它的那次动作**；带 \`trigger\` 的反应动作进了 root 之后读到的是它自己，触发它的那次在 \`action.parent\`。

- **「每次施法 / 每次攻击只能一次」**：rollMod 写 \`mark: 'once'\`、when 里加 \`action.marks.once != true\`（生效一次就做上记号；**记号名只能用英文字母和数字**）；触发器的 do 里用 \`{ kind: 'mark', name: 'once' }\`。
  共享掷骰（伤害节点的 \`id\` / \`ref\`，火球术各目标同一次掷骰）算**一次**伤害掷骰：第一个目标做的记号，同一次掷骰的其他目标看不见，照样生效。
- **不是攻击造成的伤害**（豁免法术）：damage 的 rollMod 要写 \`on: { kind: 'damage', spell: true }\` 才会对它生效（不写 \`spell\` 的只管攻击造成的伤害），这时 \`attack.*\` 全是 false。
- **改跑另一支**（\`runBranch\`）：在 \`attackMissed\` / \`saveSucceeded\` / \`saveFailed\` 窗口里，让那次攻击 / 豁免改跑 onHit / onMiss / onFail / onSuccess，
  \`damageOnly\` 只取伤害，\`scale\` 倍数，\`ifNoDamage\` = 实际跑的那支本来没伤害才执行。强力戏法：

\`\`\`json
{ "triggers": [
  { "id": "miss", "on": "attackMissed", "role": "actor", "when": "action.kind == 'spell' && action.spell.level == 0",
    "do": [{ "kind": "runBranch", "branch": "onHit", "damageOnly": true, "scale": 0.5 }] },
  { "id": "save", "on": "saveSucceeded", "role": "actor", "when": "action.kind == 'spell' && action.spell.level == 0",
    "do": [{ "kind": "runBranch", "branch": "onFail", "damageOnly": true, "scale": 0.5, "ifNoDamage": true }] }
] }
\`\`\`
- **退还代价**（\`refund\`）：退还触发窗口的那次动作花的法术位（\`what: 'slot'\`）或资源。
- **对抗检定**（\`contest\`）：\`{ kind: 'contest', ability: 'cha', skill: '游说', vs: { ability: 'wis', skill: '洞悉' }, onWin: [...], onLose: [...] }\`，
  自己高于对方才算赢（打平算没赢）；\`vs\` 写数组 = 对方挑加值高的（\`ability: ['str', 'dex'], skill: ['运动', '体操']\`）。
- **念出目标的信息**（\`reveal\`）：「得知目标的抗性 / 免疫 / 易伤」写 \`{ kind: 'reveal' }\`（猎手感知），\`what\` 可以列 ac / hp / saves / speed / level。不要再写「请 DM 告知」。
- **按状态移除**：\`removeEffect\` 的 \`match: { implies: '魅惑' }\` = 带着魅惑的效应（连隐含的）都移除（意念守护「结束一个魅惑或恐慌」配 choose 选哪种）。
- **转移效应**（\`transferEffect\`）：\`{ kind: 'transferEffect', match: { name: '脆弱诅咒' }, from: 'target', pick: { from: 'enemies', within: { ft: '30' }, prompt: '转给谁' } }\`，
  效应改由新目标承受，剩余时间、来源、state 不变；写 \`to\` 就不问人。
- **花生命骰**（\`hitDie\`）：\`{ kind: 'hitDie', to: 'target', var: 'hd' }\` = 那个人花一颗生命骰（先花面数大的），掷出的数在 \`vars.hd\`、面数在 \`vars.hdDie\`；
  医疗师：\`[{ kind: 'hitDie', to: 'target' }, { kind: 'heal', amount: 'vars.hd + target.mod.con', to: 'target' }]\`。\`roll: false\` = 只花不掷。还剩几颗：\`self.hitDiceLeft()\`。
- **几种代价任选一种**：\`cost: [{ economy: 'bonus' }, { anyOf: [[{ resource: '术法点', n: 2 }], [{ slot: { min: 1 } }]] }]\`，都付得起时问人花哪种。
- **掷表**（\`table\`）：\`{ kind: 'table', dice: '1d10', label: '困惑术', rows: [{ min: 1, text: '向随机方向移动', do: [...] }, { min: 2, max: 6, text: '不移动也不行动' }, …] }\`，
  落在哪一行就执行那一行的 do，掷出的数在 \`vars.roll\`。狂野魔法浪涌这种长表也这么写，一行一行列。
- **换伤害骰面**：damage 的 rollMod \`op: 'dieSize', value: '8'\` = 第一项伤害（武器 / 徒手打击本身的）的骰子换成 d8，原来更大就不换（武艺骰，配 \`on: { kind: 'damage', attack: { unarmed: true } }\`）。
- **治疗骰**：\`healIncoming\` before 窗口（role: actor = 治疗的人）里 \`modify: [{ op: 'rerollDamage', below: '1' }]\` 重掷、\`[{ op: 'addToRoll', value: '2 + slot.level' }]\` 加量（神佑医者、生机勃发写 \`tempHpIncoming\`）；
  受到治疗之后挂 \`healed\` after。
- **灵光半径随等级变**：\`radius\` 可以写表达式，按灵光主人算：\`"cond(self.levelOf('圣武士') >= 18, 30, 10)"\`。灵光给的 \`statics\`（免疫恐慌、抗性）也生效。
- **恢复法术位**（\`restoreSlot\`）：\`{ kind: 'restoreSlot', max: '5' }\` = 恢复一个不超过 5 环的已用法术位（几环都用过时让人挑），\`level\` = 正好这一环，\`n\` = 几个。秘法回复、振奋魔法用它。
- **稳定伤势**（\`stabilize\`）：\`{ kind: 'stabilize', to: 'target' }\` = 0 生命值的人伤势稳定（不再做死亡豁免）。之后开 \`stabilized\` 窗口（actor = 稳定别人的人，target = 被稳定的人），「稳定一名生物时……」写成这个窗口的触发器；协助动作的稳定伤势选项就是 \`check\`（感知（医药）DC 10）成功后 \`stabilize\`。
- **荒野形态的改写**（条目顶层 \`wildShape\`）：持有这条能力的德鲁伊变形后生效。\`acBase: 13, acAbility: 'wis'\` = 形态 AC 至少 13 + 感知调整值；\`spells: ['疗伤术', …]\` = 变形期间还能施展这些法术（\`'all'\` = 都能）；\`crDivisor: 3\` = 最高挑战等级为德鲁伊等级 ÷ 3；\`tempHpMult\` 只给界面显示（实际给的临时生命值写在荒野形态那条的动作里）。
- **几条触发器共用「每回合一次」**：都写 \`limit: 'oncePerTurn'\` 和同一个 \`limitGroup: '夺命之手'\`（夺命之手和生杀予夺的免费夺命之手）。同一个弹窗里按单选画，用掉一个另一个这回合就不再问。
- **力竭减一级**：\`{ kind: 'removeEffect', match: { name: '力竭' }, from: 'target', levels: '1' }\`（按等级累加的效应只降几级，降到 0 才移除）。
- **恢复资源**（\`restore\`）：让某人的一项资源恢复几次，不超过上限：\`{ kind: 'restore', resource: '英雄激励', to: 'target' }\`（给别人英雄激励就这么写，不要再写「请在人物卡上手动记录」）；\`n\` 缺省 1。

**菜单选择**（要人在结算中途挑东西）：
- **挑生物** \`chooseTargets\`：候选按 \`from\`（all / enemies / allies / targets = 这次动作的目标）、\`within\`（离自己或当前目标几尺）、\`filter\`（target = 候选）、\`exclude\` 筛，
  挑 \`min\`～\`count\` 个，对每个执行 \`do\`（target = 它）。必须挑的写 \`min: '1'\`（候选不多于下限时不问，直接全要）。没有地图时不按距离筛，提示里会写「N 尺内」让人自己把握。
  「5 尺内另一个生物」：\`within: { ft: '5', of: 'target' }, exclude: ['self', 'target']\`；「法术的目标之一」：\`from: 'targets'\`。
  在 \`spellCast\` before 窗口里写 \`addTo: 'cast'\`：把挑中的加进这次施法的目标（孪生法术，配 \`modifyCast\` 的 \`slotDelta: '1'\` 按高一环算）；
  \`addTo: 'spare'\`（配 \`from: 'targets'\`）：挑中的不受这次施法影响 —— 豁免自动成功，成功本该受一半伤害的改为不受伤害（法术塑形）。
- **改这次施法的参数**（\`spellCast\` before 窗口里的 \`modifyCast\`）：\`noConcentration: true\` = 这次不用专注（持续时间照旧）；
  \`durationMult: '2'\` = 持续时间翻倍，最长 24 小时（延效法术）。射程在选目标之前就定了，改射程用效应的 \`actionMods\`（见下）。
- **分配点数** \`allocate\`：总共 \`total\` 点，候选同上（先挑给谁），再逐个问给多少（每个最多 \`maxEach\`，表达式里 target = 那个生物），分到的数在 \`vars.<var>\`。维持生命、鼓舞斩用它。\`total\` 可以带骰子（\`2d8 + level\`），先掷出总数再分；\`resource\` 节点的 \`delta\` 也一样（「重获 1d4 点」写 \`delta: '1d4'\`）。
- **几选一** \`choose\`：\`count\` 可以是表达式（11 级起选两种）；\`pool\` 可以按学派 / 职业列表筛（\`school: '预言'\`、\`list: '牧师'\`）。
- **改伤害类型** \`retype\`：命中窗口 / 受伤窗口里改正在结算的伤害；施法窗口里改这次施法的。配 \`choose\` 的 \`var\`：\`{ kind: 'retype', value: 'vars.elem' }\`。
- **扣骰子** \`trimDamage\`：命中窗口里从伤害包的某一项去掉几颗骰（诡诈打击：\`from: '偷袭'\`，那一项的来源名就是加伤害的那个能力的 label）。
- **重掷伤害骰**：\`damageIncoming\` before 窗口里 \`modify: [{ op: 'rerollDamage', count: 'max(1, self.mod.cha)' }]\`（role: 'actor'），重掷点数最小的几颗；共享掷骰只重掷一次。
  \`below: '1'\` = 点数不超过 1 的都重掷一次（弗莱格索斯之焰，配 \`when: "damage.type == '火焰'"\`）；
  \`keep: 'higher'\`（不写 count）= 第一项伤害（武器 / 法术本身的）整组再掷一次，取总数高的（凶蛮打手，配 \`limit: 'oncePerTurn'\`、\`when: 'damage.isAttack && attack.weapon'\`）；\`part\` 指定别的一项。
- **无视某一种抗性**：效应的 \`flags: { ignores: ['resistance:火焰'] }\`（加 \`@spell\` 只管法术造成的：\`'resistance:火焰@spell'\`）；\`'immunity:毒素'\` 同理。
  **让目标失去某种抗性**（元素灾厄）：效应的 \`statics: [{ kind: 'loseResist', values: ['effect.state.type'] }]\`（类型可以写施加时记下的 state）。
- **临时改武器**（魔化武器、橡棍术、元素武器、魔石术）：效应的 \`weaponMods\`：
  \`[{ weapon: 'effect.state.weapon', bonus: '1' }]\`（施法时用 \`choose\` 的 \`pool: { from: 'attacks' }\` 挑武器、\`var\` 记下，再放进 applyEffect 的 \`state\`）；
  橡棍术 \`[{ names: ['木棒', '长棍'], ability: 'spell', die: "cond(level >= 11, '1d12', cond(level >= 5, '1d10', '1d8'))" }]\`；
  元素武器 \`[{ weapon: 'effect.state.weapon', bonus: '1', extra: [{ dice: '1d4', type: '火焰' }] }]\`。字段：bonus（攻击和伤害都加）/ attackBonus / damageBonus / die / ability / damageType / extra / magic。
- **凭空变出一把武器**（幽影刃这类：攻击栏要多一行）：效应的 \`weaponAdds\`：
  \`[{ name: '幽影刃', dice: '(effect.state.n)d8', damageType: '心灵', ability: 'finesse', melee: true, range: 20, long: 60, props: ['灵巧', '轻型', '投掷'] }]\`，
  施法时把骰数按环阶算好放进 applyEffect 的 \`state\`。属性调整值自动加；攻击加值缺省熟练 + 调整值；ability 写 'finesse'（力敏取高）或 'spell'（施法属性）。
  不要再写一个 \`economy: 'attack'\` 的「XX：攻击」动作来模拟。
  攻击里能读 \`attack.weaponRef\`（\`weapon:<id>\`，和 choose 的 \`pool: { from: 'attacks' }\` 挑出来的值一样：「只对那把武器生效」写 \`attack.weaponRef == effect.state.weapon\`，不要按武器名猜）、\`attack.props\`（武器词条：轻型 重型 双手 多用 投掷 灵巧 触及 弹药 装填）和 \`attack.magic\`：双持「用轻型武器」写 \`includes(attack.props, '轻型')\`。
- **对另一目标再来一次** \`repeatAction\`：结算期间（命中 / 失手窗口里）对挑中的目标再执行一次这次动作，不再付代价。要配记号限制次数，不然会一直跳。
- **把一次攻击换成施展戏法**（战争魔法、额外攻击换戏法）：写一个动作 \`activation: 'none'\`、\`cost: [{ economy: 'attack' }]\`、\`targeting: { type: 'creature', count: 1 }\`，
  root 里先 \`choose\`（\`pool: { from: 'ownCantrips', castTime: 'action', list: '法师' }\`、\`var: 'k'\`）再 \`castFrom\`（\`fromVar: 'k'\`、\`to: 'target'\`）。
  一次花几次攻击写 \`{ economy: 'attack', n: 2 }\`（精通战争魔法：两次攻击换一道 1～2 环法术，pool 用 \`ownSpells\` 加 \`minLevel\` / \`maxLevel\`；castFrom 不写 cost 就照常花法术位）。
- **改某一类动作的激活方式**（瞬发法术）：效应的 \`actionMods: [{ on: { tag: 'spell', activation: 'action' }, activation: 'bonus', once: true }]\` —— 持有者下一个带 spell 标签、原本是动作的动作改用附赠动作；\`once\` = 用上一次效应就结束。\`on\` 不写 = 所有动作。
- **改射程**（远程法术）：效应的 \`actionMods: [{ on: { tag: 'spell' }, rangeMult: 2, touchRange: 30 }]\`（射程乘几 / 触碰改成几尺；\`rangeBonus: 60\` = 射程加 60 尺，先乘后加），配 \`endsOn: [{ event: 'spellCast', when: 'event.actor == self.id' }]\` 施完就散。射程由界面选目标时检查。

**某人开始 / 结束回合时**（「敌人在你 10 尺内开始回合时」）：\`on: 'turnStarted'\`、\`role: 'enemy'\`（或 ally / any），\`when: 'dist(self, target) <= 10'\` —— 回合窗口里 \`target\` 就是回合的主人；
写在效应里、只管承受者自己回合的用 \`role: 'actor'\`。灵光（aura）授予的触发器也一样。

**借机攻击**是规则数据（\`XPHB:action:借机攻击\` 里 id 为 \`opportunityAttack\` 的反应，挂在 \`leftReach\` 上，\`when: 'event.provokes'\`），所有生物都有，不用写：
走的人离开敌人的触及范围（有触及武器 10 尺，否则 5 尺）时，和别的「离开触及范围时」能力在同一个决定里问。界面上手动「用反应攻击」也走它。
- 「移动不引发借机攻击」的效应写 \`flags: { cannot: ['provoke'] }\`；「不能借机攻击」写 \`flags: { cannot: ['opportunityAttack'] }\`；「不能对你借机攻击」写 \`cannot: ['opportunityAttack:source']\`（效应来源 = 你）。
  \`cannot\` 里写动作 id 都是这个意思：不能用那个动作 / 不能对来源用。通用动作的 id 都是 \`use\`，要按**动作键**写：「不能撤离」= \`cannot: ['XPHB:action:撤离']\`。
  \`actionMods\` 的 \`on.names\` 只管某几道法术 / 动作（名字、键，或 \`effect.state.spell\`：施加时选的那道）：魔能长枪「选定的戏法射程 +N」。
- 「借机攻击命中时」（哨兵·阻拦、坚韧复仇）：attackHit 触发器 \`when: "attack.melee && action.parent.key == 'XPHB:action:借机攻击'"\`（借机攻击里跑的武器攻击，外层动作就是它）。不要挂效应去猜。
- 「可以对它借机攻击」（哨兵·守护者：撤离了也能打）：写一个反应动作，\`trigger: { on: 'leftReach', role: 'target', aim: 'actor', when: '!event.provokes' }\`，
  root 是 \`{ kind: 'castFrom', from: 'XPHB:action:借机攻击#opportunityAttack', to: 'target', cost: [] }\` —— 借用规则里的借机攻击，命中时的能力照样认得。

**地图区域**（火墙、蛛网、刃之屏障这类持续存在的范围）：动作的 \`targeting.type\` 是 \`area\`，root 里写
\`{ kind: 'zone', on: ['enter', 'turnStart'], do: [ …对进来的生物做什么… ] }\`。区域占的就是施法时选的那些格子；
生物进入（自己走进来、被推进来）、在里面开始 / 结束回合时执行 do（\`self\` = 施法者，\`target\` = 那个生物，能用 \`slot.level\`）。
同一个生物每回合最多受一次（\`oncePerTurn\`，缺省 true）；只对敌人 / 盟友的写 \`affects\`。专注法术的区域随专注结束，否则写 \`rounds\`。
施法时 \`choose\` / \`number\` 选出来的值区域会记住（do 里照样用 \`vars.x\`）。
\`on\` 的其他时机：\`create\` = 区域出现时已经在里面的（区域被挪过来压到人算 \`enter\`）；\`leave\` = 离开时；\`move\` = 在里面每移动 5 尺（荆棘丛生、尖刺术，配 \`oncePerTurn: false\`）。
施放当下就在范围里的生物要受的效果：原文和「进入」是同一套的写 \`create\`；不一样的（火球那种一次性伤害 + 之后的余烬）照常写在 root 的其他节点里。
**待在里面才有的效果**（沉默术、黑暗术、云雾术的遮蔽、蛛网的困难地形提示）写 \`while: [{ kind: 'applyEffect', … }]\`：
进来（含区域出现、被挪过来）就挂上，离开或区域消失时自动摘掉，不用写 duration。
**有豁免、离开就解除**的（蛛网术「束缚直到离开蛛网」）：照常写在 do 的 \`onFail\` 里，\`applyEffect\` 加 \`whileInZone: true\`。
**困难地形**：zone 上写 \`difficult: true\`（走进这些格子每格多花 5 尺移动力，被推拉不算）；只是困难地形、没有别的效果的区域可以不写 on / do。
**掩护**：地图开着「自动算掩护」时引擎按墙和中间的生物给攻击、敏捷豁免加掩护（半身 +2、四分之三 +5、全身打不到），数据里不用写掩护的 note。「无视半身 / 四分之三掩护」的写 rollMods \`op: 'ignoreCover'\`（神射手：\`on: { kind: 'attack', attack: { ranged: true, weapon: true } }\`）；「目标得不到掩护的好处」的豁免写 save 节点的 \`ignoreCover: true\`（圣火术）。
**光照**：zone 上写 \`light\`：\`magicDark\` = 魔法黑暗（黑暗术：光照不亮、黑暗视觉看不穿）、\`dark\` = 普通黑暗、\`bright\` / \`dim\` = 把这片照亮（昼明术）。地图开着视线时引擎按它判断「能不能看见」（\`canSee\`），不用再写 note 说「引擎不处理光照」。
「困难地形不多花移动力」的效应写 \`flags: { ignores: ['difficultTerrain'] }\`。
原文是「**完全位于**区域内」的（沉默术、哈达之欲的目盲）写 \`fully: true\`：棋子占的每一格都在区域里才算，缺省占到一格就算。
**不靠专注的光环**（精魂图腾「持续 1 分钟，失能时提前结束」）：先给自己挂一个效应（写好 duration / endsOn），再在 zone 上写 \`withEffect: '<效应名>'\` —— 效应结束区域就消失，不用让人手动删。
**判断某人在不在区域里**：\`inZone(x, owner)\` = x 在不在 owner 放下的区域里，第三个参数只看某个名字的区域（\`inZone(target, self, '鹰之精魂')\`）。有地图按棋子位置算，没有地图会问人。
「光环内由你选择的生物」不要用 \`within\`（那是离**你**多远，光环的中心不在你身上）：写 \`chooseTargets\` 的 \`filter: 'inZone(target, self)'\`。

**推离 / 拉近**（\`move\` 节点）在地图上会真的移动目标：沿两者连线的方向走直线，碰到别的棋子停下；拉近到贴身为止。传送还是提示人手动拖。
**让某人现在走一段**（灵感织衣「盟友用反应移动」、推击剑舞「命中后你移动 5 尺」、凶蛮打击）：\`{ kind: 'move', mode: 'walk', ft: '15', to: 'target', provoke: false }\` ——
给他一笔这个回合内有效的免费移动（不花他自己的移动力），他在地图上拖棋子时先花这笔；\`provoke: false\` = 这段不引借机攻击。\`to: 'self'\` = 自己走。
走完的 \`moved\` after 窗口里 \`event.near\` 是一路上到过 5 尺以内的生物（四象神通这类「移动经过的生物」）。

**带 \`trigger\` 的反应动作也能改正在结算的东西**：在 \`root\` 里写 \`{ kind: 'modify', modify: [ … ] }\`（和触发器的 modify 一样的写法），只能挂在 before 窗口。
值在动作自己的作用域里求，所以能用 \`slot.level\`：反冲术 = \`damageIncoming\` before 的反应法术，\`root: [{ kind: 'modify', modify: [{ op: 'reduceDamage', value: '(slot.level)d6 + self.spell.mod' }] }, …]\`。
反应动作默认打窗口的承受者（至圣斩打被命中的、护盾术护自己）；要打**窗口的发起者**（攻击者、伤害来源、施法者），在 \`trigger\` 上写 \`aim: 'actor'\`（炼狱叱喝、法术反制）。

效应的 \`duration.endsOn\` 可以监听的事件：${[...EMITTED_EVENTS].map((e) => `\`${e}\``).join('、')}。
\`endsOn\` 的 \`when\` 里，\`event\` 是事件内容（d20Rolled 有 \`kind\`、\`roller\`、\`target\`、\`total\`；effectApplied 有 \`bearer\`、\`name\`），\`self\` 是效应的承受者。

## 5. 约定（照着做）

1. **主动用的能力** → \`actions\`。动作的 \`id\` 和 \`name\` 用任务「接口」里给的。\`activation\`：动作 action、附赠动作 bonus、反应 reaction、不占动作 free、武器式的一次攻击 none（配 \`cost: [{ economy: 'attack' }]\`）。
2. **玩家可以选择用不用**的 → \`optional: true\`（引擎会问）；每回合一次 → \`limit: 'oncePerTurn'\`。
3. **花资源** → \`cost: [{ resource: '<id>' }]\`，id 用任务里列出的。这条能力**自己**有次数（「每次长休可以用 X 次」）而列表里没有对应的池 →
   在条目顶层声明：\`resources: [{ id: '<新 id>', name: '<中文名>', formula: '<上限>', recovery: 'short' | 'long' }]\`，再照常在 cost 里用它（人物卡会据此加上这个池）。
   formula 写法：数字、\`'pb'\`、\`'max(1, wis)'\`（属性调整值）、\`'level * 5'\`（level 是**该职业**等级）、\`'cond(level >= 11, 3, 2)'\`。不要拿别的池子凑。法术位 → \`cost: [{ slot: { min: <环> } }]\`，升环效果写在表达式里（\`slot.level\`）。
4. **由事件触发、还要花附赠动作或反应**的（护盾术、至圣斩）→ 写成 \`actions\` 里带 \`trigger\` 的动作；代价按 \`activation\` 自动算。只能在自己回合用的加 \`requires: 'turn.isMine'\`。
5. **命中时加伤害**（偷袭类）→ \`attackHit\` before 窗口、\`role: 'actor'\`，\`do: [{ kind: 'addDamage', … }]\`；跟武器同类型就写 \`type: 'attack.damageType'\`。
6. **「检定失败时」** → \`d20Rolled\` before 窗口，\`when\` 里用 \`roll.failing\`。可选能力只在会改变结果时才提供，别让玩家每次掷骰都被问。
7. **持续时间**：\`until.nth: 0\` = 本回合，\`1\` = 下一个回合；\`of: 'bearer'\`（承受者的回合）或 \`'source'\`（施加者的回合）。「直到你的下一回合开始」施加在别人身上 → \`{ until: { at: 'turnStart', of: 'source', nth: 1 } }\`。没有写持续时间的效应要手动移除，一般都该写。
8. **引用效应**：状态用全键 \`'XPHB:condition:<名>'\`；通用动作的效应 \`'XPHB:action:<名>#<效应名>'\`；本条目自己的效应写在 \`effects\` 里、用名字引用。可用的状态：目盲 魅惑 耳聋 力竭 恐慌 受擒 失能 隐形 麻痹 石化 中毒 倒地 束缚 震慑 昏迷。
9. **专注**写在动作的 \`concentration\` 上（时长）；这个动作施加的效应默认随专注结束。
   施法后才能用的后续动作（移动匕首之云）写在同一条的 \`actions\` 里、排在施法后面：专注法术的后续动作由专注状态自动给施法者，不用写 \`requires\`；
   要给**别人**用的（龙息术让盟友喷吐）→ 在施加给他的效应模板上写 \`grants: ['<动作 id>']\`，那个动作就会出现在他的动作栏里。
10. **法术**的动作 \`tags: ['spell', 'magical']\`，动作 id 一般是 \`cast\`。
11. **名字**：动作 \`name\`、触发器 \`label\`、检定修正 \`label\` 都以能力的中文名开头（可以加「：说明」）。回执和弹窗上显示的就是它。
12. **让人选**：几个选项选一个 → \`choose\` 节点（选项可以带 \`when\`，条件不满足就不列）；选一个数 → \`number\` 节点，结果在 \`vars.<var>\`。
    - 选项**可以由引擎现算**：\`{ kind: 'choose', pool: { from: 'ownSpells' }, var: 'pick' }\` ——
      从参与者自己身上带施法动作的法术里列（\`ownCantrips\` 只要戏法，\`maxLevel\` / \`minLevel\` 可以卡环阶），
      选项的 value 就是法术键，配合 \`grantAction.fromVar\` 施展（战地施法者那种「用一道法术代替借机攻击」）。
   \`choose\` 也可以写 \`var\`：选中项的 \`value\`（没写就是 \`label\`）放进 \`vars.<var>\`，后面的节点能用 —— 伤害类型 \`type: 'vars.elem'\`；
   要让效应记住（防护能量伤害），\`applyEffect\` 上写 \`state: { type: 'vars.elem' }\`，效应里 \`statics: [{ kind: 'resist', values: ['effect.state.type'] }]\`（抗性 / 免疫 / 易伤的类型可以写成表达式）。
13. **引擎做不到的**（传送、视线、光照）→ \`move\` / \`note\` 节点，或在 \`when\` 里用 \`ask('…')\` 问人。**没把握就整条写成 \`{ "automation": "manual", "text": "…" }\`**：不自动化，比写错强。
14. 伤害类型用中文：${DAMAGE_TYPES.join(' ')}。技能用中文：${SKILLS.join(' ')}。
15. 恒定的数值（AC +1、速度 +10、熟练）不写；只有带条件的写成 \`rollMods\` / \`statics\`（在效应里）。
16. **对攻击者 / 伤害来源生效**（黯冰狱铠的反噬、火焰护盾、庇护术让攻击者做豁免）：节点上写 \`to: 'attacker'\`（damage、heal、tempHp、applyEffect、save 都行）。在命中、受伤这些窗口的触发器和反应里用。
17. **反射闪避**这类（「豁免成功只受一半的效果：成功改为不受伤害，失败改为一半」）：\`damageIncoming\` before 的触发器，\`when: "damage.save == 'dex'"\`，\`modify: [{ op: 'evasion' }]\`。
   \`damage.save\` 是这次伤害来自哪项豁免（不是豁免带来的就是空字符串），\`damage.saved\` 是成功了没有。evasion 只对「成功分支里写了 \`scale: 0.5\`」的伤害起作用。
18. **骰子取最大值**（极效治疗、超限导能）：\`rollMods\` 里 \`op: 'maxDice'\`，\`on: { kind: 'heal' }\` 或 \`{ kind: 'damage' }\`；只管法术的加 \`spell: true\`（\`on: { kind: 'damage', spell: true }\`）。
19. **改攻击目标 / 让攻击落空**：在 \`attackHit\` before 窗口，\`{ op: 'redirect', to: 'self' }\` 把攻击改打自己（骑乘战斗、迎矢）；\`{ op: 'redirect', to: 'choose' }\` 让攻击者改选另一目标或取消这次攻击（庇护术：配 \`save\` 的 \`to: 'attacker'\`，在 \`onFail\` 里写 \`{ kind: 'modify', modify: [{ op: 'redirect', to: 'choose' }] }\`）。转火后会按新目标的 AC 重新判定。直接让攻击未命中用 \`{ op: 'cancel' }\`。
20. **替盟友承受伤害**：在 \`damageIncoming\` before 窗口（\`role: 'ally'\`），用自己的临时生命值或生命值吸收伤害（原目标抗性算完之后先扣你的，扣不完再落回原目标）：写 \`{ op: 'absorb', from: 'tempHp' }\`（投射守御，配 \`when: 'self.tempHp > 0'\`）或 \`{ op: 'absorb', from: 'hp' }\`（护卫灵光）。整包伤害直接转给自己承受（按自己的抗性算）：写 \`{ op: 'redirect', to: 'self' }\`（保护联结）。
21. **打断施法**（法术反制）：挂在 \`spellCast\` before 窗口（\`role: 'any'\`、\`aim: 'actor'\`），在豁免失败分支里写 \`{ kind: 'modify', modify: [{ op: 'cancel' }] }\`（2024 版不消耗对方体内的法术位，缺省 \`refundSlot: true\`）。
22. **抹掉优势 / 劣势**：常驻「攻击检定不会对你有优势」（飘忽不定、序列意识）在 \`rollMods\` 里写 \`op: 'noAdv'\`；触发时消掉本次掷骰的优势 / 劣势（归复平衡、醉汉机运）在 \`d20Rolled\` before 写 \`modify: [{ op: 'clearAdv', which: 'both' | 'adv' | 'disadv' }]\`。
    **掷出来之后才给优势 / 劣势**（「用反应令这次攻击具有优势」）：\`d20Rolled\` before 写 \`modify: [{ op: 'adv' }]\`（或 \`disadv\`）—— 不要用 \`reroll\` 凑，已有劣势时结果不一样。
23. **召唤生物**（野兽召唤术、原初伴侣、寻获魔宠、荒野伙伴）：用 \`{ kind: 'summon', name: '…', size: 'S' | 'M' | 'L', creatureType: '…', ac: '11 + slot.level', hp: '30 + 5 * (slot.level - 2)', speed: 30, attacksPerAction: 'floor(slot.level / 2)', attacks: [{ name: '…', damage: '1d8 + 4 + slot.level', damageType: '穿刺' }] }\`。有多种形态（陆生 / 空生 / 水生）的套在 \`choose\` 节点里。专注法术召唤出的生物默认随专注结束退场；非专注或独立存续的写 \`link: false\`。
    独立存续（\`link: false\`）的召唤物**按组顶替**：同一道法术再施展一次会换掉旧的（缺省按这次动作分组），不同来源（坐骑 + 魔宠）各留各的；同一效果被拆成两个条目时（寻获坐骑 / 圣武士的「信实坐骑」）在两条里写相同的 \`group: 'steed'\` 才会互相顶替。
    **「由你召唤的生物……」这类能力**（强化召唤物、召唤物命中时加伤害、召唤物回合结束时回血）有两种写法，都不用 \`ask\` 问「是不是你召唤的」：
    - 召唤者自己的触发器，\`when\` 里认召唤物：\`target.summoner == self.id\`（回合窗口：\`on: 'turnEnded'\`、\`role: 'ally'\`）、\`attacker.summoner == self.id\`（命中窗口：\`on: 'attackHit'\`、\`role: 'ally'\`）。\`summoner\` 是召唤者的 id，不是召唤物就是空字符串；
    - 或者在 \`summoned\` 窗口里给召唤物挂一个效应（\`applyEffect\`、\`to: 'target'\`），把修正 / 触发器写在这个效应里（效应里 \`self\` = 召唤物，\`source\` = 你）。生命上限、抗性这类恒定加成用这种。
    只管某类生物的（野兽 / 妖精）在 \`summoned\` 的 \`when\` 里筛 \`event.type\`，或者 \`target.type\`。条目自己不是法术却召唤生物的动作（「施展一次 7 环的 X」）里 \`action.spell\` 是空的，别拿它当条件。
24. **目标挣脱 / 效应被移除之后法术是否结束**：引擎**不会**因为「效应被移除」就自动结束专注 —— 多目标法术里一个目标摆脱了，法术对别人还在（golden #4 定身类人就是这么设计的）。
    原文说「成功则法术结束」的（诱捕打击这类），在 root 里显式写 \`{ kind: 'endConcentration' }\`：结束施法者自己的专注，链接的效应、区域、召唤物会一并退场。
25. **灵光授予的静态修正**（\`aura.grant.statics\`：抗性、免疫、AC 加值…）会并进范围内生物的 view —— 不用再拿「受伤前减半」之类的写法绕。
26. **临时给一个动作**（免法术位施放、篡改后的法术副本、临时武器）：\`{ kind: 'grantAction', key: 'grant:fireball', from: 'XPHB:spell:火球术#cast', cost: [] }\`。
    - \`from\` 复制某个条目键里的动作（可以再用 \`cost\` / \`activation\` 改写），或者用 \`action\` 直接写动作 JSON；
    - 授予的条目挂在 \`key\` 下，**动作栏里直接能用**（不用额外做什么）；**同 key 会盖住规则书里的同名条目** —— 这就是「用一个改过的副本覆盖原动作」；
    - \`until: 'turnEnd'\` = 当前这回合结束时自动收回；要立刻收回写 \`{ kind: 'removeGrant', key }\`；
    - 还能改写 \`targeting\`（\`{ type: 'self' }\` = 只能对自己，免位施放护盾类要靠它）；
    - **免法术位施放的标准写法**：外层动作 \`activation: 'action'\`（付掉动作 / 附赠动作），root 写
      \`{ kind: 'grantAction', from: 'XPHB:spell:<法术>#cast', cost: [], activation: 'free', until: 'turnEnd' }\` ——
      授予的那个法术动作不再花动作经济，也不扣法术位；复制时会自动把「相对模板名」换成绝对键、\`slot.level\` 按基础环阶定下来；
    - 注意它只换**动作**，不改「引擎内部行为」（借机攻击、能不能用反应、专注）—— 那些用 \`flags\`（\`cannot\` / \`blocks\` / \`forbidTarget\`）。
28. **无视抗性 / 无视免疫**：\`damage\` 节点加 \`ignoreResist: true\` / \`ignoreImmunity: true\`（\`addDamage\` 也有）——
    这一笔伤害就不减半、也不被免疫挡掉（原文有「无视抗性」的伤害写这个，不要靠假伤害类型绕）。
27. **改正在施展的那道法术**（只能在 \`spellCast\` 的 before 窗口里用）：窗口的 \`modify\` 是**同步求值**的，
    所以「先掷豁免、失败了才改」要写成**引擎替你掷**的 op，而不是先 \`do\` 里掷再改（\`do\` 的执行时机不保证在结算之前）：
    - \`{ op: 'unlessSave', ability: 'wis', dc: 13, onFail: [...], onSuccess: [...] }\` —— 引擎在窗口里先让**施法者**掷豁免，
      按结果应用子修改（\`against: 'self'\` 改成让施法者自己掷）；
    - 子修改认这几个：\`setDc\`（改这次施法的豁免 DC）、\`setAttackBonus\`（改攻击加值）、\`setDamageType\`（改伤害类型，写中文名）、\`cancel\`（打断，可带 \`refundSlot\`）；
    - 简写：\`{ op: 'cancelUnlessSave', ability: 'con', dc: 'self.spell.dc', refundSlot: true }\` = 豁免失败就打断（法术反制就这么写）；
    - 无条件改的话用 \`modifyCast\` 节点（同样只在窗口里生效）。

29. **借一道动作当场结算**（战地施法者、咒剑、借机法术）：\`{ kind: 'castFrom', from: 'XPHB:spell:<法术>#cast', to: 'attacker' }\`。
    - \`from\` 写条目键；或者 \`fromVar\` —— 用前面 \`choose\` 挑中的那一项（\`value\` 就是法术键）；
    - \`to\`：\`target\`（当前目标，默认）/ \`attacker\`（发起这次窗口的进攻者，战地施法者就是这个）/ \`self\` / \`each\`（全部目标）；
    - 代价默认**沿用那道动作自己的**（法术位照付）；反应已经在外层付过的（战地施法者），\`activation\` 留空就是 \`free\`，不会再扣一次动作经济；
    - 和 \`grantAction\` 的区别：\`grantAction\` 是**给他挂一个能用一阵子的动作**，\`castFrom\` 是**当场结算完什么都不留** ——
      「用反应代替一个动作」「借别人一次攻击顺手打一发」这种选 \`castFrom\`。
    - \`with\`：这一次自带的修正（效应模板：rollMods、flags…），结算前挂上、结算完摘掉。应答之剑「反击带优势、无视抗性」：
      \`with: { rollMods: [{ on: { kind: 'attack' }, who: 'bearer', op: 'adv', label: '…' }], flags: { ignores: ['resistance'] } }\`。
    - **用一件武器打一下**：先 \`choose\`（\`pool: { from: 'attacks', melee: true }\`，选项的 value 是 \`weapon:<id>\`），再 \`castFrom\`（\`fromVar\`、\`cost: []\`）。只有一件就不问。
30. **\`choose\` 的现算池还能过滤**（战地施法者要求「施法时间是动作 + 只以那个生物为唯一目标」）：
    \`{ kind: 'choose', pool: { from: 'ownSpells', castTime: 'action', singleTarget: true }, var: 'pick' }\`
    - \`from\`：\`ownSpells\`（自己身上带施法动作的法术）/ \`ownCantrips\`（只要戏法）/ \`spells\`（规则书里所有法术，配 \`list\` / \`school\` / 环阶筛：巫术帽「从法师法术列表里挑一道」）/ \`attacks\`（自己的武器攻击，\`melee\` / \`ranged\` 筛；\`held: true\` 只要拿在手上的——反应来不及拔武器；\`unarmed: true\` 再加一项徒手打击）；
    - \`castTime: 'action'\` 只列施法时间为动作的；\`singleTarget: true\` 只列单体目标的；\`maxLevel\` / \`minLevel\` 卡环阶。
31. **移动 / 传送**：\`{ kind: 'move', mode: 'teleport', maxFt: '30' }\` —— 引擎会提示玩家**在地图上点落点**（超出 \`maxFt\` 会被拒）；
    \`mode: 'push' | 'pull'\` 是强制位移（\`ft\`，\`origin: 'source'\`），会自己算方向和距离，不用写坐标。
32. **移动区域**（月华之光「移动光柱」、炽焰法球、匕首之云）：同一条目里另给一个动作（附赠动作 / 动作），
    \`targeting\` 和施法时一样写 \`type: 'area'\` + 形状，root 写 \`{ kind: 'moveZone' }\` —— 把这道法术放下的区域挪到新选的范围。
    挪过去压到的人算「进入」（区域移入生物的空间），挪走后不在里面的算「离开」。挪别的条目放下的区域写 \`key\`。
    移动距离上限（「至多 60 尺」）引擎不查，写进动作说明里。

## 6. 引擎怎么执行（容易想错的地方）

1. **攻击节点的 \`bonus\` 缺省是 \`self.spell.atk\`（法术攻击）。** 武器攻击、徒手打击一定要自己写命中加值（\`self.pb + max(self.mod.str, self.mod.dex)\` 这类）；伤害骰里也要自己写属性调整值，引擎不会替你加。
2. **\`damage\` 节点会立刻造成伤害**，不只是掷骰。一个分支里的 damage 节点先合成一个伤害包结算，再执行同一分支的其他节点
   （例外：写在第一个 damage 前面的 \`choose\`、\`number\`、\`modify\` 先做，好让伤害用上选出来的值）。
   几个目标共用同一次掷骰（火球术）：在**第一次用到的分支里**写 \`id\`，其他分支用 \`ref\` 引用（可以加 \`scale: 0.5\` 减半）。不要在根上单独掷一次 —— 那会直接对目标造成一次伤害。
3. **需要目标的节点**（attack、save、写给 target 的节点）有多个目标时，会自动对每个目标各执行一次，不用自己包 \`forEach\`。\`targeting.count\` 是最多能选几个（玩家可以少选）。同一个生物能被选好几次、每次都结算一遍的（魔法飞弹的飞弹、灼热射线的射线、魔能爆的光束），写 \`targeting.repeat: true\`。
4. **触发器的执行顺序**：先付代价（cost），再应用 modify，最后执行 do。do 里读到的 \`roll\` 已经是 modify 之后的结果 ——
   所以「加完仍然失败就不消耗」可以写成：do 里 \`if roll.failing\` → \`{ kind: 'resource', id: …, delta: 1 }\` 把代价退回去。
5. **效应模板里的表达式**（效应的 rollMods、triggers、statics），\`self\` 是**承受这个效应的人**，\`source\` 是施加者。
   要用施加者那边的数值（施加者职业表里的骰子、施加时的环阶），在 \`applyEffect\` 上用 \`state\` 记下来：
   \`state: { die: "classTable('…')" }\` 在施加者的作用域里求值，之后在效应里用 \`effect.state.die\` 读。
6. **防御性的反应改 AC**（护盾术这类）：挂在 \`attackHit\` 的 before 窗口（防守方先问），施加一个加 AC 的效应即可。
   防守方处理完之后，引擎会**按新的 AC 重新判定**，不够就变成未命中。不要挂在 \`d20Rolled\` 上：那时这次攻击要对比的 AC 已经定了。
7. **升环公式**按原文逐环累加：「2 环 4d6，每高一环多 1d6」= \`(2 + slot.level)d6\`；「1 环 3d4，每高一环多 1d4」= \`(2 + slot.level)d4\`。代进最低环验算一遍。
8. **生物类型**（\`target.type\`）只有这些写法：${CREATURE_TYPES.join('、')}。
9. \`allyWithin(x, 尺, { exclude: [self], notCond: '失能' })\`：第三个参数可选，\`exclude\` 不算哪些人，\`notCond\` 要求那个盟友不处于某个状态。
10. 原文说「另一名生物」→ \`targeting.filter: 'target.id != self.id'\`。

${both ? sheetSection() : ''}## 8. 例子

${both
    ? '例子文件里是一批写好的条目（键 → Entry）；卡面那一侧照任务里另外给的那几条真实卡面数据写。'
    : '例子文件里是一批写好的条目（键 → Entry），照着它们的风格和粒度写。'}
`;
}

/* ───────────── 速览版：按需查资料（AI-LOOKUP.md 第 2 步） ───────────── */

/**
 * 第 5 节每条约定的速览（编号 + 一句话）。全文里那条才是权威，这里只是让人知道「有这么一条、要细节查 5.N」——
 * 编号和全文对不上会被 `tests/factory/brief.test.ts` 抓到。
 */
const CONVENTIONS: Array<[number, string]> = [
  [1, '主动用的能力写 `actions`；`activation` 是 action / bonus / reaction / free / none（none 配 `cost: [{ economy: \'attack\' }]`）'],
  [2, '玩家可以选择用不用的写 `optional: true`（引擎会问）；每回合一次写 `limit: \'oncePerTurn\'`'],
  [3, '花资源写 `cost: [{ resource: \'<id>\' }]`；自己有的次数在条目顶层写 `resources`（`formula`：数字、`pb`、`max(1, wis)`、`level * 5`、`cond(…)`）'],
  [4, '「被打中时 / 有人施法时」还要花附赠动作或反应的，写成 `actions` 里带 `trigger` 的动作（护盾术、至圣斩）'],
  [5, '命中时加伤害（偷袭类）：`attackHit` before 窗口、`role: \'actor\'`，`do: [{ kind: \'addDamage\', … }]`'],
  [6, '「检定失败时」：`d20Rolled` before 窗口，`when` 里用 `roll.failing`；只在会改变结果时才提供'],
  [7, '持续时间：`until.nth: 0` = 本回合、`1` = 下一回合；`of: \'bearer\'` / `\'source\'` 指谁的回合'],
  [8, '引用效应用全键：状态 `XPHB:condition:<名>`、通用动作 `XPHB:action:<名>#<效应名>`；自己施加的写在 `effects` 里'],
  [9, '专注写在动作的 `concentration` 上；这个动作施加的效应默认随专注结束'],
  [10, '法术的动作 `tags: [\'spell\', \'magical\']`，动作 id 一般是 `cast`'],
  [11, '动作 `name`、触发器 `label`、检定修正 `label` 都以能力的中文名开头（弹窗上显示的就是它）'],
  [12, '让人选：几个选项选一个用 `choose` 节点（可以带 `when`）；选一个数用 `number` 节点，结果在 `vars.<var>`'],
  [13, '引擎做不到的（传送、视线、光照）用 `move` / `note` / `ask(\'…\')`；整条都做不到就写 `manual`，不要硬编'],
  [14, '伤害类型、技能都用中文译名（烈焰 / 黯蚀 / 察觉…），照任务里列的写'],
  [15, '恒定的数值（AC +1、速度 +10、熟练）不写；只有带条件的才写 `rollMods` / `statics`'],
  [16, '对攻击者 / 伤害来源生效（反噬、让攻击者豁免）：节点上写 `to: \'attacker\'`'],
  [17, '反射闪避：`damageIncoming` before，`when: "damage.save == \'dex\'"`，`modify: [{ op: \'evasion\' }]`'],
  [18, '骰子取最大值：`rollMods` 里 `op: \'maxDice\'`，`on: { kind: \'damage\' | \'heal\' }`（法术的加 `spell: true`）'],
  [19, '改攻击目标 / 让攻击落空：`{ op: \'redirect\', to: \'self\' | \'choose\' }`，直接落空 `{ op: \'cancel\' }`'],
  [20, '替盟友承受伤害：`damageIncoming` before、`role: \'ally\'`，`{ op: \'absorb\', from: \'tempHp\' | \'hp\' }` 或 `redirect` 转给自己'],
  [21, '打断施法（法术反制）：`spellCast` before、`role: \'any\'`、`aim: \'actor\'`，豁免失败分支里 `{ op: \'cancel\' }`'],
  [22, '优势 / 劣势：常驻禁止写 `op: \'noAdv\'`；消掉本次的写 `clearAdv`；掷完才给的写 `adv` / `disadv`'],
  [23, '召唤生物用 `summon` 节点；「由你召唤的生物……」在召唤者的触发器里认 `target.summoner == self.id`，或在 `summoned` 窗口挂效应'],
  [24, '效应被移除**不会**自动结束专注；原文说「成功则法术结束」就在 root 里写 `{ kind: \'endConcentration\' }`'],
  [25, '灵光授予的静态修正（抗性、免疫、AC）写 `aura.grant.statics`，会自动并进范围内生物的数值'],
  [26, '临时给一个动作用 `grantAction`（免法术位施放：外层付动作，root 里 `cost: []`、`activation: \'free\'`）'],
  [27, '改正在施展的那道法术：只在 `spellCast` before，用 `unlessSave` / `cancelUnlessSave` / `modifyCast`（窗口里的 `modify` 是同步求值的）'],
  [28, '无视抗性 / 免疫：`damage` 节点加 `ignoreResist: true` / `ignoreImmunity: true`'],
  [29, '借一道动作当场结算用 `castFrom`（不留动作）；`grantAction` 是挂一个能用一阵子的动作'],
  [30, '`choose` 的现算池能过滤：`pool: { from: \'ownSpells\' | \'ownCantrips\' | \'spells\' | \'attacks\', castTime, singleTarget, maxLevel, list, school }`'],
  [31, '移动 / 传送用 `move` 节点（`mode: \'teleport\' | \'push\' | \'pull\'`），落点由玩家在地图上点'],
  [32, '移动区域（月华之光、炽焰法球）：另给一个动作，`targeting` 写 `area`，root 写 `{ kind: \'moveZone\' }`'],
];

/** 第 6 节「容易想错的地方」的速览；同样和全文编号对齐（测试会查） */
const PITFALLS: Array<[number, string]> = [
  [1, '攻击节点的 `bonus` 缺省是 `self.spell.atk`；武器攻击、徒手打击一定要自己写命中加值和属性调整值'],
  [2, '`damage` 节点**会立刻造成伤害**，不只是掷骰；几个目标共用一次掷骰用 `id` / `ref`'],
  [3, '需要目标的节点（attack、save、写给 target 的）有多个目标时会对每个目标各执行一次，不用包 `forEach`'],
  [4, '触发器的顺序：先付代价，再应用 modify，最后执行 do（do 里读到的 `roll` 已经是改过的）'],
  [5, '效应模板里的 `self` 是**承受者**；要用施加者的值就在 `applyEffect` 的 `state` 里记下来'],
  [6, '防御性的反应改 AC 挂 `attackHit` before（防守方先问），引擎随后按新 AC 重判'],
  [7, '升环公式按原文逐环累加：「2 环 4d6，每高一环 +1d6」= `(2 + slot.level)d6`，代进最低环验算一遍'],
  [8, '`target.type` 只有任务里列的那些写法'],
  [9, '`allyWithin(x, 尺, { exclude: [self], notCond: \'失能\' })` 的第三个参数可选'],
  [10, '原文说「另一名生物」→ `targeting.filter: \'target.id != self.id\'`'],
];

/** types.ts 里联合成员的 `kind` / `op` 名（不 import splitTypes，免得和 lookup 绕成环） */
function namesIn(src: string, field: 'kind' | 'op'): string[] {
  const re = new RegExp(`^\\s*\\|\\s*\\(?\\{\\s*${field}:\\s*'(\\w+)'`, 'gm');
  return [...new Set([...src.matchAll(re)].map((m) => m[1]))];
}

/**
 * 速览版说明书：只讲框架、名字清单、约定标题，细节让模型用 `{ "lookup": [...] }` 现查。
 * 目的是把一次 15 万字的请求压到一万字以内（见 AI-LOOKUP.md）。
 */
export function buildBrief(input: SpecInput): string {
  const both = input.mode === 'both';
  const nodes = namesIn(input.typesSource, 'kind');
  const ops = namesIn(input.typesSource, 'op');
  const types = [...new Set([...input.typesSource.matchAll(/^export (?:interface|type) (\w+)/gm)].map((m) => m[1]))];
  const windows = [...new Set(WINDOWS.flatMap(([w]) => w.split(' / ')))];

  return `# ${both ? '规则数据' : '动态层规则数据'}：写法速览

你要把一条 D&D 2024 规则（职业特性、专长、法术、物品）写成引擎能执行的 JSON。
这份只是速览：**细节不要凭印象编，用下面的查询去要**。

## 0. 怎么查资料

要细节时按接口给的通道去要（两种都行，哪种能用用哪种）：

- **有函数**（function calling）就直接调用下面那几个函数，一个回合可以调多个；
- **没有函数**就只回一个查询请求（是 JSON，但我们认这个形状，不是答卷）：

\`\`\`json
{ "lookup": [ { "tool": "node", "q": "zone" }, { "tool": "example", "q": "summon" } ] }
\`\`\`

我们查完把结果发回给你，你接着写。一轮最多 8 个查询，一共最多 12 轮；查够了就照常输出答卷。

| tool | q | 查到 |
|---|---|---|
| \`node\` | 效果节点的 kind（\`zone\`、\`summon\`、\`choose\`…） | 那一种的定义，连同写在它上面的约定 |
| \`type\` | 类型名或修改 op（\`Trigger\`、\`Duration\`、\`adv\`） | 同上 |
| \`window\` | 窗口事件名（\`damageIncoming\`、\`summoned\`…） | 窗口表那一行：发起者 / 承受者、能读什么、能用什么修改 |
| \`expr\` | 作用域（\`trigger\`、\`node\`、\`action\`…）或名字 / 函数（\`inZone\`、\`summoner\`、\`self.mod\`） | 能用的名字和函数签名 |
| \`spec\` | 章节号（\`5.23\`、\`7.2\`）或关键词（召唤、光环、借机攻击） | 说明书的原段落 |
| \`example\` | 节点 kind、窗口名、条目键或中文词（\`summon\`、\`精魂\`） | 手写条目里用到它的几条（键 + JSON） |
| \`check\` | 草稿（\`{ "tool": "check", "draft": { …完整答卷… } }\`） | 现有的检查结果（结构、审计、试算） |

查过的别再查；同一个问题查两遍没有新东西，我们会催你交卷。

## 1. 产出什么

${both ? `一个 JSON 对象，\`parts\` 是**一条或多条条目**：

\`\`\`json
{ "parts": [
  { "key": "XPHB:野蛮人:狂暴:1", "name": "狂暴", "text": "原文摘要（照抄不要编）",
    "sheet": { "mods": [], "grants": [], "choices": [], "resources": [ … ] },
    "combat": { "name": "狂暴", "actions": [ … ] } }
] }
\`\`\`

- **一个 part = 一条条目（一个键）**：一个子职 = 每级特性一条，各写自己的键。
- \`key\`：覆盖官方就写任务里给的官方键；新内容**不写 key**（保存时填 \`HR:<id>\`）。
- \`sheet\` 写卡面（第 7 节），\`combat\` 写战斗（第 2～6 节，**直接写 Entry**，不要包成 \`{ "entry": … }\`）。
- 两边都没有就输出 \`{ "parts": [] }\`。` : `一个 JSON 对象，类型是 \`Entry\`：\`actions\`（主动用的）、\`triggers\`（时机触发的）、
\`rollMods\`（检定修正）、\`auras\`（灵光）、\`effects\`（它施加的效应）。

**不要写静态部分**：属性加值、熟练、授予法术、次数池上限，人物卡已经算好了。`}

**没有可写的就跳过**：纯静态加值、纯叙事 → \`{ "skip": "一句话原因" }\`；写一部分 → \`automation: "partial"\`，在 \`text\` 里说清哪部分要人处理。
**同名的高等级版本**（17 级的动作如潮）通常只是加强低等级那条：不要再写一遍，skip 并说明。
**戏法按角色等级加骰**：\`(1 + floor((self.level + 1) / 6))d10\`。
只输出 JSON 对象本身，不要解释。

## 2. 效果节点与类型（查 node / type）

节点的 \`kind\`：${nodes.join(' ')}
修改的 \`op\`（\`modify\`、窗口里的修改、\`modifyCast\`）：${ops.join(' ')}
类型：${types.join(' ')}

每个节点有哪些字段、每个类型什么形状、每个 op 干什么，在 types.ts 的注释里写着 —— 用 \`{"tool":"node","q":"zone"}\` / \`{"tool":"type","q":"Trigger"}\` 查。

## 3. 表达式（查 expr）

写在字符串里：\`"pb + mod.str"\`、\`"(1 + slot.level)d8"\`、\`"target.has('倒地') && roll.failing"\`。
- 运算 \`+ - * /\`、比较、\`&& || !\`、括号；最后向下取整。字符串用单引号。**没有三元运算符**，要分支用 \`if\` 节点。
- 骰子 \`2d6\`、\`(slot.level + 1)d8\`（个数可以是表达式）；\`classTable('列名')\` 是职业表当前行的某一列。
- 判断不了的事实会去问人：\`dist\`、\`within\`、\`allyWithin\`、\`canSee\`、\`ask('…')\`，不要自己假设。
- \`self\` = 持有者，\`source\` = 效应来源，\`target\` = 当前目标，\`attacker\` = 攻击者。
- 各字段能用的名字（\`self.mod.wis\`、\`self.tempHp\`、\`slot.level\`…）用 \`{"tool":"expr","q":"trigger"}\` 查。

## 4. 时机（窗口，查 window）

触发器的 \`on\` 和带 \`trigger\` 的动作挂在这些窗口上：

${windows.join('、')}

\`role\`：\`actor\`（发起者）/ \`target\`（承受者）/ \`ally\` / \`enemy\` / \`any\`；\`window\` 缺省 \`after\`，\`modify\` 只能用在 before 窗口。
每个窗口谁发起 / 谁承受、能读到什么、能做什么修改，用 \`{"tool":"window","q":"damageIncoming"}\` 查。
反应类「看到伤害再决定」（直觉闪避）：挂 \`attackHit\` before，加 \`deferTo: 'damageIncoming'\`。
结算期间**所有**表达式都能读到正在结算的那次动作 \`action.*\`（名字、环阶、目标、这次的结果、伤害骰），查 \`{"tool":"spec","q":"动作实例"}\`。

## 5. 约定（每条一句话；要细节查 \`{"tool":"spec","q":"5.N"}\`）

${CONVENTIONS.map(([n, s]) => `${n}. ${s}`).join('\n')}

## 6. 容易想错的地方（查 \`{"tool":"spec","q":"6.N"}\`）

${PITFALLS.map(([n, s]) => `${n}. ${s}`).join('\n')}

${both ? `## 7. 卡面数据（查 spec 7.1～7.5）

\`sheet\` 是四块：\`mods\`（改数值）、\`grants\`（授予熟练 / 法术 / 专长…）、\`choices\`（要玩家做的决定）、\`resources\`（次数池）。
- \`mods\` 的 kind：${Object.keys(MOD_KIND_DOC).join(' ')} —— 字段用 \`{"tool":"spec","q":"7.1"}\` 查
- \`grants\` 的 kind：${Object.keys(GRANT_KINDS).join(' ')} —— \`level: N\` = 到 N 级才给
- \`resources\`：\`{ "id", "name", "formula", "recovery": "short" | "long" }\`；战斗里用 \`cost: [{ resource: '<id>' }]\` 花它
- \`choices\` 的 \`pool\` 只能用：${[...CHOICE_POOLS].join(' ')}
**恒定**的（加值、熟练、授予、池子上限）→ \`sheet\`；**带条件**的（豁免优势、命中加伤害）→ \`combat\`。

` : ''}## 8. 例子

后面的消息里附了几条手写的典型条目（狂暴、偷袭、火球术、一次召唤、一个区域），照它们的风格和粒度写。
要别的用 \`{"tool":"example","q":"…"}\` 查 —— 只给手写的，AI 写的错写法不会当范例。

## 9. 交卷前

写完用 \`{"tool":"check","draft":{…}}\` 自查一遍（草稿放完整答卷），有问题改完再交。
`;
}

/* ───────────── 卡面那一节（mode: 'both' 时接在战斗那几节后面） ───────────── */

function sheetSection(): string {
  const mods = Object.entries(MOD_KIND_DOC).map(([k, d]) => `| \`${k}\` | ${d.doc} | ${d.fields} |`).join('\n');
  const grants = Object.entries(GRANT_KINDS)
    .map(([k, d]) => `| \`${k}\` | ${d.doc} | ${d.needs === 'values' ? '`values: […]`' : d.needs === 'formula' ? '`formula`' : '`text`'} |`)
    .join('\n');
  return `## 7. 卡面数据（静态层）怎么写

一条 part 的 \`sheet\` 描述**这张卡上恒定的东西**：改数值（mods）、授予实体（grants）、要玩家做的决定（choices）、
次数池（resources）。和 \`combat\` 用同一个条目键；一个能力两边都要写时写在一个 part 里。

### 7.1 \`mods\`：改数值

| kind | 是什么 | 怎么写 |
|---|---|---|
${mods}

每个 mod 都可以带 \`note\`（显示用的一句话）。

### 7.2 \`grants\`：授予实体（熟练、法术、专长…）

| kind | 是什么 | 要写 |
|---|---|---|
${grants}

每条 grant 都可以加 \`level: N\`：到 N 级才给（职业 / 子职特性按该职业的等级，其余按总等级）。
子职法术表「3 级：A、B；5 级：C」写成两条 \`{ "kind": "spell", "values": ["A", "B"], "level": 3 }\`、\`{ "kind": "spell", "values": ["C"], "level": 5 }\`。

### 7.3 \`choices\`：要玩家做的决定

\`{ "id": "…", "kind": "ability" | "skill" | "spell" | …, "label": "…", "pool": "…" 或 "from": [ … ], "count": 1 }\`。
\`pool\` 只能用这些（不在里面就给 \`from\` 数组）：${[...CHOICE_POOLS].join(' ')}。
**id 必须和 combat 里用到的对上**（选择的结果在战斗里用 \`vars\` / decisions 读）。

### 7.4 \`resources\`：次数池

\`{ "id": "rage", "name": "狂暴", "formula": "…", "recovery": "short" | "long" }\`。
\`formula\` 写法：数字、\`'pb'\`、\`'max(1, wis)'\`（属性调整值）、\`'level * 5'\`（level 是**该职业**等级）、
\`'cond(level >= 17, 6, 2)'\`、\`'table'\`（等级表里已经有了，别重复）。
战斗里花的写法：动作上 \`cost: [{ resource: '<id>' }]\`。

### 7.5 分界线（很重要）

- **恒定**的加值、熟练、授予、次数池上限 → \`sheet\`；
- **带条件的**（「豁免具有优势」「命中时加伤害」「失败时重骰」）→ \`combat\`；
- 「人物卡（静态层）已经算进去的」那一节列过的东西**不要重复写**（物品的固定加值、属性定值、固定的速度都算过了）；
- 引擎做不到的（传送、视线、光照）→ 照旧写 \`combat\` 里的 \`manual\` / \`note\`，卡面这一侧不要硬凑。

`;
}

