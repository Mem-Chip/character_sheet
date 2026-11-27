/** 战斗日志：按事务分组，新的在上面。掷骰带回执；DM 可以事后改某次检定的结果或某次伤害 */
import { useEffect, useState } from 'react';
import { describeRoll, type ChatRoll, type GameEvent, type Session } from '../../../src/combat';
import { NumInput, Panel } from '../../components/ui';
import { combat, useCombat } from '../../lib/combat';
import { KIND_LABEL, lookupTerm, searchTerms, type TermData, type TermRef } from '../../lib/terms';
import { Term, termEngine } from '../../components/Term';
import { Entries } from '../../components/Entries';
import { describe, txTitle, type Line } from '../../lib/events';
import type { Namer } from './shared';
import { ABIL_HELP, DAMAGE_HELP, HELP, damageType, modTemplate, parseCommand } from '../../lib/commands';
import { useDiceHold } from '../../lib/dicefx';

/** 一颗骰子：骰子带上的位置（第几格、第几组、第几颗）、面数、点数；重骰过的带原来的点数 */
interface DieChip { tape: number; term: number; face: number; sides: number; value: number; from?: number; user?: string }
/** 骰子挂在哪一行上：掷完之后第一条这些类型的事件 */
const DICE_EV = new Set(['d20Rolled', 'damageRolled', 'healed', 'tempHpGained', 'note']);

/** 一笔事务里每颗骰子挂在哪条事件上（事件下标 → 骰子） */
function diceByEvent(t: Session['transactions'][number]): Map<number, DieChip[]> {
  const out = new Map<number, DieChip[]>();
  t.input.tape.forEach((e, tape) => {
    if (!e || e.ev == null) return;
    let k = e.ev;
    while (k < t.events.length && !DICE_EV.has(t.events[k].type)) k++;
    if (k >= t.events.length) return;
    const sides = e.sig.split('+').map((x) => Number(/d(\d+)$/.exec(x)?.[1]) || 0);
    const list = out.get(k) ?? [];
    e.faces.forEach((fs, term) => fs.forEach((value, face) => {
      const rr = e.rerolls?.find((r) => r.term === term && r.face === face);
      list.push({ tape, term, face, sides: sides[term] ?? 0, value, ...(rr ? { from: rr.from } : {}), ...(e.user ? { user: e.user } : {}) });
    }));
    out.set(k, list);
  });
  return out;
}

const OUTCOMES: Record<string, Array<[string, string]>> = {
  attack: [['hit', '命中'], ['miss', '未命中'], ['crit', '重击']],
  save: [['success', '成功'], ['fail', '失败']],
  check: [['success', '成功'], ['fail', '失败']],
};

