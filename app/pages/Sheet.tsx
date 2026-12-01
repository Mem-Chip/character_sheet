/** 人物卡页：抬头 + 卡面 / 物品 / 档案 / 升级 / 建卡 / 数据几个视图 */
import { useEffect, useMemo, useState } from 'react';
import type { Json } from '../../src/sheet';
import { openChoiceItems } from '../components/Choices';
import { Tag } from '../components/ui';
import type { Engine } from '../lib/engine';
import { actions, onNotice, shownChar, useApp, type Card } from '../lib/store';
import { localEncounterId } from '../lib/combat';
import { withEffectNumbers } from '../lib/effect-numbers';
import { useComputed } from '../lib/useSheet';
import { SheetBuild } from './SheetBuild';
import { SheetData } from './SheetData';
import { SheetItems } from './SheetItems';
import { SheetLevelUp } from './SheetLevelUp';
import { SheetProfile } from './SheetProfile';
import { SheetHero, SheetView } from './SheetView';

export function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function SheetPage({ engine }: { engine: Engine }) {
  const app = useApp();
  const id = app.currentId;
  const card = id ? app.cards[id] : null;
  // 卡面显示「卡 + 挂账」（卡在没归档的遭遇里时，记账半边以遭遇为准）
  const shown = useMemo(() => (card ? shownChar(card) : null), [card?.char, card?.pending]);   // eslint-disable-line react-hooks/exhaustive-deps
  const computed = useComputed(engine, id, shown);
  // 卡面上的 AC、速度、生命值上限、法术 DC 叠上身上的效应（和战斗页同一个算法）
  const fxSheet = useMemo(() => (computed ? withEffectNumbers(engine, computed.char, computed.sheet) : null), [engine, computed]);
  const [tab, setTab] = useState<'view' | 'items' | 'profile' | 'levelup' | 'build' | 'data'>(card && !card.char.race && !card.char.classes?.[0]?.name ? 'build' : 'view');

  if (!card || !id) {
    return <div className="page"><div className="empty">还没有打开角色。去 <button className="btn sm" onClick={() => actions.go('library')}>卡片库</button> 选一张，或者新建。</div></div>;
  }
  if (!computed) return <div className="page"><div className="empty">正在计算…</div></div>;

  const { char } = computed;
  const sheet = fxSheet ?? computed.sheet;
  const pendingList = openChoiceItems(engine.env, char, sheet);
  const pending = pendingList.length;
  const goToChoices = () => {
    if (tab !== 'view' && tab !== 'levelup') setTab('view');
    setTimeout(() => {
      document.getElementById('sheet-choices-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 50);
  };
  return (
    <div className="page sheet-page">
      <SheetHero
        engine={engine} id={id} char={char} sheet={sheet}
        tags={<>
          <Tag>{sheet.level || 0} 级</Tag>
          {pending > 0 && (
            <button className="pendingtag" onClick={goToChoices} title={pendingList.map((c) => c.label).join('\n')}>
              <Tag tone="warn">待决定 {pending} 项</Tag>
            </button>
          )}
        </>}
      />
      <PendingBanner card={card} />
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'view'} onClick={() => setTab('view')}>卡面{pending > 0 && tab !== 'view' && <span className="count">●{pending}</span>}</button>
        <button role="tab" aria-selected={tab === 'items'} onClick={() => setTab('items')}>物品</button>
        <button role="tab" aria-selected={tab === 'profile'} onClick={() => setTab('profile')} title="身高、体重、瞳色、发色、外貌、背景故事">档案</button>
        <button role="tab" aria-selected={tab === 'levelup'} onClick={() => setTab('levelup')}>升级</button>
        <button role="tab" aria-selected={tab === 'build'} onClick={() => setTab('build')}>建卡 / 编辑</button>
        <button role="tab" aria-selected={tab === 'data'} onClick={() => setTab('data')}>数据</button>
        <span style={{ flex: 1 }} />
        <button className="btn ghost sm" onClick={() => download(`${char.name || '人物卡'}.json`, actions.exportJson(id))}>导出 JSON</button>
      </div>
      {tab === 'view' ? <SheetView engine={engine} id={id} char={char} sheet={sheet} />
        : tab === 'items' ? <SheetItems engine={engine} id={id} char={char} sheet={sheet} />
        : tab === 'profile' ? <SheetProfile engine={engine} id={id} char={char} sheet={sheet} />
        : tab === 'levelup' ? <SheetLevelUp engine={engine} id={id} char={char} sheet={sheet} />
        : tab === 'data' ? <SheetData engine={engine} id={id} char={char} sheet={sheet} />
          : <SheetBuild engine={engine} id={id} char={char} sheet={sheet} />}
    </div>
  );
}

/**
 * 卡在一场没归档的遭遇里：告诉用户记账半边（生命值、资源、效应）以遭遇为准，在卡上改的不会存。
 * 本地遭遇已经没了（开了新遭遇、换了浏览器存档）的挂账可以丢掉。
 */
function PendingBanner({ card }: { card: Card }) {
  const [msg, setMsg] = useState('');
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = onNotice((text) => { setMsg(text); clearTimeout(t); t = setTimeout(() => setMsg(''), 6000); });
    return () => { off(); clearTimeout(t); };
  }, []);
  const p = card.pending;
  if (!p) return null;
  const stale = p.encounter.local && p.encounter.id !== localEncounterId();
  return (
    <div className="pending-banner">
      <div>
        <b>在遭遇「{p.encounter.name}」里，还没归档。</b>
        生命值、资源、法术位、身上的效应以遭遇为准，卡上显示的是遭遇里现在的样子；在这里改会直接发给那场遭遇，归档后才写进卡。升级、换装备照常改，遭遇里跟着更新。
        {msg && <div className="pending-blocked">{msg}</div>}
      </div>
      <div className="row">
        {!stale && <button className="btn sm" onClick={() => actions.go('combat')}>去战斗页</button>}
        {stale && (
          <button className="btn sm danger" onClick={() => { if (confirm('这场本地遭遇已经不在了。丢掉它留在卡上的变化，卡回到进遭遇前的样子？')) actions.setPending(card.id, null); }}>
            丢掉这些变化
          </button>
        )}
      </div>
    </div>
  );
}
