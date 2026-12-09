/**
 * 升级：和建卡分开。建卡是「从零填一张卡」，升级是「在已有的卡上加一级」：
 *   ① 选升哪个职业（已有的职业 +1，或者兼一个新职业）
 *   ② 先看这一级会得到什么（新特性、生命值、法术位、要做的选择）——在卡的副本上算一遍，和现在比
 *   ③ 生命值取平均或者填掷出来的数，确认
 *   ④ 接着把这一级要做的决定做完（子职、属性提升 / 专长、新法术…）
 * 「建卡」页还在，用来自由修改（改错了等级、换职业）。
 */
import { useEffect, useState } from 'react';
import { CLASS_SLUG_BY_NAME, pruneCharByLevel, subclassCandidates, subclassLabel, type CharData, type Json } from '../../src/sheet';
import { Choices, openChoiceItems } from '../components/Choices';
import { Entries } from '../components/Entries';
import { SpellBrowser } from '../components/SpellBrowser';
import { NumInput, Panel, Tag } from '../components/ui';
import { Term } from '../components/Term';
import type { Engine } from '../lib/engine';
import { tagCampaign } from '../lib/library';
import { actions, getApp, stripDerived } from '../lib/store';

interface Props { engine: Engine; id: string; char: CharData; sheet: Json }

const CORE_CLASSES = Object.keys(CLASS_SLUG_BY_NAME).filter((n) => !['心灵术士', '随从'].includes(n));
const featKey = (f: Json) => `${f._cls ?? f._origin}|${f.name}|${f.level}`;

/** 在副本上把某个职业 +1 级 */
function leveled(char: CharData, cls: string): CharData {
  const c = structuredClone(stripDerived(char));
  const k = (c.classes || []).find((x: Json) => x.name === cls);
  if (k) k.level += 1;
  else c.classes = [...(c.classes || []).filter((x: Json) => x.name), { name: cls, level: 1, subclass: '' }];
  return c;
}

