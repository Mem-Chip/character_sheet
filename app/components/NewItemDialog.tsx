/**
 * 资料库「新建」的前两步：要建的是什么（LibraryEditor 之前）。
 *
 * - 新资源：自制的专长、法术、物品、子职……，或者从 5etools 引进别的书里的 —— 要在人物卡上自己添加才生效；
 * - 覆盖规则：改官方已有的一条，或者加一条对所有角色都生效的家规 —— 放进战役后对战役里所有角色生效。
 *
 * 选完拼一份草稿（带 mode）交给编辑器；搜 5etools 的两条路都走 SearchPicker。
 */
import { useState } from 'react';
import type { ItemMode, LibraryItem } from '../../src/library';
import { Dialog } from './ui';
import { SearchPicker } from './SearchPicker';
import { newItemId, newPartId } from '../lib/library';
import type { Engine } from '../lib/engine';

/** 新资源能建的类别：名字 + 建好之后在哪用 */
const NEW_KINDS: Array<{ kind: string; name: string; tip: string }> = [
  { kind: 'feat', name: '专长', tip: '在人物卡上勾选后生效' },
  { kind: 'spell', name: '法术', tip: '所选职业学法术时能选到' },
  { kind: 'subclass', name: '子职', tip: '选子职时能选到' },
  { kind: 'race', name: '种族', tip: '建卡时的种族列表里能选到' },
  { kind: 'item', name: '物品', tip: '魔法物品带来的加值和能力，在人物卡上勾选后生效' },
  { kind: 'optfeature', name: '可选特性', tip: '魔能祈唤、超魔法这类，在人物卡上勾选后生效' },
  { kind: 'homerule', name: '其他能力', tip: '恩赐、祝福、自制特性，在人物卡上勾选后生效' },
];

/** 一份空草稿（子职先不带子条目：特性由自制书生成） */
const blank = (kind: string, mode: ItemMode): LibraryItem => ({
  id: newItemId(), kind, mode, name: '', text: '',
  parts: kind === 'subclass' ? [] : [{ id: newPartId(), key: '', sheet: { mods: [], grants: [], choices: [], resources: [] } }],
  by: 'hand', reviewed: true,
});

export function NewItemDialog(p: { engine: Engine; cid?: string | null; onPick: (draft: LibraryItem) => void; onClose: () => void }) {
  const [step, setStep] = useState<'start' | 'new' | 'rule'>('start');
  /** 正在搜 5etools：引进（新资源）还是找要改的那条（覆盖规则） */
  const [search, setSearch] = useState<ItemMode | null>(null);

  if (search) {
    return (
      <SearchPicker
        engine={p.engine} cid={p.cid}
        title={search === 'new' ? '从 5etools 引进' : '搜索要改的规则'}
        onPick={(d) => p.onPick({ ...d, mode: search })}
        onClose={() => setSearch(null)}
      />
    );
  }

  return (
    <Dialog
      title={step === 'start' ? '新建' : step === 'new' ? '新建 · 新资源' : '新建 · 覆盖规则'}
      onClose={p.onClose}
      footer={<>
        {step !== 'start' && <button className="btn ghost" onClick={() => setStep('start')}>返回</button>}
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={p.onClose}>取消</button>
      </>}
    >
      {step === 'start' && (
        <div className="newpick">
          <button className="newpick-card" onClick={() => setStep('new')}>
            <b>新资源</b>
            <span>自制的专长、法术、物品、子职……，或者从 5etools 引进其他书里的内容。</span>
            <span className="faint">要在人物卡上自己添加才生效。</span>
          </button>
          <button className="newpick-card" onClick={() => setStep('rule')}>
            <b>覆盖规则</b>
            <span>改官方已有的一条（职业特性、法术、状态……），或者加一条对所有角色都生效的家规。</span>
            <span className="faint">放进战役后，对战役里所有角色生效。</span>
          </button>
        </div>
      )}
      {step === 'new' && (
        <div className="stack" style={{ gap: 10 }}>
          <div className="small muted">要建什么：</div>
          <div className="newpick kinds">
            {NEW_KINDS.map((k) => (
              <button key={k.kind} className="newpick-card" onClick={() => p.onPick(blank(k.kind, 'new'))}>
                <b>{k.name}</b>
                <span className="faint">{k.tip}</span>
              </button>
            ))}
          </div>
          <div className="row small" style={{ gap: 8 }}>
            <button className="btn" onClick={() => setSearch('new')}>从 5etools 引进…</button>
            <span className="muted">其他书里的专长、法术、物品等（比如 2014 版的），引进后在人物卡上就能选到。</span>
          </div>
        </div>
      )}
      {step === 'rule' && (
        <div className="newpick">
          <button className="newpick-card" onClick={() => setSearch('rule')}>
            <b>改一条官方规则</b>
            <span>搜出要改的那一条（职业特性、专长、法术、状态……），在它的基础上改。</span>
            <span className="faint">有这项能力的角色都按你改的算。</span>
          </button>
          <button className="newpick-card" onClick={() => p.onPick(blank('homerule', 'rule'))}>
            <b>全体家规</b>
            <span>不针对哪一条规则，所有角色都套用（例如「每人多一项技能熟练」）。</span>
            <span className="faint">放进战役后，战役里每张卡都会加上。</span>
          </button>
        </div>
      )}
    </Dialog>
  );
}
