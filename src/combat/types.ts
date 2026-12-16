/**
 * 动态规则层的数据形状。对应 COMBAT-DESIGN.md §三（运行时对象）与 §四（声明 schema）。
 * 这里只有类型，没有逻辑。
 */
import type { Ability, ExprSrc } from '../expr';
import type { Wall, WallKind } from './walls';
import type { LightInput, Senses, ZoneLight } from './light';

export type Id = string;
export type EffectId = string;
export type UserId = string;
/** `${round}:${turnIndex}` —— 「每回合一次」按它记账（任何人的回合都算一个回合） */
export type TurnKey = string;

/* ============================================================================
 * 声明（数据里写的东西）
 * ========================================================================== */

export type RollKind = 'attack' | 'save' | 'check';
/** RollMod / 触发器筛选用：在三大类之外还能点名几个特殊检定 */
export type RollFilterKind = RollKind | 'd20' | 'damage' | 'heal' | 'initiative' | 'deathSave' | 'concentration';

export interface RollFilter {
  kind: RollFilterKind | RollFilterKind[];
  ability?: Ability | Ability[];
  skill?: string | string[];
  attack?: { melee?: boolean; ranged?: boolean; weapon?: boolean; spell?: boolean };
  /** 伤害 / 治疗骰：只管来自法术的（true）或不是法术的（false） */
  spell?: boolean;
  /**
   * 伤害：只管这几项（伤害组成的来源名 = 加这项伤害的能力的 label，trimDamage 的 from 同一个名字）。
   * 这次伤害里没有这几项 → 不生效；minDie / maxDice 只改这几项的骰子（恐怖化身：偷袭骰的 1、2 当 3）
   */
  part?: string | string[];
}

export type RollOp =
  | 'adv' | 'disadv' | 'add' | 'addDice' | 'autoFail' | 'autoSucceed'
  | 'critRange' | 'autoCritOnHit' | 'minD20' | 'minDie' | 'targetAdd'
  /** 伤害骰 / 治疗骰全部取最大值（极效治疗、超限导能） */
  | 'maxDice'
  /** 不能获得优势（序列意识、飘忽不定：who: 'against' 时别人打你没有优势） */
  | 'noAdv'
  /** 伤害：第一项（武器 / 法术本身的）伤害骰换成 value 面，比原来小就不换（武艺骰：徒手打击用 d6 / d8…） */
  | 'dieSize'
  /** 无视半身掩护和四分之三掩护（神射手、法术狙击手）：地图自动算的掩护这次不算 */
  | 'ignoreCover';

export interface RollMod {
  on: RollFilter;
  /** bearer = 持有者掷的；against = 别人对持有者发起的攻击 */
  who: 'bearer' | 'against';
  when?: ExprSrc;
  op: RollOp;
  value?: ExprSrc;
  label: string;
  /** 生效时在当前动作上做这个记号（配合 when 里的 `action.marks.<名字> != true`：每次施法只加一次） */
  mark?: string;
}

/** 静态修正（与原项目 mods 同形，只收动态层需要的几种）。值可以是表达式（在承受者作用域里求值） */
export type StaticMod =
  | { kind: 'ac'; bonus: ExprSrc }
  | { kind: 'speed'; bonus: ExprSrc }
  /** 生命值上限加值（降到当前生命值以下时，当前生命值跟着降） */
  | { kind: 'hpMax'; bonus: ExprSrc }
  | { kind: 'speedSet'; value: number; lock?: boolean }
  /** 法术豁免 DC 加值（先天术法） */
  | { kind: 'spellDc'; bonus: ExprSrc }
  | { kind: 'resist'; values: string[] }
  | { kind: 'resistAll' }
  | { kind: 'immune'; values: string[] }
  | { kind: 'vuln'; values: string[] }
  | { kind: 'conditionImmune'; values: string[] }
  /** 失去这些伤害类型的抗性（元素灾厄）：盖过别处给的抗性；类型可以写 `effect.state.type` */
  | { kind: 'loseResist'; values: string[] }
  /** 临时覆写或调整六围属性值（如变形/魔法物品设力敏体为指定值或加减），联动重算调整值、豁免与技能 */
  | { kind: 'abilityScore'; ability: Ability; set?: number; bonus?: ExprSrc };

export interface Flags {
  /** 对应经济视为 0（失能） */
  blocks?: Array<'action' | 'bonus' | 'reaction'>;
  /** 施加时结束承受者的专注（失能） */
  breaksConcentration?: boolean;
  /**
   * concentrate / castSpells / speak / see / hear / perceive / moveCloser:source / heal（不能恢复生命值：颤栗之触）…；
   * 写动作 id = 不能用那个动作（opportunityAttack：不能借机攻击），`<动作 id>:source` = 不能对效应来源用它
   */
  cannot?: string[];
  /**
   * 不受某些东西影响：difficultTerrain = 困难地形不多花移动力；
   * resistance / immunity = 自己造成的伤害无视目标的抗性 / 免疫；
   * `resistance:火焰` = 只无视这一种的抗性，后面加 `@spell` = 只管法术造成的（元素专精）
   */
  ignores?: string[];
  /** 选目标时排除效应来源（魅惑） */
  forbidTarget?: 'source';
  /** 自己回合里这几样只能用一样（塔莎心灵鞭：动作 / 附赠动作 / 移动三选一；缓慢术：动作或附赠动作） */
  onlyOne?: Array<'action' | 'bonus' | 'move'>;
}

/**
 * **改持有者某一类动作的属性**（效应的 `actionMods`）：
 *   - 瞬发法术：`{ on: { tag: 'spell', activation: 'action' }, activation: 'bonus', once: true }`
 *   - 远程法术：`{ on: { tag: 'spell' }, rangeMult: 2, touchRange: 30 }`（效应自己写 endsOn 施法后结束）
 * 不写 on = 所有动作。
 */
export interface ActionMod {
  /** 管哪些动作：tag = 动作带这个标签（spell / weapon / item…）；activation = 原本是这种激活方式的 */
  on?: {
    tag?: string; activation?: 'action' | 'bonus' | 'reaction';
    /** 只管这几道法术 / 动作（动作名或条目键；可以写 `effect.state.x`）：魔能长枪「选定的戏法」 */
    names?: string[];
  };
  /** 改成这种激活方式（用反应发起的动作不管） */
  activation?: 'action' | 'bonus' | 'reaction' | 'free';
  /** 用上一次（改了某个动作的激活方式并执行了）这个效应就结束 */
  once?: boolean;
  /** 射程乘几（只管写了尺数的） */
  rangeMult?: number;
  /** 射程加几尺（法术射手 +60 尺这类；先乘后加） */
  rangeBonus?: number;
  /** 触碰的改成几尺 */
  touchRange?: number;
}

export interface Duration {
  instant?: true;
  rounds?: number;
  minutes?: number;
  hours?: number;
  /** 天（1 天 = 24 小时；战斗外用「时间流逝」推进） */
  days?: number;
  until?: { at: 'turnStart' | 'turnEnd'; of: 'bearer' | 'source'; nth?: number };
  max?: { rounds?: number; minutes?: number; hours?: number; days?: number };
  saveEnds?: { ability: Ability; dc?: ExprSrc; at: 'turnStart' | 'turnEnd' };
  endsOn?: Array<{ event: string; when?: ExprSrc }>;
  manual?: true;
}

export interface EffectTemplate {
  name?: string;
  duration?: Duration;
  statics?: StaticMod[];
  rollMods?: RollMod[];
  triggers?: Trigger[];
  aura?: Aura;
  flags?: Flags;
  /** 改持有者某一类动作的激活方式 / 射程（瞬发法术、远程法术） */
  actionMods?: ActionMod[];
  /** 临时改持有者的武器（魔化武器、橡棍术、元素武器） */
  weaponMods?: WeaponMod[];
  /** 凭空变出一把武器（幽影刃）：持有者的攻击栏多一行，效应结束就没了 */
  weaponAdds?: TempWeapon[];
  /** 隐含的状态（全键）：随本效应一起存在、一起结束 */
  implies?: string[];
  /**
   * 压制：这个效应在身上期间，同一个人身上的这几个状态 / 效应（名字或键）暂时不算数，结束后恢复（安定心神：['魅惑', '恐慌']）。
   * 隐含的也压（恐惧术的效应还在，隐含的恐慌不生效）
   */
  suppresses?: string[];
  stackKey?: string;
  /** 'level' = 力竭那种按等级累加 */
  stack?: 'replace' | 'level';
  /** 按等级累加的效应到这一级时死亡（力竭 6 级） */
  deathAtLevel?: number;
  /** 施加时执行（昏迷：独立施加倒地） */
  onApply?: Node[];
  onEnd?: Node[];
  /**
   * 效应在身上时多出来的动作：本条目里的动作 id（`use`），或者全引用（`XPHB:spell:龙息术#use`）。
   * 龙息术挂在盟友身上的效应给「喷吐」；专注效应自动给它那道法术的后续动作（移动匕首之云……）。
   */
  grants?: string[];
  tags?: string[];
  text?: string;
}

