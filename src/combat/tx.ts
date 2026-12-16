import { diceSig, type DiceRequest, type DiceSource, type RollKind } from './dice';
import { applyEvent } from './reducer';
import type { CastPlan } from './castplan';
import type { ActionInstance } from './instance';
import type { RuleBook } from './rulebook';
import type { Command, Decision, DecisionKind, EncounterState, GameEvent, Id, OverridePatch, UserId } from './types';
import { lightEnv, seesWith, sensesOf, type LightInput } from './light';
import { coverBetween, type CoverLevel } from './cover';
import { lowWalls, moveWalls } from './walls';

/**
 * 一笔事务 = 一条命令的完整结算。
 *
 * ⭐ 暂停与恢复靠**重跑**，不靠保存解释器的栈（这是对设计稿 §9.1 的修订）：
 *   结算中途需要人做决定时抛出 NeedDecision，事务作废；拿到回答后，
 *   从同一个起点、带着**已经掷出的骰面（磁带）**和**已经得到的回答**把整条命令再跑一遍。
 *   因为结算是确定的（同样的状态 + 同样的骰面 + 同样的回答 → 同样的结果），
 *   它会走到同一个决定点，拿到回答，继续往下。
 *
 * 这样做的好处：
 *   - 要存的只有「命令 + 磁带 + 回答」，天然可序列化（刷新页面、断线重连都不丢）；
 *   - 实体骰输入 = 一种决定（回答就是骰面），不需要特殊流程；
 *   - DM 事后改结果（§15.3）= 带着修改把这笔事务重跑一遍，和这里是同一套机制；
 *   - 撤销 = 丢掉若干笔事务，从起点重跑剩下的。
 */

export class NeedDecision {
  constructor(
    readonly decision: Decision,
    /** 停下来之前已经发生的事（给界面预览：玩家要看到攻击总值才决定用不用护盾术） */
    readonly preview: GameEvent[],
  ) {}
}

export class Rejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Rejected';
  }
}

export interface AnswerRecord {
  kind: DecisionKind;
  value: unknown;
}

export interface TapeEntry {
  sig: string;
  faces: number[][];
  source: string;
  /** 掷的时候这笔事务已经有几条事件（界面上找「这次掷骰对应哪一行日志」用；不影响重放） */
  ev?: number;
  /** 暗骰：别人看到的 3D 骰子不显示点数（只影响显示） */
  dark?: boolean;
  /** 谁掷的（控制者：PC 是参与者 id，怪物是 dm）。旧存档没有 */
  user?: UserId;
  /**
   * 事后重骰过的骰子（英雄激励 / DM 强制）：faces 里已经是新点数，这里记原来的和是谁重骰的。
   * 重骰是**原地换点数**、规格不变，所以重放时后面的骰子照旧对得上（豁免重骰了还是没过，伤害骰不会跟着变）。
   * by: 'heroic' 的，这笔事务结算完时扣掉 who 的英雄激励（每次重放都一样扣，撤销这笔就一起撤）
   */
  rerolls?: Array<{ term: number; face: number; from: number; to: number; by: 'heroic' | 'dm'; who?: Id }>;
}

export interface TxInput {
  cmd: Command;
  by: UserId;
  tape: TapeEntry[];
  answers: Record<string, AnswerRecord>;
  overrides: OverridePatch[];
  /** 发起这笔操作时地图上的棋子（格子坐标 + 占几格）。重放时用它，不用现在的位置 */
  positions?: Positions;
  /** 斜走规则（发起时的设置；没有 = 每格 5 尺） */
  diagonal?: Diagonal;
  /** 地图开着「按视线遮挡」（发起时的设置）：能不能看见按墙自动判断，不再问人 */
  vision?: true;
  /** 发起时地图的光照（开着视线、环境不是明亮时才有） */
  light?: LightInput;
  /** 地图开着「自动算掩护」（发起时的设置）：攻击、敏捷豁免按墙和生物算掩护 */
  cover?: true;
  /**
   * 这一笔是「重放」过的：这些控制者（'all' = 所有人）关掉的可选能力（「不问我」）照样问。
   * 一直留在这笔事务上 —— 以后撤销 / 读档重跑它时，问的东西得和当时一样多，回答才对得上号。
   */
  reask?: 'all' | UserId[];
  /**
   * 重放进行中：上一次的骰面和回答。只在重放还没结束（等着人回答）时有，结束后只留 reask。
   * 规则：可选能力重新问；别的回答、骰面照旧用上一次的 —— 直到这次选的和上次不一样，
   * 从那里往后结算可能走到别的路上去（比如命中变成重击），之后的骰子全部重新掷、问题重新问。
   */
  redo?: { tape: TapeEntry[]; answers: Record<string, AnswerRecord>; reask?: 'all' | UserId[] };
}

