/**
 * 库条目编辑器（LIBRARY.md 第二节）：一份资源可以拆成多条 part —— 一个子职 = 每级特性一条。
 *
 * 键留空 = 新内容（自动用 `HR:<part id>`，这张卡上这条能力的键也是它）；
 * 填官方键 = 覆盖官方那条（覆盖官方能力的条目不能勾「选了才生效」，服务器会拒）。
 * 卡面 / 战斗两块都是 JSON，写法同 data/abilities-*.json 和战斗 Entry。
 */
import { useState } from 'react';
import {
  BREW_CASTERS, BREW_SCHOOLS, blankSpellForm, brewFeatureKeys, brewSource, checkBrew, formOfSpell, hasSheetData, isOwnBrewKey, keyProblem, modeOf, normalizeBrew, spellOfForm,
  type Brew, type ItemMode, type LibraryItem, type ResPart, type SpellForm,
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
  /** 新资源（卡上添加才生效）/ 覆盖规则（对范围里所有角色生效） */ mode: ItemMode;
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
  mode: modeOf(it),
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
  if (taken) problems.push(`已存在同名法术「${d.name.trim()}」（${taken}）。请更换名称，或通过 5etools 导入原法术进行覆写。`);
  return problems.length ? { brew: null, problems } : { brew: normalizeBrew(raw, brewSource(d.id)), problems: [] };
}