export interface Aura {
  id: string;
  /** 尺；可以写表达式，按灵光主人算（18 级变 30 尺：`cond(self.levelOf('圣武士') >= 18, 30, 10)`） */
  radius: ExprSrc;
  affects: 'allies' | 'enemies' | 'all';
  includeSelf: boolean;
  requires?: ExprSrc;
  grant: Pick<EffectTemplate, 'rollMods' | 'statics' | 'triggers'>;
  stackKey?: string;
}

export type Cost =
  | { economy: 'action' | 'bonus' | 'reaction' | 'attack' | 'move'; n?: ExprSrc }
  | { resource: string; n?: ExprSrc }
  | { slot: { min: number; max?: number } }
  /** 充能：用过之后在自己回合开始时掷 d6，达到就恢复。id = 记在 resourcesUsed 里的名字（同一个参与者里唯一） */
  | { recharge: '5-6' | '6'; id?: string }
  | { charges: string; n?: ExprSrc }
  /** 几组代价任选一组（每组是一串都要付的）：「花 2 点术法点或一个 1 环法术位」。都付得起时问人 */
  | { anyOf: Cost[][] };

export type TriggerWindow = 'before' | 'after';

export interface TriggerSpec {
  on: string | string[];
  role: 'actor' | 'target' | 'any' | 'ally' | 'enemy';
  window?: TriggerWindow;
  deferTo?: string;
  when?: ExprSrc;
  /**
   * 反应动作打谁：缺省是窗口的承受者（至圣斩打被命中的、护盾术护自己）；
   * 'actor' = 窗口的发起者（炼狱叱喝打伤害来源、法术反制打施法者）
   */
  aim?: 'actor' | 'target';
}

export type Modify =
  | { op: 'reroll'; die: 'd20'; keep: 'new' | 'higher' | 'lower' }
  | { op: 'addToRoll'; value: ExprSrc }
  /** d20 不用掷、直接取这个值（时计护符「d20 取 10」）；当自然值算，所以取 20 也是重击、取 1 也是失手 */
  | { op: 'setD20'; value: ExprSrc }
  /** value 可以带骰子（1d10 + pb），由能力持有者掷一次 */
  | { op: 'reduceDamage'; value: ExprSrc; types?: string[] }
  | { op: 'halveDamage' }
  /** 伤害翻倍（致命一击） */
  | { op: 'doubleDamage' }
  | { op: 'setHp'; value: ExprSrc }
  /**
   * 抵消 / 打断：
   *   - damageIncoming：这次伤害归零（护盾术免疫魔法飞弹）；
   *   - attackHit（防守段）：这次攻击改为未命中（镜影术、幻影化形、不破威仪）；
   *   - spellCast：打断施法，法术消散、动作浪费；refundSlot 缺省 true（2024 法术反制：返还法术位），false = 法术位照常消耗。
   */
  | { op: 'cancel'; refundSlot?: boolean }
  /**
   * 打断但**先让那个生物掷一次豁免**：`against` 默认是这次施法的施法者（attacker）。
   * 值在窗口里就掷（同步），失败了才真的 cancel —— 法术反制这类「先豁免再决定」用它。
   */
  | { op: 'cancelUnlessSave'; ability: Ability; dc: ExprSrc; against?: 'self' | 'attacker'; refundSlot?: boolean }
  /**
   * 泛化版：**引擎在窗口里先掷一次豁免**，按结果应用一组修改（`onFail` / `onSuccess`）。
   * 「先让施法者过豁免，失败了才改这道法术」这类规则（篡改法术、反制变体）用它；
   * 子修改里的 op 只认能写进 CastPlan 的那几个（cancel / setDc / setAttackBonus / setDamageType）。
   */
  | { op: 'unlessSave'; ability: Ability; dc: ExprSrc; against?: 'self' | 'attacker'; onFail?: Modify[]; onSuccess?: Modify[] }
  /** 改这次施法的豁免 DC（绝对覆盖；写 `self.spell.dc - 3` 这种表达式也行） */
  | { op: 'setDc'; value: ExprSrc }
  /** 改这次施法的攻击加值（绝对覆盖） */
  | { op: 'setAttackBonus'; value: ExprSrc }
  /** 改这次施法的伤害类型（物理或元素，写站点的中文名） */
  | { op: 'setDamageType'; value: string }
  /** 把这次豁免 / 检定 / 攻击改成成功或命中（传奇抗性、现世传说） */
  | { op: 'succeed' }
  /** 反射闪避：「豁免成功只受一半伤害」的效果 —— 成功改为不受伤害，失败改为只受一半（别的伤害不管） */
  | { op: 'evasion' }
  /**
   * 改目标：
   *   - attackHit（防守段）：to = 'self' 把攻击改到自己身上（骑乘战斗）；不写或 'choose' 让人选一个新目标或放弃攻击（庇护术、云雾符文、直觉魅惑、误导），按新目标 AC 重新判定；
   *   - damageIncoming：把整包伤害改由自己承受（保护联结）。
   */
  | { op: 'redirect'; to?: 'self' | 'choose' }
  /**
   * 替承受者吸收伤害（damageIncoming，先按原目标的抗性 / 易伤算出伤害）：
   *   - from 缺省 'tempHp'：用自己的临时生命值吸收，溢出仍归原目标（投射守御）；
   *   - from = 'hp'：不可减免地由自己代替承受全部最终伤害（护卫灵光）。
   */
  | { op: 'absorb'; from?: 'tempHp' | 'hp' }
  /** 消除这次 d20 检定的优势 / 劣势，改用第一颗 d20（归复平衡 which 缺省 'both'，醉汉机运 which: 'disadv'） */
  | { op: 'clearAdv'; which?: 'both' | 'adv' | 'disadv' }
  /**
   * 给这次 d20 检定加上优势 / 劣势（d20Rolled before：「用反应令这次攻击具有优势」）。
   * 和掷骰前就有的一样结算：已经有同一种就不变，有相反的就互相抵消（按第一颗 d20 算），都没有就补掷一颗取高 / 取低。
   */
  | { op: 'adv' }
  | { op: 'disadv' }
  /**
   * **重掷这次伤害里最小的几颗骰子**（damageIncoming before，伤害来源那边用：强效法术）。count 可以是表达式（魅力调整值）。
   * 共享掷骰（火球术）的其他目标跟着用重掷后的骰面。
   */
  | {
      op: 'rerollDamage';
      /** 重掷最小的几颗；不写 = 看 below / keep */
      count?: ExprSrc;
      /** 点数不超过这个数的骰子都重掷一次，必须用新值（弗莱格索斯之焰「火焰伤害骰的 1 重掷」写 1） */
      below?: ExprSrc;
      /**
       * 'higher' + 不写 count：把那一项的骰子整组再掷一次，两组取总数高的（凶蛮打手「掷两次武器伤害骰，选一次」）；
       * part 指定哪一项（伤害组成的来源名），缺省是第一项（武器 / 法术本身的伤害）
       */
      keep?: 'new' | 'higher';
      part?: string;
    };

export interface Trigger extends TriggerSpec {
  id: string;
  optional?: boolean;
  limit?: 'oncePerTurn' | 'oncePerRound' | { resource: string };
  /** 几条触发器共用一个「每回合 / 每轮一次」（夺命之手和生杀予夺的免费夺命之手）：写同一个名字 */
  limitGroup?: string;
  cost?: Cost[];
  do?: Node[];
  modify?: Modify[];
  label?: string;
}