export function SheetLevelUp({ engine, id, char, sheet }: Props) {
  const classes: Json[] = (char.classes || []).filter((k: Json) => k.name);
  const total = classes.reduce((a, k) => a + (k.level || 0), 0);
  const [cls, setCls] = useState<string>(classes[0]?.name ?? '');
  const [preview, setPreview] = useState<Json | null>(null);
  const [roll, setRoll] = useState<number | null>(null);
  const [done, setDone] = useState<{ cls: string; level: number } | null>(null);
  const [browse, setBrowse] = useState(false);

  const isNew = !classes.some((k) => k.name === cls);
  const cur = classes.find((k) => k.name === cls);
  const nextLevel = (cur?.level ?? 0) + 1;
  const hd: number | undefined = (char._resolved?.classes || []).find((k: Json) => k.cls?.name === cls)?.cls?.hd?.faces;

  // ② 预览：副本升一级算一遍
  useEffect(() => {
    if (!cls || total >= 20) { setPreview(null); return; }
    let alive = true;
    const work = leveled(char, cls);
    tagCampaign(work, getApp().cards[id]?.campaignId).then(() => engine.env.compute(work)).then((s: Json) => { if (alive) setPreview({ sheet: s, char: work }); }, () => alive && setPreview(null));
    return () => { alive = false; };
  }, [engine, char, cls, total]);

  const confirm = () => {
    actions.update(id, (c) => {
      const k = (c.classes || []).find((x: Json) => x.name === cls);
      if (k) k.level += 1;
      else c.classes = [...(c.classes || []).filter((x: Json) => x.name), { name: cls, level: 1, subclass: '' }];
      if (!c.startingClass) c.startingClass = cls;
      // 生命值：填了掷骰结果就记下（空着 = 取平均）
      if (roll != null && !(c.startingClass === cls && nextLevel === 1)) {
        const arr = [...(c.hpRolls?.[cls] || [])];
        arr[nextLevel - 1] = roll;
        c.hpRolls = { ...(c.hpRolls || {}), [cls]: arr };
      }
    });
    setDone({ cls, level: nextLevel });
    setRoll(null);
  };

  if (total >= 20 && !done) return <div className="empty">已达 20 级上限。</div>;

  const before = new Set((sheet.features || []).map(featKey));
  const gained: Json[] = preview ? (preview.sheet.features || []).filter((f: Json) => !before.has(featKey(f))) : [];
  const openNow = openChoiceItems(engine.env, char, sheet);
  const pendBefore = new Set(openNow.map((c) => c.key));
  const newChoices = preview ? openChoiceItems(engine.env, preview.char, preview.sheet).filter((c) => !pendBefore.has(c.key)) : [];
  const diff = (label: string, a: unknown, b: unknown) => (a !== b && b != null ? <div className="spread small"><span className="faint">{label}</span><span>{String(a ?? '—')} → <b>{String(b)}</b></span></div> : null);
  const slotStr = (s: Json) => (s?.spell?.slots || []).map((v: number, i: number) => (v ? `${i + 1}环×${v}` : '')).filter(Boolean).join(' ') || '—';
  const avg = hd ? Math.floor(hd / 2) + 1 : null;
  // 到了 3 级还没选子职的职业：直接在最上面问（和专长槽一样主动问，不用去「待决定」里找）
  const subsOf = (name: string, c: CharData): Json[] => {
    const r = (c._resolved?.classes || []).find((x: Json) => x.cls?.name === name);
    return r ? subclassCandidates(r.allSubclasses, r.cls.source) : [];
  };
  const needSub = classes.filter((k) => k.level >= 3 && !k.subclass).map((k) => ({ k, subs: subsOf(k.name, char) })).filter((x) => x.subs.length);
  const pickSub = (name: string, sub: string) => actions.update(id, (c) => {
    const k = (c.classes || []).find((x: Json) => x.name === name);
    if (!k) return;
    k.subclass = sub;
    pruneCharByLevel(engine.env, c);
  });
  // 预览里：这一级升完正好该选子职
  const pk = preview ? (preview.char.classes || []).find((x: Json) => x.name === cls) : null;
  const subAfter = !!pk && pk.level >= 3 && !pk.subclass && subsOf(cls, preview!.char).length > 0 && !needSub.some((x) => x.k.name === cls);

  return (
    <div className="levelup">
      <div className="stack">
        {needSub.map(({ k, subs }) => (
          <Panel key={k.name} title={`选择子职：${k.name}`} aside={<Tag tone="warn">待选择</Tag>}>
            <div className="small muted" style={{ marginBottom: 6 }}>{k.name}已达到 {k.level} 级，请选择一项子职以解锁对应特性。如需调整，后续可在「建卡 / 编辑」页更改。</div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {subs.map((s) => <button key={s.name + s.source} className="btn" onClick={() => pickSub(k.name, s.name)}>{subclassLabel(s)}</button>)}
            </div>
          </Panel>
        ))}
        {done && (
          <Panel title={`已升至 ${done.cls} ${done.level} 级`} aside={<button className="btn ghost sm" onClick={() => setDone(null)}>继续升级</button>}>
            <div className="small muted">请在「待决定」面板完成本级新增的可选项。{sheet.spell?.casters?.length ? '新法术可在法术浏览器中选用：' : ''}
              {sheet.spell?.casters?.length > 0 && <button className="btn sm" style={{ marginLeft: 6 }} onClick={() => setBrowse(true)}>选择法术…</button>}
            </div>
          </Panel>
        )}
        {!done && (
          <Panel title={`升级至 ${total + 1} 级`}>
            <div className="stack">
              <div>
                <div className="small faint" style={{ marginBottom: 4 }}>选择升级职业</div>
                <div className="row" style={{ gap: 6 }}>
                  {classes.map((k) => (
                    <button key={k.name} className={'btn' + (cls === k.name ? ' on' : '')} onClick={() => setCls(k.name)}>{k.name} {k.level} → {k.level + 1}</button>
                  ))}
                  <select value={isNew ? cls : ''} onChange={(e) => e.target.value && setCls(e.target.value)}>
                    <option value="">兼职新职业…</option>
                    {CORE_CLASSES.filter((n) => !classes.some((k) => k.name === n)).map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </div>
                {isNew && cls && <div className="small muted" style={{ marginTop: 4 }}>兼职条件：原职业与目标职业的主属性均需至少 13（详见规则书「兼职」章节），系统不做强制限制。</div>}
              </div>

              {hd && !(isNew && classes.length === 0) && (
                <div className="row small">
                  <span>生命值：d{hd} + 体质调整值。</span>
                  <button className={'btn sm' + (roll == null ? ' on' : '')} onClick={() => setRoll(null)}>取平均值（{avg}）</button>
                  <span className="faint">或输入掷骰结果</span>
                  <NumInput min={1} max={hd} value={roll ?? avg ?? 1} onChange={setRoll} style={{ width: 56 }} aria-label="生命骰结果" />
                </div>
              )}

              <div className="row">
                <button className="btn primary" disabled={!cls || !preview} onClick={confirm}>升级：{cls || '—'} {nextLevel} 级</button>
                {!preview && cls && <span className="small faint">正在计算升级预览…</span>}
              </div>
            </div>
          </Panel>
        )}
        {!done && preview && (
          <Panel title="升级预览">
            <div className="stack" style={{ gap: 6 }}>
              {diff('生命值上限', sheet.hpMax, preview.sheet.hpMax)}
              {diff('熟练加值', sheet.pb, preview.sheet.pb)}
              {diff('法术位', slotStr(sheet), slotStr(preview.sheet))}
              {diff('可准备法术', sheet.spell?.preparedMax, preview.sheet.spell?.preparedMax)}
              {diff('戏法', sheet.spell?.cantripsKnown, preview.sheet.spell?.cantripsKnown)}
              <div>
                <div className="small faint">新特性</div>
                {gained.length ? gained.map((f) => (
                  <details key={featKey(f)} className="feature">
                    <summary><span className="nm"><Term kind={f._sub ? 'subclassFeature' : 'classFeature'} name={f.name} cls={f._cls} level={f.level} inButton>{f.name}</Term></span>{f._sub && <Tag>子职</Tag>}</summary>
                    <div className="prose small"><Entries entries={f.entries || []} /></div>
                  </details>
                )) : <div className="small muted">本级暂无新特性。</div>}
              </div>
              {(newChoices.length > 0 || subAfter) && (
                <div>
                  <div className="small faint">升级后待选项目</div>
                  <div className="row" style={{ gap: 4 }}>
                    {subAfter && <Tag tone="warn">选择子职（升级完成后于顶部提示）</Tag>}
                    {newChoices.map((c) => <Tag key={c.key} tone="warn">{c.label}</Tag>)}
                  </div>
                </div>
              )}
            </div>
          </Panel>
        )}
      </div>
      <div className="stack">
        {openNow.length > 0
          ? <Choices engine={engine} id={id} char={char} sheet={sheet} title="待决定" />
          : <Panel title="待决定"><div className="small muted">暂无待决定事项。</div></Panel>}
      </div>
      {browse && <SpellBrowser engine={engine} id={id} char={char} sheet={sheet} onClose={() => setBrowse(false)} />}
    </div>
  );
}