/** 草稿里的自制书：解析 + 检查 + 补齐（键要按保存后的来源代号算） */
function draftBrew(d: Draft): { brew: Brew | null; problems: string[] } {
  if (!d.brew.trim()) return { brew: null, problems: [] };
  let raw: unknown;
  try { raw = JSON.parse(d.brew); } catch { return { brew: null, problems: ['自制书 JSON 格式错误'] }; }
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
  /** 有没有哪条写的是官方键（覆盖 / 引进的那条）；自制书自己的键不算 */
  const official = d.parts.some((x, i) => { const k = keyOf(x, i); return !isHomeruleKey(k) && !k.startsWith(`${mySrc}:`); });
  const isNewMode = d.mode === 'new';
  /** 已经存过的（服务器给过版本号）；草稿（新建、从卡上「改这条规则」起的）没有 */
  const saved = p.item.rev != null || p.item.updated != null;
  /** 这条怎么生效：一句话 */
  const howItWorks = isNewMode
    ? (newSpell ? '保存后，所选职业学法术时能选到它。' : isSub ? '保存后，选子职时能选到它。' : d.kind === 'race' ? '保存后，建卡时的种族列表里能选到它，选了就生效。'
      : official ? '保存后，人物卡上就能选到它。' : '保存后，到人物卡「数据」页勾选，才会加到那张卡上。') + '放进战役后，战役里的角色也能用。'
    : (official ? '有这项能力的角色都按这里算。放进战役后对所有成员生效（玩家放进的要 DM 启用）。' : '放进战役后，战役里每张卡都会加上（玩家放进的要 DM 启用）。')
      + '不在战役里的卡，要在「数据」页勾选才生效。';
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
        try { return JSON.parse(s) as unknown; } catch { bad.push(`${at}：${what} JSON 格式错误`); return undefined; }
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
    if (!d.name.trim()) bad.push('请填写条目名称');
    if (db.problems.length) bad.push(...db.problems.map((m) => `${newSpell ? '法术' : '自制书'}：${m}`));
    // 有自制书的可以先没有 part（数据还没写）；什么都没填的空 part 不存（服务器也不收）
    const kept = db.brew ? parts.filter((x, i) => hasSheetData(x) || x.combat || x.removed || d.parts[i].text.trim() || d.parts[i].name.trim()) : parts;
    parts.splice(0, parts.length, ...kept);
    if (!parts.length && !db.brew) bad.push('请至少保留一个子条目');
    if (bad.length) { setProblems(bad); return; }
    try {
      const r = await p.onSave({
        id: d.id, kind: d.kind, mode: d.mode, name: d.name.trim(), text: d.text, parts, by: d.by, reviewed: d.reviewed,
        ...(db.brew ? { brew: db.brew } : {}),
        ...(p.item.source ? { source: p.item.source } : {}),
        ...(p.item.ref ? { ref: p.item.ref } : {}),
      });
      if (r.length) setProblems(r); else p.onClose();
    } catch (e) { setProblems([(e as Error).message]); }
  };

  return (
    <Dialog title={ro ? d.name : saved ? `编辑「${p.item.name}」` : isNewMode ? `新建资源 · ${kindLabel(d.kind)}` : official ? '覆盖规则' : '新建家规'} onClose={p.onClose} footer={<>
      {!ro && d.by !== 'hand' && <label className="row small"><input type="checkbox" checked={d.reviewed} onChange={(e) => setD({ ...d, reviewed: e.target.checked })} />已人工审核</label>}
      <span style={{ flex: 1 }} />
      {!ro && p.onDelete && <button className="btn ghost sm danger" onClick={() => { if (confirm(`删除「${d.name}」？此操作将同时从已挂载的战役中移除该条目。`)) p.onDelete!(); }}>删除</button>}
      <button className="btn" onClick={p.onClose}>{ro ? '关闭' : '取消'}</button>
      {!ro && <button className="btn primary" disabled={!d.name.trim()} onClick={() => void save()}>保存</button>}
    </>}>
      <div className="stack" style={{ gap: 8 }}>
        <div className="lib-mode">
          <Tag tone={isNewMode ? 'accent' : 'warn'}>{isNewMode ? `新资源 · ${kindLabel(d.kind)}` : official ? '覆盖规则' : '家规'}</Tag>
          <span className="muted" style={{ flex: 1, minWidth: 200 }}>{howItWorks}</span>
          {/* 没写官方键、也不是自制书的：可以在「新资源」和「家规」之间换（老数据也许当初想建的是新资源） */}
          {!ro && !official && !isSub && !newSpell && (
            <select value={d.mode} onChange={(e) => setD({ ...d, mode: e.target.value as ItemMode })} title="怎么生效">
              <option value="new">在人物卡上添加才生效</option>
              <option value="rule">对所有角色生效（家规）</option>
            </select>
          )}
        </div>
        <div className="row" style={{ gap: 8 }}>
          <Field label="名称" style={{ flex: 1 }}><input value={d.name} readOnly={ro} onChange={(e) => setD({ ...d, name: e.target.value })} /></Field>
          {isNewMode && !official && (
            <Field label="类别">
              <select value={d.kind} disabled={ro} onChange={(e) => setD({ ...d, kind: e.target.value })}>
                {KINDS.filter(([v]) => v !== 'classFeature' && v !== 'subclassFeature' && v !== 'monster' || v === d.kind).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </Field>
          )}
        </div>
        <Field label="说明（规则原文或家规描述）">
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
              <span className="muted">用于创建完整的自制或改版子职，保存后可在建卡页面直接选择。</span>
            </div>
            {db.brew?.subclass.length ? (
              <div className="small">
                <Tag tone="accent">{db.brew.subclass[0].className}子职「{db.brew.subclass[0].name}」</Tag>{' '}
                {brewFeatureKeys(db.brew).map((k) => `${k.level} 级 ${k.name}`).join('、')}
                {db.brew.subclass[0].additionalSpells ? ' · 带法术表' : ''}
              </div>
            ) : db.problems.length ? <div className="dangerline small">{db.problems.map((x, i) => <div key={i}>{x}</div>)}</div>
              : <div className="small muted">暂无自制书数据，可将子职原文填入上方「说明」后使用 AI 自动整理。</div>}
            {brewJson && <textarea rows={8} className="mono" value={d.brew} readOnly={ro} onChange={(e) => setD({ ...d, brew: e.target.value })} placeholder='{ "subclass": [ … ], "subclassFeature": [ … ] }' />}
            <div className="row small" style={{ gap: 6 }}>
              {!ro && <button className="btn sm" disabled={!d.text.trim()} onClick={() => setAiBrew('make')} title="根据上方「说明」中的原文生成">AI 整理为 5etools 格式…</button>}
              {!ro && <button className="btn sm" disabled={!db.brew} onClick={() => setAiBrew('parts')} title="为每条特性生成对应的卡面与战斗数据">AI 生成特性数据…</button>}
              <button className="btn ghost sm" onClick={() => setBrewJson(!brewJson)}>{brewJson ? '收起 JSON' : '编辑 JSON'}</button>
            </div>
          </div>
        )}

        {newSpell && <SpellFormPanel form={d.spell ?? blankSpellForm()} ro={ro} problems={db.problems} spellKey={spellKey!} onChange={setSpell} />}

        <div className="small faint">{newSpell ? '战斗数据（用于定义该法术的自动结算逻辑；若留空，战斗中仍可手动施放并消耗法术位或维持专注）' : '子条目（可将复杂资源拆分为多条，例如子职可按等级拆分各特性）'}</div>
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
                {isNew ? <Tag tone="accent" title={key}>{isNewMode ? '新内容' : '家规'}</Tag> : ownSpell ? <Tag tone="accent" title={key}>这道法术</Tag> : ownBrew ? <Tag tone="accent" title={key}>自制书特性 · {key.split(":").slice(2).reverse().join(" 级 ")}</Tag> : <Tag tone={isNewMode ? 'accent' : 'warn'} title={key}>{isNewMode ? '引进' : '覆盖'} {key}</Tag>}
                <span style={{ flex: 1 }} />
                {!ro && d.parts.length > 1 && <button className="btn ghost sm danger" onClick={() => setD({ ...d, parts: d.parts.filter((_, j) => j !== i) })}>删除此条</button>}
              </div>
              {ownSpell ? (
                <div className="small muted">标识键：<span className="mono">{key}</span>（随法术名称自动生成，准备该法术即可在战斗中生效）</div>
              ) : isNewMode || ownBrew || !official ? null : (
                <Field label="要改的规则（官方条目键，如 XPHB:野蛮人:狂暴:1）">
                  <input value={raw.key} readOnly={ro} onChange={(e) => setPart(i, { key: e.target.value })} placeholder="留空 = 不针对哪一条，所有角色都套用" />
                </Field>
              )}
              <div className="row" style={{ gap: 8 }}>
                <Field label="子条目名称（可选）" style={{ flex: 1 }}><input value={raw.name} readOnly={ro} onChange={(e) => setPart(i, { name: e.target.value })} placeholder="默认使用主条目名称" /></Field>

              </div>
              {!isNew && !ownBrew && !isNewMode && (
                <label className="row small" style={{ gap: 6 }} title="启用后，该官方特性及其相关加值、资源与战斗数据将不再对角色生效">
                  <input type="checkbox" checked={raw.removed} disabled={ro} onChange={(e) => setPart(i, { removed: e.target.checked })} />
                  移除此官方特性
                </label>
              )}
              {raw.removed
                ? <div className="small muted">该官方特性已设为移除，将不在卡面与战斗中生效（{key}）。</div>
                : <PartData raw={raw} ro={ro} onChange={(patch) => setPart(i, patch)} />}
              {!ro && (
                <div className="row small" style={{ gap: 6 }}>
                  <button className="btn sm" disabled={!d.name.trim()} onClick={() => setAiPart(i)}>AI 生成规则数据…</button>
                  <span className="muted">根据该条目的名称与原文，由 AI 自动生成卡面与战斗数据结构。</span>
                </div>
              )}
            </div>
          );
        })}
        {!ro && (
          <div className="row">
            <button className="btn sm" onClick={() => setD({ ...d, parts: [...d.parts, { id: newPartId(), key: '', name: '', text: '', pickable: false, removed: false, sheet: '', combat: '' }] })}>＋ 添加子条目</button>
            <span className="small muted">{d.parts.length > 1 ? '可为子职或职业的每项特性分别添加对应的子条目。' : ''}</span>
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
            title={`AI 生成「${raw.name || d.name}」规则数据`}
            initial={initial}
            saveLabel="填入当前条目"
            mode="both"
            prepare={() => partsJobForKey(p.engine, p.cid ?? null, {
              key, name: raw.name || d.name, text, cls: p.item?.ref?.cls,
              ...(ownBrew && db.brew ? { brew: db.brew, onlyKey: key } : {}),
            })}
            onSave={async (a, by) => {
              const parts = partsFromAnswer(a, { key });
              if (!parts.length) return ['AI 未返回有效数据。'];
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
          title={`AI 整理「${d.name || '当前子职'}」为 5etools 格式`}
          initial={d.brew.trim() ? (() => { try { return JSON.parse(d.brew); } catch { return undefined; } })() : undefined}
          saveLabel="填入自制书"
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
            title={`AI 生成「${brew.subclass[0].name}」特性规则数据`}
            initial={initial}
            saveLabel="填入条目"
            mode="both"
            prepare={() => partsJobForKey(p.engine, p.cid ?? null, { key: keys[0].key, name: brew.subclass[0].name, text: '', brew })}
            onSave={async (a, by) => {
              const parts = partsFromAnswer(a, { key: keys[0].key });
              if (!parts.length) return ['AI 未返回有效数据。'];
              const bad = parts.filter((x) => !keys.some((k) => k.key === x.key)).map((x) => `「${x.key}」不属于当前自制书的特性`);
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
      {item.brew?.spell?.map((sp) => <Tag key={sp.name} tone="accent" title={(sp.class ?? []).join('、') || '未归属任何职业法术列表'}>自制法术 · {sp.level ? `${sp.level} 环` : '戏法'}</Tag>)}
      {modeOf(item) === 'new'
        ? (covers.length ? <Tag tone="accent" title={covers.join('\n')}>引进 {covers.length > 1 ? `${covers.length} 条` : covers[0]}</Tag> : item.brew ? null : <Tag tone="accent">新资源</Tag>)
        : covers.length ? <Tag tone="warn" title={covers.join('\n')}>覆盖 {covers.length > 1 ? `${covers.length} 条` : covers[0]}</Tag> : <Tag tone="warn">家规</Tag>}
      {parts.length > 1 && <Tag title="包含子条目数">{parts.length} 条</Tag>}
      {parts.some((x) => x.sheet) && <Tag>卡面</Tag>}
      {parts.some((x) => x.combat) && <Tag>战斗</Tag>}
      {item.by !== 'hand' && <Tag tone={item.reviewed ? undefined : 'warn'}>{item.reviewed ? 'AI · 已审核' : 'AI · 待审核'}</Tag>}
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
        <button className="btn ghost sm" onClick={() => setJson({ ...json, [tab]: !json[tab] })}>{json[tab] ? '表单视图' : 'JSON 视图'}</button>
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
              <div className="tiny faint">该条目包含局部补丁或核心参数，请切换至 JSON 视图编辑。</div>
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
        es.push(`${key}：校验异常（${(x as Error).message}）`);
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
        if (!r.errors.length && !r.notes.length) ns.push(`${key}：试算通过`);
      } catch (x) {
        es.push(`${key}：试算异常（${(x as Error).message}）`);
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
        <button className="btn sm" onClick={trial}>模拟试算</button>
      </div>
      {done && !errs.length && <div className="small ok">校验通过{notes.length ? `（${notes.length} 条提示）` : ''}</div>}
      {errs.length > 0 && (
        <div className="dangerline small">
          {errs.slice(0, 12).map((x, i) => <div key={i}>{x}</div>)}
          {errs.length > 12 && <div>…另有 {errs.length - 12} 条错误</div>}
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
        <span className="muted">保存后，所选职业可在人物卡中学习或准备该法术；法术描述取自上方「说明」。</span>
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
        <input style={{ flex: 1, minWidth: 160 }} value={f.m} readOnly={ro} placeholder="材料（可选）" onChange={(e) => onChange({ m: e.target.value })} />
        <label className="row"><input type="checkbox" checked={f.ritual} disabled={ro} onChange={(e) => onChange({ ritual: e.target.checked })} />仪式</label>
      </div>
      <div className="row small" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <span>适用职业</span>
        {BREW_CASTERS.map((c) => (
          <label key={c} className="row"><input type="checkbox" checked={f.classes.includes(c)} disabled={ro}
            onChange={(e) => onChange({ classes: e.target.checked ? [...f.classes, c] : f.classes.filter((x) => x !== c) })} />{c}</label>
        ))}
      </div>
      {!f.classes.length && <div className="small muted">未选择任何职业时，该法术不会出现在职业法术列表中，仅可通过特性或物品（grants）授予。</div>}
      <Field label={f.level ? '升环施法（可选）' : '戏法强化（可选）'}>
        <textarea rows={2} value={f.higher} readOnly={ro} onChange={(e) => onChange({ higher: e.target.value })} />
      </Field>
      <div className="small faint">法术标识：<span className="mono">{spellKey}</span></div>
      {problems.length > 0 && <div className="dangerline small">{problems.map((x, i) => <div key={i}>{x}</div>)}</div>}
    </div>
  );
}