export type Activation =
  | 'action' | 'bonus' | 'reaction' | 'free' | 'none'
  | { legendary: number }
  | { minutes: number };

export interface Area {
  shape: 'sphere' | 'cylinder' | 'cone' | 'cube' | 'emanation' | 'line';
  radius?: number;
  size?: number;
  length?: number;
  width?: number;
}

export interface Targeting {
  type: 'self' | 'creature' | 'point' | 'area';
  count?: ExprSrc;
  /** 同一个生物可以选好几次（魔法飞弹的飞弹、灼热射线的射线、魔能爆的光束）：选几次就结算几次 */
  repeat?: boolean;
  range?: number | 'touch' | 'self' | 'reach';
  area?: Area;
  filter?: ExprSrc;
}

export interface Action {
  id: string;
  name: string;
  activation: Activation;
  trigger?: TriggerSpec;
  cost?: Cost[];
  requires?: ExprSrc;
  targeting?: Targeting;
  /** 专注法术：施放时开启专注（时长），本动作施加的效应默认链接到它 */
  concentration?: Duration;
  root: Node[];
  tags?: string[];
  text?: string;
}

/** 攻击的描述（武器行由适配器生成；法术攻击在数据里写） */
export interface AttackInfo {
  melee: boolean;
  ranged: boolean;
  weapon: boolean;
  spell: boolean;
  unarmed: boolean;
  finesse: boolean;
  reach: boolean;
  ability: Ability | null;
  damageType: string;
  item: string | null;
  /** 武器攻击：`weapon:<攻击行 id>`，和 choose 的 pool attacks 挑出来的值一样（`attack.weapon == effect.state.weapon`） */
  weaponRef?: string;
  mastery: string | null;
  /** 武器词条（中文：轻型 / 重型 / 双手 / 多用 / 投掷 / 灵巧 / 触及 / 弹药 / 装填 / 特殊）：includes(attack.props, '轻型') */
  props?: string[];
  /** 魔法武器（魔化武器、+1 武器）：「非魔法攻击」的抗性对它无效时看这个 */
  magic?: boolean;
}

/**
 * **临时改某把武器**（效应的 `weaponMods`）：魔化武器 +1、橡棍术（用施法属性、伤害骰换成 d8、可改力场）、元素武器（+1 和额外元素伤害）。
 * 管哪把：`weapon` = 攻击行 id 或武器名（可以写 `effect.state.weapon`，施法时 choose pool attacks 挑的那个）；
 * 不写 = 持有者所有符合 melee / ranged / names 的武器。
 */
export interface WeaponMod {
  weapon?: string;
  melee?: boolean;
  ranged?: boolean;
  /** 武器名里含这几个字之一（橡棍术：木棒、长棍） */
  names?: string[];
  /** 攻击检定和伤害都加（魔化武器 +1） */
  bonus?: ExprSrc;
  attackBonus?: ExprSrc;
  damageBonus?: ExprSrc;
  /** 伤害骰换成这个（'1d8'；可以写表达式）：只换第一项骰子 */
  die?: ExprSrc;
  /** 改用哪项属性攻击和伤害：属性名，或 'spell' = 施法属性（橡棍术） */
  ability?: Ability | 'spell';
  damageType?: string;
  /** 命中时另外的伤害（元素武器 1d4 火焰） */
  extra?: Array<{ dice: string; type: string }>;
  magic?: boolean;
}

/**
 * **凭空出现的临时武器**（效应的 `weaponAdds`）：攻击栏多一行，和普通武器一样走攻击动作（额外攻击、借机攻击、weaponMods 都认）。
 * dice 是伤害骰（表达式，可以读 `effect.state.*`：施法时按环阶记下的骰数），属性调整值自动加上；
 * ability：'finesse' = 力量 / 敏捷取高，'spell' = 施法属性；攻击加值缺省 = 熟练加值 + 那项调整值（视为熟练）。
 */
export interface TempWeapon {
  id?: string;
  name: string;
  dice: ExprSrc;
  damageType: string;
  ability?: Ability | 'finesse' | 'spell';
  /** 攻击加值另算（缺省熟练 + 调整值） */
  bonus?: ExprSrc;
  melee?: boolean;
  ranged?: boolean;
  /** 投掷 / 远程射程（尺）；近战武器写了就是能投掷 */
  range?: number;
  long?: number;
  /** 武器词条（中文：灵巧、轻型、投掷…） */
  props?: string[];
  extra?: Array<{ dice: string; type: string }>;
  /** 缺省 true（法术变出来的都算魔法武器） */
  magic?: boolean;
}

export interface SummonAttackSpec {
  id?: string;
  name: string;
  /** 缺省 self.spell.atk */
  bonus?: ExprSrc;
  /** 伤害表达式（召唤时求值成骰子文本，如 '1d8 + 4 + slot.level'） */
  damage: ExprSrc;
  damageType: string;
  melee?: boolean;
  ranged?: boolean;
  reach?: boolean;
  range?: number;
  long?: number;
  extra?: Array<{ dice: ExprSrc; type: string }>;
}

/** 「挑生物」的候选怎么筛（chooseTargets / allocate / repeatAction 共用） */
export interface TargetPick {
  /** 最多挑几个（缺省 1） */
  count?: ExprSrc;
  /** 至少挑几个（缺省 0：可以不挑） */
  min?: ExprSrc;
  /** 候选：all（所有活着的，缺省）/ enemies / allies（相对 self，含自己）/ targets（这次动作的目标） */
  from?: 'all' | 'enemies' | 'allies' | 'targets';
  /** 离谁多少尺以内：of 缺省 self，'target' = 当前目标；没有地图时不筛，问人时在选项里注明 */
  within?: { ft: ExprSrc; of?: 'self' | 'target' };
  /** 额外条件，表达式里 target = 候选 */
  filter?: ExprSrc;
  /** 排除：self、target（当前目标） */
  exclude?: Array<'self' | 'target'>;
}

