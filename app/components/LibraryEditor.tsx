/**
 * 库条目编辑器（LIBRARY.md 第二节）：一份资源可以拆成多条 part —— 一个子职 = 每级特性一条。
 *
 * 键留空 = 新内容（自动用 `HR:<part id>`，这张卡上这条能力的键也是它）；
 * 填官方键 = 覆盖官方那条（覆盖官方能力的条目不能勾「选了才生效」，服务器会拒）。
 * 卡面 / 战斗两块都是 JSON，写法同 data/abilities-*.json 和战斗 Entry。
 */
import { useState } from 'react';
import {
  BREW_CASTERS, BREW_SCHOOLS, blankSpellForm, brewFeatureKeys, brewSource, checkBrew, formOfSpell, hasSheetData, isOwnBrewKey, keyProblem, normalizeBrew, spellOfForm,
  type Brew, type LibraryItem, type ResPart, type SpellForm,
} from '../../src/library';
import type { Json } from '../../src/sheet';
import { AiDatafy } from './AiDatafy';
import { Dialog, Field, Tag } from './ui';
import { CombatEditor } from './CombatEditor';
import { SyntaxHelp } from './SyntaxHelp';
import { ModsEditor } from './ModsEditor';
import { brewJob, brewSpec, partsFromAnswer, partsJobForKey } from '../lib/ai';
import type { Engine } from '../lib/engine';
import { newPartId } from '../lib/library';
import { RULE_FILES } from '../../src/bridge/rule-files';
import { RuleBook, auditRuleBook, type Entry, type RuleFile } from '../../src/combat';
import { lintEntry, lintShape } from '../../src/factory/lint';
import { genericOwner, smoke } from '../../src/factory/smoke';
import { isHomeruleKey, isSpellKey, nameOfKey } from '../../src/keys';

const KINDS: Array<[string, string]> = [
  ['homerule', '家规 / 自制'], ['feat', '专长'], ['classFeature', '职业特性'], ['subclassFeature', '子职特性'],
  ['subclass', '子职'], ['spell', '法术'], ['item', '物品'], ['race', '种族'], ['optfeature', '可选特性'], ['monster', '怪物'],
];
export const kindLabel = (k: string) => KINDS.find(([v]) => v === k)?.[1] ?? k;

interface DraftPart {
  id: string; key: string; name: string; text: string; pickable: boolean; removed: boolean; sheet: string; combat: string;
}
interface Draft {
  id: string; kind: string; name: string; text: string; by: string; reviewed: boolean; parts: DraftPart[];
  /** 自制书 JSON（空 = 没有；子职用） */ brew: string;
  /** 新法术的表单（类别是「法术」、又不是覆盖官方法术时用；null = 还没填过，按缺省值） */ spell: SpellForm | null;
}

const pretty = (v: unknown) => (v === undefined ? '' : JSON.stringify(v, null, 1));
const partToDraft = (p: ResPart): DraftPart => ({
  id: p.id, key: isHomeruleKey(p.key) ? '' : p.key, name: p.name ?? '', text: p.text ?? '',
  pickable: !!p.pickable, removed: !!p.removed, sheet: pretty(p.sheet), combat: pretty(p.combat),
});
const itemToDraft = (it: LibraryItem): Draft => ({
  id: it.id, kind: it.kind || 'homerule', name: it.name, text: it.text, by: it.by, reviewed: it.reviewed,
  parts: (it.parts ?? []).map(partToDraft),
  brew: it.brew?.subclass.length ? pretty({ subclass: it.brew.subclass, subclassFeature: it.brew.subclassFeature, ...(it.brew.spell?.length ? { spell: it.brew.spell } : {}) }) : '',
  spell: it.brew?.spell?.[0] ? formOfSpell(it.brew.spell[0]) : null,
});

/**
 * 这条是不是**新法术**（要带一份法术记录）：类别是法术，而且没有哪条在覆盖官方的条目
 * （从 5etools 导入的官方法术是覆盖，用不着法术记录）。
 */
const isNewSpell = (d: Draft): boolean =>
  d.kind === 'spell' && !d.parts.some((x) => x.key.trim() && !isHomeruleKey(x.key.trim()) && !x.key.trim().startsWith(`${brewSource(d.id)}:`));

/** 新法术的表单 → 一条法术记录 → 自制书 */
function draftSpellBrew(d: Draft, takenNames: (name: string) => string | null): { brew: Brew | null; problems: string[] } {
  const raw = { spell: [spellOfForm(d.spell ?? blankSpellForm(), d.name, d.text)] };
  const problems = checkBrew(raw).map((m) => m.replace(/^spell\[0\]：/, ''));
  const taken = d.name.trim() ? takenNames(d.name.trim()) : null;
  if (taken) problems.push(`已经有一道叫「${d.name.trim()}」的法术（${taken}），卡上按名字认法术，会对不上：换个名字（要改官方那道，就从 5etools 导入它再改）`);
  return problems.length ? { brew: null, problems } : { brew: normalizeBrew(raw, brewSource(d.id)), problems: [] };
}

