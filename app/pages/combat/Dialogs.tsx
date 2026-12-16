/** 战斗页的对话框：等待中的决定、加角色、加怪物、荒野形态 / 魔宠、召唤物、遭遇设置 */
import { useEffect, useMemo, useState } from 'react';
import { crNum, parseMonster } from '../../../src/bridge/from-monster';
import { wildShapeRules, type Decision, type Session, type Settings, type ViewInit } from '../../../src/combat';
import { Dialog, Field, NumInput } from '../../components/ui';
import { useMonsterAi, withMonsterAi } from '../../lib/ai';
import { combat, useCombat, type CombatUi, type DiceMode, type FormPick } from '../../lib/combat';
import type { Engine } from '../../lib/engine';
import { DiceSettings } from './DiceSettings';
import { BestiaryPicker, TextMonster } from './Bestiary';
import { useApp } from '../../lib/store';
import { previewLines } from './Log';
import { CREATURE_SIZES, CREATURE_TYPES, DAMAGE_TYPES, type Namer } from './shared';

/* ------------------------------ 决定 ------------------------------ */

const KIND_CN: Record<string, string> = { optionalTrigger: '可选触发', ask: '需要确认', choose: '请选择', physicalDice: '掷骰', slotLevel: '选择法术位', targets: '选择目标', number: '选择数值' };

/** onClose：DM 代玩家回答时可以关掉，回去等玩家自己答 */
export function DecisionDialog({ s, name, onClose, docked }: { s: Session; name: Namer; onClose?: () => void; docked?: boolean }) {
  const p = s.pending!;
  const d = p.decision;
  const preview = previewLines(p.preview, name, p.decision.context);
  const who = s.state.combatants[d.to]?.name ?? (d.to === 'dm' ? 'DM' : name(d.to));
  // 掷骰：小窗口，一行写清楚在掷什么，下面是按钮（实体骰模式直接带着填骰面的框）
  if (d.kind === 'physicalDice') return <DiceAsk d={d} who={who} proxy={!!onClose} onClose={onClose} />;
  return (
    <Dialog title={<>{KIND_CN[d.kind] ?? '需要决定'} <span className="faint small">· 决策者：{who}{onClose ? '（DM 代答）' : ''}</span></>} onClose={onClose} docked={docked}>
      {preview.length > 0 && (
        <div className="preview">
          {preview.map((l) => (
            <div key={l.seq} className={'ev' + (l.tone ? ' t-' + l.tone : '')}>
              <div className="evline"><span className="txt">{l.text}</span></div>
              {l.receipt && <div className="receipt">{l.receipt}</div>}
            </div>
          ))}
        </div>
      )}
      <div className="serif">{d.prompt}</div>
      {d.kind === 'optionalTrigger' || d.kind === 'choose' || d.kind === 'slotLevel' ? <PickOptions d={d} />
        : d.kind === 'number' ? <NumberPick d={d} />
        : d.kind === 'ask' ? <AskQuestions d={d} />
            : <div className="dangerline">暂不支持该交互类型（{d.kind}），请放弃本次操作。</div>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn ghost sm danger" onClick={() => combat.cancelPending()} title="取消本次操作，恢复至操作前状态">取消操作</button>
      </div>
    </Dialog>
  );
}

function PickOptions({ d }: { d: Decision }) {
  const [sel, setSel] = useState<string[]>(Array.isArray(d.default) ? (d.default as string[]) : typeof d.default === 'string' ? [d.default] : []);
  const multi = d.kind === 'optionalTrigger' || !!d.multi;
  // 同组的只能选一个（同一个人的反应一次只用得了一个）：组里不止一项时按单选画，选了这个就摘掉同组别的
  const groupOf = (id: string) => d.options.find((o) => o.id === id)?.group;
  const exclusive = (o: { id: string; group?: string }) => !!o.group && d.options.some((x) => x.id !== o.id && x.group === o.group);
  const toggle = (id: string) => {
    if (!multi) return setSel([id]);
    if (sel.includes(id)) return setSel(sel.filter((x) => x !== id));
    const g = groupOf(id);
    setSel([...sel.filter((x) => !g || groupOf(x) !== g), id]);
  };
  const anyExclusive = multi && d.options.some(exclusive);
  return (
    <>
      <div className="stack" style={{ gap: 6 }}>
        {d.options.map((o) => {
          const radio = !multi || exclusive(o);
          return (
            <div key={o.id} className={'opt' + (sel.includes(o.id) ? ' on' : '')} onClick={() => toggle(o.id)} role={radio ? 'radio' : 'checkbox'} aria-checked={sel.includes(o.id)}>
              <input type={radio ? 'radio' : 'checkbox'} readOnly checked={sel.includes(o.id)} tabIndex={-1} />
              <div>
                <div>{o.label}</div>
                {o.detail && <div className="d">{o.detail}</div>}
              </div>
            </div>
          );
        })}
      </div>
      {anyExclusive && <div className="tiny faint">单选组中的选项共享同一动作资源（如反应），仅可选择一项。</div>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        {d.kind === 'optionalTrigger' && <button className="btn" onClick={() => combat.decide([])}>均不使用</button>}
        <button className="btn primary" disabled={d.kind !== 'optionalTrigger' && !sel.length} onClick={() => combat.decide(sel)}>
          {d.kind === 'optionalTrigger' ? (sel.length ? `使用选中的 ${sel.length} 项` : '不使用并继续') : '确定'}
        </button>
      </div>
    </>
  );
}

function NumberPick({ d }: { d: Decision }) {
  const min = d.min ?? 0;
  const max = d.max ?? min;
  const [v, setV] = useState(String(d.default ?? max));
  const n = Number(v);
  const ok = v !== '' && Number.isInteger(n) && n >= min && n <= max;
  return (
    <>
      <div className="row">
        <input
          type="number" min={min} max={max} value={v} autoFocus aria-label="数值"
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && ok) combat.decide(n); }}
        />
        <input type="range" min={min} max={max} value={ok ? n : min} onChange={(e) => setV(e.target.value)} aria-label="拖动选择" style={{ flex: 1 }} />
        <span className="tiny faint num">{min}–{max}</span>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn primary" disabled={!ok} onClick={() => combat.decide(n)}>确定</button>
      </div>
    </>
  );
}