export type Node =
  | { kind: 'attack'; bonus?: ExprSrc; attack?: Partial<AttackInfo>; critRange?: ExprSrc; onHit?: Node[]; onMiss?: Node[] }
  /** ability 写成数组 = 由目标选择（引擎替目标选加值高的那个，例如擒抱：力量或敏捷）；to: 'attacker' = 迫使攻击者豁免（庇护术、不破威仪） */
  /** ignoreCover：目标不能从半身 / 四分之三掩护得到好处（圣火术）；地图自动算掩护时敏捷豁免才看它 */
  | { kind: 'save'; to?: NodeTarget; ability: Ability | Ability[]; dc: ExprSrc; onFail?: Node[]; onSuccess?: Node[]; ignoreCover?: boolean }
  | { kind: 'check'; ability: Ability; skill?: string; dc: ExprSrc; onFail?: Node[]; onSuccess?: Node[] }
  /**
   * **对抗检定**：自己掷 ability（skill）检定，目标掷 vs 里的（写数组 = 目标挑加值高的），自己高于对方才算赢（打平算没赢）。
   * 潇洒气质「魅力（游说）对抗洞悉」、诡术「欺瞒对抗察觉」用它
   */
  | { kind: 'contest'; ability: Ability; skill?: string; vs: { ability: Ability | Ability[]; skill?: string | string[] }; onWin?: Node[]; onLose?: Node[] }
  /**
   * **把目标的信息念出来**（日志里列一行）：猎手感知、料敌机先这类「得知目标的抗性 / 免疫 / 易伤」。
   * what 缺省 = 抗性、伤害免疫、易伤、状态免疫
   */
  | { kind: 'reveal'; what?: Array<'resist' | 'immune' | 'vuln' | 'conditionImmune' | 'ac' | 'hp' | 'saves' | 'speed' | 'level'> }
  | {
      kind: 'damage'; dice?: ExprSrc; type?: string; id?: string; ref?: string; scale?: number; to?: NodeTarget;
      /** 这次伤害无视目标的抗性（不减半；易伤也不翻倍） */
      ignoreResist?: boolean;
      /** 这次伤害无视目标的免疫 */
      ignoreImmunity?: boolean;
    }
  | { kind: 'addDamage'; dice: ExprSrc; type: string; ignoreResist?: boolean; ignoreImmunity?: boolean }
  | { kind: 'heal'; amount: ExprSrc; to?: NodeTarget | 'each' }
  | { kind: 'tempHp'; amount: ExprSrc; to?: NodeTarget | 'each' }
  | {
      kind: 'applyEffect'; template?: string; inline?: EffectTemplate; name?: string; to?: NodeTarget | 'each';
      duration?: Duration; link?: boolean; potency?: ExprSrc; state?: Record<string, ExprSrc>;
      /** 在区域的 do 里用：离开这个区域（或区域消失）就结束（蛛网术的束缚「直到离开蛛网」） */
      whileInZone?: boolean;
    }
  /** match.implies：带着这个状态的效应（连隐含的：恐惧术的效应隐含恐慌）都移除（意念守护「结束魅惑或恐慌」） */
  | {
      kind: 'removeEffect'; match: { key?: string; name?: string; tag?: string; implies?: string }; from?: NodeTarget;
      /** 按等级累加的效应（力竭）只降几级，降到 0 才移除（「减少一级力竭」写 levels: '1'） */
      levels?: ExprSrc;
    }
  /**
   * **恢复已用的法术位**（秘法回复、振奋魔法、魔力回流）：level = 正好这一环；max = 不超过这一环（几环都用过时让人挑）；n 个（缺省 1）。
   * to 缺省 self。没有用过的就在日志里说一声
   */
  | { kind: 'restoreSlot'; level?: ExprSrc; max?: ExprSrc; n?: ExprSrc; to?: NodeTarget }
  /**
   * **把效应转给另一个生物**（脆弱诅咒「目标死了转给新目标」、巫咒大师）：from（缺省 target）身上符合 match 的效应改由 to 承受，
   * 剩余持续时间、来源、state 都不变。to 缺省让人挑（chooseTargets 的 within / from 那套筛法写在 pick 里）
   */
  | { kind: 'transferEffect'; match: { key?: string; name?: string; tag?: string }; from?: NodeTarget; to?: NodeTarget; pick?: TargetPick & { prompt?: string } }
  | { kind: 'extendEffect'; template: string }
  /** 结束施法者自己的专注（「目标挣脱 → 法术结束」这类；一个目标摆脱就结束的写法，不要靠移除效应自动触发） */
  | { kind: 'endConcentration' }
  /**
   * **临时授予一个动作**（免法术位施放、篡改后的法术副本、临时武器…）：
   * - `from`：从某个条目键复制动作（`XPHB:spell:火球术#cast`），可以再用 `cost` / `activation` 改写；
   * - `action`：直接写动作 JSON（和 `from` 二选一）。
   * 授予的条目挂在 `key` 下（缺省 `grant:<来源键>`）；**同 key 会盖住规则书里的同名条目** —— 这就是「覆盖」。
   * `until: 'turnEnd'` = 当前这回合结束时自动收回。
   */
  | {
      kind: 'grantAction'; key?: string; from?: string; fromVar?: string; action?: Action; name?: string; text?: string;
      cost?: Cost[]; activation?: 'action' | 'bonus' | 'reaction' | 'free' | 'none'; targeting?: Targeting; until?: 'turnEnd';
    }
  /** 收回一条临时授予的条目 */
  | { kind: 'removeGrant'; key: string }
  /**
   * **改正在施展的那道法术**（只能在 `spellCast` 的窗口里用得上）：改的是这次施法的「计划书」（CastPlan），
   * 窗口关掉后引擎照它结算 —— 所以「先掷豁免、失败了才打断 / 才改」这种过程式判断也能写。
   * `dc` / `attackBonus` 是覆盖值（可以写表达式）；`cancel` 等价于窗口里的 `modify: [{ op: 'cancel' }]`。
   */
  | {
      kind: 'modifyCast'; cancel?: boolean; refundSlot?: boolean;
      /** 这次施法的有效环阶加几（孪生法术、分裂惑控：多一个目标 = 按高一环算）；不多花法术位 */
      slotDelta?: ExprSrc;
      dc?: ExprSrc; attackBonus?: ExprSrc; damageType?: string; note?: string;
      /** 这次不用专注（持续时间照旧） */
      noConcentration?: boolean;
      /** 持续时间乘几（延效法术写 2；最长 24 小时） */
      durationMult?: ExprSrc;
    }
  /**
   * **在触发这个窗口的那次动作上做记号**（动作实例的 marks），`action.marks.<name>` 读。
   * 「每次施法 / 每次攻击只能一次」用它；value 缺省 true。
   */
  | { kind: 'mark'; name: string; value?: ExprSrc }
  /**
   * **改跑那次攻击 / 豁免的另一支**：只能在 attackMissed、saveSucceeded、saveFailed 窗口里用。
   * branch = onHit / onMiss / onFail / onSuccess；damageOnly = 只取那一支的伤害（不带其他效果）；scale = 伤害倍数；
   * ifNoDamage = 实际跑的那一支本来没有伤害才执行（强力戏法：豁免成功本来就减半的法术不管）。
   */
  | { kind: 'runBranch'; branch: 'onHit' | 'onMiss' | 'onFail' | 'onSuccess'; damageOnly?: boolean; scale?: number; ifNoDamage?: boolean }
  /** **退还**触发这个窗口的那次动作花掉的法术位（what: 'slot'）或资源（what: 'resource'，id 缺省 = 它花的第一种资源） */
  | { kind: 'refund'; what: 'slot' | 'resource'; id?: string }
  /**
   * **花生命骰**：to（缺省 self）花 n 颗生命骰（先花面数大的），roll 缺省 true = 掷出来，点数合计放进 `vars.<var>`（缺省 hd），
   * 面数放进 `vars.<var>Die`。医疗师「目标花一颗生命骰，你掷」、塑能 / 死灵专家这类用它；没有生命骰了 = 0，日志里说一声
   */
  | { kind: 'hitDie'; n?: ExprSrc; to?: NodeTarget; var?: string; roll?: boolean }
  /** 让某人的一项资源恢复 n 次（缺省 1，不超过上限）：给别人英雄激励（resource: '英雄激励'）、恢复气 / 术法点…… */
  | { kind: 'restore'; resource: string; n?: ExprSrc; to?: NodeTarget | 'each' }
  /**
   * **稳定伤势**：0 生命值、还没死的人不再做死亡豁免（协助动作 + 医药检定、治疗术以外的稳定手段）。to 缺省 target。
   * 稳定之后开 `stabilized` 窗口（after，actor = 稳定别人的人，target = 被稳定的）：奥法殡葬师「晓亡之理」这类看它
   */
  | { kind: 'stabilize'; to?: NodeTarget }
  /**
   * **让人挑生物**（菜单选择）：从候选里挑 min～count 个，对每个执行 do（do 里 target = 挑中的那个）。
   * 横扫攻击「5 尺内另一个生物」、风暴之心「10 尺内你选择的生物」、巩固法术「法术的目标之一」用它。
   * 候选的筛法见 `TargetPick`；`addTo: 'cast'` = 把挑中的加进这次施法的目标（spellCast before 窗口里：孪生法术这类）；
   * `addTo: 'spare'` = 挑中的不受这次施法影响：豁免自动成功，成功本该受一半伤害的改为不受伤害（法术塑形，配 `from: 'targets'`）。
   */
  | ({ kind: 'chooseTargets'; prompt: string; do?: Node[]; addTo?: 'cast' | 'spare'; var?: string } & TargetPick)
  /**
   * **分配点数**：总共 total 点，按候选逐个问给多少（每个最多 maxEach），对分到点数的执行 do，
   * 分到的数在 `vars.<var>` 里（维持生命「分配治疗」、鼓舞斩「分配临时生命值」）。候选的筛法同 chooseTargets。
   */
  | ({ kind: 'allocate'; prompt: string; total: ExprSrc; maxEach?: ExprSrc; var: string; do: Node[] } & TargetPick)
  /**
   * **改这次伤害的类型**：在命中窗口 / 受伤窗口里改正在结算的伤害包（和它第一项同类型的部分都改）；
   * 在施法窗口里改这次施法的伤害类型。value 是类型名，或 `vars.x` 这类表达式（前面 choose 选的）。
   */
  | { kind: 'retype'; value: string }
  /** **去掉正在结算的伤害包里某一项的几颗骰子**（诡诈打击「放弃若干偷袭骰换效果」）：from = 那一项的来源名里含这几个字 */
  | { kind: 'trimDamage'; from: string; dice: ExprSrc }
  /**
   * **对另一个目标再执行一次这次动作**（不再付代价）：繁彩球跳到新目标、灭族者用同一把武器再攻击一次。
   * 候选的筛法同 chooseTargets（缺省：不含 self 和当前目标）。
   */
  | ({ kind: 'repeatAction'; prompt: string } & TargetPick)
  | { kind: 'resource'; id: string; delta: ExprSrc }
  | { kind: 'economy'; action?: number; bonus?: number; reaction?: number; attacks?: number; move?: ExprSrc }
  /** var：把选中项的 value（没写就是 label）放进 `vars.<var>`，后面的节点可以用（伤害类型 `type: 'vars.elem'`） */
  /**
   * var：把选中项的 value（没写就是 label）放进 `vars.<var>`，后面的节点可以用（伤害类型 `type: 'vars.elem'`）。
   * `pool`：选项不写死，**由引擎按这个池子现算**（现在支持 `ownSpells` = 参与者自己身上带施法动作的法术键，
   * 战地施法者那种「从我的法术里挑一道」用它）；选项的 value 就是法术键，配合 `grantAction.fromVar` / `castFrom` 施展。
   * `castTime` / `singleTarget`：把池子筛到「施法时间是某个动作」和「只打一个生物」的法术
   * （战地施法者要求「施法时间为动作、且只把那个生物当唯一目标」）。
   */
  | {
      kind: 'choose'; prompt: string; options?: Array<{ label: string; do?: Node[]; when?: ExprSrc; value?: string }>;
      pool?: {
        /**
         * ownSpells / ownCantrips：自己会的法术 / 戏法；spells：规则书里所有法术（巫术帽「从法师法术列表里挑一道」，配 list）；
         * attacks：自己的武器攻击（选项的 value 是 `weapon:<id>`，交给 castFrom 跑：借机攻击、反应反击）
         */
        from: 'ownSpells' | 'ownCantrips' | 'spells' | 'attacks'; maxLevel?: ExprSrc; minLevel?: ExprSrc;
        /** attacks：只要近战 / 远程的 */
        melee?: boolean; ranged?: boolean;
        /** attacks：只要拿在手上的（AttackRow.held 不是 false；借机攻击来不及拔武器） */
        held?: boolean;
        /** attacks：再加一项「徒手打击」（自己带的，如武僧武艺；没有就用规则书 core.unarmedStrike）。借机攻击用 */
        unarmed?: boolean;
        castTime?: 'action' | 'bonus' | 'reaction'; singleTarget?: boolean;
        /** 只要某个学派的（中文名：预言、塑能…） / 只要在某个职业法术列表里的 */
        school?: string; list?: string;
      };
      count?: ExprSrc; var?: string;
    }
  /**
   * **直接施展**前面挑中的那个动作（`fromVar` / `from`），打完不留任何东西 ——
   * 「用一道法术代替借机攻击」这类：反应已经付过了，这里只借那道法术的结算。
   * `to`：这次只对谁生效（默认用当前目标 / 攻击者）。
   */
  | {
      kind: 'castFrom'; fromVar?: string; from?: string; to?: 'target' | 'attacker' | 'self' | 'each';
      cost?: Cost[]; activation?: 'action' | 'bonus' | 'reaction' | 'free' | 'none';
      /**
       * 这一次借来的动作自带的修正（应答之剑：这次攻击带优势、无视抗性）：
       * 结算前给自己挂上这个效应，结算完摘掉 —— 和普通效应一样走事件，撤销 / 重放照常
       */
      with?: EffectTemplate;
    }
  /** 让人选一个数（圣疗用多少点），结果放进 `vars.<var>` 给后面的节点用 */
  | { kind: 'number'; prompt: string; var: string; min?: ExprSrc; max: ExprSrc; default?: ExprSrc }
  | { kind: 'if'; when: ExprSrc; then?: Node[]; else?: Node[] }
  | { kind: 'forEach'; in: 'targets' | 'area'; do: Node[] }
  | { kind: 'repeat'; n: ExprSrc; do: Node[] }
  /**
   * 推离 / 拉近：有地图就真的移动目标的棋子（直线，碰到别的棋子停下）；传送还是提示人手动拖。
   * walk = **让某人现在走一段**（灵感织衣「盟友用反应移动」、推击剑舞「命中后你移动 5 尺」）：
   * 给 to（缺省 target）一笔这个回合内有效的免费移动，不花他自己的移动力；provoke: false = 这段不引借机攻击。
   */
  | { kind: 'move'; mode: 'push' | 'pull' | 'teleport' | 'walk'; ft: ExprSrc; to?: NodeTarget; provoke?: boolean }
  /**
   * 在地图上留下一个持续的区域（法术选的范围那些格子）。生物进入、在里面开始 / 结束回合时，对它执行 do
   * （self = 施法者，target = 那个生物）。随专注结束；没有专注的写 rounds。
   * - on 还能写 `create`（区域放下时已经在里面的；区域挪过来压到人算 enter）、`leave`（离开）、`move`（在里面每移动 5 尺，含走进来那一步）；
   * - `while`：待在里面就有的效果（只放 applyEffect），进来时挂上、离开 / 区域消失时自动摘掉，不受 oncePerTurn 限制；
   * - `difficult`：困难地形（走进这些格子每格多花 5 尺移动力）；
   * - `fully`：棋子占的每一格都在区域里才算在里面（原文「完全位于」），缺省占到一格就算；
   * - `withEffect`：随施放者自己身上的这个效应（名字或键）一起结束 —— 不靠专注的光环（精魂图腾「失能时提前结束」：效应上写 endsOn，区域跟着走）。
   */
  | {
      kind: 'zone'; name?: string; on?: ZoneWhen[]; do?: Node[]; while?: Node[]; withEffect?: string;
      affects?: 'all' | 'enemies' | 'allies'; oncePerTurn?: boolean; rounds?: number; difficult?: boolean; fully?: boolean;
      /** 区域自带的光照：magicDark = 魔法黑暗（黑暗术）、bright / dim = 照亮（昼明术）、dark = 普通黑暗。地图开着视线时引擎按它判断看不看得见 */
      light?: ZoneLight;
    }
  /**
   * 把自己之前放下的区域挪到这次动作选的范围（月华之光「移动光柱」、炽焰法球、匕首之云）。
   * 缺省挪同一条目（同一道法术）放下的；`key` 指定别的条目。挪过来压到的人算「进入」，挪走后不在里面的算「离开」。
   */
  | { kind: 'moveZone'; key?: string }
  /**
   * 召唤一个参战生物（召唤术、原初伴侣、魔宠）：与召唤者同控制者、同阵营，先攻紧贴在召唤者后面；
   * link != false 时随本次动作的专注 / 效应结束而消失；
   * link == false（独立存续）时按 `group` 顶替：同组的新召唤会顶掉旧的，缺省是本次动作（同一道法术再施展一次 = 换一只）。
   */
  | {
      kind: 'summon'; name: string; size?: string; type?: string; creatureType?: string;
      ac?: ExprSrc; hp?: ExprSrc; speed?: ExprSrc; pb?: ExprSrc;
      score?: Partial<Record<Ability, ExprSrc>>;
      resist?: string[]; immune?: string[]; conditionImmune?: string[];
      attacksPerAction?: ExprSrc; attacks?: SummonAttackSpec[];
      actions?: Action[]; triggers?: Trigger[]; rollMods?: RollMod[];
      notes?: Array<{ group: string; name: string; text: string } | string>;
      count?: ExprSrc; link?: boolean; group?: string;
    }
  | { kind: 'note'; text: string }
  /**
   * **掷表**（狂野魔法浪涌、困惑术、虫群孳生的方向）：掷 dice，落在哪一行（min～max，max 缺省 = min）就执行那一行的 do，
   * 日志里写那一行的 text。掷出的数在 `vars.<var>`（缺省 roll）
   */
  | { kind: 'table'; dice: ExprSrc; rows: Array<{ min: number; max?: number; text?: string; do?: Node[] }>; label?: string; var?: string }
  /** 在窗口里改正在结算的东西（反应动作的 root、触发器的 do 里用）：值在当前作用域里求（能用 slot.level），带骰子的当场掷 */
  | { kind: 'modify'; modify: Modify[] };