/** 草稿里的自制书：解析 + 检查 + 补齐（键要按保存后的来源代号算） */
function draftBrew(d: Draft): { brew: Brew | null; problems: string[] } {
  if (!d.brew.trim()) return { brew: null, problems: [] };
  let raw: unknown;
  try { raw = JSON.parse(d.brew); } catch { return { brew: null, problems: ['自制书不是合法的 JSON'] }; }
  const problems = checkBrew(raw);
  return problems.length ? { brew: null, problems } : { brew: normalizeBrew(raw as Json, brewSource(d.id)), problems: [] };
}

export function LibraryEditor(p: {
  item: LibraryItem;
  engine: Engine;
  /** AI 拼任务时的战役上下文（按这个团的资料算探针角色）；账户页里可以不给 */
  cid?: string | null;
  readOnly?: boolean;
  onClose: () => void;
  onSave: (it: LibraryItem) => Promise<string[]>;
  onDelete?: () => void;
}) {
  const ro = !!p.readOnly;
  const [d, setD] = useState<Draft>(() => itemToDraft(p.item));
  const [problems, setProblems] = useState<string[]>([]);
  const [aiPart, setAiPart] = useState<number | null>(null);
  /** 自制书的两步 AI：make = 原文 → 5etools 格式；parts = 按它的特性键写卡面 + 战斗 */
  const [aiBrew, setAiBrew] = useState<null | 'make' | 'parts'>(null);
  const [brewJson, setBrewJson] = useState(false);
  const isSub = d.kind === 'subclass';
  const newSpell = isNewSpell(d);
  const mySrc = brewSource(d.id);
  const db = newSpell
    ? draftSpellBrew(d, (nm) => {
      const hit = p.engine.env.store.spellsAll.find((x) => x.name === nm && x.source !== mySrc);
      return hit ? `来源 ${hit.source}` : null;
    })
    : draftBrew(d);
  /** 新法术的战斗数据键（第一条没填键的 part 用它；改了名字跟着变） */
  const spellKey = newSpell ? `${mySrc}:spell:${d.name.trim()}` : null;
  const keyOf = (raw: DraftPart, i: number): string => {
    const k = raw.key.trim();
    if (spellKey && i === 0 && (!k || k.startsWith(`${mySrc}:spell:`))) return spellKey;
    return k || `HR:${raw.id}`;
  };
  const keyOfPart = (raw: DraftPart) => keyOf(raw, d.parts.indexOf(raw));
  const setSpell = (patch: Partial<SpellForm>) => setD((s) => ({ ...s, spell: { ...(s.spell ?? blankSpellForm()), ...patch } }));
  const setPart = (i: number, patch: Partial<DraftPart>) => setD((s) => ({ ...s, parts: s.parts.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));

  const save = async () => {
    const bad: string[] = [];
    const parts: ResPart[] = d.parts.map((raw, i) => {
      const at = `第 ${i + 1} 条`;
      const id = raw.id;
      const key = keyOf(raw, i);
      const kp = keyProblem(key);
      if (kp) bad.push(`${at}：${kp}`);
      const parse = (s: string, what: string) => {
        if (!s.trim()) return undefined;
        try { return JSON.parse(s) as unknown; } catch { bad.push(`${at}：${what}不是合法的 JSON`); return undefined; }
      };
      // 本版删除的不带数据（写了也不要）
      const sheet = raw.removed ? undefined : parse(raw.sheet, '卡面数据') as ResPart['sheet'] | undefined;
      const combat = raw.removed ? undefined : parse(raw.combat, '战斗数据') as ResPart['combat'] | undefined;
      return {
        id, key,
        ...(raw.name.trim() ? { name: raw.name.trim() } : {}),
        ...(raw.text.trim() ? { text: raw.text } : {}),
        ...(raw.pickable && isHomeruleKey(key) ? { pickable: true } : {}),
        ...(raw.removed && !isHomeruleKey(key) ? { removed: true } : {}),
        ...(sheet ? { sheet } : {}),
        ...(combat ? { combat } : {}),
      };
    });
    if (!d.name.trim()) bad.push('这条内容要有名字');
    if (db.problems.length) bad.push(...db.problems.map((m) => `${newSpell ? '法术' : '自制书'}：${m}`));
    // 有自制书的可以先没有 part（数据还没写）；什么都没填的空 part 不存（服务器也不收）
    const kept = db.brew ? parts.filter((x, i) => hasSheetData(x) || x.combat || x.removed || d.parts[i].text.trim() || d.parts[i].name.trim()) : parts;
    parts.splice(0, parts.length, ...kept);
    if (!parts.length && !db.brew) bad.push('至少要有一条');
    if (bad.length) { setProblems(bad); return; }
    try {
      const r = await p.onSave({
        id: d.id, kind: d.kind, name: d.name.trim(), text: d.text, parts, by: d.by, reviewed: d.reviewed,
        ...(db.brew ? { brew: db.brew } : {}),
        ...(p.item.source ? { source: p.item.source } : {}),
        ...(p.item.ref ? { ref: p.item.ref } : {}),
      });
      if (r.length) setProblems(r); else p.onClose();
    } catch (e) { setProblems([(e as Error).message]); }
  };

  return (
    <Dialog title={ro ? d.name : p.item.name ? `编辑「${p.item.name}」` : '新的内容'} onClose={p.onClose} footer={<>
      {!ro && d.by !== 'hand' && <label className="row small"><input type="checkbox" checked={d.reviewed} onChange={(e) => setD({ ...d, reviewed: e.target.checked })} />看过了，没问题</label>}
      <span style={{ flex: 1 }} />
      {!ro && p.onDelete && <button className="btn ghost sm danger" onClick={() => { if (confirm(`删掉「${d.name}」？挂着的战役也会一起拿掉。`)) p.onDelete!(); }}>删除</button>}
      <button className="btn" onClick={p.onClose}>{ro ? '关闭' : '取消'}</button>
      {!ro && <button className="btn primary" disabled={!d.name.trim()} onClick={() => void save()}>保存</button>}
    </>}>
      <div className="stack" style={{ gap: 8 }}>
        <div className="row" style={{ gap: 8 }}>
          <Field label="名字" style={{ flex: 1 }}><input value={d.name} readOnly={ro} onChange={(e) => setD({ ...d, name: e.target.value })} /></Field>
          <Field label="类别">
            <select value={d.kind} disabled={ro} onChange={(e) => setD({ ...d, kind: e.target.value })}>
              {KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
        </div>
        <Field label="说明（原文摘要 / 家规正文；会显示在这条内容上）">
          <textarea rows={3} value={d.text} readOnly={ro} onChange={(e) => setD({ ...d, text: e.target.value })} />
        </Field>
        {p.item.ref && (
          <div className="small muted">
            出处：{kindLabel(p.item.ref.kind)} · {p.item.ref.source}
            {p.item.ref.cls ? ` · ${p.item.ref.cls}` : ''}{p.item.ref.level !== undefined ? ` ${p.item.ref.level} 级` : ''}
            {p.item.ref.name !== d.name ? ` · ${p.item.ref.name}` : ''}
          </div>
        )}

        {isSub && (
          <div className="stack" style={{ gap: 6, border: '1px solid var(--line, #ddd)', borderRadius: 6, padding: 8 }}>
            <div className="row small" style={{ gap: 6 }}>
              <b>自制书（5etools 格式）</b>
              <span className="muted">改版 / 自制的整个子职用这个：存好以后建卡页能像官方子职一样选它，特性按它自己的等级和文字出现。</span>
            </div>
            {db.brew?.subclass.length ? (
              <div className="small">
                <Tag tone="accent">{db.brew.subclass[0].className}子职「{db.brew.subclass[0].name}」</Tag>{' '}
                {brewFeatureKeys(db.brew).map((k) => `${k.level} 级 ${k.name}`).join('、')}
                {db.brew.subclass[0].additionalSpells ? ' · 带法术表' : ''}
              </div>
            ) : db.problems.length ? <div className="dangerline small">{db.problems.map((x, i) => <div key={i}>{x}</div>)}</div>
              : <div className="small muted">还没有。把整个子职的原文贴进上面的「说明」，点「AI 整理成 5etools 格式」。</div>}
            {brewJson && <textarea rows={8} className="mono" value={d.brew} readOnly={ro} onChange={(e) => setD({ ...d, brew: e.target.value })} placeholder='{ "subclass": [ … ], "subclassFeature": [ … ] }' />}
            <div className="row small" style={{ gap: 6 }}>
              {!ro && <button className="btn sm" disabled={!d.text.trim()} onClick={() => setAiBrew('make')} title="按上面「说明」里的原文">AI 整理成 5etools 格式…</button>}
              {!ro && <button className="btn sm" disabled={!db.brew} onClick={() => setAiBrew('parts')} title="每条特性写一条卡面 + 战斗数据，键按自制书来">AI 按自制书写卡面 + 战斗…</button>}
              <button className="btn ghost sm" onClick={() => setBrewJson(!brewJson)}>{brewJson ? '收起 JSON' : '看 / 改 JSON'}</button>
            </div>
          </div>
        )}

        {newSpell && <SpellFormPanel form={d.spell ?? blankSpellForm()} ro={ro} problems={db.problems} spellKey={spellKey!} onChange={setSpell} />}

        <div className="small faint">{newSpell ? '战斗数据（第一条就是这道法术在战斗里怎么结算；不写也能在战斗里手动施放：照样花法术位、开专注，效果自己处理）' : '条目（一份资源可以拆成几条：一个子职就是每级特性一条）'}</div>
        {d.parts.map((raw, i) => {
          const key = keyOf(raw, i);
          const isNew = isHomeruleKey(key);
          // 自制书自己的特性 / 法术（HB-<id>:…）：不是覆盖官方，也不能「本版删除」
          const ownBrew = key.startsWith(`${mySrc}:`);
          const ownSpell = ownBrew && isSpellKey(key);
          return (
            <div key={raw.id} className="stack" style={{ gap: 6, border: '1px solid var(--line, #ddd)', borderRadius: 6, padding: 8 }}>
              <div className="row small" style={{ gap: 6 }}>
                <Tag>{i + 1}</Tag>
                {isNew ? <Tag tone="accent" title={key}>新内容</Tag> : ownSpell ? <Tag tone="accent" title={key}>这道法术</Tag> : ownBrew ? <Tag tone="accent" title={key}>自制书特性 · {key.split(":").slice(2).reverse().join(" 级 ")}</Tag> : <Tag tone="warn" title={key}>覆盖 {key}</Tag>}
                <span style={{ flex: 1 }} />
                {!ro && d.parts.length > 1 && <button className="btn ghost sm danger" onClick={() => setD({ ...d, parts: d.parts.filter((_, j) => j !== i) })}>删掉这条</button>}
              </div>
              {ownSpell ? (
                <div className="small muted">条目键：<span className="mono">{key}</span>（跟着法术名字走，卡上准备了这道法术，进战斗就带上这条数据）</div>
              ) : (
                <Field label="条目键（留空 = 新内容；填官方键 = 覆盖它，比如 XPHB:野蛮人:狂暴:1）">
                  <input value={raw.key} readOnly={ro} onChange={(e) => setPart(i, { key: e.target.value })} placeholder={`留空 = 新内容（HR:${raw.id}）`} />
                </Field>
              )}
              <div className="row" style={{ gap: 8 }}>
                <Field label="这条的名字" style={{ flex: 1 }}><input value={raw.name} readOnly={ro} onChange={(e) => setPart(i, { name: e.target.value })} placeholder="不填就用整条的名字" /></Field>

              </div>
              {!isNew && !ownBrew && (
                <label className="row small" style={{ gap: 6 }} title="改版里没有这条：卡面上不再显示它，它的加值、资源和战斗数据都拿掉">
                  <input type="checkbox" checked={raw.removed} disabled={ro} onChange={(e) => setPart(i, { removed: e.target.checked })} />
                  本版删除这条官方特性
                </label>
              )}
              {raw.removed
                ? <div className="small muted">这条会从卡面和战斗里拿掉（{key}）。</div>
                : <PartData raw={raw} ro={ro} onChange={(patch) => setPart(i, patch)} />}
              {!ro && (
                <div className="row small" style={{ gap: 6 }}>
                  <button className="btn sm" disabled={!d.name.trim()} onClick={() => setAiPart(i)}>AI 写这条的数据（卡面 + 战斗）…</button>
                  <span className="muted">按这条的键和原文让 AI 写；检查过了填进下面两块。一个子职这种要拆成多条的，AI 会多写几个 part。</span>
                </div>
              )}
            </div>
          );
        })}
        {!ro && (
          <div className="row">
            <button className="btn sm" onClick={() => setD({ ...d, parts: [...d.parts, { id: newPartId(), key: '', name: '', text: '', pickable: false, removed: false, sheet: '', combat: '' }] })}>再加一条</button>
            <span className="small muted">{d.parts.length > 1 ? '一个子职 / 职业的每条特性各加一条，键分别是它的条目键。' : ''}</span>
          </div>
        )}

        <div className="row" style={{ gap: 6, marginTop: 4 }}>
          <CheckPanel parts={d.parts.map((x, i) => ({ ...x, key: keyOf(x, i) }))} />
          <SyntaxButton />
        </div>
        {problems.length > 0 && <div className="dangerline small">{problems.map((x, i) => <div key={i}>{x}</div>)}</div>}
      </div>

      {aiPart !== null && (() => {
        const raw = d.parts[aiPart];
        const key = keyOf(raw, aiPart);
        const ownSpell = isSpellKey(key) && key.startsWith(`${mySrc}:`);
        // 自制书的单条特性（法术不走这条：按法术的键拼任务）
        const ownBrew = !!db.brew && key.startsWith(`${mySrc}:`) && !ownSpell;
        // 新法术：环阶、施法时间、距离、持续时间也要让 AI 看到（存之前站点和规则环境里都还没有这道法术）
        const text = ownSpell && db.brew?.spell?.[0] ? spellBrief(db.brew.spell[0]) : raw.text || d.text;
        // 已经写过的内容当「上一版」：在里面改比从零写稳
        let initial: unknown;
        try {
          const sheet = raw.sheet.trim() ? JSON.parse(raw.sheet) : undefined;
          const combat = raw.combat.trim() ? JSON.parse(raw.combat) : undefined;
          initial = (sheet || combat)
            ? { parts: [{ key, name: raw.name || d.name, text: raw.text || d.text, sheet, combat: combat?.entry ?? combat }] }
            : undefined;
        } catch { initial = undefined; }
        return (
          <AiDatafy
            title={`AI 写「${raw.name || d.name}」的数据（卡面 + 战斗）`}
            initial={initial}
            saveLabel="填进这条"
            mode="both"
            prepare={() => partsJobForKey(p.engine, p.cid ?? null, {
              key, name: raw.name || d.name, text, cls: p.item?.ref?.cls,
              ...(ownBrew && db.brew ? { brew: db.brew, onlyKey: key } : {}),
            })}
            onSave={async (a, by) => {
              const parts = partsFromAnswer(a, { key });
              if (!parts.length) return ['AI 没给出内容（parts 是空的）'];
              const next = mergeParts(d.parts, parts, keyOfPart);
              // 整个子职拆成了每级特性：原来那条（子职键、还没数据）是个空壳，去掉
              const shell = next[aiPart];
              if (!parts.some((np) => np.key === key) && !shell.sheet.trim() && !shell.combat.trim()) next.splice(aiPart, 1);
              setD((s) => ({ ...s, parts: next, by }));
              setAiPart(null);
              return [];
            }}
            onClose={() => setAiPart(null)}
          />
        );
      })()}

      {aiBrew === 'make' && (
        <AiDatafy
          title={`AI 把「${d.name || '这个子职'}」整理成 5etools 格式`}
          initial={d.brew.trim() ? (() => { try { return JSON.parse(d.brew); } catch { return undefined; } })() : undefined}
          saveLabel="填进自制书"
          spec={brewSpec()}
          examples=""
          prepare={async () => brewJob({ name: d.name, text: d.text })}
          onSave={async (a, by) => {
            const bp = checkBrew(a);
            if (bp.length) return bp;
            setD((s) => ({ ...s, brew: pretty(a), by }));
            setAiBrew(null);
            return [];
          }}
          onClose={() => setAiBrew(null)}
        />
      )}
      {aiBrew === 'parts' && db.brew?.subclass.length && (() => {
        const brew = db.brew;
        const keys = brewFeatureKeys(brew);
        // 已经写过的那几条当「上一版」
        const prev = d.parts.filter((x) => keys.some((k) => k.key === x.key.trim()) && (x.sheet.trim() || x.combat.trim()));
        let initial: unknown;
        try {
          initial = prev.length ? { parts: prev.map((x) => ({ key: x.key, name: x.name, sheet: x.sheet.trim() ? JSON.parse(x.sheet) : undefined, combat: x.combat.trim() ? (JSON.parse(x.combat).entry ?? JSON.parse(x.combat)) : undefined })) } : undefined;
        } catch { initial = undefined; }
        return (
          <AiDatafy
            title={`AI 写「${brew.subclass[0].name}」每条特性的数据（卡面 + 战斗）`}
            initial={initial}
            saveLabel="填进条目"
            mode="both"
            prepare={() => partsJobForKey(p.engine, p.cid ?? null, { key: keys[0].key, name: brew.subclass[0].name, text: '', brew })}
            onSave={async (a, by) => {
              const parts = partsFromAnswer(a, { key: keys[0].key });
              if (!parts.length) return ['AI 没给出内容（parts 是空的）'];
              const bad = parts.filter((x) => !keys.some((k) => k.key === x.key)).map((x) => `「${x.key}」不是这个自制书的特性键`);
              if (bad.length) return bad;
              setD((s) => ({ ...s, parts: mergeParts(s.parts, parts, keyOfPart), by }));
              setAiBrew(null);
              return [];
            }}
            onClose={() => setAiBrew(null)}
          />
        );
      })()}
    </Dialog>
  );
}

/** AI 给的 parts 并进草稿：同键的更新原来那条（保住 id：卡上「选了才生效」勾的是它），新键的追加（一个子职会多出几条） */
function mergeParts(cur: DraftPart[], parts: ResPart[], keyOf: (x: DraftPart) => string): DraftPart[] {
  const next = [...cur];
  for (const np of parts) {
    const j = next.findIndex((x) => keyOf(x) === np.key);
    const fresh: DraftPart = {
      id: np.id,
      key: isHomeruleKey(np.key) ? '' : np.key,
      name: np.name ?? '',
      text: np.text ?? '',
      pickable: !!np.pickable,
      removed: !!np.removed,
      sheet: pretty(np.sheet),
      combat: pretty(np.combat),
    };
    if (j >= 0) next[j] = { ...next[j], name: fresh.name || next[j].name, text: fresh.text || next[j].text, removed: fresh.removed, sheet: fresh.sheet, combat: fresh.combat };
    else next.push(fresh);
  }
  return next;
}

/** 一条内容在列表里的标签：覆盖了什么 / 新内容 / 卡面 / 战斗 / AI 未审 */
export function ItemTags({ item }: { item: LibraryItem }) {
  const parts = item.parts ?? [];
  // 自制书自己的特性键不算覆盖官方
  const covers = parts.filter((x) => !isHomeruleKey(x.key) && !isOwnBrewKey(item, x.key)).map((x) => x.key);
  return (
    <>
      {!!item.brew?.subclass.length && <Tag tone="accent" title={item.brew.subclassFeature.map((f) => `${f.level} 级 ${f.name}`).join('\n')}>自制子职 · {item.brew.subclass[0]?.className}</Tag>}
      {item.brew?.spell?.map((sp) => <Tag key={sp.name} tone="accent" title={(sp.class ?? []).join('、') || '不在任何职业的法术列表里'}>自制法术 · {sp.level ? `${sp.level} 环` : '戏法'}</Tag>)}
      {item.brew && !covers.length ? null : covers.length
        ? <Tag tone="warn" title={covers.join('\n')}>覆盖 {covers.length > 1 ? `${covers.length} 条` : covers[0]}</Tag>
        : <Tag>新内容</Tag>}
      {parts.length > 1 && <Tag title="拆成了几条">{parts.length} 条</Tag>}
      {parts.some((x) => x.sheet) && <Tag>卡面</Tag>}
      {parts.some((x) => x.combat) && <Tag>战斗</Tag>}
      {item.by !== 'hand' && <Tag tone={item.reviewed ? undefined : 'warn'}>{item.reviewed ? 'AI · 已看过' : 'AI · 未审'}</Tag>}
    </>
  );
}

/** 一条 part 的数据：卡面（表单 / JSON）+ 战斗（积木 / JSON） */
function PartData({ raw, ro, onChange }: { raw: { sheet: string; combat: string }; ro: boolean; onChange: (patch: { sheet?: string; combat?: string }) => void }) {
  const [tab, setTab] = useState<'sheet' | 'combat'>('sheet');
  const [json, setJson] = useState<Record<'sheet' | 'combat', boolean>>({ sheet: false, combat: false });
  let sheetObj: Json = {};
  try { sheetObj = raw.sheet.trim() ? (JSON.parse(raw.sheet) as Json) : {}; } catch { sheetObj = {}; }
  let combatObj: Json = {};
  try { combatObj = raw.combat.trim() ? (JSON.parse(raw.combat) as Json) : {}; } catch { combatObj = {}; }
  const entry: Json = (combatObj.entry as Json) ?? (combatObj.actions || combatObj.triggers ? combatObj : {});
  const hasCombat = !!(combatObj.entry || combatObj.patch || combatObj.value || Object.keys(entry).length);
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row" style={{ gap: 6, alignItems: 'center' }}>
        <button className={tab === 'sheet' ? 'btn sm primary' : 'btn sm'} onClick={() => setTab('sheet')}>卡面</button>
        <button className={tab === 'combat' ? 'btn sm primary' : 'btn sm'} onClick={() => setTab('combat')}>战斗</button>
        <span style={{ flex: 1 }} />
        <button className="btn ghost sm" onClick={() => setJson({ ...json, [tab]: !json[tab] })}>{json[tab] ? '用表单' : '原始 JSON'}</button>
      </div>
      {tab === 'sheet' ? (
        json.sheet ? (
          <textarea rows={5} className="mono" value={raw.sheet} readOnly={ro} onChange={(e) => onChange({ sheet: e.target.value })} placeholder='{ "mods": [], "grants": [], "resources": [] }' />
        ) : (
          <ModsEditor
            mods={(sheetObj.mods || []) as Json[]}
            grants={(sheetObj.grants || []) as Json[]}
            resources={(sheetObj.resources || []) as Json[]}
            onChange={(patch) => onChange({ sheet: JSON.stringify({ ...sheetObj, ...patch }, null, 1) })}
          />
        )
      ) : (
        json.combat ? (
          <textarea rows={6} className="mono" value={raw.combat} readOnly={ro} onChange={(e) => onChange({ combat: e.target.value })} placeholder='{ "entry": { "name": "…", "actions": [] } }' />
        ) : (
          <>
            {combatObj.patch || combatObj.value ? (
              <div className="tiny faint">这条是「只改字段」或「核心参数」，请用原始 JSON 编辑。</div>
            ) : null}
            <CombatEditor entry={entry} onChange={(next) => onChange({ combat: JSON.stringify({ ...(combatObj.entry ? { ...combatObj, entry: next } : hasCombat ? next : { entry: next }) }, null, 1) })} />
          </>
        )
      )}
    </div>
  );
}

/** 检查 / 试算：把当前这几条 part 过一遍结构检查、规则审计，再拿假持有者跑一次 */
/** 打开语法速查（给「留空自己写节点」的人） */
function SyntaxButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn ghost sm" onClick={() => setOpen(true)}>语法速查</button>
      {open && <SyntaxHelp onClose={() => setOpen(false)} />}
    </>
  );
}