/** 棋子位置：x / y 是格子坐标，s = 占几格，z = 离地高度（尺，飞着 / 悬在空中；没有 = 在地面） */
export type Positions = Record<string, { x: number; y: number; s: number; z?: number }>;
/** 斜着走一格算多远：'5' = 2024 规则，每格 5 尺；'5-10-5' = 交替 5 尺、10 尺（DMG 可选规则） */
/** 斜向怎么算：每格 5 尺 / 交替 5、10 尺；free = 自由移动（棋子不吸附格子，按直线量） */
export type Diagonal = '5' | '5-10-5' | 'free';

/** 空间查询（地图实现它；没有地图时为 null，相关问题走询问或推测） */
export interface Spatial {
  distance(a: string, b: string): number | null;
  alliesWithin(of: string, ft: number, allyOf: string, exclude: string[]): string[] | null;
  canSee(a: string, b: string): boolean | null;
  /** from（参与者，或范围效果原点的格子坐标）对 to 的掩护；没开自动掩护、不在地图上 → null（不算） */
  cover?(from: string | { x: number; y: number }, to: string): CoverLevel | null;
}

export interface EngineCtx {
  rules: RuleBook;
  /** 某个用户用哪个骰子来源（按人设置，§6.1） */
  diceFor(user: UserId): DiceSource;
  spatial?: Spatial | null;
  /** 地图上现在的棋子位置（有地图时）；发起新操作时拍一张快照存进 TxInput */
  positions?: () => Positions | null;
  diagonal?: () => Diagonal;
  /** 地图开没开「按视线遮挡」 */
  vision?: () => boolean;
  /** 地图现在的光照（环境明亮 → null） */
  light?: () => LightInput | null;
  /** 地图开没开「自动算掩护」 */
  cover?: () => boolean;
}

type PostEmit = (tx: Tx, ev: GameEvent) => void;
let postEmit: PostEmit | null = null;
/** 事件发出后的钩子（效应的 endsOn 在这里检查）。由引擎入口注册 */
export function setPostEmit(fn: PostEmit): void { postEmit = fn; }

export interface QAnswer {
  value: boolean;
  scope: string;
}

export class Tx {
  readonly events: GameEvent[] = [];
  readonly tapeOut: TapeEntry[] = [];
  /** 这笔事务里问到并得到回答的问题 */
  readonly qAnswers = new Map<string, QAnswer>();
  /** 这一趟实际用到的回答（按这一趟的决定编号）。重放结束后它就是这笔事务的回答 */
  readonly answersOut: Record<string, AnswerRecord> = {};
  private tapeIdx = 0;
  private decIdx = 0;
  private diverged = false;
  /** 重放：上一次的回答用到第几个了；已经和上一次走岔了（之后不再沿用上一次的骰面和回答） */
  private oldIdx = 0;
  private redoOff = false;
  private depth = 0;
  /** 第几次 D20 检定 / 第几次伤害结算 —— 一次性裁定按它定位 */
  rollIdx = 0;
  damageIdx = 0;
  /** 这一趟里每一次施法的计划书（CastPlan），按 actionUsed 的 seq 索引 */
  casts = new Map<number, CastPlan>();
  /** 当前正开着的窗口属于哪次施法（窗口里的能力改的就是它） */
  windowPlan: CastPlan | null = null;
  /** 正在结算的动作实例（栈：反应动作压在触发它的那次上面）。见 instance.ts */
  actions: ActionInstance[] = [];

  constructor(
    readonly state: EncounterState,
    readonly input: TxInput,
    readonly ctx: EngineCtx,
  ) {}

  get rules(): RuleBook { return this.ctx.rules; }