/** attacker = 窗口的发起者（攻击者、伤害来源）；each = 这次动作选中的每一个目标（多目标治疗 / 临时生命值） */
export type NodeTarget = 'target' | 'self' | 'attacker' | 'each';

export type ZoneWhen = 'enter' | 'turnStart' | 'turnEnd' | 'create' | 'leave' | 'move';

/** 地图上持续存在的区域（法术留下的、DM 画的） */
export interface Zone {
  id: string;
  name: string;
  /** 占的格子 "x,y" */
  cells: string[];
  /** 画图用的形状（地图的像素坐标，引擎不读） */
  tpl?: Record<string, unknown>;
  /** 施法者；DM 画的 = null */
  source: Id | null;
  entryKey: string;
  on: ZoneWhen[];
  do: Node[];
  /** 待在里面就有的效果（applyEffect，挂上的效应标了 zone，离开就摘） */
  while?: Node[];
  /** 施放时 choose / number 选出来的值（区域里的表达式用 vars.x） */
  vars?: Record<string, number | string>;
  /** 困难地形 */
  difficult?: boolean;
  /** 区域自带的光照（见 zone 节点的 light） */
  light?: ZoneLight;
  /** 完全位于才算在里面 */
  fully?: boolean;
  affects: 'all' | 'enemies' | 'allies';
  /** 同一个生物每回合最多受一次（进入 + 回合开始 / 结束合起来算） */
  oncePerTurn: boolean;
  /** 每次生效前问 DM */
  confirm: boolean;
  /** 随这个效应结束（专注，或 zone 节点 withEffect 指的那个） */
  link: EffectId | null;
  /** 到第几轮开始时消失（null = 一直在，等人删） */
  untilRound: number | null;
  /** 施放时的环阶（区域里的表达式用 slot.level） */
  slot?: number;
  /** 这回合已经受过影响的：参与者 → 回合标记 */
  hits: Record<Id, string>;
  /**
   * 放出这块区域的那次施法上的记号（动作实例的 marks）：区域之后每次生效都还是同一次施法，
   * 「每次施法只一次」的东西（强效塑能）不能每回合再来一遍。
   */
  marks?: Record<string, unknown>;
}

