/**
 * 人物卡的「数据」页：这张卡的每一项能力背后是什么数据，以及怎么补、怎么改。
 *
 * 一项能力有三层：原文（5etools）、卡面数据（人物卡怎么算：加值、授予、选择、资源）、
 * 战斗数据（战斗里怎么动）。这里把三层并排摆出来，标出谁写的（手写 / AI 未审 / 没有）。
 *
 * 改一项能力 =「覆盖规则」：和资料库「新建」走同一个编辑器（LibraryEditor），存进自己的资料库；
 * 卡在战役里就顺手放进这个战役（覆盖规则对所有成员生效，玩家放的要 DM 启用），不在战役里就给这张卡勾上。
 * 「资料库内容」列出这张卡可以勾的：在战役里 = 战役放进来的新资源；不在 = 自己资料库里的全部。
 * 老的卡上家规（char.homerules，自定义种族也是它）照旧能编辑、移除。
 */
import { useMemo, useState } from 'react';
import { HR_SOURCE, sourceKeyOf, type HomeRuleEntry, type Json, type SourceSpec } from '../../src/sheet';
import { Entries } from '../components/Entries';
import { Term } from '../components/Term';
import { termOfKey } from '../lib/terms';
import { Field, Panel, Tag } from '../components/ui';
import type { Engine } from '../lib/engine';
import { cardCampaign, combatFor, effectiveItems, newItemId, newPartId, personalPicksOf, pickablesOf, saveLibraryItem, shareItem, useHub, useLibrary, type LibraryItem } from '../lib/library';
import { ModsEditor } from '../components/ModsEditor';
import { LibraryEditor } from '../components/LibraryEditor';
import { kindOfKey, modeOf } from '../../src/library';
import { actions, stripDerived, useApp } from '../lib/store';
import { useSync } from '../lib/sync';

interface Props { engine: Engine; id: string; char: Json; sheet: Json }

const KIND_CN: Record<string, string> = {
  race: '种族', background: '背景', feat: '专长', classFeature: '职业特性', subclassFeature: '子职特性',
  optfeature: '可选特性', homerule: '家规 / 导入', item: '物品', spell: '法术',
};
const RECOVERY = [['long', '长休恢复'], ['short', '短休恢复'], ['none', '不自动恢复']] as const;

/** 去掉内部字段（_ 开头），给人看 */
const clean = (v: unknown): unknown => (Array.isArray(v) ? v.map(clean)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('_')).map(([k, x]) => [k, clean(x)])) : v);

function originalEntries(engine: Engine, char: Json, s: SourceSpec): Json[] {
  const res = char._resolved || {};
  if (s.kind === 'classFeature' || s.kind === 'subclassFeature') {
    for (const k of res.classes || []) {
      if (k.cls?.name !== s.cls) continue;
      const f = [...(k.features || []), ...(k.subFeatures || [])].find((x: Json) => x.name === s.name && x.level === s.level);
      if (f) return f.entries || [];
    }
  }
  if (s.kind === 'feat') return (res.feats || []).find((f: Json) => f.name === s.name)?.entries || [];
  if (s.kind === 'race') return res.race?.entries || [];
  if (s.kind === 'background') return res.background?.entries || [];
  if (s.kind === 'optfeature') {
    return (engine.env.store.data.optionalfeatures?.optionalfeature || []).find((o: Json) => o.name === s.name && o.source === s.source)?.entries || [];
  }
  if (s.kind === 'homerule') {
    const h = (char.homerules || []).find((x: HomeRuleEntry) => x.id === s.name);
    return h?.entries || (h?.text ? [h.text] : []);
  }
  return [];
}

/**
 * 资料库 / 战役覆盖了的能力：卡上收集到的是那条家规（`HR:<id>`），这里换回被覆盖的那条来显示 ——
 * 原文、类别、战斗数据都按被覆盖的键找（不然自制子职的每条特性都显示成「家规 / 导入」、没有原文）。
 */