  private sp: Spatial | null | undefined;
  private posLive: Positions | null | undefined;
  /** 这笔事务里的棋子位置：起点是发起时的快照（不改输入），引擎移动棋子时跟着改 */
  get pos(): Positions | null {
    if (this.posLive === undefined) this.posLive = this.input.positions ? structuredClone(this.input.positions) : null;
    return this.posLive;
  }
  /** 空间查询：这笔操作记了棋子位置就按位置算，否则用 ctx 给的（没有就是 null → 问人） */
  get spatial(): Spatial | null {
    if (this.sp === undefined) this.sp = this.pos ? gridSpatial(this.pos, this.state, this.input.diagonal, !!this.input.vision, this.input.light, !!this.input.cover) : this.ctx.spatial ?? null;
    return this.sp;
  }

  emit(type: string, payload: Record<string, unknown>, cause: number | null = null): number {
    const ev: GameEvent = { seq: this.state.seq + 1, type, payload, cause };
    applyEvent(this.state, ev);
    this.events.push(ev);
    if (postEmit && this.depth < 8) {
      this.depth++;
      try { postEmit(this, ev); } finally { this.depth--; }
    }
    return ev.seq;
  }

  /**
   * 掷骰。先看磁带：同一位置、同一规格就复用。
   * 一旦有一格对不上（事后改结果导致结算路径变了），从这里往后全部重新掷 ——
   * 宁可重掷，也不能把一颗 d6 的结果塞给 d20。
   */
  roll(reqs: DiceRequest[], user: UserId, purpose: string, kind: RollKind = 'other'): number[][] {
    const sig = diceSig(reqs);
    const idx = this.tapeIdx++;
    const rec = this.input.tape[idx];
    if (!this.diverged && rec && rec.sig === sig) {
      // 回答进来的骰面（确认掷骰、实体骰）补上位置
      this.tapeOut[idx] = rec.ev == null ? { ...rec, ev: this.events.length } : rec;
      return rec.faces;
    }
    if (rec) this.diverged = true;
    // 重放：还没走岔时沿用上一次的骰面；规格对不上 = 走到别的路上了
    const old = !rec && this.input.redo && !this.redoOff ? this.input.redo.tape[idx] : undefined;
    if (old && old.sig === sig) {
      this.tapeOut[idx] = { ...old, ev: this.events.length };
      return old.faces;
    }
    if (this.input.redo) this.redoOff = true;
    const src = this.ctx.diceFor(user);
    const faces = src.roll(reqs, purpose, kind);
    if (faces === null) {
      const confirm = src.id === 'confirm';
      throw new NeedDecision({
        id: `dice:${idx}`,
        kind: 'physicalDice',
        to: user,
        confirm,
        prompt: confirm ? `${purpose}（${sig}）` : `请输入骰子结果：${purpose}（${sig}）`,
        options: [],
        dice: reqs,
        default: null,
      }, this.events.slice());
    }
    this.tapeOut[idx] = { sig, faces, source: src.id, ev: this.events.length, user };
    return faces;
  }

  /** 需要人做决定。已经有回答（重跑时）就直接返回；没有就暂停整笔事务 */
  decide(d: Omit<Decision, 'id'>): unknown {
    const id = `d${this.decIdx++}`;
    const rec = this.input.answers[id];
    const redo = this.input.redo;
    if (redo && !this.redoOff) {
      const oldAt = () => redo.answers[`d${this.oldIdx}`];
      if (d.kind === 'optionalTrigger' && this.reasks(d.to)) {
        // 可选能力：重新问。上一次同一位置也问过的话，和那次比一比 —— 选得不一样就是走岔了
        const old = oldAt()?.kind === 'optionalTrigger' ? oldAt() : undefined;
        if (old) this.oldIdx++;
        if (!rec || rec.kind !== d.kind) throw new NeedDecision({ ...d, id }, this.events.slice());
        const same = old ? JSON.stringify(old.value) === JSON.stringify(rec.value) : !(Array.isArray(rec.value) && rec.value.length);
        if (!same) this.redoOff = true;
        this.answersOut[id] = rec;
        return rec.value;
      }
      // 别的决定：沿用上一次的（上一次多问的可选能力跳过去）
      while (oldAt() && oldAt().kind === 'optionalTrigger' && d.kind !== 'optionalTrigger') this.oldIdx++;
      const old = oldAt();
      if (old && old.kind === d.kind) {
        this.oldIdx++;
        this.answersOut[id] = old;
        return old.value;
      }
      this.redoOff = true;
    }
    if (rec && rec.kind === d.kind) {
      this.answersOut[id] = rec;
      return rec.value;
    }
    throw new NeedDecision({ ...d, id }, this.events.slice());
  }