function AskQuestions({ d }: { d: Decision }) {
  const [ans, setAns] = useState<Record<string, boolean>>((d.default as Record<string, boolean>) ?? {});
  return (
    <>
      <div className="stack" style={{ gap: 6 }}>
        {(d.questions ?? []).map((q) => (
          <div key={q.id} className="spread opt" style={{ cursor: 'default' }}>
            <div>
              <div>{q.text}</div>
              {q.guess !== undefined && <div className="d">推测：{q.guess ? '是' : '否'}{q.scope !== 'once' ? `（回答会记住：${q.scope === 'turn' ? '本回合' : q.scope === 'round' ? '本轮' : '一直'}）` : ''}</div>}
            </div>
            <div className="row" style={{ flexWrap: 'nowrap' }}>
              <button className={'btn sm' + (ans[q.id] ? ' on' : '')} onClick={() => setAns({ ...ans, [q.id]: true })}>是</button>
              <button className={'btn sm' + (ans[q.id] === false ? ' on' : '')} onClick={() => setAns({ ...ans, [q.id]: false })}>否</button>
            </div>
          </div>
        ))}
      </div>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn primary" onClick={() => combat.decide(ans)}>确定</button>
      </div>
    </>
  );
}

function DiceAsk({ d, who, proxy, onClose }: { d: Decision; who: string; proxy: boolean; onClose?: () => void }) {
  const reqs = d.dice ?? [];
  const [manual, setManual] = useState(!d.confirm);
  const [faces, setFaces] = useState<string[][]>(reqs.map((r) => Array.from({ length: r.count }, () => '')));
  const ui = useCombat();
  const dmHere = !!ui.remote && ui.remote.role === 'dm';
  // DM 可以选这一次暗骰（玩家那边的 3D 骰子不显示点数）；默认：替怪物掷的暗骰，替玩家掷的明骰
  const [dark, setDark] = useState(() => dmHere && !ui.remote!.owners[d.to] && !ui.remote!.diceOpen);
  const valid = reqs.every((r, i) => faces[i].every((f) => f !== '' && Number.isInteger(Number(f)) && Number(f) >= 1 && Number(f) <= r.faces));
  // 「请输入骰子结果：」这类前缀去掉，只留在掷什么
  const what = d.prompt.replace(/^请输入骰子结果：/, '');
  const submit = () => { if (valid) combat.decide(faces.map((row) => row.map(Number))); };
  return (
    <div className="panel dice-ask">
      <div className="q">{what}{proxy && <span className="tiny faint">（由 DM 代 {who} 掷骰）</span>}</div>
      {manual && (
        <div className="dice-fields">
          {reqs.map((r, i) => faces[i].map((f, j) => (
            <input
              key={`${i}-${j}`} type="number" min={1} max={r.faces} value={f} placeholder={`d${r.faces}`}
              autoFocus={i === 0 && j === 0} aria-label={`第 ${j + 1} 颗 d${r.faces}`}
              onChange={(e) => setFaces(faces.map((row, a) => (a === i ? row.map((x, b) => (b === j ? e.target.value : x)) : row)))}
              onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
            />
          )))}
        </div>
      )}
      <div className="row">
        {manual
          ? <button className="btn primary" disabled={!valid} onClick={submit}>确定</button>
          : <button className="btn primary" autoFocus onClick={() => combat.decide(dark ? 'roll-dark' : 'roll')}>掷骰</button>}
        {manual
          ? <button className="btn" onClick={() => combat.decide(dark ? 'roll-dark' : 'roll')}>自动掷骰</button>
          : <button className="btn" onClick={() => setManual(true)}>手动输入</button>}
        {dmHere && <label className="tiny" title="向玩家隐藏 3D 骰子点数"><input type="checkbox" checked={dark} onChange={(e) => setDark(e.target.checked)} /> 暗骰</label>}
        <span style={{ flex: 1 }} />
        <button className="btn ghost danger" onClick={() => (onClose ? onClose() : combat.cancelPending())} title={onClose ? '退出代答' : '取消本次操作，恢复至操作前状态'}>取消</button>
      </div>
    </div>
  );
}

/* ------------------------------ 加角色 ------------------------------ */

export function AddPcDialog({ engine, ui, onClose }: { engine: Engine; ui: CombatUi; onClose: () => void }) {
  const app = useApp();
  const linked = new Set(Object.entries(ui.links).filter(([cid]) => ui.session?.state.combatants[cid]).map(([, card]) => card));
  const cards = app.order.map((id) => app.cards[id]).filter(Boolean);
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <Dialog title="从人物卡添加角色" onClose={onClose}>
      {!cards.length && <div className="empty">暂无可用人物卡。</div>}
      <div className="stack" style={{ gap: 6 }}>
        {cards.map((c) => {
          const cls = (c.char.classes || []).filter((k: { name?: string }) => k.name).map((k: { name: string; level: number }) => `${k.name} ${k.level}`).join(' / ');
          const here = linked.has(c.id);
          return (
            <button key={c.id} type="button" className={'opt' + (here ? ' on' : '')} disabled={here} onClick={async () => {
              if (here || busy) return;
              setBusy(c.id);
              try { await combat.addPc(engine, c.id); } finally { setBusy(null); }
            }}>
              <span style={{ flex: 1, display: 'grid' }}>
                <span className="serif">{c.char.name || '未命名'}</span>
                <span className="d">{[c.char.race, cls].filter(Boolean).join(' · ') || '—'}</span>
              </span>
              <span className="tiny faint">{here ? '已在遭遇中' : busy === c.id ? '正在计算…' : '加入'}</span>
            </button>
          );
        })}
      </div>
    </Dialog>
  );
}

/* ------------------------------ 加怪物 ------------------------------ */

interface MonsterForm {
  name: string; count: number; side: string; size: string; type: string;
  ac: number; hp: number; init: number; speed: number;
  atkName: string; atkBonus: number; atkDamage: string; atkType: string; perAction: number; ranged: boolean;
}