export function Log({ s, name, onCollapse }: { s: Session; name: Namer; onCollapse?: () => void }) {
  const ui = useCombat();
  const dm = !ui.remote || ui.remote.role === 'dm';
  // 玩家视角：DM 藏起来的参与者相关的整笔都不显示；怪物的数值不显示
  const hidden = ui.remote && !dm ? ui.remote.hidden : [];
  const mentionsHidden = (x: unknown) => hidden.length > 0 && hidden.some((h) => JSON.stringify(x).includes(`"${h}"`));
  const secret = (id: unknown) => combat.isSecret(String(id ?? ''));
  const txs = s.transactions;
  const [open, setOpen] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  // 3D 骰子还在滚的那几笔：先只写「掷骰中」，停稳了再出结果（回放时不管）
  const hold = useDiceHold();
  const heldFrom = ui.replay === null ? hold.tx : null;
  const shown = showAll ? txs.length : Math.min(txs.length, 40);
  // 指令框掷的骰：按「掷的时候有几笔事务」插进去
  const chat: ChatRoll[] = ui.remote ? ui.remote.chat : ui.chat;
  const chatAt = (n: number) => chat.filter((c) => (n === txs.length ? c.afterTx >= n : c.afterTx === n)).reverse();
  const me = ui.remote ? ui.remote.me : 0;
  const r = ui.remote;
  /** 战役遭遇里这次掷骰在玩家那边是不是暗骰（DM 那边照样看全，只是标出来） */
  const darkOf = (t: Session['transactions'][number], i: number, k: number): boolean | undefined => {
    const e = t.events[k];
    if (!r || (e.type !== 'd20Rolled' && e.type !== 'damageRolled')) return undefined;
    const p = e.payload as { index: number; roller?: string; source?: string | null };
    // 这次用的骰子：上一次掷骰事件之后、这一条之前掷的
    let prev = -1;
    for (let j = k - 1; j >= 0; j--) if (t.events[j].type === 'd20Rolled' || t.events[j].type === 'damageRolled') { prev = j; break; }
    const tapeDark = t.input.tape.some((x) => x?.dark && x.ev != null && x.ev > prev && x.ev <= k);
    return combat.rollDark(`${e.type === 'd20Rolled' ? 'r' : 'd'}:${i}:${p.index}`, p.roller ?? p.source ?? null, tapeDark);
  };

  return (
    <div className="logwrap">
    <Panel
      title="日志"
      flush
      aside={<>
        <span className="tiny">{txs.length} 笔</span>
        <button
          className={'btn sm' + (ui.replay !== null ? ' on' : '')}
          disabled={!txs.length && ui.replay === null}
          onClick={() => combat.setReplay(ui.replay === null ? txs.length : null)}
          title="回放历史记录：点任意一笔跳到那一刻，或一步一步前后翻看"
        >{ui.replay !== null ? '退出回放' : '回放'}</button>
        <button
          className="btn sm"
          disabled={!txs.length || !!s.pending || ui.replay !== null}
          onClick={() => combat.redo()}
          title={'把最后一步重新结算一遍：骰子照旧，但可选能力全部重新问 —— 连用「不问我」关掉的也问' + (dm ? '（所有人的）' : '（只问你自己的）') + '。适合幸运、银光锐语这类平时关着的能力：看到结果想用了，点这里（英雄激励直接点日志里的那颗骰子）。这次用了能力，从那里往后的骰子会重新掷。'}
        >重问</button>
        {dm && <button className="btn sm" disabled={!txs.length} onClick={() => combat.undo()} title="撤销最后一笔（从起点重放其余的）">撤销</button>}
        {onCollapse && <button className="btn ghost sm" onClick={onCollapse} title="收起日志">收起</button>}
      </>}
    >
      {ui.replay !== null && (
        <div className="replay-bar">
          <span className="small">
            <b>回放</b>：{ui.replay === 0 ? '起点（第 1 笔前）' : `第 #${ui.replay} / ${txs.length} 笔`}
          </span>
          <span style={{ flex: 1 }} />
          <button className="btn sm" disabled={ui.replay <= 0} onClick={() => combat.setReplay(0)} title="回到起点（第 1 笔之前）">⏮</button>
          <button className="btn sm" disabled={ui.replay <= 0} onClick={() => combat.setReplay(ui.replay! - 1)} title="上一笔">◀</button>
          <button className="btn sm" disabled={ui.replay >= txs.length} onClick={() => combat.setReplay(ui.replay! + 1)} title="下一笔">▶</button>
        </div>
      )}
      <div className="log">
        {!txs.length && !chat.length && <div className="empty">还没有发生任何事。</div>}
        {chatAt(txs.length).map((c) => <ChatLine key={c.id} c={c} mine={c.by === me} dm={dm} held={hold.chat.has(c.id)} />)}
        {txs.slice(-shown).map((t, k) => {
          const i = txs.length - shown + k;
          return { t, i };
        }).reverse().map(({ t, i }) => {
          const chats = chatAt(i).map((c) => <ChatLine key={c.id} c={c} mine={c.by === me} dm={dm} held={hold.chat.has(c.id)} />);
          const cmd = t.input.cmd as { type: string; quiet?: boolean };
          // 藏着的人、DM 暗中执行的、只是改个人偏好（触发提示开关）的：玩家看不到这一笔
          if (mentionsHidden(cmd) || (cmd.quiet && !dm) || cmd.type === 'setTriggerOff') return chats.length ? <div key={i}>{chats}</div> : null;
          // 「加入 xx」的标题已经说了，不再重复那一行
          const darkSeq = new Map<number, boolean>();
          const diceAt = diceByEvent(t);
          const chipsOf = new Map<number, DieChip[]>();
          t.events.forEach((e, k) => { const c = diceAt.get(k); if (c) chipsOf.set(e.seq, c); });
          const lastTx = i === txs.length - 1 && !s.pending && ui.replay === null;
          const lines = t.events
            .map((e, k) => { const d = darkOf(t, i, k); if (d !== undefined) darkSeq.set(e.seq, d); return e; })
            .filter((e) => e.type !== 'combatantAdded')
            // 先攻顺序里去掉藏着的；其他提到藏着的人的事件整条不显示
            .map((e) => (e.type === 'combatStarted' && hidden.length ? { ...e, payload: { ...e.payload, order: (e.payload as { order: string[] }).order.filter((x) => !hidden.includes(x)) } } : e))
            .filter((e) => e.type === 'combatStarted' || !mentionsHidden(e.payload))
            .map((e) => describe(e, name, secret, darkSeq.has(e.seq) ? !dm && darkSeq.get(e.seq) : undefined)).filter((x): x is Line => !!x);
          const overridden = t.input.overrides.length > 0;
          const isReplayAt = ui.replay === i + 1;
          const isFuture = ui.replay !== null && i + 1 > ui.replay;
          const held = heldFrom !== null && i >= heldFrom;
          return (
            <div key={i}>
            <div
              className={'tx' + (ui.replay === null && i === txs.length - 1 ? ' latest' : '') + (isReplayAt ? ' replaying' : '') + (isFuture ? ' future' : '')}
              onClick={ui.replay !== null ? () => combat.setReplay(i + 1) : undefined}
              style={ui.replay !== null ? { cursor: 'pointer' } : undefined}
              title={ui.replay !== null ? `跳到第 #${i + 1} 笔之后` : undefined}
            >
              <div className="hd">
                <span className="tiny faint num">#{i + 1}</span>
                <span className="who">{txTitle(t.input.cmd as never, name)}</span>
                {overridden && <span className="tag warn">已裁定</span>}
                {cmd.quiet && <span className="tag" title="暗中执行：玩家的日志里看不到这一笔">暗</span>}
                {isReplayAt && <span className="tag accent">当前位置</span>}
              </div>
              {held && <div className="evline"><span className="txt faint">掷骰中…</span></div>}
              {!held && lines.map((l) => (
                <LineView
                  key={l.seq}
                  l={l}
                  dm={dm}
                  open={open === `${i}:${l.seq}`}
                  onToggle={() => setOpen(open === `${i}:${l.seq}` ? null : `${i}:${l.seq}`)}
                  onOverride={(patch) => { setOpen(null); combat.override(i, patch); }}
                  dark={r && dm && l.dice ? darkSeq.get(l.seq) : undefined}
                  onDark={(d) => l.dice && combat.reveal({ key: `${l.dice.kind}:${i}:${l.dice.index}` }, !d)}
                  chips={!dm && darkSeq.get(l.seq) ? undefined : chipsOf.get(l.seq)}
                  heroOf={(c) => (lastTx ? heroFor(s, c) : null)}
                  onReroll={(c, o) => combat.rerollDie(i, { tape: c.tape, term: c.term, face: c.face }, o)}
                />
              ))}
            </div>
            {chats}
            </div>
          );
        })}
        {txs.length > shown && <div className="empty"><button className="btn sm" onClick={() => setShowAll(true)}>显示更早的 {txs.length - shown} 笔</button></div>}
      </div>
    </Panel>
    <CommandBox />
    </div>
  );
}