/** 一个规则条目（官方条目的动态层 / 状态 / 通用动作 / 精通 / 房规） */
export interface Entry {
  name?: string;
  text?: string;
  /** 全局条目：对所有参与者生效（武器精通、核心规则里的可选规则） */
  global?: boolean;
  actions?: Action[];
  triggers?: Trigger[];
  rollMods?: RollMod[];
  auras?: Aura[];
  effects?: Record<string, EffectTemplate>;
  /**
   * 条目自己声明的次数池（和人物卡那边的写法一样）：带上这条能力的人进战斗时并进他的资源池，
   * `cost: [{ resource: '<id>' }]` 才能花。上限 `formula` 用战斗里的作用域求值（`pb`、`level` 之类）。
   */
  resources?: Array<{ id: string; name?: string; formula: ExprSrc; recovery: 'short' | 'long' }>;
  automation?: 'full' | 'partial' | 'manual';
  tags?: string[];
  /**
   * 荒野形态的规则改写：持有这条能力的德鲁伊变形后生效。
   * acBase + acAbility = 形态 AC 至少是这么多（结社形态：13 + 感知调整值）；
   * spells = 变形期间还能施展的法术（名字），'all' = 都能（兽形施法）；
   * crDivisor = 能变的野兽最高挑战等级 = 德鲁伊等级 ÷ 它（结社形态 3）；tempHpMult = 变形时临时生命值是德鲁伊等级的几倍（只给选形态的界面显示用，
   * 实际给多少写在荒野形态那条的数据里）
   */
  wildShape?: { acBase?: number; acAbility?: Ability; spells?: string[] | 'all'; crDivisor?: number; tempHpMult?: number };
}

/* ============================================================================
 * 运行时对象
 * ========================================================================== */

export interface AttackRow {
  id: string;
  name: string;
  bonus: number;
  damage: string;
  damageType: string;
  melee: boolean;
  ranged: boolean;
  finesse: boolean;
  reach?: boolean;
  ability: Ability;
  mastery?: string | null;
  range?: number;
  /** 远射程（劣势也能打到的最远距离） */
  long?: number;
  /** 命中时另外的伤害（怪物的「外加 5 (2d4) 火焰伤害」） */
  extra?: Array<{ dice: string; type: string }>;
  /**
   * 拿在手上（人物卡装备槽：右手 / 左手 / 双手）。false = 在背包里：攻击动作里可以顺手拔出来打（2024 规则），
   * 但借机攻击这种反应来不及拔，触及范围也不算它。没写（怪物、测试）= 在手上
   */
  held?: boolean;
  /** 武器词条（中文，见 AttackInfo.props） */
  props?: string[];
  magic?: boolean;
  /** 人物卡上那件装备的 id（equipment[i].id）：战斗里拔出 / 收起写回卡时按它找 */
  item?: string;
}

/** 静态数值快照（PC 来自人物卡管线，怪物来自数据卡，测试里手搓） */
export interface CombatantView {
  name: string;
  size: string;
  type: string;
  ac: number;
  hpMax: number;
  /** 荒野形态：角色卡上勾选的「已知形态」（战斗里的形态选择器优先列这些） */
  knownForms?: string[];
  /** 免法术位施放的指定法术（魔法学徒等）：引擎自动为其生成消耗对应资源的免法术位动作，不占每回合 1 法术位上限 */
  freeSpells?: Array<{ spell: string; resource: string; label?: string }>;
  speed: number;
  /** 感官（尺）：黑暗视觉、盲视、震颤感知、真实视觉、魔鬼视界。地图开着视线时引擎按它判断黑暗里看不看得见 */
  senses?: Senses;
  /** 步行以外的速度（fly / climb / swim / burrow → 尺）。现在只给人看，移动规则还是按步行速度算 */
  speeds?: Record<string, number>;
  pb: number;
  level: number;
  levels: Record<string, number>;
  score: Record<Ability, number>;
  mod: Record<Ability, number>;
  save: Record<Ability, number>;
  skill: Record<string, number>;
  /**
   * 熟练项（人物卡给的；怪物、手搓的没有 → 按总值推：总值 ≥ 调整值 + 熟练加值就算熟练）。
   * roll.proficient / roll.expertise 读它（可靠才能「熟练的技能检定」）
   */
  prof?: { skills: string[]; saves: Ability[]; expertise: string[] };
  initiative: number;
  spell: { dc: number; atk: number; mod: number; ability: Ability } | null;
  resist: string[];
  immune: string[];
  vuln: string[];
  conditionImmune: string[];
  attacks: AttackRow[];
  attacksPerAction: number;
  /** 这个参与者拥有的规则条目键（特性、专长、种族、已准备法术…） */
  sources: string[];
  resources: Record<string, number>;
  /** 资源 id → 显示名（界面用；引擎只认 id） */
  resourceNames: Record<string, string>;
  slots: Record<number, number>;
  /** 职业等级表当前行（`classTable('偷袭')` → '3d6'） */
  classTable: Record<string, string | number>;
  wearing: string[];
  /** 参与者自带的规则条目（怪物的数据卡解析出来的动作、触发器）：键 → 条目，sources 里照常列这些键 */
  entries?: Record<string, Entry>;
  /** 引擎不处理、要人看着办的能力原文（怪物的特性、施法、附带效果）：只给界面显示 */
  notes?: Array<{ group: string; name: string; text: string }>;
  /** 棋子 / 先攻条立绘头像（dataURL） */
  avatar?: string;
  /** 生命骰池：骰面（6/8/10/12）→ 最大颗数 */
  hitDice?: Record<number, number>;
  /** 短休恢复规则：哪些资源恢复多少（'all' = 全恢复，数字 = 恢复几）、契约法术位环阶与数量 */
  shortRest?: { resources?: Record<string, number | 'all'>; pact?: { level: number; count: number } };
  /** 长休**不**恢复的资源（英雄激励：得别人给，睡一觉不会有；人类的「适应力」除外） */
  keepOnLongRest?: string[];
  /** PC：资源 id → 人物卡 char.resources 的键（归档写回卡时用，不用再算一遍卡） */
  sheetKeys?: Record<string, string>;
  /**
   * PC：物品资源（物品: / 物品充能: / 物品次数:）由卡上哪几件凑成，按顺序，各自占多少（数量 / 充能 / 次数）。
   * 同名的几件合成一个池（数据里花的是「物品充能:<名字>」），归档时按这里把用掉的分摊回各件。
   * item = 那件装备的 id（老卡没有 id 时空着，按名字第 nth 件找）
   */
  itemParts?: Record<string, ItemPart[]>;
}