function coveredSpec(char: Json, s: SourceSpec): SourceSpec | null {
  if (s.source !== HR_SOURCE || !s.covers || !s.covers.includes(':')) return null;
  const p = s.covers.split(':');
  if (p.length === 4) {
    const [source, cls, name, lv] = p;
    const sub = (char._resolved?.classes || []).some((k: Json) => k.cls?.name === cls && (k.subFeatures || []).some((f: Json) => f.name === name && f.level === Number(lv)));
    return { source, cls, name, level: Number(lv), kind: sub ? 'subclassFeature' : 'classFeature' };
  }
  return { source: p[0], name: p.slice(1).join(':'), kind: 'feat' };
}

/** 5etools 原文 → 纯文字（给编辑器的「说明」）：{@tag 文字|出处} 只留文字，列表、小节一行一条 */
const plainText = (x: unknown): string => {
  if (typeof x === 'string') return x.replace(/\{@\w+ ([^|}]*)[^}]*\}/g, '$1');
  if (Array.isArray(x)) return x.map(plainText).filter(Boolean).join('\n');
  if (x && typeof x === 'object') {
    const o = x as Json;
    const body = plainText(o.entries ?? o.items ?? o.entry ?? '');
    return o.name ? `${o.name}：${body}` : body;
  }
  return '';
};

const hasCardData = (a: Json) => !!a && ['mods', 'grants', 'choices', 'resources'].some((k) => (a[k] || []).length);
const isAiCard = (a: Json) => !!a && (a.confidence === 'ai' || (a.resources || []).some((r: Json) => r.by === 'ai'));