/** 这颗骰子能不能用英雄激励重骰：掷的人是我能控制的角色、还有英雄激励（引擎那边还会再查一遍） */
function heroFor(s: Session, c: DieChip): { id: string; name: string; left: number } | null {
  if (!c.user) return null;
  const who = Object.values(s.state.combatants).find((x) => x.controller === c.user && x.kind === 'pc');
  if (!who || !combat.canControl(who.id)) return null;
  const left = (s.view(who.id).resources['英雄激励'] ?? 0) - (who.live.resourcesUsed['英雄激励'] ?? 0);
  return left > 0 ? { id: who.id, name: who.name, left } : null;
}

/** 一颗骰子：点开是重骰菜单 */
function DieButton({ c, dm, hero, onReroll }: {
  c: DieChip; dm: boolean; hero: { id: string; name: string; left: number } | null;
  onReroll: (o: { by: 'heroic' | 'dm'; who?: string; value?: number }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<number | null>(null);
  const can = dm || !!hero;
  const label = c.from !== undefined ? `${c.from}→${c.value}` : String(c.value);
  return (
    <span className="die-wrap">
      <button
        className={'die-chip' + (c.from !== undefined ? ' rerolled' : '') + (c.sides === 20 && c.value === 20 ? ' nat20' : '') + (c.sides === 20 && c.value === 1 ? ' nat1' : '')}
        disabled={!can}
        onClick={() => setOpen(!open)}
        title={can ? `d${c.sides}：${label}。点开可以重骰这一颗` : `d${c.sides}：${label}`}
      ><span className="die-d">d{c.sides}</span>{label}</button>
      {open && (
        <span className="die-menu">
          {hero && <button className="btn sm" onClick={() => { setOpen(false); onReroll({ by: 'heroic', who: hero.id, ...(v ? { value: v } : {}) }); }} title="花掉英雄激励，重骰这一颗，必须用新点数；后面的骰子不变">用英雄激励重骰（{hero.name}）</button>}
          {dm && <button className="btn sm" onClick={() => { setOpen(false); onReroll({ by: 'dm', ...(v ? { value: v } : {}) }); }} title="DM 强制重骰这一颗：不花任何东西，从这一笔起重放">强制重骰</button>}
          <span className="tiny faint">实体骰填点数</span>
          <NumInput value={v ?? 0} min={0} max={c.sides} onChange={(n) => setV(n || null)} />
        </span>
      )}
    </span>
  );
}

function LineView({ l, dm, open, onToggle, onOverride, dark, onDark, chips, heroOf, onReroll }: {
  chips?: DieChip[];
  heroOf?: (c: DieChip) => { id: string; name: string; left: number } | null;
  onReroll?: (c: DieChip, o: { by: 'heroic' | 'dm'; who?: string; value?: number }) => void;
  l: Line;
  dm: boolean;
  open: boolean;
  onToggle: () => void;
  onOverride: (patch: Parameters<typeof combat.override>[1]) => void;
  /** DM 看：这次掷骰在玩家那边是暗骰（undefined = 不是战役遭遇里的掷骰，不给开关） */
  dark?: boolean;
  onDark?: (dark: boolean) => void;
}) {
  const canRule = dm && (!!l.roll || !!l.damage);
  return (
    <div className={'ev' + (l.tone ? ' t-' + l.tone : '')}>
      <div className="evline">
        <span className="txt">{l.text}</span>
        {dark !== undefined && <DarkToggle dark={dark} onSet={(d) => onDark?.(d)} />}
        {canRule && <button className="btn ghost sm rule-btn" onClick={onToggle} title="DM 事后改这个结果：从这一笔起重放后面所有的事">裁定</button>}
      </div>
      {l.receipt && <div className="receipt">{l.receipt}</div>}
      {chips && chips.length > 0 && (
        <div className="die-row">
          {chips.map((c) => <DieButton key={`${c.tape}:${c.term}:${c.face}`} c={c} dm={dm} hero={heroOf?.(c) ?? null} onReroll={(o) => onReroll?.(c, o)} />)}
        </div>
      )}
      {l.sub?.map((x, j) => <div key={j} className="receipt sub">{x}</div>)}
      {open && l.roll && (
        <div className="row rule-row">
          <span className="tiny faint">改为</span>
          {(l.roll.judged ? OUTCOMES[l.roll.kind] ?? [] : []).map(([k, label]) => (
            <button key={k} className="btn sm" onClick={() => onOverride({ roll: l.roll!.index, outcome: k as 'hit', reason: `DM 裁定为${label}` })}>{label}</button>
          ))}
          <TotalInput onSet={(n) => onOverride({ roll: l.roll!.index, total: n, reason: `DM 裁定总值为 ${n}` })} />
        </div>
      )}
      {open && l.damage && <DamageRule byType={l.damage.byType} onSet={(amounts) => onOverride({ damage: l.damage!.index, amounts, reason: 'DM 改写伤害' })} />}
    </div>
  );
}

function TotalInput({ onSet }: { onSet: (n: number) => void }) {
  const [v, setV] = useState('');
  return (
    <>
      <input type="number" placeholder="总值" value={v} onChange={(e) => setV(e.target.value)} aria-label="改写总值" />
      <button className="btn sm" disabled={v === ''} onClick={() => onSet(Number(v))}>按总值</button>
    </>
  );
}

function DamageRule({ byType, onSet }: { byType: Record<string, number>; onSet: (a: Record<string, number>) => void }) {
  const [vals, setVals] = useState<Record<string, number>>(byType);
  return (
    <div className="row rule-row">
      <span className="tiny faint">伤害改为</span>
      {Object.keys(byType).map((t) => (
        <label key={t} className="row tiny" style={{ gap: 4 }}>
          <NumInput min={0} value={vals[t]} onChange={(n) => setVals({ ...vals, [t]: n })} aria-label={`${t}伤害`} />
          {t}
        </label>
      ))}
      <button className="btn sm" onClick={() => onSet(vals)}>确定</button>
    </div>
  );
}

/** 暗骰 / 明骰开关：暗的时候玩家看不到骰面和明细 */
function DarkToggle({ dark, onSet }: { dark: boolean; onSet: (dark: boolean) => void }) {
  return (
    <button className={'btn ghost sm dark-btn' + (dark ? ' on' : '')} onClick={() => onSet(!dark)}
      title={dark ? '暗骰：玩家看不到骰面和明细。点一下转成明骰' : '明骰：大家都看得到骰面。点一下转成暗骰'}>
      {dark ? '暗骰' : '明骰'}
    </button>
  );
}

/** 决定对话框里预览「停下来之前发生了什么」用 */
/**
 * 决定弹窗上面那块「刚才发生了什么」：这笔事务里已经发生的事，最多 8 行。
 * 决定带了 context（因为哪件事问的）时只列同一串因果的 —— 从那件事往上找到最顶上的那一件，列它和它引出来的所有事；
 * context 是 null（命令本身引出来的，比如开始战斗时挨个掷先攻）就什么都不列，提示语里已经写了在问什么。
 */
export function previewLines(events: GameEvent[], name: Namer, context?: number | null): Line[] {
  let list = events;
  if (context === null) list = [];
  else if (context !== undefined) {
    const bySeq = new Map(events.map((e) => [e.seq, e]));
    const rootOf = (seq: number): number => {
      let cur = seq;
      for (let i = 0; i < 200; i++) {
        const c = bySeq.get(cur)?.cause;
        if (c == null || !bySeq.has(c)) return cur;
        cur = c;
      }
      return cur;
    };
    const root = rootOf(context);
    list = events.filter((e) => rootOf(e.seq) === root);
  }
  return list.map((e) => describe(e, name)).filter((x): x is Line => !!x).slice(-8);
}

/** /match 分享的条目：标题 + 原文（长的先折起来） */
function TermLine({ c }: { c: ChatRoll }) {
  const t = c.term!;
  const [data, setData] = useState<TermData | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const eng = termEngine();
    let alive = true;
    if (eng) void lookupTerm(eng, t).then((d) => alive && setData(d));
    else setData(null);
    return () => { alive = false; };
  }, [t.kind, t.name, t.source]);
  return (
    <div className="chatroll termmsg">
      <div className="evline"><span className="txt"><b>{c.byName}</b> 分享了</span></div>
      {/* 条目本身框起来：标题、类别、原文 */}
      <div className="term-card">
        <div className="term-head">
          <b className="serif"><Term {...t}>{t.name}</Term></b>
          <span className="tiny faint">{data ? `${data.kindLabel}${data.source ? ` · ${data.source}` : ''}` : KIND_LABEL[t.kind] ?? t.kind}</span>
        </div>
        {data === null && <div className="tiny faint">查不到这条的原文。</div>}
        {data && (
          <div className={'prose small term-body' + (open ? ' open' : '')}>
            {data.meta.length > 0 && <div className="meta">{data.meta.map((m, i) => <div key={i}>{m}</div>)}</div>}
            <Entries entries={data.entries} />
          </div>
        )}
        {data && <button className="btn ghost sm" onClick={() => setOpen(!open)}>{open ? '收起' : '展开全文'}</button>}
      </div>
    </div>
  );
}