/** 物品资源池里的一件（见 CombatantView.itemParts） */
export interface ItemPart { item?: string; name: string; nth: number; max: number }

export interface LiveState {
  hp: number;
  tempHp: number;
  deathSaves: { s: number; f: number };
  resourcesUsed: Record<string, number>;
  slotsUsed: Record<number, number>;
  /**
   * 契约环的已用里有几个是契约位（邪术师；契约位和同环普通位在 slotsUsed 里是一个池）。
   * 由 reducer 跟着 slotUsed 事件记：用掉先算契约位，恢复也先恢复契约位；短休只恢复这么多。没有 = 按「先用契约位」现算
   */
  pactUsed?: number;
  /** 已用生命骰：骰面 → 已用颗数 */
  hitDiceUsed?: Record<number, number>;
  heroicInspiration: boolean;
  /** 战斗中拔出 / 收起的武器：攻击行 id → 拿在手上没有（盖过卡上装备槽算出来的 AttackRow.held） */
  wield?: Record<string, boolean>;
  stable: boolean;
  dead: boolean;
}

export interface Economy {
  action: number;
  bonus: number;
  reaction: number;
  move: number;
  attacksLeft: number;
  slotSpellCast: boolean;
  /** 次数限制记账：key → 用掉时的 TurnKey / 轮 */
  once: Record<string, string>;
}

export interface Combatant {
  id: Id;
  kind: 'pc' | 'npc' | 'monster';
  name: string;
  controller: UserId;
  side: string;
  base: CombatantView;
  live: LiveState;
  economy: Economy;
  initiative: number | null;
  /** 召唤者 / 主人（召唤物、原初伴侣、魔宠）：先攻紧贴在召唤者后面，0 HP 时直接消失 */
  summoner?: Id;
  /** 不问我的可选触发能力（`条目键#触发 id`）：窗口里直接跳过，不弹「要使用以下能力吗」 */
  triggerOff?: string[];
  /** 链接的效应（专注法术之类）：该效应结束时本召唤物随之消失 */
  linkEffect?: EffectId;
  /**
   * 本回合（任何人的回合都算一个回合，at = TurnKey）做过什么：用过的动作（键、名字、`kind:` / `tag:` / `economy:` 开头的性质）、
   * 攻击过 / 命中过 / 伤到过的人。`self.usedThisTurn('攻击')`、`self.attackedThisTurn(target)` 读它；换了回合就作废
   */
  turnLog?: TurnLog;
  /** 能力给的一笔免费移动（move 节点 mode: walk）：这个回合内有效，移动时先花它 */
  freeMove?: { ft: number; provoke: boolean; at: TurnKey; label: string };
  /**
   * 独立存续（link: false）的召唤物属于哪一组：**同组的新召唤会顶掉旧的**，不同组各留各的。
   * 缺省是召唤它的那个动作（`条目键#动作名`），所以「同一道法术再施展一次 = 换一只」；
   * 同一效果拆成两个条目时（寻获坐骑 / 信实坐骑）在数据里写相同的 `group`。
   */
  summonGroup?: string;
}

export interface TurnLog {
  at: TurnKey;
  used: string[];
  attacked: Id[];
  hit: Id[];
  damaged: Id[];
}

export interface ActiveEffect {
  id: EffectId;
  key: string;
  name: string;
  /** 现场写的效应（场景效应 / DM 手动）没有规则条目，模板就存在实例上 */
  inline?: EffectTemplate;
  /** 变形类效应（荒野形态）附带的野兽数据卡快照：生效期间由 effectiveView 按 2024 荒野形态规则与 base 合成 */
  form?: CombatantView;
  bearer: Id;
  source: Id | null;
  origin: { kind: 'spell' | 'feature' | 'item' | 'condition' | 'mastery' | 'manual' | 'rule'; ref: string };
  appliedSeq: number;
  duration: Duration;
  timing: {
    /** 施加时轮到谁（rounds / max 按这个人的回合开始计数）；战斗外为 null */
    tickOf: Id | null;
    ticks: number;
    /** until.of 那个人在锚点之后开始了几个回合 */
    untilCount: number;
  };
  link: { concentration: EffectId } | null;
  snap: Record<string, unknown>;
  stackKey: string;
  potency: number;
  suppressed: boolean;
  state: Record<string, unknown>;
  tags: string[];
  /** 待在这个区域里才有的效应：离开 / 区域消失时结束 */
  zone?: string;
}

export interface Settings {
  automation: 'auto' | 'assist' | 'manual';
  dice: Record<string, 'engine' | 'physical' | string>;
  monsterAt0: 'dead' | 'unconscious';
  reactionTiming: 'afterResult' | 'raw';
  /** 有推测的问题是否直接按推测走（false = 一律问人） */
  useGuesses: boolean;
}

export interface RememberedAnswer {
  value: boolean;
  scope: 'turn' | 'round' | 'sticky';
  at: TurnKey;
}

export interface EncounterState {
  id: string;
  round: number | null;
  turnIndex: number;
  order: Id[];
  combatants: Record<Id, Combatant>;
  effects: Record<EffectId, ActiveEffect>;
  answers: Record<string, RememberedAnswer>;
  settings: Settings;
  seq: number;
  nextId: number;
  /** 地图上的区域（旧存档没有） */
  zones?: Record<string, Zone>;
  /** 底图本身的地形（DM 按格子刷的，不是法术区域）：difficult = 困难地形的格子 "x,y" */
  terrain?: { difficult: string[] };
  /** 墙、门、窗（DM 沿格线画的线段，见 walls.ts）；旧存档没有 */
  walls?: Record<string, Wall>;
  /**
   * **临时授予的条目**（临时动作）：`参与者 → 键 → 条目`。
   * 授予的条目会并进 `effectiveView` 的 `entries` 和 `sources`，所以动作栏、`findAction` 都直接能用；
   * **同键的授予盖住规则书里的同名条目**（这就是「用一个改过的副本覆盖原动作」）。
   */
  grants?: Record<Id, Record<string, GrantedEntry>>;
}

/** 一条临时授予的条目（`untilTurn` 不为空 = 到那个回合结束就收回） */
export interface GrantedEntry {
  entry: Entry;
  untilTurn: string | null;
}

/* ============================================================================
 * 事件与命令
 * ========================================================================== */

export interface GameEvent {
  seq: number;
  type: string;
  payload: Record<string, unknown>;
  cause: number | null;
}