export function SheetData(p: Props) {
  const { engine, char } = p;
  const sources = engine.env.abilities.collectSources(char);
  const homerules: HomeRuleEntry[] = char.homerules || [];
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<HomeRuleEntry | null>(null);
  const cid = cardCampaign(useApp().cards[p.id]);
  const hub = useHub(cid);
  const sync = useSync();
  const [msg, setMsg] = useState('');
  /** 正在改的那条（覆盖规则）：已有的就是我库里那条，没有就是新草稿 */
  const [edit, setEdit] = useState<LibraryItem | null>(null);
  /** 生效内容（我的库 + 这个战役开着的）里给这条能力补的战斗数据 */
  const hubCombatOf = (key: string) => combatFor(key, hub);
  const campIds = new Set(effectiveItems(hub).flatMap((it) => (it.parts ?? []).map((x) => x.id)));
  // 资料库内容：在战役里 = 战役放进来的新资源（覆盖规则自动生效，不用勾）；不在战役里 = 自己资料库里的全部（都要勾）
  const myItems = useLibrary();
  const pickables = (cid ? pickablesOf(hub) : personalPicksOf(myItems)).filter((x, i, a) => a.findIndex((y) => y.part.id === x.part.id) === i);
  const picked: string[] = char.hrPicked || [];
  const togglePick = (hrId: string) => actions.update(p.id, (c) => {
    const cur: string[] = c.hrPicked || [];
    c.hrPicked = cur.includes(hrId) ? cur.filter((x) => x !== hrId) : [...cur, hrId];
  });

  const saveHr = (e: HomeRuleEntry) => {
    actions.update(p.id, (c) => {
      const list: HomeRuleEntry[] = c.homerules || [];
      const i = list.findIndex((x) => x.id === e.id);
      c.homerules = i >= 0 ? list.map((x) => (x.id === e.id ? e : x)) : [...list, e];
    });
    setEditing(null);
  };
  const removeHr = (hrId: string) => actions.update(p.id, (c) => { c.homerules = (c.homerules || []).filter((x: HomeRuleEntry) => x.id !== hrId); });

  /** 改这一项能力：我库里已经有覆盖它的就打开那条，没有就起一份草稿（覆盖规则，键 = 这项能力的键） */
  const startEdit = (s: SourceSpec, key: string) => {
    const mine = myItems.find((it) => (it.parts ?? []).some((x) => x.key === key));
    if (mine) { setEdit(mine); return; }
    setEdit({
      id: newItemId(), kind: kindOfKey(key), mode: 'rule', name: s.name,
      text: plainText(originalEntries(engine, char, s)),
      ref: { kind: kindOfKey(key), source: s.source, name: s.name, ...(s.cls ? { cls: s.cls } : {}), ...(s.level !== undefined ? { level: s.level } : {}) },
      parts: [{ id: newPartId(), key, name: s.name }],
      by: 'hand', reviewed: true,
    });
  };
  /** 存进资料库；在战役里就放进这个战役，不在就给这张卡勾上（不然自己的卡不套用） */
  const saveEdit = async (it: LibraryItem): Promise<string[]> => {
    const problems = await saveLibraryItem(it);
    if (problems.length) return problems;
    if (cid) {
      const state = await shareItem(cid, it.id);
      setMsg(state === 'pending' ? `「${it.name}」已存进你的资料库并放进本战役，等 DM 启用后生效。` : `「${it.name}」已存进你的资料库，本战役已生效。`);
    } else {
      actions.update(p.id, (c) => {
        const cur: string[] = c.hrPicked || [];
        c.hrPicked = [...new Set([...cur, ...it.parts.map((x) => x.id)])];
      });
      setMsg(`「${it.name}」已存进你的资料库，这张卡已套用。`);
    }
    return [];
  };

  return (
    <div className="stack">
      <Panel
        title="角色能力数据"
        aside={<>
          <span>{sources.length} 项</span>

        </>}
        flush
      >
        <table className="rows datatable">
          <thead><tr><th>能力</th><th>类别</th><th>卡面数据</th><th>战斗数据</th><th /></tr></thead>
          <tbody>
            {sources.map((s0) => {
              // 覆盖了的：按被覆盖的那条显示（卡面数据仍是实际生效的那份）
              const cov = coveredSpec(char, s0);
              const card = engine.env.abilities.resolve(s0);
              const s = cov ?? s0;
              const key = sourceKeyOf(s);
              const isHr = s.source === HR_SOURCE;
              const hr = isHr ? homerules.find((x) => x.id === s.name) : homerules.find((x) => x.covers === key);
              // 家规（新内容）的战斗数据也在资料库里，键是 HR:<id>，和卡上这条能力的键一样
              const hubC = hubCombatOf(key);
              const combat = (hubC?.part.combat?.entry as import('../../src/combat').Entry | undefined) ?? engine.rules.entry(key);
              const aiTag = (combat?.tags || []).includes('ai');
              const rowOpen = open === key;
              return (
                <FragmentRow key={key}>
                  <tr className={rowOpen ? 'on' : ''} onClick={() => setOpen(rowOpen ? null : key)} style={{ cursor: 'pointer' }}>
                    <td className="serif">{isHr ? <>{hr?.name || s.displayName || s.name}{campIds.has(s.name) && <Tag>本团</Tag>}</> : (() => { const t = termOfKey(key); return t ? <Term {...t} inButton>{s.name}</Term> : s.name; })()}{cov && <Tag title={`由资料库条目「${s0.displayName || s0.name}」提供数据`}>{campIds.has(s0.name) ? '本团资料' : '我的资料'}</Tag>}{s.level ? <span className="faint small"> {s.level} 级</span> : null}</td>
                    <td className="small muted">{KIND_CN[s.kind] ?? s.kind}{s.cls ? ` · ${s.cls}` : ''}</td>
                    <td>
                      {hr && !isHr ? <Tag tone="warn">家规覆盖</Tag>
                        : hasCardData(card) ? <Tag tone={isAiCard(card) ? undefined : 'accent'}>{isAiCard(card) ? 'AI 生成' : '已有'}</Tag>
                          : <span className="faint small">无</span>}
                    </td>
                    <td>
                      {combat ? <Tag tone={aiTag ? undefined : 'accent'}>{hubC ? (hubC.from === 'mine' ? '我的库 · ' : '本团 · ') : ''}{aiTag ? (hubC?.item.reviewed ? 'AI · 已复核' : 'AI · 待复核') : '手动配置'}{combat.automation && combat.automation !== 'full' ? ` · ${combat.automation === 'manual' ? '手动' : '部分'}` : ''}</Tag>
                          : <span className="faint small">无</span>}
                    </td>
                    <td className="tiny faint">{rowOpen ? '收起' : '展开'}</td>
                  </tr>
                  {rowOpen && (
                    <tr className="detail"><td colSpan={5}>
                      <div className="datagrid">
                        <section>
                          <h4>原文</h4>
                          <div className="prose small"><Entries entries={originalEntries(engine, char, s)} /></div>
                        </section>
                        <section>
                          <h4>卡面数据 <span className="faint tiny">{key}</span></h4>
                          {hasCardData(card) ? <pre className="json">{JSON.stringify(clean({ mods: card.mods, grants: card.grants, choices: card.choices, resources: card.resources }), null, 1)}</pre>
                            : <div className="small muted">无：该能力暂未配置人物卡自动加值或授予项。</div>}
                        </section>
                        <section>
                          <h4>战斗数据</h4>
                          {combat ? <pre className="json">{JSON.stringify(combat, null, 1)}</pre>
                            : <div className="small muted">无：战斗中需手动结算效果。</div>}
                        </section>
                      </div>
                      <div className="row" style={{ marginTop: 8 }}>
                        {isHr && hr && <>
                          <button className="btn sm" onClick={() => setEditing(hr)}>编辑</button>
                          <button className="btn ghost sm danger" onClick={() => { if (confirm(`移除「${hr.name}」？`)) removeHr(hr.id); }}>移除</button>
                        </>}
                        {!isHr && (hr
                          ? <>
                            <button className="btn sm" onClick={() => setEditing(hr)}>编辑家规</button>
                            <button className="btn ghost sm danger" onClick={() => { if (confirm('删除此条家规并恢复官方规则数据？')) removeHr(hr.id); }}>恢复官方数据</button>
                          </>
                          : null)}
                        {!isHr && sync.user && (
                          <button className="btn sm" onClick={() => startEdit(s, key)} title="在资料库里写一条覆盖它的规则（可以用 AI 生成数据）">{hubC?.from === 'mine' ? '编辑我改的版本…' : '改这条规则…'}</button>
                        )}
                      </div>
                    </td></tr>
                  )}
                </FragmentRow>
              );
            })}
          </tbody>
        </table>
      </Panel>

      {msg && <div className="small ok">{msg}</div>}

      {pickables.length > 0 && (
        <Panel title="资料库内容" aside={<span className="small muted">{cid ? '本战役放进来的新资源，勾上加到这张卡' : '你资料库里的内容，勾上才对这张卡生效'}</span>}>
          <div className="stack" style={{ gap: 4 }}>
            {pickables.map(({ part, item }) => (
              <label key={part.id} className="row small" style={{ gap: 6, alignItems: 'flex-start' }}>
                <input type="checkbox" checked={picked.includes(part.id)} onChange={() => togglePick(part.id)} />
                <span className="serif" style={{ minWidth: 100 }}>{part.name || item.name}</span>
                <Tag tone={modeOf(item) === 'new' ? 'accent' : 'warn'}>{modeOf(item) === 'new' ? '新资源' : part.key && !part.key.startsWith('HR:') ? '覆盖' : '家规'}</Tag>
                <span className="muted">{(part.text ?? item.text ?? '').slice(0, 120)}{(part.text ?? item.text ?? '').length > 120 ? '…' : ''}</span>
              </label>
            ))}
          </div>
        </Panel>
      )}


      {edit && (
        <LibraryEditor
          item={edit} engine={engine} cid={cid}
          onClose={() => setEdit(null)}
          onSave={saveEdit}
        />
      )}

      {editing && <HrEditor engine={engine} entry={editing} onCancel={() => setEditing(null)} onSave={saveHr} />}
    </div>
  );
}