/** 速成模板（不是官方数据卡：怪物数据卡解析还没做，先用这些手调） */
const PRESETS: Array<[string, Partial<MonsterForm>]> = [
  ['杂兵', { name: '杂兵', ac: 13, hp: 7, init: 2, atkName: '短剑', atkBonus: 4, atkDamage: '1d6 + 2', atkType: '穿刺', perAction: 1 }],
  ['精兵', { name: '精兵', ac: 15, hp: 22, init: 1, atkName: '长剑', atkBonus: 5, atkDamage: '1d8 + 3', atkType: '挥砍', perAction: 1 }],
  ['弓手', { name: '弓手', ac: 13, hp: 11, init: 3, atkName: '长弓', atkBonus: 5, atkDamage: '1d8 + 3', atkType: '穿刺', perAction: 1, ranged: true }],
  ['头目', { name: '头目', ac: 16, hp: 60, init: 2, atkName: '巨剑', atkBonus: 6, atkDamage: '2d6 + 4', atkType: '挥砍', perAction: 2 }],
  ['训练假人', { name: '训练假人', ac: 10, hp: 100, init: 0, atkName: '', perAction: 1, type: '构装生物' }],
];

/* 物件（DMG：材质定 AC，体型 + 坚固程度定生命值）；对毒素、心灵伤害免疫，不受大多数状态影响 */
const OBJECT_AC: Array<[string, number]> = [['布、纸、绳', 11], ['水晶、玻璃、冰', 13], ['木、骨', 15], ['石', 17], ['铁、钢', 19], ['秘银', 21], ['精金', 23]];
const OBJECT_HP: Array<[string, number]> = [
  ['微型 · 易碎', 2], ['微型 · 坚固', 5], ['小型 · 易碎', 3], ['小型 · 坚固', 10],
  ['中型 · 易碎', 4], ['中型 · 坚固', 18], ['大型 · 易碎', 5], ['大型 · 坚固', 27],
];
const OBJECT_PRESETS: Array<[string, number, number]> = [['木门', 15, 18], ['木箱', 15, 10], ['铁门', 19, 27], ['石墙（一段）', 17, 27], ['绳索', 11, 2], ['窗玻璃', 13, 2]];
const OBJECT_COND_IMMUNE = ['目盲', '魅惑', '耳聋', '力竭', '恐慌', '受擒', '失能', '麻痹', '石化', '中毒', '倒地', '束缚', '震慑', '昏迷'];

function ObjectForm({ canHide, onAdd }: { canHide?: boolean; onAdd: (view: ViewInit, count: number, hidden: boolean) => void }) {
  const [f, setF] = useState({ name: '木门', size: '中型', ac: 15, hp: 18, count: 1, hidden: false });
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const add = () => onAdd({
    name: f.name.trim() || '物件', size: f.size, type: '物件', ac: f.ac, hpMax: Math.max(1, f.hp), speed: 0,
    score: { str: 1, dex: 1, con: 1, int: 1, wis: 1, cha: 1 }, attacks: [],
    immune: ['毒素', '心灵'], conditionImmune: OBJECT_COND_IMMUNE,
  }, Math.max(1, Math.min(20, f.count)), f.hidden);
  return (
    <>
      <div className="row">
        <span className="tiny faint">常见物件</span>
        {OBJECT_PRESETS.map(([n, ac, hp]) => <button key={n} className="chip" onClick={() => set({ name: n, ac, hp })}>{n}</button>)}
      </div>
      <div className="formgrid">
        <Field label="名称"><input value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="数量"><NumInput min={1} max={20} value={f.count} onChange={(n) => set({ count: n })} /></Field>
        <Field label="体型">
          <select value={f.size} onChange={(e) => set({ size: e.target.value })}>
            {CREATURE_SIZES.map((sz) => <option key={sz}>{sz}</option>)}
          </select>
        </Field>
        <Field label="材质（定 AC）">
          <select value="" onChange={(e) => e.target.value && set({ ac: Number(e.target.value) })}>
            <option value="">选材质…</option>
            {OBJECT_AC.map(([m, ac]) => <option key={m} value={ac}>{m}（AC {ac}）</option>)}
          </select>
        </Field>
        <Field label="AC"><NumInput value={f.ac} onChange={(n) => set({ ac: n })} /></Field>
        <Field label="体型预设（定生命值）">
          <select value="" onChange={(e) => {
            if (!e.target.value) return;
            const idx = Number(e.target.value);
            const [label, hp] = OBJECT_HP[idx];
            const sz = label.split(' ')[0];
            set({ hp, ...(CREATURE_SIZES.includes(sz as typeof CREATURE_SIZES[number]) ? { size: sz } : {}) });
          }}>
            <option value="">选预设…</option>
            {OBJECT_HP.map(([m, hp], i) => <option key={m} value={i}>{m}（{hp}）</option>)}
          </select>
        </Field>
        <Field label="生命值"><NumInput min={1} value={f.hp} onChange={(n) => set({ hp: n })} /></Field>
      </div>
      <div className="tiny faint">物件不进先攻、不行动，可以被攻击和造成伤害；对毒素和心灵伤害免疫，不受大多数状态影响。</div>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
        {canHide && <label className="small" style={{ marginRight: 'auto' }}><input type="checkbox" checked={f.hidden} onChange={(e) => set({ hidden: e.target.checked })} /> 初始对玩家隐藏</label>}
        <button className="btn primary" onClick={add}>加入{f.count > 1 ? ` ${f.count} 个` : ''}</button>
      </div>
    </>
  );
}