  /** 这笔事务是重放的、而且要重新问这个控制者关掉的可选能力 */
  reasks(controller: UserId): boolean {
    const r = this.input.reask;
    return r === 'all' || (Array.isArray(r) && r.includes(controller));
  }

  nextId(prefix = 'e'): string {
    return `${prefix}${this.state.nextId++}`;
  }

  turnKey(): string {
    return `${this.state.round ?? 0}:${this.state.turnIndex}`;
  }

  /** 问题的答案：本事务里刚回答的 > 遭遇里记住的（按 scope 判断是否过期） */
  answerOf(qid: string): boolean | undefined {
    const a = this.qAnswers.get(qid);
    if (a) return a.value;
    const r = this.state.answers[qid];
    if (!r) return undefined;
    if (r.scope === 'sticky') return r.value;
    if (r.scope === 'round') return r.at.split(':')[0] === String(this.state.round ?? 0) ? r.value : undefined;
    return r.at === this.turnKey() ? r.value : undefined;
  }

  overrideRoll(index: number): Extract<OverridePatch, { roll: number }> | undefined {
    return this.input.overrides.find((o): o is Extract<OverridePatch, { roll: number }> => 'roll' in o && o.roll === index);
  }

  overrideDamage(index: number): Extract<OverridePatch, { damage: number }> | undefined {
    return this.input.overrides.find((o): o is Extract<OverridePatch, { damage: number }> => 'damage' in o && o.damage === index);
  }
}

/** 地图的格子设置 → 怎么量距离（开了自由移动就按直线量） */
export const measureOf = (g: { diagonal?: '5' | '5-10-5'; free?: boolean }): Diagonal => (g.free ? 'free' : g.diagonal ?? '5');

/** 横着 dx 格、竖着 dy 格走过去要多少尺 */
export function gridFeet(dx: number, dy: number, diagonal: Diagonal = '5'): number {
  if (diagonal === 'free') return Math.round(Math.hypot(dx, dy) * 5);
  const a = Math.abs(dx), b = Math.abs(dy);
  const diag = Math.min(a, b);
  const straight = Math.max(a, b) - diag;
  // 5-10-5：每走两格斜的多算 5 尺
  return (straight + diag + (diagonal === '5-10-5' ? Math.floor(diag / 2) : 0)) * 5;
}

/** 折线（一串格子）的总长：5-10-5 时斜走的单双数跨段累计 */
export function pathFeet(cells: Array<{ x: number; y: number }>, diagonal: Diagonal = '5'): number {
  if (diagonal === 'free') {
    let len = 0;
    for (let i = 1; i < cells.length; i++) len += Math.hypot(cells[i].x - cells[i - 1].x, cells[i].y - cells[i - 1].y);
    return Math.round(len * 5);
  }
  let straight = 0, diag = 0;
  for (let i = 1; i < cells.length; i++) {
    const a = Math.abs(cells[i].x - cells[i - 1].x), b = Math.abs(cells[i].y - cells[i - 1].y);
    diag += Math.min(a, b);
    straight += Math.max(a, b) - Math.min(a, b);
  }
  return (straight + diag + (diagonal === '5-10-5' ? Math.floor(diag / 2) : 0)) * 5;
}

/**
 * 按格子算的空间查询。距离 = 两者占的格子之间最近的那两格之间走过去的距离（gridFeet）。
 * 不在地图上的 → null（问人）。
 */