function FragmentRow({ children }: { children: React.ReactNode }) { return <>{children}</>; }

/* ───────────── 家规编辑器 ───────────── */

function HrEditor({ engine, entry, onSave, onCancel }: { engine: Engine; entry: HomeRuleEntry; onSave: (e: HomeRuleEntry) => void; onCancel: () => void }) {
  const [e, setE] = useState<HomeRuleEntry>(structuredClone(entry));
  // 表单改的是 e.mods / e.grants；「JSON」页签用 adv 接管
  const [jsonMode, setJsonMode] = useState(false);
  const [adv, setAdv] = useState(JSON.stringify({ mods: e.mods || [], grants: e.grants || [], choices: e.choices || [] }, null, 1));
  const syncAdv = (patch: { mods?: Json[]; grants?: Json[] }) => {
    const next = { ...e, ...patch } as HomeRuleEntry;
    setE(next);
    setAdv(JSON.stringify({ mods: next.mods || [], grants: next.grants || [], choices: next.choices || [] }, null, 1));
  };
  const [err, setErr] = useState('');
  const res: Json[] = e.resources || [];
  const setRes = (i: number, patch: Json) => setE({ ...e, resources: res.map((r, j) => (j === i ? { ...r, ...patch } : r)) });

  const save = () => {
    let parsed: Json;
    try { parsed = JSON.parse(adv || '{}'); } catch (x) { setErr('JSON 格式无效：' + (x as Error).message); return; }
    for (const r of res) {
      if (!r.name?.trim()) { setErr('请填写资源池名称'); return; }
      const v = engine.env.resources.resolveFormula(r.formula, { level: 20, pb: 6, 'mod:str': 3, 'mod:dex': 3, 'mod:con': 3, 'mod:int': 3, 'mod:wis': 3, 'mod:cha': 3 }, null);
      if (v == null) { setErr(`资源池「${r.name}」的上限公式「${r.formula}」无法解析（支持数字、pb、wis、max(1, cha) 等表达式）。`); return; }
    }
    onSave({
      ...e, name: e.name?.trim() || '未命名',
      mods: parsed.mods || [], grants: parsed.grants || [], choices: parsed.choices || [],
      resources: res.map((r) => ({ ...r, id: r.id || `${e.id}-${r.name}` })),
    });
  };

  return (
    <div className="overlay" onMouseDown={(ev) => { if (ev.target === ev.currentTarget) onCancel(); }}>
      <section className="panel dialog wide" role="dialog" aria-modal="true">
        <header><h3>{e.covers ? `家规覆盖：${e.covers}` : '家规 / 导入能力'}</h3></header>
        <div className="body">
          <Field label="名称"><input value={e.name || ''} onChange={(x) => setE({ ...e, name: x.target.value })} /></Field>
          <Field label="说明（显示于人物卡）"><textarea rows={2} value={e.text || ''} onChange={(x) => setE({ ...e, text: x.target.value })} /></Field>
          <div>
            <div className="small faint" style={{ marginBottom: 4 }}>资源池（同步至人物卡与战斗栏）</div>
            {res.map((r, i) => (
              <div className="row" key={i} style={{ marginBottom: 4 }}>
                <input placeholder="名称" value={r.name || ''} onChange={(x) => setRes(i, { name: x.target.value })} style={{ width: 140 }} />
                <input placeholder="上限公式：如 1、pb、max(1, wis)" value={String(r.formula ?? '')} onChange={(x) => setRes(i, { formula: x.target.value })} style={{ width: 170 }} />
                <select value={r.recovery || 'long'} onChange={(x) => setRes(i, { recovery: x.target.value })}>
                  {RECOVERY.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
                <button className="btn ghost sm danger" onClick={() => setE({ ...e, resources: res.filter((_, j) => j !== i) })}>移除</button>
              </div>
            ))}
            <button className="btn sm" onClick={() => setE({ ...e, resources: [...res, { name: e.name || '', formula: '1', recovery: 'long' }] })}>添加资源池</button>
          </div>
          <div className="row" style={{ margin: "8px 0 4px", gap: 8, alignItems: "center" }}>
            <span className="small bold">能力效果配置</span>
            <span style={{ flex: 1 }} />
            <button className={jsonMode ? "btn sm" : "btn sm primary"} onClick={() => setJsonMode(false)}>表单</button>
            <button className={jsonMode ? "btn sm primary" : "btn sm"} onClick={() => { setAdv(JSON.stringify({ mods: e.mods || [], grants: e.grants || [], choices: e.choices || [] }, null, 1)); setJsonMode(true); }}>JSON</button>
          </div>
          {jsonMode ? (
            <>
              <div className="tiny faint">原始 JSON（mods / grants / choices，保存时以此处内容为准）</div>
              <textarea rows={10} className="mono" value={adv} onChange={(x) => setAdv(x.target.value)} style={{ width: "100%", marginTop: 6 }} />
            </>
          ) : (
            <ModsEditor mods={(e.mods || []) as Json[]} grants={(e.grants || []) as Json[]} onChange={syncAdv} />
          )}
          {err && <div className="dangerline small">{err}</div>}
        </div>
        <footer>
          <button className="btn" onClick={onCancel}>取消</button>
          <button className="btn primary" onClick={save}>保存</button>
        </footer>
      </section>
    </div>
  );
}