export function AddMonsterDialog({ onClose, canHide, loadMonsters }: { onClose: () => void; canHide?: boolean; loadMonsters?: () => Promise<unknown[]> }) {
  const [hidden, setHidden] = useState(false);
  const [tab, setTab] = useState<'book' | 'text' | 'custom' | 'object'>(loadMonsters ? 'book' : 'custom');
  // 图鉴按需加载（1 MB 多）
  const [monsters, setMonsters] = useState<unknown[] | null>(null);
  useEffect(() => { void loadMonsters?.().then(setMonsters, () => setMonsters([])); }, []);
  const [f, setF] = useState<MonsterForm>({
    name: '杂兵', count: 1, side: 'enemy', size: '中型', type: '类人生物', ac: 13, hp: 7, init: 2, speed: 30,
    atkName: '短剑', atkBonus: 4, atkDamage: '1d6 + 2', atkType: '穿刺', perAction: 1, ranged: false,
  });
  const set = (p: Partial<MonsterForm>) => setF({ ...f, ...p });
  const add = () => {
    const view: ViewInit = {
      name: f.name.trim() || '怪物', size: f.size, type: f.type, ac: f.ac, hpMax: Math.max(1, f.hp), speed: f.speed,
      score: { dex: 10 + 2 * f.init }, initiative: f.init, attacksPerAction: Math.max(1, f.perAction),
      attacks: f.atkName.trim() ? [{
        id: 'a1', name: f.atkName.trim(), bonus: f.atkBonus, damage: f.atkDamage, damageType: f.atkType,
        melee: !f.ranged, ranged: f.ranged, finesse: false, ability: f.ranged ? 'dex' : 'str', range: f.ranged ? 150 : undefined,
      }] : [],
    };
    combat.addMonster(view, Math.max(1, Math.min(20, f.count)), f.side, hidden);
    onClose();
  };
  const tabs = (
    <div className="row" style={{ gap: 4, marginBottom: 8 }}>
      {loadMonsters && <button className={'btn sm' + (tab === 'book' ? ' on' : '')} onClick={() => setTab('book')}>图鉴</button>}
      <button className={'btn sm' + (tab === 'text' ? ' on' : '')} onClick={() => setTab('text')} title="通过粘贴数据块文本导入怪物">粘贴文本</button>
      <button className={'btn sm' + (tab === 'custom' ? ' on' : '')} onClick={() => setTab('custom')}>快速创建</button>
      <button className={'btn sm' + (tab === 'object' ? ' on' : '')} onClick={() => setTab('object')} title="门、箱子这类能被攻击的东西">物件</button>
    </div>
  );
  const added = (view: ViewInit, n: number, side: string, hid: boolean) => { combat.addMonster(view, n, side, hid); onClose(); };
  if (tab === 'object') {
    return (
      <Dialog title="添加物件" onClose={onClose}>
        {tabs}
        <ObjectForm canHide={canHide} onAdd={(view, n, hid) => { combat.addObject(view, n, hid); onClose(); }} />
      </Dialog>
    );
  }
  if (tab === 'text') {
    return (
      <Dialog title="添加怪物" onClose={onClose}>
        {tabs}
        <TextMonster canHide={canHide} onAdd={added} />
      </Dialog>
    );
  }
  if (tab === 'book' && loadMonsters) {
    return (
      <Dialog title="添加怪物" onClose={onClose}>
        {tabs}
        {!monsters ? <div className="empty">正在加载图鉴…</div> : <BestiaryPicker monsters={monsters} canHide={canHide} onAdd={(view, n, side, hid) => { combat.addMonster(view, n, side, hid); onClose(); }} />}
      </Dialog>
    );
  }
  return (
    <Dialog title="添加怪物" onClose={onClose} footer={<>
      {canHide && <label className="small" style={{ marginRight: 'auto' }}><input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} /> 初始对玩家隐藏（后续可在参与者列表中显示）</label>}
      <button className="btn" onClick={onClose}>取消</button><button className="btn primary" onClick={add}>加入 {f.count > 1 ? `${f.count} 个` : ''}</button></>}>
      {tabs}
      <div className="row">
        <span className="tiny faint">速成模板</span>
        {PRESETS.map(([label, p]) => <button key={label} className="chip" onClick={() => set({ ...p, ranged: !!p.ranged, type: p.type ?? '类人生物' })}>{label}</button>)}
      </div>
      <div className="formgrid">
        <Field label="名称"><input value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="数量"><NumInput min={1} max={20} value={f.count} onChange={(n) => set({ count: n })} /></Field>
        <Field label="阵营">
          <select value={f.side} onChange={(e) => set({ side: e.target.value })}>
            <option value="enemy">敌方</option>
            <option value="party">友方</option>
            <option value="neutral">中立</option>
          </select>
        </Field>
        <Field label="体型"><select value={f.size} onChange={(e) => set({ size: e.target.value })}>{CREATURE_SIZES.map((sz) => <option key={sz}>{sz}</option>)}</select></Field>
        <Field label="类型"><select value={f.type} onChange={(e) => set({ type: e.target.value })}>{CREATURE_TYPES.map((t) => <option key={t}>{t}</option>)}</select></Field>
        <Field label="AC"><NumInput value={f.ac} onChange={(n) => set({ ac: n })} /></Field>
        <Field label="生命值"><NumInput min={1} value={f.hp} onChange={(n) => set({ hp: n })} /></Field>
        <Field label="先攻加值"><NumInput value={f.init} onChange={(n) => set({ init: n })} /></Field>
        <Field label="速度"><NumInput value={f.speed} onChange={(n) => set({ speed: n })} /></Field>
      </div>
      <div className="formgrid">
        <Field label="攻击（可选）"><input value={f.atkName} onChange={(e) => set({ atkName: e.target.value })} /></Field>
        <Field label="命中加值"><NumInput value={f.atkBonus} onChange={(n) => set({ atkBonus: n })} /></Field>
        <Field label="伤害"><input value={f.atkDamage} onChange={(e) => set({ atkDamage: e.target.value })} style={{ width: 90 }} /></Field>
        <Field label="伤害类型"><select value={f.atkType} onChange={(e) => set({ atkType: e.target.value })}>{DAMAGE_TYPES.map((t) => <option key={t}>{t}</option>)}</select></Field>
        <Field label="每个攻击动作"><NumInput min={1} value={f.perAction} onChange={(n) => set({ perAction: n })} /></Field>
        <Field label="远程"><input type="checkbox" checked={f.ranged} onChange={(e) => set({ ranged: e.target.checked })} style={{ height: 28 }} /></Field>
      </div>
      <div className="tiny faint">可在此手动录入图鉴未收录的怪物，所有数值均可在战斗中随时调整。</div>
    </Dialog>
  );
}

/* ------------------------------ 设置 ------------------------------ */