export type Command =
  /** joinInitiative：战斗已经开始时，掷先攻、按数值插进先攻队列（不带 = 排到队尾，旧存档照旧）；effects：人物卡上带进来的效应（法师护甲、力竭） */
  | { type: 'addCombatant'; combatant: Combatant; joinInitiative?: boolean; effects?: ActiveEffect[] }
  | { type: 'removeCombatant'; id: Id }
  /** 战斗中改先攻顺序（拖动排序；少了的人 = 移出先攻，人还在遭遇里）。正在行动的人不能移出 */
  | { type: 'setOrder'; order: Id[] }
  /** 移出战斗（留在场景里，不轮回合）；正在行动的先结束回合 */
  | { type: 'leaveCombat'; id: Id }
  /** 战斗中把某人加进先攻（或重新排）：value 给了就用这个数，没给就掷；按数值插到对应位置，召唤物跟着走 */
  | { type: 'joinInitiative'; id: Id; value?: number }
  /** 人物卡改了（升级、换装备）：换掉参与者的数值，当前生命值和已用次数留着 */
  | { type: 'refreshCombatant'; id: Id; view: CombatantView }
  /** ids = 进战斗的人（掷先攻排序；他们的召唤物跟着进），没给 = 所有活着的（物件除外）；order = DM 直接给好的顺序（不掷先攻） */
  | { type: 'startCombat'; order?: Id[]; ids?: Id[] }
  | { type: 'nextTurn' }
  | { type: 'endCombat' }
  /** area：范围法术选的那些格子（"x,y"）和画图用的形状 —— 留下区域的法术（zone 节点）用 */
  | { type: 'useAction'; actor: Id; action: string; targets?: Id[]; slotLevel?: number; options?: Record<string, unknown>; force?: boolean; area?: { cells: string[]; tpl?: Record<string, unknown>; origin?: { x: number; y: number } } }
  | { type: 'roll'; roller: Id; kind: RollKind; ability?: Ability; skill?: string; dc?: number; label?: string }
  | { type: 'applyEffect'; to: Id; template?: string; inline?: EffectTemplate; name?: string; duration?: Duration; source?: Id | null; form?: CombatantView }
  | { type: 'removeEffect'; id: EffectId }
  /** 手动把按等级叠的效应（力竭）调到几级：0 = 去掉；到了致死的等级照样死 */
  | { type: 'setEffectLevel'; id: EffectId; level: number }
  | { type: 'adjustHp'; id: Id; delta?: number; set?: number; temp?: number }
  /** quiet：DM 暗中执行（玩家的日志里不显示这一笔；结算照常） */
  | { type: 'damage'; id: Id; amount: number; damageType: string; source?: Id | null; quiet?: boolean }
  /**
   * 群体掷骰（指令框 /save、/check）：一笔事务里每人各掷一次（要确认骰子时一个个问，不会互相挡住）。
   * 豁免带 damage 时伤害只掷一次，没过的吃全额，过了的 half ? 吃一半 : 不受伤害
   */
  | { type: 'groupRoll'; kind: 'save' | 'check'; ids: Id[]; ability: Ability; skill?: string; dc?: number; damage?: { dice: string; type: string }; half?: boolean; note?: string }
  /** 手动治疗：与法术治疗走同一条路（0 生命值时的昏迷随之结束） */
  | { type: 'heal'; id: Id; amount: number; quiet?: boolean }
  | { type: 'tempHp'; id: Id; amount: number; quiet?: boolean }
  /** 没有动态数据的法术：照样付代价（法术位、动作）、开专注、发 spellCast，效果由人处理 */
  | {
      type: 'manualCast'; actor: Id; spell: string; slotLevel?: number;
      activation?: 'action' | 'bonus' | 'reaction' | 'none'; concentration?: boolean; targets?: Id[]; force?: boolean;
    }
  /** 手动改次数：资源、某一环法术位或某一种生命骰「已用」多少 */
  | { type: 'setUsage'; id: Id; resource?: string; slot?: number; hitDie?: number; used: number; /** 和 slot 一起：used 是契约位用了几个（同环普通位不变） */ pact?: boolean }
  /** 拔出 / 收起一把武器（attack = AttackRow.id）。攻击时用不在手上的武器会自动拔出 */
  | { type: 'wield'; id: Id; attack: string; held: boolean }
  /** 花生命骰回血（1d<faces> + 体质调整值，至少 1 点） */
  | { type: 'spendHitDie'; id: Id; faces: number; count?: number }
  /** 某个可选触发能力要不要问（off = 不问、直接跳过） */
  | { type: 'setTriggerOff'; id: Id; key: string; off: boolean }
  /** 手动改动作经济（DM 裁定、规则没覆盖到的额外动作）：给的那几项改成这个数 */
  | { type: 'setEconomy'; id: Id; patch: { action?: number; bonus?: number; reaction?: number; move?: number; slotSpellCast?: boolean } }
  /** DM 调整参与者体型（微型 / 小型 / 中型 / 大型 / 巨型 / 超巨型） */
  | { type: 'setSize'; id: Id; size: string }
  | { type: 'endConcentration'; id: Id }
  /**
   * 在地图上走了 ft 尺：回合中扣移动力，不够就拒绝（force = DM 不管够不够，扣到 0 为止）。
   * path：一格一格走过的格子（含起点、终点，棋子左上角）—— 有它才检查借机攻击和进入区域
   */
  | { type: 'move'; id: Id; ft: number; force?: boolean; path?: Array<{ x: number; y: number }> }
  /** DM 在地图上画的区域（伤害 / 效果） */
  | { type: 'createZone'; zone: Pick<Zone, 'name' | 'cells' | 'tpl' | 'on' | 'do' | 'affects' | 'oncePerTurn' | 'confirm'> & { rounds?: number; while?: Node[]; difficult?: boolean; fully?: boolean; light?: ZoneLight } }
  | { type: 'removeZone'; id: string }
  /** 把区域挪到新的格子（DM；玩家只能挪自己的人放下的） */
  | { type: 'moveZone'; id: string; cells: string[]; tpl?: Record<string, unknown> }
  /**
   * DM 改一块区域：名字、困难地形、结算方式、剩几轮（rounds: null = 一直在）；
   * on / do / while 给了就整个换掉（while 换了：里面的人身上的旧效应摘掉、挂上新的）
   */
  | { type: 'editZone'; id: string; patch: { name?: string; difficult?: boolean; light?: ZoneLight | null; confirm?: boolean; oncePerTurn?: boolean; rounds?: number | null; on?: ZoneWhen[]; do?: Node[]; while?: Node[] } }
  /** DM 刷底图地形：加上 / 擦掉几格困难地形，clear = 全部擦掉 */
  | { type: 'setTerrain'; add?: string[]; remove?: string[]; clear?: boolean }
  /** DM 画 / 删墙、门、窗（坐标是格子单位），clear = 全部删掉 */
  | { type: 'setWalls'; add?: Array<{ a: [number, number]; b: [number, number]; kind: WallKind }>; remove?: string[]; clear?: boolean }
  /**
   * 开关门、上锁：by = 谁去开（要站在门边，锁着的打不开）；不给 by 是 DM 直接改。locked 只有 DM 能改（服务器把关）
   */
  | { type: 'door'; id: string; open?: boolean; locked?: boolean; by?: Id }
  | { type: 'advanceTime'; minutes: number }
  | { type: 'rest'; kind: 'short' | 'long'; ids?: Id[] }
  | { type: 'setSettings'; settings: Partial<Settings> };

export type DecisionKind = 'optionalTrigger' | 'ask' | 'choose' | 'slotLevel' | 'physicalDice' | 'targets' | 'number';

export interface DecisionOption {
  id: string;
  label: string;
  detail?: string;
  /** 同组的只能选一个（optionalTrigger：同一个人要花同一种动作经济的，比如都要花反应）。只给界面用，引擎那边本来就只付得起第一个 */
  group?: string;
}

export interface Decision {
  id: string;
  kind: DecisionKind;
  to: UserId;
  prompt: string;
  options: DecisionOption[];
  /** ask：要回答的问题 */
  questions?: Array<{ id: string; text: string; guess?: boolean; scope: string }>;
  /** number：可选范围 */
  min?: number;
  max?: number;
  /** physicalDice：要输入几颗几面骰 */
  dice?: Array<{ faces: number; count: number }>;
  /** physicalDice：是「点一下掷」的确认（true），还是实体骰（填骰面）。两种都能回答 'roll' 让引擎掷 */
  confirm?: boolean;
  multi?: boolean;
  /**
   * 这个决定是因为哪件事问的（那件事的 seq；null = 命令本身，前面没有相关的事）。给了的话，界面的「刚才发生了什么」
   * 只列和它同一串因果的事件 —— 开始战斗时一笔事务里挨个掷先攻，问到第三个人时不该把前两个人的先攻也列出来。
   */
  context?: number | null;
  default: unknown;
}

/** 一次性裁定（§15.3）：按「这笔事务里的第几次掷骰 / 第几次伤害」定位，重放时依旧能对上 */
export type OverridePatch =
  | { roll: number; outcome?: 'hit' | 'miss' | 'crit' | 'success' | 'fail'; total?: number; reason?: string }
  | { damage: number; amounts: Record<string, number>; reason?: string };

