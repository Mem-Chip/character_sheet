/** 人物卡「物品」页：钱包（收支流水）、负重、同调、装备槽（装备中）/ 背包、加物品（普通装备、魔法物品、自定义） */
import { useMemo, useState } from 'react';
import type { CharData, Json } from '../../src/sheet';
import { BOTH_HANDS, DEFAULT_SLOTS, LOOSE, Source, allSlots, materializeSlots, slotsFor } from '../../src/sheet';
import { healDiceOf, isConsumable } from '../../src/bridge/from-sheet';
import { NumInput, Panel } from '../components/ui';
import { Term } from '../components/Term';
import { StartingEquipmentDialog } from '../components/StartingEquipmentDialog';
import type { Engine } from '../lib/engine';
import { actions } from '../lib/store';

const upd = (id: string, fn: (c: CharData) => void) => actions.update(id, fn);

const COINS: Array<[string, string, number]> = [['pp', '铂币', 10], ['gp', '金币', 1], ['ep', '银金币', 0.5], ['sp', '银币', 0.1], ['cp', '铜币', 0.01]];
const COIN_ALIAS: Array<[RegExp, string]> = [[/^(pp|铂|铂金|铂币|铂金币)$/i, 'pp'], [/^(gp|金|金币)$/i, 'gp'], [/^(ep|银金|银金币)$/i, 'ep'], [/^(sp|银|银币)$/i, 'sp'], [/^(cp|铜|铜币)$/i, 'cp']];
const RARITY: Record<string, string> = { common: '普通', uncommon: '非普通', rare: '珍稀', 'very rare': '非常珍稀', legendary: '传说', artifact: '神器', varies: '不定' };

/** 「+15金 -3 银」「-2gp」→ { gp: 15, sp: -3 } */
function parseCoins(s: string): Record<string, number> | null {
  const out: Record<string, number> = {};
  const re = /([+-]?)\s*(\d+)\s*([a-z]+|[一-鿿]+)/gi;
  let m: RegExpExecArray | null, any = false;
  while ((m = re.exec(s))) {
    const coin = COIN_ALIAS.find(([r]) => r.test(m![3]))?.[1];
    if (!coin) return null;
    out[coin] = (out[coin] ?? 0) + (m[1] === '-' ? -1 : 1) * Number(m[2]);
    any = true;
  }
  return any ? out : null;
}

/** 掷「2d4 + 2」 */
function rollText(d: string): number {
  const m = /(\d+)d(\d+)\s*([+-]\s*\d+)?/.exec(d);
  if (!m) return Number(d) || 0;
  let t = Number((m[3] ?? '0').replace(/\s/g, ''));
  for (let i = 0; i < Number(m[1]); i++) t += 1 + Math.floor(Math.random() * Number(m[2]));
  return t;
}