export function gridSpatial(pos: Positions, state: EncounterState, diagonal: Diagonal = '5', vision = false, light?: LightInput, cover = false): Spatial {
  const gap = (a: string, b: string): number | null => {
    const p = pos[a], q = pos[b];
    if (!p || !q) return null;
    if (diagonal === 'free') return freeGap(p, q, a === b);
    const dx = Math.max(0, p.x - (q.x + q.s - 1), q.x - (p.x + p.s - 1));
    const dy = Math.max(0, p.y - (q.y + q.s - 1), q.y - (p.y + p.s - 1));
    // 高度：每 5 尺算一层格子，生物在竖直方向也占 s 层（中型 = 地面到 5 尺）
    const pz = Math.round((p.z ?? 0) / 5), qz = Math.round((q.z ?? 0) / 5);
    const dz = Math.max(0, pz - (qz + q.s - 1), qz - (pz + p.s - 1));
    return dz ? gridFeet3(dx, dy, dz, diagonal) : gridFeet(dx, dy, diagonal);
  };
  return {
    distance: gap,
    alliesWithin(of, ft, allyOf, exclude) {
      if (!pos[of]) return null;
      const side = state.combatants[allyOf]?.side;
      const allies = Object.values(state.combatants).filter((c) => c.side === side && c.id !== allyOf && c.id !== of && !exclude.includes(c.id) && !c.live.dead);
      const near = allies.filter((c) => { const d = gap(of, c.id); return d !== null && d <= ft; }).map((c) => c.id);
      // 有盟友不在地图上、而在图上的又都不够近：说不准，还是问人
      if (!near.length && allies.some((c) => !pos[c.id])) return null;
      return near;
    },
    // 开了视线才自动答（墙、光照、感官；目盲、隐形在 scope 里再看）；没开、不在地图上 → null（问人）
    canSee(a, b) {
      const p = pos[a], q = pos[b];
      if (!vision || !p || !q) return null;
      if (a === b) return true;
      return seesWith(lightEnv(state, pos, light), p, q, sensesOf(state, a), gap(a, b) ?? 0);
    },
    // 掩护：墙（挡移动的那些）+ 中间的生物（活着的、不是微型的；攻击者和目标自己不算）
    cover(from, to) {
      const q = pos[to];
      if (!cover || !q) return null;
      const src = typeof from === 'string' ? pos[from] : from;
      if (!src || from === to) return src ? 0 : null;
      const bodies = Object.entries(pos)
        .filter(([id]) => id !== to && id !== from && state.combatants[id] && !state.combatants[id].live.dead && state.combatants[id].base.size !== '微型')
        .map(([, b]) => b);
      // 矮墙：攻击者比目标高出 10 尺以上就越过去了（范围效果的原点当地面）
      const above = ((typeof from === 'string' ? pos[from]?.z : 0) ?? 0) - (q.z ?? 0) >= 10;
      return coverBetween(moveWalls(state.walls), bodies, src, q, above ? [] : lowWalls(state.walls));
    },
  };
}

/**
 * 立体的格子距离（有人飞着时）：2024 规则下斜着走也是每格 5 尺，所以就是三个方向里最长的那个；
 * 交替 5 / 10 尺时，另外两个方向各自每两格多算 5 尺（只有两个方向时和 gridFeet 一样）
 */
export function gridFeet3(dx: number, dy: number, dz: number, diagonal: Diagonal = '5'): number {
  if (diagonal === 'free') return Math.round(Math.hypot(dx, dy, dz) * 5);
  const [a, b, c] = [Math.abs(dx), Math.abs(dy), Math.abs(dz)].sort((m, n) => n - m);
  return (a + (diagonal === '5-10-5' ? Math.floor(b / 2) + Math.floor(c / 2) : 0)) * 5;
}

/**
 * 自由移动时两人之间多少尺：边到边的直线距离 + 5 尺（贴着 = 5 尺，中间隔一格 = 10 尺，和按格子算一致），
 * 取整到 5 尺（摆得差一点也算贴着）；叠在一起（两个方向都压住超过半格）= 0
 */
function freeGap(p: { x: number; y: number; s: number; z?: number }, q: { x: number; y: number; s: number; z?: number }, same: boolean): number {
  if (same) return 0;
  const half = (p.s + q.s) / 2;
  const ox = Math.abs(p.x + p.s / 2 - (q.x + q.s / 2)), oy = Math.abs(p.y + p.s / 2 - (q.y + q.s / 2));
  // 高度（尺 → 格）：竖直方向同样占 s 格
  const oz = Math.abs((p.z ?? 0) / 5 + p.s / 2 - ((q.z ?? 0) / 5 + q.s / 2));
  if (ox < half - 0.5 && oy < half - 0.5 && oz < half - 0.5) return 0;
  const ft = (Math.hypot(Math.max(0, ox - half), Math.max(0, oy - half), Math.max(0, oz - half)) + 1) * 5;
  return Math.round(ft / 5) * 5;
}

/** 体型 → 占几格（微型、小型、中型都是 1 格；兼容中英文缩写与带括号说明） */
export function footprint(size: string | undefined): number {
  const s = (size ?? '').trim();
  if (!s) return 1;
  if (s === 'L' || s.startsWith('大型') || /^large\b/i.test(s)) return 2;
  if (s === 'H' || s.startsWith('巨型') || /^huge\b/i.test(s)) return 3;
  if (s === 'G' || s.startsWith('超巨型') || /^gargantuan\b/i.test(s)) return 4;
  return 1;
}