export function SettingsDialog({ s, ui, onClose }: { s: Session; ui: CombatUi; onClose: () => void }) {
  const st = s.state.settings;
  const put = (patch: Partial<Settings>) => combat.dispatch({ type: 'setSettings', settings: patch });
  const remote = ui.remote;
  const dm = !remote || remote.role === 'dm';
  // 战役遭遇：骰子设置存在服务器上；玩家只能改自己的
  const dice = remote ? remote.dice : ui.dice;
  const pcs = Object.values(s.state.combatants).filter((c) => c.kind === 'pc' && (dm || remote!.owners[c.controller] === remote!.me));
  const diceSel = (user: string, label: string, inherit: boolean) => (
    <Field key={user} label={label}>
      <select
        value={dice[user] ?? ''}
        onChange={(e) => combat.setDice(user, e.target.value as DiceMode)}
      >
        <option value="">{inherit ? '跟随默认' : '按身份默认（玩家：伤害自动、其余确认；DM：全自动）'}</option>
        <option value="confirmNoDamage">伤害骰自动，其余确认</option>
        <option value="confirm">所有骰子均需确认</option>
        <option value="engine">全自动</option>
        <option value="physical">实体骰（手动输入）</option>
      </select>
    </Field>
  );
  return (
    <Dialog title={dm ? '遭遇设置' : '我的骰子'} onClose={onClose}>
      {dm && <>
      <div className="formgrid">
        <Field label="怪物降到 0 生命值">
          <select value={st.monsterAt0} onChange={(e) => put({ monsterAt0: e.target.value as Settings['monsterAt0'] })}>
            <option value="dead">直接死亡</option>
            <option value="unconscious">昏迷（由 DM 裁定生死）</option>
          </select>
        </Field>
        <Field label="反应时机">
          <select value={st.reactionTiming} onChange={(e) => put({ reactionTiming: e.target.value as Settings['reactionTiming'] })}>
            <option value="afterResult">见结果后决定</option>
            <option value="raw">按规则原文（命中前决定）</option>
          </select>
        </Field>
        <Field label="规则存在推测项时">
          <select value={st.useGuesses ? 'y' : 'n'} onChange={(e) => put({ useGuesses: e.target.value === 'y' })}>
            <option value="y">按推测自动执行（在日志中标注）</option>
            <option value="n">全部弹窗询问</option>
          </select>
        </Field>
      </div>
      <div className="tiny faint">以上三项设置将记录至日志，并支持撤销。</div>
      <hr className="rule" />
      </>}
      <div className="formgrid">
        {dm && diceSel('*', '骰子（默认）', false)}
        {dm && diceSel('dm', 'DM / 怪物', true)}
        {pcs.map((c) => diceSel(c.controller, c.name, true))}
      </div>
      {!pcs.length && !dm && <div className="muted small">你在本场遭遇中暂无角色。</div>}
      <div className="tiny faint">
        掷骰方式按角色独立配置，仅对后续新掷骰生效；撤销、重放与裁定均复用已记录的骰面。
        {remote && '选择「实体骰」后，轮到你掷骰时将弹出输入框以录入实际点数。'}
      </div>
      <hr className="rule" />
      <h3 className="serif" style={{ margin: '4px 0 6px' }}>3D 掷骰动画</h3>
      <DiceSettings ui={ui} />
    </Dialog>
  );
}

/* ------------------------------ 荒野形态 / 魔宠 ------------------------------ */