/** 指令框掷的一次骰。私密的：别人只看到「掷了骰子」；DM 可以点开看 */
function ChatLine({ c, mine, dm, held }: { c: ChatRoll; mine: boolean; dm: boolean; held?: boolean }) {
  const [peek, setPeek] = useState(false);
  const remote = !!useCombat().remote;
  const visible = (!c.private || mine || peek) && !held;
  if (c.term) return <TermLine c={c} />;
  if (c.text != null) return <div className="chatroll said"><div className="evline"><span className="txt"><b>{c.byName}</b>：{c.text}</span></div></div>;
  return (
    <div className={'chatroll' + (c.private ? ' private' : '')}>
      <div className="evline">
        <span className="txt">
          <b>{c.byName}</b> 掷骰{c.private && <span className="tag">私密</span>}{held && <span className="faint">中…</span>}
          {visible && c.note && <span className="muted">：{c.note}</span>}
          {visible && <> → {c.results.map((r, i) => <b key={i} className="num roll-total">{r.total}</b>)}</>}
        </span>
        {!visible && dm && !held && <button className="btn ghost sm" onClick={() => setPeek(true)}>看</button>}
        {(mine || dm) && remote && <DarkToggle dark={c.private} onSet={(d) => combat.reveal({ chat: c.id }, !d)} />}
        {c.private && !mine && peek && <button className="btn ghost sm" onClick={() => setPeek(false)}>收起</button>}
      </div>
      {visible && c.results.map((r, i) => (
        <div key={i} className="receipt">
          {/* 没取的骰子（~5~）画删除线 */}
          {describeRoll(r).split(/(~\d+~)/).map((part, k) => (part.startsWith('~') ? <s key={k} className="faint">{part.slice(1, -1)}</s> : part))}
        </div>
      ))}
    </div>
  );
}