function CheckPanel({ parts }: { parts: Array<{ id: string; key: string; name: string; sheet: string; combat: string }> }) {
  const [errs, setErrs] = useState<string[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [done, setDone] = useState(false);

  const entries = () => parts.map((raw) => {
    const key = raw.key.trim() || `HR:${raw.id}`;
    let combat: Json = {};
    try { combat = raw.combat.trim() ? (JSON.parse(raw.combat) as Json) : {}; } catch { /* 交给 lint 报 */ }
    const entry = (combat.entry as Entry) ?? (combat as unknown as Entry);
    return { key, name: raw.name, entry };
  });

  const check = () => {
    const es: string[] = [];
    const ns: string[] = [];
    const files = RULE_FILES as unknown as RuleFile[];
    for (const { key, name, entry } of entries()) {
      if (!entry || !Object.keys(entry).length) continue;
      const e = { name: name || nameOfKey(key), ...entry } as unknown as Entry;
      try {
        for (const m of lintShape(e)) es.push(`${key}：${m}`);
        for (const m of lintEntry(key, e, { files })) es.push(`${key}：${m}`);
        const book = new RuleBook([...files, { entries: { [key]: e } } as unknown as RuleFile]);
        for (const m of auditRuleBook(book)) if (m.startsWith(key)) es.push(m);
      } catch (x) {
        es.push(`${key}：检查器崩了（${(x as Error).message}）`);
      }
    }
    setErrs(es);
    setNotes(ns);
    setDone(true);
  };

  const trial = () => {
    const es: string[] = [];
    const ns: string[] = [];
    const files = RULE_FILES as unknown as RuleFile[];
    for (const { key, name, entry } of entries()) {
      if (!entry || !Object.keys(entry).length) continue;
      const e = { name: name || nameOfKey(key), ...entry } as unknown as Entry;
      try {
        const owner = genericOwner(key, {});
        const r = smoke(key, e, files, owner);
        for (const m of r.errors) es.push(`${key}：${m}`);
        for (const m of r.notes) ns.push(`${key}：${m}`);
        if (!r.errors.length && !r.notes.length) ns.push(`${key}：跑通了`);
      } catch (x) {
        es.push(`${key}：试算崩了（${(x as Error).message}）`);
      }
    }
    setErrs(es);
    setNotes(ns);
    setDone(true);
  };

  return (
    <div className="stack" style={{ gap: 4, marginTop: 4 }}>
      <div className="row" style={{ gap: 6 }}>
        <button className="btn sm" onClick={check}>检查</button>
        <button className="btn sm" onClick={trial}>试算（假持有者跑一遍）</button>
      </div>
      {done && !errs.length && <div className="small ok">没问题{notes.length ? `（${notes.length} 条提示）` : ''}</div>}
      {errs.length > 0 && (
        <div className="dangerline small">
          {errs.slice(0, 12).map((x, i) => <div key={i}>{x}</div>)}
          {errs.length > 12 && <div>…还有 {errs.length - 12} 条</div>}
        </div>
      )}
      {notes.length > 0 && (
        <div className="small muted">
          {notes.slice(0, 8).map((x, i) => <div key={i}>{x}</div>)}
        </div>
      )}
    </div>
  );
}

/** 法术记录 → 给 AI 看的一段（环阶、施法时间、距离、成分、持续时间、原文、升环） */
function spellBrief(sp: Json): string {
  const f = formOfSpell(sp);
  const time = `${f.timeN > 1 ? f.timeN + ' ' : ''}${TIME_CN[f.timeUnit] ?? f.timeUnit}`;
  const range = f.range === 'feet' ? `${f.rangeFt} 尺` : RANGE_CN[f.range] ?? f.range;
  const dur = f.dur === 'timed' ? `${f.concentration ? '专注，至多 ' : ''}${f.durN} ${DUR_CN[f.durUnit] ?? f.durUnit}` : f.dur === 'permanent' ? '直到被解除' : '立即';
  const comp = [f.v ? '言语' : '', f.s ? '姿势' : '', f.m ? `材料（${f.m}）` : ''].filter(Boolean).join('、') || '无';
  return [
    `${f.level ? `${f.level} 环` : '戏法'} · ${BREW_SCHOOLS[f.school] ?? f.school}${f.ritual ? '（仪式）' : ''}`,
    `施法时间：${time}；距离：${range}；成分：${comp}；持续时间：${dur}`,
    ...(f.classes.length ? [`职业：${f.classes.join('、')}`] : []),
    '',
    ...(sp.entries ?? []).map((x: unknown) => (typeof x === 'string' ? x : JSON.stringify(x))),
    ...(f.higher ? ['', `${f.level ? '升环施法' : '戏法强化'}：${f.higher}`] : []),
  ].join('\n');
}

const TIME_CN: Record<string, string> = { action: '动作', bonus: '附赠动作', reaction: '反应', minute: '分钟', hour: '小时' };
const RANGE_CN: Record<string, string> = { self: '自身', touch: '触及', sight: '视线所及', unlimited: '无限' };
const DUR_CN: Record<string, string> = { round: '轮', minute: '分钟', hour: '小时', day: '天' };

/** 新法术的表单：环阶、学派、施法时间、距离、成分、持续时间、职业列表、升环（原文用上面的「说明」） */
function SpellFormPanel({ form: f, ro, problems, spellKey, onChange }: {
  form: SpellForm; ro: boolean; problems: string[]; spellKey: string; onChange: (patch: Partial<SpellForm>) => void;
}) {
  const num = (v: string) => Number(v) || 0;
  return (
    <div className="stack" style={{ gap: 6, border: '1px solid var(--line, #ddd)', borderRadius: 6, padding: 8 }}>
      <div className="row small" style={{ gap: 6 }}>
        <b>这道法术</b>
        <span className="muted">存好以后，勾了的职业在人物卡上能像官方法术一样学 / 准备它；原文用上面的「说明」。</span>
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Field label="环阶">
          <select value={f.level} disabled={ro} onChange={(e) => onChange({ level: num(e.target.value) })}>
            {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => <option key={n} value={n}>{n ? `${n} 环` : '戏法'}</option>)}
          </select>
        </Field>
        <Field label="学派">
          <select value={f.school} disabled={ro} onChange={(e) => onChange({ school: e.target.value })}>
            {Object.entries(BREW_SCHOOLS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
        <Field label="施法时间">
          <div className="row" style={{ gap: 4 }}>
            {(f.timeUnit === 'minute' || f.timeUnit === 'hour') && <input type="number" min={1} style={{ width: 56 }} value={f.timeN} readOnly={ro} onChange={(e) => onChange({ timeN: num(e.target.value) })} />}
            <select value={f.timeUnit} disabled={ro} onChange={(e) => onChange({ timeUnit: e.target.value })}>
              {Object.entries(TIME_CN).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
        </Field>
        <Field label="距离">
          <div className="row" style={{ gap: 4 }}>
            <select value={f.range} disabled={ro} onChange={(e) => onChange({ range: e.target.value })}>
              <option value="feet">若干尺</option>
              {Object.entries(RANGE_CN).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            {f.range === 'feet' && <><input type="number" min={0} step={5} style={{ width: 64 }} value={f.rangeFt} readOnly={ro} onChange={(e) => onChange({ rangeFt: num(e.target.value) })} />尺</>}
          </div>
        </Field>
        <Field label="持续时间">
          <div className="row" style={{ gap: 4 }}>
            <select value={f.dur} disabled={ro} onChange={(e) => onChange({ dur: e.target.value })}>
              <option value="instant">立即</option><option value="timed">一段时间</option><option value="permanent">直到被解除</option>
            </select>
            {f.dur === 'timed' && <>
              <input type="number" min={1} style={{ width: 56 }} value={f.durN} readOnly={ro} onChange={(e) => onChange({ durN: num(e.target.value) })} />
              <select value={f.durUnit} disabled={ro} onChange={(e) => onChange({ durUnit: e.target.value })}>
                {Object.entries(DUR_CN).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <label className="row small"><input type="checkbox" checked={f.concentration} disabled={ro} onChange={(e) => onChange({ concentration: e.target.checked })} />专注</label>
            </>}
          </div>
        </Field>
      </div>
      <div className="row small" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <span>成分</span>
        <label className="row"><input type="checkbox" checked={f.v} disabled={ro} onChange={(e) => onChange({ v: e.target.checked })} />言语</label>
        <label className="row"><input type="checkbox" checked={f.s} disabled={ro} onChange={(e) => onChange({ s: e.target.checked })} />姿势</label>
        <input style={{ flex: 1, minWidth: 160 }} value={f.m} readOnly={ro} placeholder="材料（不要就空着）" onChange={(e) => onChange({ m: e.target.value })} />
        <label className="row"><input type="checkbox" checked={f.ritual} disabled={ro} onChange={(e) => onChange({ ritual: e.target.checked })} />仪式</label>
      </div>
      <div className="row small" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <span>哪些职业能学</span>
        {BREW_CASTERS.map((c) => (
          <label key={c} className="row"><input type="checkbox" checked={f.classes.includes(c)} disabled={ro}
            onChange={(e) => onChange({ classes: e.target.checked ? [...f.classes, c] : f.classes.filter((x) => x !== c) })} />{c}</label>
        ))}
      </div>
      {!f.classes.length && <div className="small muted">一个职业都没勾：法术选单里不会出现它，只能靠特性 / 物品授予（卡面数据的 grants 写这道法术的名字）。</div>}
      <Field label={f.level ? '升环施法（不能升环就空着）' : '戏法强化（不随等级变强就空着）'}>
        <textarea rows={2} value={f.higher} readOnly={ro} onChange={(e) => onChange({ higher: e.target.value })} />
      </Field>
      <div className="small faint">战斗键：<span className="mono">{spellKey}</span></div>
      {problems.length > 0 && <div className="dangerline small">{problems.map((x, i) => <div key={i}>{x}</div>)}</div>}
    </div>
  );
}