const BEAST_PRESETS: Array<{ label: string; cr: number; fly?: boolean; view: ViewInit }> = [
  {
    label: '猫头鹰', cr: 0, fly: true,
    view: {
      name: '猫头鹰', size: '微型', type: '野兽', ac: 11, hpMax: 1, speed: 60, pb: 2,
      score: { str: 3, dex: 13, con: 8, int: 2, wis: 12, cha: 7 },
      skill: { '察觉': 5, '隐匿': 5 },
      attacks: [{ id: 'talons', name: '爪击', bonus: 3, damage: '1', damageType: '挥砍', melee: true, ranged: false, finesse: true, ability: 'dex' }],
      notes: [{ group: '特性', name: '飞掠', text: '猫头鹰飞出敌人的触及范围时不会引发借机攻击。' }],
    },
  },
  {
    label: '猫', cr: 0,
    view: {
      name: '猫', size: '微型', type: '野兽', ac: 12, hpMax: 2, speed: 40, pb: 2,
      score: { str: 3, dex: 15, con: 10, int: 3, wis: 12, cha: 7 },
      skill: { '察觉': 3, '隐匿': 4 },
      attacks: [{ id: 'claws', name: '爪击', bonus: 4, damage: '1', damageType: '挥砍', melee: true, ranged: false, finesse: true, ability: 'dex' }],
    },
  },
  {
    label: '渡鸦', cr: 0, fly: true,
    view: {
      name: '渡鸦', size: '微型', type: '野兽', ac: 12, hpMax: 2, speed: 50, pb: 2,
      score: { str: 2, dex: 14, con: 10, int: 5, wis: 13, cha: 6 },
      skill: { '察觉': 3 },
      attacks: [{ id: 'beak', name: '喙啄', bonus: 4, damage: '1', damageType: '穿刺', melee: true, ranged: false, finesse: true, ability: 'dex' }],
    },
  },
  {
    label: '狼', cr: 0.25,
    view: {
      name: '狼', size: '中型', type: '野兽', ac: 12, hpMax: 11, speed: 40, pb: 2,
      score: { str: 14, dex: 15, con: 12, int: 3, wis: 12, cha: 6 },
      skill: { '察觉': 5, '隐匿': 4 },
      attacks: [{ id: 'bite', name: '啃咬', bonus: 4, damage: '2d4 + 2', damageType: '穿刺', melee: true, ranged: false, finesse: false, ability: 'str' }],
      notes: [{ group: '特性', name: '群体战术', text: '目标生物 5 尺内有至少一名狼未失能的盟友时，狼对该生物进行的攻击检定具有优势。' }],
    },
  },
  {
    label: '黑熊', cr: 0.5,
    view: {
      name: '黑熊', size: '中型', type: '野兽', ac: 11, hpMax: 19, speed: 30, pb: 2,
      score: { str: 15, dex: 12, con: 14, int: 2, wis: 12, cha: 7 },
      skill: { '察觉': 5 },
      attacksPerAction: 2,
      attacks: [{ id: 'rend', name: '撕裂', bonus: 4, damage: '1d6 + 2', damageType: '挥砍', melee: true, ranged: false, finesse: false, ability: 'str' }],
    },
  },
  {
    label: '棕熊', cr: 1,
    view: {
      name: '棕熊', size: '大型', type: '野兽', ac: 11, hpMax: 22, speed: 40, pb: 2,
      score: { str: 17, dex: 12, con: 15, int: 2, wis: 13, cha: 7 },
      skill: { '察觉': 3 },
      attacksPerAction: 2,
      attacks: [
        { id: 'bite', name: '啃咬', bonus: 5, damage: '1d8 + 3', damageType: '穿刺', melee: true, ranged: false, finesse: false, ability: 'str' },
        { id: 'claw', name: '爪击', bonus: 5, damage: '1d4 + 3', damageType: '挥砍', melee: true, ranged: false, finesse: false, ability: 'str' },
      ],
    },
  },
  {
    label: '恐狼', cr: 1,
    view: {
      name: '恐狼', size: '大型', type: '野兽', ac: 14, hpMax: 22, speed: 50, pb: 2,
      score: { str: 17, dex: 15, con: 15, int: 3, wis: 12, cha: 7 },
      skill: { '察觉': 5, '隐匿': 4 },
      attacks: [{ id: 'bite', name: '啃咬', bonus: 5, damage: '1d10 + 3', damageType: '穿刺', melee: true, ranged: false, finesse: false, ability: 'str' }],
      notes: [{ group: '特性', name: '群体战术', text: '目标生物 5 尺内有至少一名恐狼未失能的盟友时，恐狼对该生物进行的攻击检定具有优势。' }],
    },
  },
  {
    label: '巨蜘蛛', cr: 1,
    view: {
      name: '巨蜘蛛', size: '大型', type: '野兽', ac: 14, hpMax: 26, speed: 30, pb: 2,
      score: { str: 14, dex: 16, con: 12, int: 2, wis: 11, cha: 4 },
      skill: { '察觉': 4, '隐匿': 7 },
      attacks: [{ id: 'bite', name: '啃咬', bonus: 5, damage: '1d8 + 3', damageType: '穿刺', extra: [{ dice: '2d6', type: '毒素' }], melee: true, ranged: false, finesse: true, ability: 'dex' }],
    },
  },
  {
    label: '剑齿虎', cr: 2,
    view: {
      name: '剑齿虎', size: '大型', type: '野兽', ac: 13, hpMax: 52, speed: 40, pb: 2,
      score: { str: 18, dex: 17, con: 15, int: 3, wis: 12, cha: 8 },
      skill: { '察觉': 5, '隐匿': 6 },
      attacksPerAction: 2,
      attacks: [{ id: 'rend', name: '撕裂', bonus: 6, damage: '2d6 + 4', damageType: '挥砍', melee: true, ranged: false, finesse: false, ability: 'str' }],
    },
  },
  {
    label: '巨蝎', cr: 3,
    view: {
      name: '巨蝎', size: '大型', type: '野兽', ac: 15, hpMax: 52, speed: 40, pb: 2,
      score: { str: 16, dex: 13, con: 15, int: 1, wis: 9, cha: 3 },
      attacksPerAction: 3,
      attacks: [
        { id: 'claw', name: '螯钳', bonus: 5, damage: '1d8 + 3', damageType: '钝击', melee: true, ranged: false, finesse: false, ability: 'str' },
        { id: 'sting', name: '尾刺', bonus: 5, damage: '1d10 + 3', damageType: '穿刺', extra: [{ dice: '2d10', type: '毒素' }], melee: true, ranged: false, finesse: false, ability: 'str' },
      ],
    },
  },
  {
    label: '象', cr: 4,
    view: {
      name: '象', size: '巨型', type: '野兽', ac: 12, hpMax: 76, speed: 40, pb: 2,
      score: { str: 22, dex: 9, con: 17, int: 3, wis: 11, cha: 6 },
      attacksPerAction: 2,
      attacks: [{ id: 'gore', name: '象牙', bonus: 8, damage: '2d8 + 6', damageType: '穿刺', melee: true, ranged: false, finesse: false, ability: 'str' }],
    },
  },
  {
    label: '猛犸象', cr: 6,
    view: {
      name: '猛犸象', size: '巨型', type: '野兽', ac: 13, hpMax: 126, speed: 50, pb: 3,
      score: { str: 24, dex: 9, con: 21, int: 3, wis: 11, cha: 6 },
      save: { str: 10, con: 8 },
      attacksPerAction: 2,
      attacks: [{ id: 'gore', name: '象牙', bonus: 10, damage: '2d10 + 7', damageType: '穿刺', melee: true, ranged: false, finesse: false, ability: 'str' }],
    },
  },
];

const crFmt = (n: number) => (n === 0.125 ? '1/8' : n === 0.25 ? '1/4' : n === 0.5 ? '1/2' : String(n));