/** 日志下面的指令框。回车发出；写错了在下面提示 */
function CommandBox() {
  const ui = useCombat();
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const [hist, setHist] = useState<string[]>([]);
  const [h, setH] = useState(-1);
  /** /match 找到好几条时列出来，点一个打开 */
  const [found, setFound] = useState<TermRef[] | null>(null);
  const [help, setHelp] = useState(false);
  const match = async (q: string) => {
    const eng = termEngine();
    if (!q) { setErr('要写名字，比如 /match 魔法飞弹'); return; }
    if (!eng) return;
    const list = await searchTerms(eng, q);
    if (!list.length) { setErr(`没找到「${q}」`); setFound(null); return; }
    // 只有一条、或者名字完全对上：直接发；否则列出来让人挑
    const low = q.toLowerCase();
    const exact = list.filter((r) => r.name === q || r.en?.toLowerCase() === low);
    if (list.length === 1 || exact.length === 1) { share((exact[0] ?? list[0])); return; }
    setFound(list);
  };
  const share = (r: TermRef) => { combat.shareTerm({ kind: r.kind, name: r.name, ...(r.source ? { source: r.source } : {}) }); setFound(null); };
  const send = () => {
    const t = text.trim();
    if (!t) return;
    const done = () => { setErr(''); setFound(null); setText(''); setHist([t, ...hist.filter((x) => x !== t)].slice(0, 20)); setH(-1); };
    // /save /check /next /undo /h（解析在 lib/commands.ts）
    const pc = parseCommand(t);
    if (pc) {
      if (pc.kind === 'error') { setErr(pc.message); return; }
      if (pc.kind === 'help') { setHelp(true); done(); return; }
      // 被拒绝（比如还有决定没答）：原因留在指令框下面，指令不清掉
      const rejected = (r: { status: string; reason?: string }) => { if (r.status !== 'rejected') return false; setErr(r.reason ?? '没做成'); return true; };
      if (pc.kind === 'next') { if (!rejected(combat.dispatch({ type: 'nextTurn' }))) done(); return; }
      if (pc.kind === 'undo') { combat.undo(pc.n); done(); return; }
      const ids = combat.picked();
      if (!ids.length) { setErr(pc.kind === 'mod' ? '先选中要改的人（Shift 点可以多选）' : '先选中要掷的人（Shift 点可以多选）'); return; }
      if (pc.kind === 'mod') {
        const tpl = modTemplate(pc.stat, pc.n, { ability: pc.ability, skill: pc.skill });
        for (const id of ids) if (rejected(combat.dispatch({ type: 'applyEffect', to: id, inline: tpl as never, name: tpl.name }))) return;
        done();
        return;
      }
      if (pc.kind === 'save') {
        if (rejected(combat.dispatch({ type: 'groupRoll', kind: 'save', ids, ability: pc.ability, dc: pc.dc, ...(pc.damage ? { damage: pc.damage, half: pc.half } : {}) }))) return;
      } else {
        if (rejected(combat.dispatch({ type: 'groupRoll', kind: 'check', ids, ability: pc.ability, ...(pc.skill ? { skill: pc.skill } : {}), ...(pc.dc ? { dc: pc.dc } : {}) }))) return;
      }
      done();
      return;
    }
    const mm = t.match(/^\/match(?:\s+([\s\S]*))?$/i);
    if (mm) {
      void match((mm[1] ?? '').trim());
      setHist([t, ...hist.filter((x) => x !== t)].slice(0, 20));
      setH(-1);
      setText('');
      return;
    }
    // 批量结算：作用在「主选 + Shift 多选」上（/heal 10 · /damage 8 火焰 · /temphp 5 · /cond 中毒）
    const mm2 = t.match(/^\/(heal|damage|temphp|cond|uncond)(?:\s+([\s\S]*))?$/i);
    if (mm2) {
      const kind = mm2[1].toLowerCase() as 'heal' | 'damage' | 'temphp' | 'cond' | 'uncond';
      const rest = (mm2[2] ?? '').trim();
      const need = kind === 'cond' ? '要写状态名，比如 /cond 中毒（/cond 力竭 2 = 加两级）' : kind === 'uncond' ? '要写状态名，比如 /uncond 中毒' : '要写数值，比如 /heal 10';
      if (!rest) { setErr(need); return; }
      if (kind === 'cond' || kind === 'uncond') {
        const [cond, ...notes] = rest.split(/\s+/);
        // 第二个词是数字 = 加几次（分等级的状态：加几级）
        const err = combat.batch(kind, Number(notes[0]) || 1, cond);
        if (err) { setErr(err); return; }
        setErr(''); setFound(null); setText('');
        setHist([t, ...hist.filter((x) => x !== t)].slice(0, 20)); setH(-1);
        void notes;
        return;
      }
      const words = rest.split(/\s+/);
      // 末尾写 o（或「暗」）= DM 暗中执行：玩家的日志里不显示
      const quiet = words.length > 1 && /^(o|暗)$/i.test(words[words.length - 1]);
      if (quiet) words.pop();
      if (quiet && ui.remote && ui.remote.role !== 'dm') { setErr('只有 DM 能暗中执行'); return; }
      const [numRaw, ...types] = words;
      // 数字或骰子（2d6+3 / 8d6）都行，掷骰交给 batch（会进日志）
      // 伤害类型认缩写（f / fi / fire / 火焰）
      const dt = types.length ? damageType(types.join(' ')) : '钝击';
      if (kind === 'damage' && !dt) { setErr(`「${types.join(' ')}」不是伤害类型。输入 /h 看缩写`); return; }
      const err = combat.batch(kind === 'temphp' ? 'tempHp' : kind, numRaw, dt ?? '钝击', quiet);
      if (err) { setErr(err); return; }
      setErr(''); setFound(null); setText('');
      setHist([t, ...hist.filter((x) => x !== t)].slice(0, 20)); setH(-1);
      return;
    }
    setFound(null);
    const e = combat.say(t);
    if (e) { setErr(e); return; }
    setErr('');
    setHist([t, ...hist.filter((x) => x !== t)].slice(0, 20));
    setH(-1);
    setText('');
  };
  return (
    <div className="cmdbox">
      <input
        value={text} placeholder="说话，或者 /h 看指令" title="输入 /h 看全部指令"
        onChange={(e) => { setText(e.target.value); setErr(''); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') send();
          // 上下键翻之前发过的
          else if (e.key === 'ArrowUp' && hist.length) { const k = Math.min(hist.length - 1, h + 1); setH(k); setText(hist[k]); e.preventDefault(); }
          else if (e.key === 'ArrowDown' && h >= 0) { const k = h - 1; setH(k); setText(k >= 0 ? hist[k] : ''); e.preventDefault(); }
        }}
        aria-label="指令"
      />
      {err && <div className="dangerline tiny">{err}</div>}
      {/* 打到一半（还没空格）时提示对得上的指令 */}
      {!err && /^\/\S*$/.test(text) && (() => {
        const w = text.slice(1).toLowerCase();
        const hits = HELP.filter(([u]) => u.split(/\s*·\s*/).some((x) => x.startsWith('/') && x.slice(1).toLowerCase().startsWith(w)));
        return hits.length ? <div className="cmd-hint tiny">{hits.map(([u, d]) => <div key={u}><code>{u}</code> <span className="faint">{d}</span></div>)}</div> : null;
      })()}
      {help && (
        <div className="cmd-help tiny">
          {HELP.map(([u, d]) => <div key={u}><code>{u}</code> <span className="faint">{d}</span></div>)}
          <div><b>伤害类型</b> <span className="faint">{DAMAGE_HELP}</span></div>
          <div><b>属性</b> <span className="faint">{ABIL_HELP}</span></div>
          <div><b>技能</b> <span className="faint">英文前几个字母就行：perc 察觉 · ste 隐匿 · ath 运动 · inv 调查 · ins 洞悉…，中文名也行</span></div>
          <div className="faint">作用在选中的人身上（Shift 点可以多选）。上下键翻之前发过的。</div>
          <button className="btn ghost sm" onClick={() => setHelp(false)}>收起</button>
        </div>
      )}
      {found && (
        <div className="match-list">
          {found.map((r) => (
            <button key={r.kind + r.name} className="tag" onClick={() => share(r)} title="发到日志">
              <Term {...r} inButton>{r.name}</Term>{r.en && <small>{r.en}</small>}<small>{KIND_LABEL[r.kind] ?? r.kind}</small>
            </button>
          ))}
          <button className="btn ghost sm" onClick={() => setFound(null)}>不发了</button>
        </div>
      )}
    </div>
  );
}