export function SheetItems({ engine, id, char, sheet }: { engine: Engine; id: string; char: Json; sheet: Json }) {
  const env = engine.env;
  /** 一类物品（赌局 / 奥术法器 / 德鲁伊法器…）：物品行里让玩家挑一件具体的 */
  const groups = env.items.groups();
  const eq: Json[] = char.equipment || [];
  const resolved: Json[] = char._resolved?.equipment || [];
  const purse = char.purse || {};
  const weight = env.items.weight(char, sheet);
  const attuned = eq.filter((e) => e.attuned).length;
  const [flow, setFlow] = useState('');
  const [flowNote, setFlowNote] = useState('');
  const [flowErr, setFlowErr] = useState('');
  const [msg, setMsg] = useState('');
  const [openEq, setOpenEq] = useState(false);

  const total = COINS.reduce((a, [k, , v]) => a + (Number(purse[k]) || 0) * v, 0);
  const applyFlow = () => {
    const d = parseCoins(flow);
    if (!d) { setFlowErr('写成「+15 金」「-3 银 -2 铜」这样'); return; }
    upd(id, (c) => {
      c.purse = { ...(c.purse || {}) };
      for (const [k, n] of Object.entries(d)) c.purse[k] = Math.max(0, (Number(c.purse[k]) || 0) + n);
      c.purseLog = [{ at: Date.now(), delta: d, note: flowNote.trim() }, ...(c.purseLog || [])].slice(0, 50);
    });
    setFlow(''); setFlowNote(''); setFlowErr('');
  };

  const use = (i: number) => {
    const r = resolved[i];
    const heal = healDiceOf(r?._ent);
    let note = `用掉一个「${eq[i].name}」`;
    upd(id, (c) => {
      const e = c.equipment[i];
      const q = (Number(e.qty) || 1) - 1;
      if (q <= 0) c.equipment.splice(i, 1); else e.qty = q;
      if (heal) {
        const n = rollText(heal);
        const max = sheet.hpMax ?? 0;
        const cur = c.hp?.current ?? max;
        const next = Math.min(max, cur + n);
        c.hp = { ...(c.hp || {}), current: next >= max ? null : next };
        note += `：${heal} = ${n}，生命值 ${cur} → ${next}`;
      }
    });
    setMsg(note + (heal ? '' : '（效果请自己处理）'));
  };

  const rows = eq.map((e, i) => ({ e, r: resolved[i], i }));
  // ---- 装备槽 ----
  const slotOf = (i: number): string | null => resolved[i]?.slot ?? null;
  const slots = allSlots(char.customSlots);
  const custom = slots.filter((s) => !DEFAULT_SLOTS.includes(s));
  /** 某个槽现在放着谁（双手武器两只手都算） */
  const holders = (s: string) => rows.filter(({ i }) => slotOf(i) === s || (slotOf(i) === BOTH_HANDS && (s === '右手' || s === '左手')));
  /** 放进 / 拿出某个槽：先把自动放的位置固化下来，再把占着位置的换回背包 */
  const setSlot = (i: number, s: string | null) => upd(id, (c) => {
    const list: Json[] = c.equipment || [];
    materializeSlots(list, resolved, c.customSlots);
    if (s && s !== LOOSE) {
      const hit = (x: string | undefined) => x === s || (s === BOTH_HANDS && (x === '右手' || x === '左手' || x === BOTH_HANDS))
        || (x === BOTH_HANDS && (s === '右手' || s === '左手'));
      list.forEach((e, k) => { if (k !== i && hit(e.slot)) { delete e.slot; e.equipped = false; } });
    }
    if (s) { list[i].slot = s; list[i].equipped = true; } else { delete list[i].slot; list[i].equipped = false; }
    c.equipment = list;
  });
  const slotLabel = (s: string) => (s === BOTH_HANDS ? '双手' : s);
  /** 「装备到…」下拉：能放的槽，占着的写上会换下谁 */
  const slotPicker = (i: number, cur: string | null) => {
    const opts = slotsFor(resolved[i]?._ent, eq[i].name, custom);
    return (
      <select value={cur ?? ''} title="装备到哪个槽" onChange={(ev) => setSlot(i, ev.target.value || null)}>
        {!cur && <option value="">装备到…</option>}
        {opts.map((s) => {
          const who = s === LOOSE ? [] : (s === BOTH_HANDS ? [...holders('右手'), ...holders('左手')] : holders(s)).filter((x) => x.i !== i);
          const names = [...new Set(who.map((x) => x.e.name))];
          return <option key={s} value={s}>{slotLabel(s)}{names.length ? `（换下 ${names.join('、')}）` : ''}</option>;
        })}
      </select>
    );
  };
  const [newSlot, setNewSlot] = useState('');
  const addSlot = () => {
    const nm = newSlot.trim();
    if (!nm || slots.includes(nm) || nm === BOTH_HANDS) return;
    upd(id, (c) => { c.customSlots = [...(c.customSlots || []), nm]; });
    setNewSlot('');
  };
  const removeSlot = (s: string) => upd(id, (c) => {
    const list: Json[] = c.equipment || [];
    materializeSlots(list, resolved, c.customSlots);
    for (const e of list) if (e.slot === s) { delete e.slot; e.equipped = false; }
    c.customSlots = (c.customSlots || []).filter((x: string) => x !== s);
  });
  const table = (list: typeof rows) => (
    <table className="rows items-table">
      <tbody>
        {list.map(({ e, r, i }) => {
          const ent = r?._ent;
          const rarity = ent?.rarity && ent.rarity !== 'none' ? RARITY[ent.rarity] ?? ent.rarity : '';
          const needAttune = !!ent?.reqAttune;
          const mundaneGear = ent && (ent.weapon || ent.armor || String(ent.type).split('|')[0] === 'S') && !ent.bonusWeapon && !ent.bonusAc && !rarity;
          return (
            <tr key={i}>
              <td className="serif">
                {ent && !e.custom ? <Term kind="item" name={ent.name}>{e.name}</Term> : e.name}
                {e.bonus ? <b className="tiny"> +{e.bonus}</b> : null}
                {rarity && <span className="tag">{rarity}</span>}
                {needAttune && <span className={'tag' + (e.attuned ? ' on' : '')} title={typeof ent.reqAttune === 'string' ? `需要同调（${ent.reqAttune}）` : '需要同调才生效'}>{e.attuned ? '已同调' : '需同调'}</span>}
                {!ent && !e.custom && (() => {
                  // 一类物品（赌局 / 奥术法器 / 德鲁伊法器…）：让玩家当场挑一件具体的，挑完这行就正常生效
                  const grp = groups.get(e.name);
                  if (!grp?.items.length) return <span className="warnline tiny"> 数据里找不到</span>;
                  return (
                    <span className="tiny" style={{ marginLeft: 6 }}>
                      <span className="warnline">是一类物品</span>
                      <select
                        value=""
                        onChange={(ev) => { const nm = ev.target.value; if (!nm) return; upd(id, (c) => { c.equipment[i].name = nm; c.equipment[i].custom = undefined; }); }}
                        style={{ marginLeft: 4 }}
                      >
                        <option value="">选一件…</option>
                        {grp.items.map((nm) => <option key={nm} value={nm}>{nm}</option>)}
                      </select>
                    </span>
                  );
                })()}
                {Number(ent?.charges) > 0 && (() => {
                  const max = Number(ent.charges), used = Math.min(max, Number(e.chargesUsed) || 0);
                  const set = (u: number) => upd(id, (c) => { c.equipment[i].chargesUsed = Math.max(0, Math.min(max, u)); });
                  return (
                    <span className="tiny" style={{ marginLeft: 8 }} title={ent.recharge ? `恢复：${ent.recharge === 'dawn' ? '每天黎明' : ent.recharge}${ent.rechargeAmount ? `（${String(ent.rechargeAmount).replace(/\{@dice ([^}]+)\}/, '$1')}）` : ''}` : ''}>
                      充能 <b>{max - used}</b>/{max}
                      <button className="tag-x" disabled={used >= max} onClick={() => set(used + 1)} title="用掉 1">−</button>
                      <button className="tag-x" disabled={used <= 0} onClick={() => set(used - 1)} title="恢复 1">+</button>
                    </span>
                  );
                })()}
                {e.custom?.desc && <div className="tiny faint">{e.custom.desc}</div>}
              </td>
              <td style={{ width: 66 }}><NumInput min={1} value={e.qty ?? 1} onChange={(n) => upd(id, (c) => { c.equipment[i].qty = n; })} style={{ width: 56 }} /></td>
              <td className="r nowrap">
                {mundaneGear && (
                  <select value={e.bonus ?? 0} onChange={(ev) => upd(id, (c) => { const n = Number(ev.target.value); if (n) c.equipment[i].bonus = n; else delete c.equipment[i].bonus; })} title="魔法武器 / 护甲的加值">
                    <option value={0}>普通</option><option value={1}>+1</option><option value={2}>+2</option><option value={3}>+3</option>
                  </select>
                )}
                {ent && isConsumable(ent) && <button className="btn sm" onClick={() => use(i)}>使用</button>}
                {needAttune && (
                  <button className={'btn sm' + (e.attuned ? ' on' : '')} disabled={!e.attuned && attuned >= 3}
                    title={!e.attuned && attuned >= 3 ? '同调已满 3 个' : ''}
                    onClick={() => upd(id, (c) => { c.equipment[i].attuned = !e.attuned; })}>{e.attuned ? '解除同调' : '同调'}</button>
                )}
                {slotPicker(i, slotOf(i))}
                {slotOf(i) && <button className="btn sm" onClick={() => setSlot(i, null)}>卸下</button>}
                <button className="btn ghost sm" onClick={() => { if (confirm(`扔掉「${e.name}」？`)) upd(id, (c) => { c.equipment.splice(i, 1); }); }}>移除</button>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );

  return (
    <div className="items-page">
      <Panel title="钱包" aside={<span className="tiny">合计约 {Math.round(total * 100) / 100} 金币</span>}>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          {COINS.map(([k, label]) => (
            <label key={k} className="row tiny" style={{ gap: 4 }}>{label}
              <NumInput min={0} value={Number(purse[k]) || 0} onChange={(n) => upd(id, (c) => { c.purse = { ...(c.purse || {}), [k]: n }; })} style={{ width: 72 }} />
            </label>
          ))}
        </div>
        <div className="row" style={{ gap: 6, marginTop: 8 }}>
          <input value={flow} onChange={(e) => { setFlow(e.target.value); setFlowErr(''); }} placeholder="收支：+15 金、-3 银 -2 铜" style={{ width: 200 }} onKeyDown={(e) => e.key === 'Enter' && applyFlow()} />
          <input value={flowNote} onChange={(e) => setFlowNote(e.target.value)} placeholder="备注（买了什么、谁给的）" style={{ flex: 1, minWidth: 0 }} onKeyDown={(e) => e.key === 'Enter' && applyFlow()} />
          <button className="btn sm" onClick={applyFlow}>记一笔</button>
        </div>
        {flowErr && <div className="dangerline tiny">{flowErr}</div>}
        {(char.purseLog || []).length > 0 && (
          <details className="tiny" style={{ marginTop: 6 }}>
            <summary className="faint">最近的收支</summary>
            {(char.purseLog as Json[]).slice(0, 20).map((l, k) => (
              <div key={k} className="faint">{new Date(l.at).toLocaleDateString()}　{Object.entries(l.delta as Record<string, number>).map(([c, n]) => `${n > 0 ? '+' : ''}${n} ${COINS.find((x) => x[0] === c)?.[1] ?? c}`).join(' ')}{l.note ? `　${l.note}` : ''}</div>
            ))}
          </details>
        )}
      </Panel>

      <div className="row items-meta" style={{ gap: 18, alignItems: 'center' }}>
        <span className={weight.over ? 'warnline' : ''}>负重 <b>{weight.total}</b> / {weight.capacity} 磅{weight.over ? '（超重了）' : ''}{weight.unknown ? <span className="faint tiny">（{weight.unknown} 样不知道重量）</span> : null}</span>
        <span className={attuned > 3 ? 'warnline' : ''}>同调 <b>{attuned}</b> / 3</span>
        <button className="btn sm" style={{ marginLeft: 'auto' }} onClick={() => setOpenEq(true)}>填写起始装备…</button>
      </div>
      {msg && <div className="okline small">{msg} <button className="tag-x" onClick={() => setMsg('')}>✕</button></div>}

      <Panel title="装备中" aside={<span className="tiny">借机攻击只能用手上拿着的武器（背包里的攻击时可以顺手拔）；护甲穿在身体、盾牌拿在手上才算 AC；魔法物品要装备（和同调）才生效</span>} flush>
        <div className="slot-grid">
          {slots.map((s) => {
            const hs = holders(s);
            const two = hs.some((x) => slotOf(x.i) === BOTH_HANDS);
            return (
              <div key={s} className={'slot-cell' + (hs.length ? ' on' : '')}>
                <span className="slot-name">{s}</span>
                <span className="slot-item">
                  {hs.length ? hs.map((x) => x.e.name).join('、') + (two ? '（双手）' : '') : <span className="faint">空</span>}
                </span>
                {custom.includes(s) && <button className="tag-x" title={`删掉槽位「${s}」（里面的东西回背包）`} onClick={() => removeSlot(s)}>✕</button>}
              </div>
            );
          })}
          <div className="slot-cell add">
            <input value={newSlot} onChange={(ev) => setNewSlot(ev.target.value)} placeholder="自定义槽位：颈部、戒指…" onKeyDown={(ev) => ev.key === 'Enter' && addSlot()} />
            <button className="btn sm" disabled={!newSlot.trim() || slots.includes(newSlot.trim())} onClick={addSlot}>加槽位</button>
          </div>
        </div>
        {rows.some((x) => slotOf(x.i)) ? table(rows.filter((x) => slotOf(x.i))) : <div className="empty">没有装备任何东西。</div>}
      </Panel>
      <Panel title="背包" flush>
        {rows.some((x) => !slotOf(x.i)) ? table(rows.filter((x) => !slotOf(x.i))) : (
          <div className="empty">
            背包是空的。
            <button className="btn sm primary" style={{ marginLeft: 8 }} onClick={() => setOpenEq(true)}>填写起始装备…</button>
          </div>
        )}
      </Panel>
      {openEq && (
        <StartingEquipmentDialog
          engine={engine}
          id={id}
          char={char as CharData}
          onClose={() => setOpenEq(false)}
          onApplied={(note) => setMsg(note)}
        />
      )}
      <AddItem engine={engine} id={id} />
    </div>
  );
}

function AddItem({ engine, id }: { engine: Engine; id: string }) {
  const env = engine.env;
  const [q, setQ] = useState('');
  const [custom, setCustom] = useState({ name: '', weight: '', desc: '' });
  const all = useMemo(() => {
    const d = env.store.data;
    const seen = new Set<string>();
    const out: Array<{ name: string; label: string; magic: boolean; ent: Json }> = [];
    const push = (x: Json, magic: boolean) => {
      if (!x?.name || seen.has(x.name)) return;
      seen.add(x.name);
      const t = String(x.type ?? '').split('|')[0];
      const label = magic ? RARITY[x.rarity] ?? '魔法物品' : x.weapon ? '武器' : x.armor ? '护甲' : t === 'S' ? '盾牌' : '物品';
      out.push({ name: x.name, label, magic, ent: x });
    };
    // 2024 的优先；普通装备在前
    for (const x of (d.itemsBase?.baseitem || []).filter((x: Json) => Source.is2024(x))) push(x, false);
    for (const x of (d.items?.item || []).filter((x: Json) => (!x.rarity || x.rarity === 'none') && Source.is2024(x))) push(x, false);
    for (const x of (d.items?.item || []).filter((x: Json) => x.rarity && x.rarity !== 'none' && Source.is2024(x))) push(x, true);
    for (const x of (d.items?.item || []).filter((x: Json) => x.rarity && x.rarity !== 'none')) push(x, true);
    return out;
  }, [env]);
  const t = q.trim().toLowerCase();
  const hits = t ? all.filter((x) => x.name.includes(t) || String(x.ent.ENG_name ?? '').toLowerCase().includes(t)).slice(0, 40) : [];
  const add = (name: string, extra: Json = {}) => upd(id, (c) => {
    const eq = c.equipment || [];
    const put = (nm: string, qty: number) => {
      const has = !extra.custom && eq.find((x: Json) => x.name === nm && !x.bonus);
      if (has) has.qty = (has.qty || 1) + qty;
      else eq.push({ name: nm, qty, equipped: false, ...(nm === name ? extra : {}) });
    };
    // 套组（探索者套组…）：数据里有 packContents，直接拆成里面那几件，别留一个空的「套组」条目
    const pack = extra.custom ? null : env.items.expand(name);
    if (pack) for (const it of pack) put(it.name, it.qty);
    else put(name, 1);
    c.equipment = eq;
  });
  /** 一类物品（赌局 / 奥术法器 / 德鲁伊法器…）：先让玩家挑一件具体的再放进去 */
  const [pickGroup, setPickGroup] = useState<{ name: string; items: string[] } | null>(null);
  return (
    <Panel title="加物品">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索：长剑、背包、治疗药水、防护斗篷…（中文或英文）" style={{ width: '100%' }} />
      {hits.length > 0 && (
        <div className="row" style={{ marginTop: 6, flexWrap: 'wrap', gap: 4 }}>
          {hits.map((x) => (
            <button key={x.name} className="chip" onClick={() => {
              const grp = env.items.groupOf(x.name);
              if (grp?.items.length) { setPickGroup({ name: x.name, items: grp.items }); return; }
              add(x.name);
            }} title="点击加进背包">
              <Term kind="item" name={x.name} inButton>{x.name}</Term><small className="faint"> {x.label}</small>
            </button>
          ))}
        </div>
      )}
      {pickGroup && (
        <div className="row" style={{ marginTop: 6, flexWrap: 'wrap', gap: 4 }}>
          <span className="small faint">「{pickGroup.name}」是一类物品，选具体哪一件：</span>
          {pickGroup.items.map((nm) => (
            <button key={nm} className="chip" onClick={() => { add(nm); setPickGroup(null); }}>
              <Term kind="item" name={nm} inButton>{nm}</Term>
            </button>
          ))}
          <button className="btn ghost sm" onClick={() => setPickGroup(null)}>取消</button>
        </div>
      )}
      <details style={{ marginTop: 8 }}>
        <summary className="tiny faint">自定义物品（数据里没有的）</summary>
        <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
          <input value={custom.name} onChange={(e) => setCustom({ ...custom, name: e.target.value })} placeholder="名字" style={{ width: 140 }} />
          <input value={custom.weight} onChange={(e) => setCustom({ ...custom, weight: e.target.value })} placeholder="重量（磅）" style={{ width: 90 }} />
          <input value={custom.desc} onChange={(e) => setCustom({ ...custom, desc: e.target.value })} placeholder="说明" style={{ flex: 1, minWidth: 160 }} />
          <button className="btn sm" disabled={!custom.name.trim()} onClick={() => {
            add(custom.name.trim(), { custom: { desc: custom.desc.trim(), weight: Number(custom.weight) || 0 } });
            setCustom({ name: '', weight: '', desc: '' });
          }}>加入</button>
        </div>
      </details>
    </Panel>
  );
}