export function WildShapeDialog({ s, pick, loadMonsters, onClose }: { s: Session; pick: FormPick; loadMonsters?: () => Promise<unknown[]>; onClose: () => void }) {
  const v = s.view(pick.actor);
  const lv = v.levels['德鲁伊'] ?? v.level ?? 1;
  // 结社形态这类改写写在能力数据里（条目的 wildShape）：最高挑战等级、临时生命值倍数、AC 下限
  const rules = wildShapeRules(s.ctx, s.state.combatants[pick.actor].base);
  const isFamiliar = pick.kind === 'familiar';
  const maxCr = isFamiliar ? 0 : rules.crDivisor ? Math.max(1, Math.floor(lv / rules.crDivisor)) : lv < 4 ? 0.25 : lv < 8 ? 0.5 : 1;
  const hpMult = rules.tempHpMult ?? 1;
  const acFloor = rules.acFloors.length ? Math.max(...rules.acFloors.map((f) => f.base + v.mod[f.ability])) : null;
  const canFly = isFamiliar || lv >= 8;

  const [monsters, setMonsters] = useState<any[] | null>(null);
  useEffect(() => { void loadMonsters?.().then((m) => setMonsters(m as any[]), () => setMonsters([])); }, []);
  const [q, setQ] = useState('');
  const [allBeasts, setAllBeasts] = useState(false);
  const aiMap = useMonsterAi();

  const presets = useMemo(
    () => BEAST_PRESETS.filter((p) => allBeasts || (p.cr <= maxCr && (canFly || !p.fly))),
    [allBeasts, maxCr, canFly],
  );
  const [selectedPreset, setSelectedPreset] = useState<ViewInit | null>(() => presets[presets.length - 1]?.view ?? BEAST_PRESETS[0].view);
  const [selectedMonster, setSelectedMonster] = useState<any | null>(null);

  const bookBeasts = useMemo(() => {
    if (!monsters) return [];
    const t = q.trim().toLowerCase();
    return monsters.filter((m) => {
      const tp = typeof m.type === 'string' ? m.type : m.type?.type;
      if (!allBeasts && tp !== 'beast') return false;
      if (t && !String(m.name).includes(t) && !String(m.ENG_name ?? '').toLowerCase().includes(t)) return false;
      const c = crNum(m.cr);
      if (!allBeasts && c > maxCr) return false;
      const hasFly = Boolean(m.speed?.fly);
      if (!allBeasts && !canFly && hasFly) return false;
      return true;
    }).sort((a, b) => crNum(b.cr) - crNum(a.cr) || String(a.name).localeCompare(String(b.name), 'zh'));
  }, [monsters, q, allBeasts, maxCr, canFly]);

  const parsedMonster = useMemo(() => {
    if (!selectedMonster) return null;
    const raw = parseMonster(selectedMonster);
    return withMonsterAi(raw, aiMap[raw.key]);
  }, [selectedMonster, aiMap]);

  const currentView = parsedMonster?.view ?? selectedPreset;

  const confirmPick = () => {
    if (!currentView) return;
    const chosen: ViewInit = isFamiliar ? { ...currentView, type: '妖精' } : currentView;
    combat.confirmFormPick(chosen);
  };

  return (
    <Dialog
      title={isFamiliar ? `选择魔宠形态 · ${pick.name}` : `选择荒野形态 · ${v.name}`}
      onClose={onClose}
      footer={
        <>
          <label className="small" style={{ marginRight: 'auto' }}>
            <input type="checkbox" checked={allBeasts} onChange={(e) => setAllBeasts(e.target.checked)} /> 显示全部（不限 CR / 飞行 / 生物类型）
          </label>
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" disabled={!currentView} onClick={confirmPick}>
            {isFamiliar ? `召唤「${currentView?.name ?? ''}」` : `变形为「${currentView?.name ?? ''}」`}
          </button>
        </>
      }
    >
      <div className="tiny faint" style={{ marginBottom: 6 }}>
        {isFamiliar
          ? '2024 规则：寻获魔宠 / 荒野伙伴可选择挑战等级 0 的野兽，召唤后生物类型为妖精（或天界 / 邪魔），先攻紧随你之后。'
          : `德鲁伊 ${lv} 级 · 上限 CR ${crFmt(maxCr)}${canFly ? ' · 可选飞行野兽' : ' · 8 级前不能选有飞行速度的野兽'} · 临时生命值 +${lv * hpMult}${acFloor !== null ? ` · AC 至少 ${acFloor}` : ''}`}
      </div>
      {/* 角色卡上勾选的「已知形态」：和卡面（建卡页的荒野形态面板）对上，优先列出来 */}
      {(v.knownForms ?? []).length > 0 && (
        <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginBottom: 8 }}>
          <span className="tiny faint">已知形态：</span>
          {(v.knownForms ?? []).map((nm) => {
            // 名字匹配放宽：中文名 / 英文原名 / 去空白都算（以前要求完全相等，图鉴里带英文的会 match 不到）
            const norm = (x: unknown) => String(x ?? '').replace(/\s/g, '').toLowerCase();
            const hit = (monsters ?? []).find((m) => norm(m.name) === norm(nm) || norm(m.ENG_name) === norm(nm));
            const on = selectedMonster && String(selectedMonster.name) === nm;
            return (
              <button
                key={nm}
                className={'chip' + (on ? ' on' : '')}
                title={hit ? '人物卡中已选的已知形态' : '未在当前图鉴中匹配到该名称'}
                onClick={() => { if (hit) setSelectedMonster(hit); }}
              >{nm}{!hit && <span className="faint"> ?</span>}</button>
            );
          })}
        </div>
      )}

      <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginBottom: 8 }}>
        <span className="tiny faint">常用形态：</span>
        {presets.map((p) => (
          <button
            key={p.label}
            className={'chip' + (!selectedMonster && selectedPreset?.name === p.view.name ? ' on' : '')}
            onClick={() => { setSelectedMonster(null); setSelectedPreset(p.view); }}
          >
            {p.label} <span className="faint">CR {crFmt(p.cr)}</span>
          </button>
        ))}
      </div>
      <div className="bestiary">
        <div className="bestiary-list">
          <div className="row" style={{ gap: 6 }}>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="在图鉴中搜索野兽（中文或英文）" style={{ flex: 1, minWidth: 0 }} />
          </div>
          <div className="bestiary-rows">
            {!monsters && <div className="tiny faint">正在加载怪物图鉴…（可直接选择上方常用形态）</div>}
            {monsters && bookBeasts.slice(0, 150).map((m) => (
              <button
                key={`${m.source}:${m.name}`}
                className={'bestiary-row' + (selectedMonster === m ? ' on' : '')}
                onClick={() => setSelectedMonster(m)}
              >
                <b>{m.name}</b><small>{m.ENG_name}</small>
                <span className="tiny faint">CR {crFmt(crNum(m.cr))}{m.speed?.fly ? ' · 飞行' : ''}</span>
              </button>
            ))}
            {monsters && !bookBeasts.length && <div className="tiny faint">图鉴中暂无符合条件的野兽。</div>}
          </div>
        </div>
        <div className="bestiary-preview">
          {!currentView ? (
            <div className="empty">请从左侧或上方选择一个野兽形态。</div>
          ) : (
            <>
              <div className="serif" style={{ fontSize: 18 }}>{currentView.name}</div>
              <div className="tiny faint">{currentView.size ?? '中型'} {isFamiliar ? '妖精（魔宠）' : (currentView.type ?? '野兽')}</div>
              <div className="row" style={{ gap: 14, margin: '6px 0' }}>
                <span>AC <b>{!isFamiliar && acFloor !== null ? Math.max(currentView.ac ?? 10, acFloor) : (currentView.ac ?? 10)}</b></span>
                {isFamiliar ? (
                  <span>生命值 <b>{currentView.hpMax ?? 1}</b></span>
                ) : (
                  <span>临时生命值 <b>+{lv * hpMult}</b>（保留自身生命值）</span>
                )}
                <span>速度 <b>{currentView.speed ?? 30}</b> 尺</span>
              </div>
              {currentView.score && (
                <div className="tiny muted" style={{ marginBottom: 6 }}>
                  力量 {currentView.score.str ?? 10} · 敏捷 {currentView.score.dex ?? 10} · 体质 {currentView.score.con ?? 10}
                  {!isFamiliar && '（智力、感知、魅力保留自身）'}
                </div>
              )}
              {(currentView.attacks?.length ?? 0) > 0 && (
                <div className="bestiary-sec">
                  <div className="tiny ok">攻击{(currentView.attacksPerAction ?? 1) > 1 ? `（多重攻击 ×${currentView.attacksPerAction}）` : ''}</div>
                  <ul>
                    {currentView.attacks!.map((a) => (
                      <li key={a.id}>{a.name}：{a.bonus >= 0 ? `+${a.bonus}` : a.bonus}，{a.damage} {a.damageType}伤害</li>
                    ))}
                  </ul>
                </div>
              )}
              {(currentView.notes?.length ?? 0) > 0 && (
                <div className="bestiary-sec">
                  <div className="tiny warnline">特性与附带效果</div>
                  <ul>
                    {currentView.notes!.map((n, i) => (
                      <li key={i} title={n.text}><span className="faint">{n.group}·</span>{n.name}：{n.text}</li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/* ------------------------------ 手动加召唤物 / 伙伴 ------------------------------ */

export function SummonDialog({ s, summonerId, loadMonsters, onClose }: { s: Session; summonerId: string; loadMonsters?: () => Promise<unknown[]>; onClose: () => void }) {
  const summoner = s.state.combatants[summonerId];
  const [tab, setTab] = useState<'book' | 'text' | 'custom'>(loadMonsters ? 'book' : 'custom');
  const [monsters, setMonsters] = useState<unknown[] | null>(null);
  useEffect(() => { void loadMonsters?.().then(setMonsters, () => setMonsters([])); }, []);
  const [f, setF] = useState<MonsterForm>({
    name: '召唤生物', count: 1, side: summoner?.side ?? 'party', size: '中型', type: '野兽', ac: 13, hp: 20, init: 2, speed: 30,
    atkName: '猛击', atkBonus: 5, atkDamage: '1d8 + 3', atkType: '钝击', perAction: 1, ranged: false,
  });
  const set = (p: Partial<MonsterForm>) => setF({ ...f, ...p });
  const add = () => {
    const view: ViewInit = {
      name: f.name.trim() || '召唤生物', size: f.size, type: f.type, ac: f.ac, hpMax: Math.max(1, f.hp), speed: f.speed,
      score: { dex: 10 + 2 * f.init }, initiative: f.init, attacksPerAction: Math.max(1, f.perAction),
      attacks: f.atkName.trim() ? [{
        id: 'a1', name: f.atkName.trim(), bonus: f.atkBonus, damage: f.atkDamage, damageType: f.atkType,
        melee: !f.ranged, ranged: f.ranged, finesse: false, ability: f.ranged ? 'dex' : 'str', range: f.ranged ? 150 : undefined,
      }] : [],
    };
    combat.addSummon(summonerId, view, Math.max(1, Math.min(20, f.count)));
    onClose();
  };
  const tabs = (
    <div className="row" style={{ gap: 4, marginBottom: 8 }}>
      {loadMonsters && <button className={'btn sm' + (tab === 'book' ? ' on' : '')} onClick={() => setTab('book')}>图鉴</button>}
      <button className={'btn sm' + (tab === 'text' ? ' on' : '')} onClick={() => setTab('text')}>粘贴文本</button>
      <button className={'btn sm' + (tab === 'custom' ? ' on' : '')} onClick={() => setTab('custom')}>快速创建</button>
      <span className="tiny faint" style={{ marginLeft: 'auto' }}>归属：{summoner?.name ?? summonerId}（同阵营、紧随其后行动）</span>
    </div>
  );
  const added = (view: ViewInit, n: number) => { combat.addSummon(summonerId, view, n); onClose(); };
  const title = `为 ${summoner?.name ?? summonerId} 添加召唤物 / 伙伴`;
  if (tab === 'text') {
    return (
      <Dialog title={title} onClose={onClose}>
        {tabs}
        <TextMonster onAdd={added} />
      </Dialog>
    );
  }
  if (tab === 'book' && loadMonsters) {
    return (
      <Dialog title={title} onClose={onClose}>
        {tabs}
        {!monsters ? <div className="empty">正在加载图鉴…</div> : <BestiaryPicker monsters={monsters} onAdd={added} />}
      </Dialog>
    );
  }
  return (
    <Dialog title={title} onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>取消</button>
      <button className="btn primary" onClick={add}>召唤 {f.count > 1 ? `${f.count} 个` : ''}</button>
    </>}>
      {tabs}
      <div className="formgrid">
        <Field label="名字"><input value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="数量"><NumInput min={1} max={20} value={f.count} onChange={(n) => set({ count: n })} /></Field>
        <Field label="体型"><select value={f.size} onChange={(e) => set({ size: e.target.value })}>{CREATURE_SIZES.map((sz) => <option key={sz}>{sz}</option>)}</select></Field>
        <Field label="类型"><select value={f.type} onChange={(e) => set({ type: e.target.value })}>{CREATURE_TYPES.map((t) => <option key={t}>{t}</option>)}</select></Field>
        <Field label="AC"><NumInput value={f.ac} onChange={(n) => set({ ac: n })} /></Field>
        <Field label="生命值"><NumInput min={1} value={f.hp} onChange={(n) => set({ hp: n })} /></Field>
        <Field label="速度"><NumInput value={f.speed} onChange={(n) => set({ speed: n })} /></Field>
      </div>
      <div className="formgrid">
        <Field label="攻击（留空 = 没有）"><input value={f.atkName} onChange={(e) => set({ atkName: e.target.value })} /></Field>
        <Field label="命中加值"><NumInput value={f.atkBonus} onChange={(n) => set({ atkBonus: n })} /></Field>
        <Field label="伤害"><input value={f.atkDamage} onChange={(e) => set({ atkDamage: e.target.value })} style={{ width: 90 }} /></Field>
        <Field label="伤害类型"><select value={f.atkType} onChange={(e) => set({ atkType: e.target.value })}>{DAMAGE_TYPES.map((t) => <option key={t}>{t}</option>)}</select></Field>
        <Field label="每个攻击动作"><NumInput min={1} value={f.perAction} onChange={(n) => set({ perAction: n })} /></Field>
        <Field label="远程"><input type="checkbox" checked={f.ranged} onChange={(e) => set({ ranged: e.target.checked })} style={{ height: 28 }} /></Field>
      </div>
    </Dialog>
  );
}

