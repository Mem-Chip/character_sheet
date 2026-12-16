/**
 * 战斗页。两种布局：
 * - 列表布局（本地遭遇，或战役遭遇里切过来）：参与者 / 选中者的行动 / 日志 三栏。
 * - 地图布局（战役遭遇默认）：地图铺满，四周一圈尺寸统一的浮层 ——
 *   顶栏（遭遇名 + 菜单 | 先攻条 | 参与者）、左上工具条（在 MapView 里）、左下人物框、右边日志、底部行动栏；
 *   人物框「展开详情」= 贴左边整个高度的角色详情（工具条让开）；参与者列表是从左边拉出来的抽屉；
 *   人物框、行动栏的高宽可以拖边改（存在浏览器里）；要做的决定是贴在行动栏上面的卡片，不挡地图。
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { combat, initCombat, replayedView, useCombat } from '../lib/combat';
import type { Engine } from '../lib/engine';
import { Actor } from './combat/Actor';
import { AddMonsterDialog, AddPcDialog, DecisionDialog, SettingsDialog, SummonDialog, WildShapeDialog } from './combat/Dialogs';
import { CharCard, Hotbar } from './combat/Hotbar';
import { clamp, dragPointer, isNum, useStored } from '../lib/layout';
import { Initiative } from './combat/Initiative';
import { Log } from './combat/Log';
import { MapView } from './combat/MapView';
import { EncounterHub } from './combat/Hub';
import { TokenMenu } from './combat/TokenMenu';
import { diceColor, diceLocalColor, diceLocalPhys, scanChat, scanTape, skipDiceFx, useDiceHold, warmDice } from '../lib/dicefx';
import { describe, txTitle } from '../lib/events';
import type { GameEvent } from '../../src/combat';
import { DiceCaption } from './combat/DiceCaption';
import { namer } from './combat/shared';
import { Roster } from './combat/Roster';
import { StartCombatDialog } from './combat/StartCombat';
import { MusicBar } from './combat/Music';
import { Tag } from '../components/ui';
import { loadMonsters } from '../lib/library';
import { initNotes, openLoc, openVault, useNotes } from '../lib/notes';
import { NotesPanel } from './Notes';
import { NotesPreviewLayer, clearHoverNote } from './notes/Preview';

type Drawer = null | 'roster';

const LOCAL_KEY = 'dnd2024-engine:localEncounter';

export function CombatPage({ engine, inSplit = false }: { engine: Engine; inSplit?: boolean }) {
  const ui = useCombat();
  const uiRef = useRef(ui);
  uiRef.current = ui;
  const [dlg, setDlg] = useState<null | 'pc' | 'monster' | 'settings' | 'start'>(null);
  // 没进战役遭遇时：显示遭遇管理（默认），还是本地遭遇（不联网试玩）
  const [local, setLocalState] = useState(() => { try { return localStorage.getItem(LOCAL_KEY) === '1'; } catch { return false; } });
  const setLocal = (v: boolean) => { setLocalState(v); try { localStorage.setItem(LOCAL_KEY, v ? '1' : '0'); } catch { /* 无所谓 */ } };
  /** 离开战役遭遇 → 回到遭遇管理 */
  const leave = () => { combat.leave(engine); setLocal(false); };
  /** DM 代玩家回答：记下是哪个决定，换了决定就自动收起 */
  const [proxy, setProxy] = useState<string | null>(null);
  const hold = useDiceHold();
  // 战役遭遇默认用地图布局
  const [showMap, setShowMap] = useState(true);
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [logOpen, setLogOpen] = useState(() => { try { return localStorage.getItem('dnd2024-engine:dock:log') !== '0'; } catch { return true; } });
  const [hotOpen, setHotOpen] = useState(() => { try { return localStorage.getItem('dnd2024-engine:dock:hot') !== '0'; } catch { return true; } });
  /** 人物框展开成整列的角色详情 */
  const [detail, setDetail] = useState(false);
  // 拖边改的尺寸：行动栏高、人物框宽高、展开后详情宽
  const [hotH, setHotH] = useStored('dnd2024-engine:size:hot', 256, isNum);
  const [charW, setCharW] = useStored('dnd2024-engine:size:charw', 250, isNum);
  const [charH, setCharH] = useStored('dnd2024-engine:size:charh', 280, isNum);
  const [detailW, setDetailW] = useStored('dnd2024-engine:size:detail', 380, isNum);
  const notes = useNotes();
  const [notesOpen, setNotesOpen] = useState(false);
  const [notesWidth, setNotesWidth] = useState(() => {
    try { const w = Number(localStorage.getItem('dnd2024-notes:drawer-width')); return Number.isFinite(w) && w >= 280 ? w : 440; } catch { return 440; }
  });
  // 初始化备团资料，进绑了资料夹的战役遭遇时默认切换到那个资料夹
  useEffect(() => { void initNotes(ui.remote?.campaignId); }, []);
  const boundRef = useRef<string | null>(null);
  useEffect(() => {
    const r = ui.remote;
    if (!r?.campaignId || !notes.ready) return;
    const key = `${r.id}:${r.campaignId}`;
    if (boundRef.current === key) return;
    boundRef.current = key;
    const match = notes.vaults.find((v) => v.campaignId === r.campaignId);
    if (match && notes.current !== match.id) void openVault(match.id);
  }, [ui.remote?.id, ui.remote?.campaignId, notes.ready, notes.vaults, notes.current]);
  // session 为空就（重新）初始化 —— 开发时热更新会把 combat.ts 的模块状态清掉
  useEffect(() => { if (!ui.session) initCombat(engine); }, [engine, ui.session]);
  // 一进战斗页就把 3D 骰子的分块拉下来：失败能早点在控制台看到，别等到第一次掷骰才发现
  useEffect(() => { warmDice(); }, []);
  // Esc：在选目标就取消选目标，否则取消选中的人和标的目标
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (document.querySelector('.nt-preview:not(.pinned), .nt-search-wrap')) return;
      if (e.target instanceof Element && e.target.closest('.nt-drawer, .nt-preview, .nt-search-wrap, .split-right')) return;
      if (uiRef.current.aim) { combat.aimCancel(); return; }
      if (uiRef.current.replay !== null) { combat.setReplay(null); return; }
      combat.select(null);
      if (uiRef.current.targets.length) combat.clearTargets();
      // 能收起的面板都收起（行动栏除外）
      setDrawer(null);
      setDetail(false);
      setLogOpen(false);
      try { localStorage.setItem('dnd2024-engine:dock:log', '0'); } catch { /* 无所谓 */ }
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);
  // 轮到一个我能操控的人：自动选中他（DM 换着操作怪物、玩家的魔宠之类）
  const turnKey = ui.session && ui.session.state.round !== null ? `${ui.session.state.round}:${ui.session.state.turnIndex}` : '';
  useEffect(() => {
    const st = ui.session?.state;
    if (!st || st.round === null || ui.replay !== null) return;
    const cur = st.order[st.turnIndex];
    if (cur && combat.canControl(cur) && !combat.isHidden(cur)) combat.select(cur);
  }, [turnKey]);
  // 3D 掷骰动画：新掷出来的骰子（引擎掷的、指令框 /r）播一下。
  // 用 layout effect：画面绘制之前就把「日志等骰子」挂上，不然新的一笔会先在日志里闪一下结果（战役遭遇里明显）
  useLayoutEffect(() => {
    const ss = ui.session;
    const r = ui.remote;
    // 战役遭遇：服务器的状态到了再扫（不然先记下的是空的历史，状态一到就把旧骰子全播一遍）
    if (!ss || (r && !r.connected) || ui.replay !== null) return;
    const enc = r ? r.id : 'local';
    const phys = r ? r.dicePhys : diceLocalPhys();
    const colors: Record<string, string> = r ? r.diceColors : { 0: diceLocalColor() ?? '', dm: diceLocalColor() ?? '' };
    const nm = namer(ss);
    const ctlOf = (id: string | null) => (id ? ss.state.combatants[id]?.controller ?? id : null);
    scanTape(ss, {
      encounter: enc,
      physics: phys,
      subject: (cmd) => { const c = cmd as Record<string, unknown>; return String(c.actor ?? c.roller ?? c.id ?? '') || null; },
      visible: (id) => !id || !combat.isHidden(id),
      // 玩家这边：DM 选了暗骰掷的、怪物 / NPC 的（DM 没开明骰）显示空白骰子；藏起来的人干脆不播（不然暴露了位置）
      dark: (id, e) => {
        if (!r || r.role === 'dm') return false;
        if (e.dark) return true;
        return !!id && combat.isSecret(id) && !r.diceOpen;
      },
      mine: (id) => !r || (!!id && r.owners[ctlOf(id) ?? ''] === r.me) || (!id && r.role === 'dm'),
      // 玩家的角色用玩家的颜色，其余（怪物、DM 的 NPC）用 DM 的
      color: (id) => diceColor(r ? r.owners[ctlOf(id) ?? ''] ?? 'dm' : 0, colors),
      label: (cmd) => txTitle(cmd as { type: string }, nm),
      // 这次掷骰对应的日志：从掷的位置往后找第一条 d20 / 伤害骰事件，连同它前面那句结论
      line: (events, from) => {
        const evs = events as GameEvent[];
        const secret = (id: unknown) => combat.isSecret(String(id ?? ''));
        for (let i = from; i < evs.length; i++) {
          if (evs[i].type !== 'd20Rolled' && evs[i].type !== 'damageRolled') continue;
          const l = describe(evs[i], nm, secret);
          if (!l) return null;
          // 「… 对 AC 10 → 命中」：滚的时候只写前半句，停稳再补结论和明细
          const k = l.text.lastIndexOf(' → ');
          return k > 0 ? { title: l.text.slice(0, k), result: l.text.slice(k + 3), detail: l.receipt } : { title: l.text, detail: l.receipt };
        }
        return null;
      },
    });
    scanChat(enc, r ? r.chat : ui.chat, r ? r.me : 0, phys, colors);
  }, [ui.version, ui.remote?.id, ui.remote?.connected, ui.remote?.chat.length, ui.chat.length, ui.replay]);

  const fullS = ui.session;
  if (!fullS) return <div className="page empty">正在准备遭遇…</div>;
  if (!ui.remote && !local) return <EncounterHub engine={engine} onLocal={() => setLocal(true)} />;
  const { s: viewS, remote: viewRemote } = replayedView(ui);
  const s = viewS!;
  const st = s.state;
  const name = namer(fullS);
  const inCombat = st.round !== null;
  const current = inCombat ? st.order[st.turnIndex] : null;
  const count = Object.keys(st.combatants).length;
  const remote = viewRemote;
  const dm = !remote || remote.role === 'dm';
  const myTurn = !!current && combat.canControl(current);
  const pendingKey = fullS.pending ? `${fullS.transactions.length}:${fullS.pending.decision.id}:${Object.keys(fullS.pending.input.answers).length}:${fullS.pending.input.tape.length}` : '';
  const curName = combat.isHidden(current) ? '？？？' : name(current);
  const battle = !!remote && showMap;

  const archived = combat.isArchived();
  const linked = combat.linkedCount();
  const confirmReset = () => {
    const what = remote ? '清空本场遭遇？' : '重置为新遭遇？';
    const lost = !archived && linked
      ? `\n\n本场尚未归档，关联的 ${linked} 张人物卡在本场中的生命值、资源、法术位及效应变化将不会写入原卡。如需保留进度，请先点击「归档」。`
      : '';
    if (confirm(`${what}此操作将清除所有战斗日志与撤销记录。${lost}`)) combat.reset(engine);
  };
  /** 归档：带卡的人把这场里的变化写进人物卡，遭遇只剩回放 */
  const confirmArchive = () => {
    const cards = linked ? `关联的 ${linked} 张人物卡在本场中的生命值、资源、法术位及效应变化将写入原卡。` : '';
    if (confirm(`归档本场遭遇？${cards}归档后仅可查看回放，无法继续操作或撤销。`)) void combat.archive();
  };
  // 战斗中若先攻里已无存活的敌方单位，醒目提醒 DM 结束战斗，避免忘关战斗模式锁死玩家移动
  const allEnemiesDown = inCombat && s.state.order.some((id) => s.state.combatants[id]?.side === 'party')
    && !s.state.order.some((id) => { const c = s.state.combatants[id]; return c && c.side === 'enemy' && !c.live.dead && c.live.hp > 0; });
  const endCombat = () => {
    if (!confirm('结束战斗？')) return;
    const r = combat.dispatch({ type: 'endCombat' });
    if (r.status === 'done' && linked && confirm('战斗已结束，是否立即归档？\n\n归档：将关联人物卡在本场中的变化写入原卡，本场转为只读回放。\n暂不归档：可继续在当前遭遇中进行探索、休息或再次开战，稍后可随时归档。')) {
      // 战役遭遇的命令是发给服务器的：等它处理完再归档
      setTimeout(() => void combat.archive(), remote ? 600 : 0);
    }
  };
  // 回放到某一笔时：DM 可以「归档到这里」—— 卡写成那一刻的样子，前面锁住，遭遇接着打
  const archiveHere = ui.replay !== null && dm && !archived && ui.replay > fullS.locked && ui.replay < fullS.transactions.length
    ? <button className="btn" onClick={() => {
        if (confirm(`归档至第 ${ui.replay} 笔？关联人物卡将同步该时刻的状态，前 ${ui.replay} 笔记录将被锁定（无法撤销或裁定），遭遇可继续进行。`)) void combat.archive(ui.replay!);
      }} title="将截至当前回放节点的进度写入人物卡">归档至此节点</button>
    : null;
  const turnButton = ui.replay !== null
    ? <>{archiveHere}<button className="btn primary" onClick={() => combat.setReplay(null)}>退出回放</button></>
    : archived ? null
    : !inCombat
      ? (dm ? <button className="btn primary" disabled={!count} onClick={() => setDlg('start')} title="选择进入战斗的参与者，掷先攻并开始">开始战斗</button> : null)
      : dm
        ? <button className="btn primary" onClick={() => combat.dispatch({ type: 'nextTurn' })}>下一回合</button>
        : <button className="btn primary" disabled={!myTurn} onClick={() => combat.dispatch({ type: 'nextTurn' })} title={myTurn ? '' : '尚未轮到你的回合'}>结束我的回合</button>;

  // 骰子仍在空中滚动时，暂缓弹出后续反应/决定弹窗与「等待某人决定」提示，避免提前剧透掷骰结果；停稳瞬间同步出现
  const diceWaiting = ui.replay === null && !!fullS.pending && hold.tx !== null;
  const prompts = ui.replay === null && <>
    {diceWaiting && (
      <div className={battle ? 'prompt-wait panel' : 'toast'} role="status">
        掷骰中…
        <button className="btn sm" style={{ marginLeft: 8 }} onClick={skipDiceFx} title="立即停稳骰子并显示后续决策">跳过动画</button>
      </div>
    )}
    {!diceWaiting && fullS.pending && !combat.isMyDecision() && proxy !== pendingKey && (
      <div className={battle ? 'prompt-wait panel' : 'toast'} role="status">
        等待 {name(fullS.pending.decision.to)} {fullS.pending.decision.kind === 'physicalDice' ? '掷骰' : '决定'}：{fullS.pending.decision.prompt}
        {fullS.pending.decision.options.length > 0 && <span className="faint">（可选：{fullS.pending.decision.options.map((o) => o.label).join('、')}）</span>}
        {dm && <button className="btn sm" style={{ marginLeft: 8 }} onClick={() => setProxy(pendingKey)}>DM 代答</button>}
        {dm && remote && fullS.pending.decision.to !== 'dm' && remote.owners[fullS.pending.decision.to] != null && (
          <button
            className="btn sm"
            style={{ marginLeft: 6 }}
            title="将该角色设为由 DM 常驻接管，后续无需每次手动代答"
            onClick={() => combat.setOwner(fullS.pending!.decision.to, null)}
          >
            设为 DM 接管
          </button>
        )}
      </div>
    )}
    {!diceWaiting && fullS.pending && combat.isMyDecision() && <DecisionDialog key={pendingKey} s={fullS} name={name} docked={battle} />}
    {!diceWaiting && fullS.pending && !combat.isMyDecision() && dm && proxy === pendingKey && <DecisionDialog key={pendingKey} s={fullS} name={name} docked={battle} onClose={() => setProxy(null)} />}
  </>;

  const dialogs = <>
    {dlg === 'pc' && <AddPcDialog engine={engine} ui={ui} onClose={() => setDlg(null)} />}
    {dlg === 'monster' && <AddMonsterDialog canHide={!!remote && dm} loadMonsters={() => loadMonsters(engine, remote?.campaignId)} onClose={() => setDlg(null)} />}
    {dlg === 'settings' && <SettingsDialog s={fullS} ui={ui} onClose={() => setDlg(null)} />}
    {dlg === 'start' && <StartCombatDialog s={fullS} onClose={() => setDlg(null)} />}
    {ui.formPick && <WildShapeDialog s={s} pick={ui.formPick} loadMonsters={() => loadMonsters(engine, remote?.campaignId)} onClose={() => combat.cancelFormPick()} />}
    {ui.summonFor && s.state.combatants[ui.summonFor] && <SummonDialog s={s} summonerId={ui.summonFor} loadMonsters={() => loadMonsters(engine, remote?.campaignId)} onClose={() => combat.openSummon(null)} />}
    {ui.toast && <div className={'toast ' + ui.toast.tone} role="status">{ui.toast.text}</div>}
  </>;

  const startNotesResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const sx = e.clientX, sw = notesWidth;
    let cur = sw;
    const onMove = (ev: PointerEvent) => {
      const max = Math.max(320, window.innerWidth - 60);
      cur = Math.max(280, Math.min(max, sw + (sx - ev.clientX)));
      setNotesWidth(cur);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try { localStorage.setItem('dnd2024-notes:drawer-width', String(cur)); } catch { /* 无所谓 */ }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const notesDrawer = !inSplit && notesOpen && (
    <div className={'nt-drawer ' + (battle ? 'hud' : 'panel fixed')} style={{ width: notesWidth }}>
      <div className="nt-resizer" onPointerDown={startNotesResize} title="拖动调整宽度" />
      <NotesPanel compact active={notesOpen} onClose={() => setNotesOpen(false)} />
    </div>
  );
  const notesPreviews = !inSplit && (
    <NotesPreviewLayer
      vault={notes.vault}
      vaultId={notes.current}
      onOpen={(t, newTab) => { clearHoverNote(); openLoc({ path: t.path, heading: t.heading?.id }, newTab); setNotesOpen(true); }}
    />
  );

  if (battle) {
    const toggleLog = () => { setLogOpen(!logOpen); try { localStorage.setItem('dnd2024-engine:dock:log', logOpen ? '0' : '1'); } catch { /* 无所谓 */ } };
    const toggleHot = () => { setHotOpen(!hotOpen); try { localStorage.setItem('dnd2024-engine:dock:hot', hotOpen ? '0' : '1'); } catch { /* 无所谓 */ } };
    // 选目标时总是展开（要看确认按钮）
    const hotShown = hotOpen || !!ui.aim;
    // 收起时只剩快捷栏那么高
    const sizes = { '--hot': `${hotShown ? hotH : 128}px`, '--charw': `${charW}px`, '--charh': `${charH}px`, '--detail': `${detailW}px` } as React.CSSProperties;
    /** 拖边：从按下时的尺寸出发，松手才存 */
    const resize = (e: React.PointerEvent, from: number, set: (v: number, save?: boolean) => void, f: (dx: number, dy: number) => number, lo: number, hi: number) => {
      let cur = from;
      dragPointer(e, (dx, dy) => { cur = clamp(f(dx, dy), lo, hi); set(cur, false); }, () => set(cur));
    };
    const H = () => window.innerHeight, W = () => window.innerWidth;
    return (
      <div className={'battle' + (logOpen ? '' : ' log-closed') + (hotShown ? '' : ' hot-closed') + (drawer ? ' drawer-open' : '') + (detail ? ' detail-open' : '')} style={sizes}>
        <MapView s={s} ui={ui} remote={remote!} name={name} />
        <div className="hud hud-top">
          <Menu label={remote!.name}>
            <div className="menu-head">
              <Tag tone={remote!.role === 'dm' ? 'accent' : undefined}>{remote!.role === 'dm' ? 'DM' : '玩家'}</Tag>
            </div>
            <button onClick={() => setDrawer('roster')}>参与者列表</button>
            <button onClick={() => setDlg('settings')}>{dm ? '遭遇设置与骰子' : '我的骰子'}</button>
            <button onClick={() => setShowMap(false)}>切换为列表布局</button>
            {dm && !inCombat && !archived && count > 0 && <button onClick={() => combat.dispatch({ type: 'rest', kind: 'short' })}>全队短休</button>}
            {dm && !inCombat && !archived && count > 0 && <button onClick={() => combat.dispatch({ type: 'rest', kind: 'long' })}>全队长休</button>}
            {dm && inCombat && !archived && (
              <button className={allEnemiesDown ? 'btn primary' : undefined} onClick={endCombat} title={allEnemiesDown ? '场上已无存活敌人，点击结束战斗以解除回合移动限制' : undefined}>
                {allEnemiesDown ? '结束战斗（敌人已清）' : '结束战斗'}
              </button>
            )}
            {dm && !archived && <button onClick={confirmArchive} title="将人物卡进度写入原卡，遭遇转为只读回放">归档遭遇</button>}
            {dm && <button onClick={() => { if (confirm('将最新规则数据应用到本场遭遇？将重新加载战役与参战者的规则库，并重算当前战斗状态。')) combat.refreshRules(); }} title="重新同步战役与各参战者的规则库快照以使最新修改生效">更新规则</button>}
            {dm && !archived && <button className="danger" onClick={confirmReset}>清空遭遇</button>}
            <button onClick={leave}>离开遭遇</button>
          </Menu>
          <Initiative s={s} ui={ui} name={name} />
          {ui.replay !== null && <Tag tone="accent">回放 #{ui.replay}/{fullS.transactions.length}</Tag>}
          {!remote!.connected && <Tag tone="warn">重连中</Tag>}
          {archived && <Tag tone="warn">已归档（仅可回放）</Tag>}
          {!archived && fullS.locked > 0 && <Tag title="以上记录已写入人物卡并锁定，不可撤销或裁定">前 {fullS.locked} 笔已归档</Tag>}
          <MusicBar dm={dm} />
          <button className={'btn sm' + (drawer === 'roster' ? ' on' : '')} onClick={() => setDrawer(drawer === 'roster' ? null : 'roster')}>参与者</button>
          {!inSplit && <button className={'btn sm' + (notesOpen ? ' on' : '')} onClick={() => setNotesOpen((v) => !v)}>备团</button>}
        </div>

        {drawer && (
          <div className="hud hud-drawer">
            <div className="drawer-tabs">
              <button className="on">参与者</button>
              <span style={{ flex: 1 }} />
              <button className="btn ghost sm" onClick={() => setDrawer(null)}>收起</button>
            </div>
            <div className="drawer-body">
              <Roster s={s} ui={ui} onAddPc={() => setDlg('pc')} onAddMonster={() => setDlg('monster')} />
            </div>
          </div>
        )}

        {logOpen
          ? <div className="hud hud-log"><Log s={fullS} name={name} onCollapse={toggleLog} /></div>
          : <button className="btn sm hud-log-open" onClick={toggleLog}>日志 · {fullS.transactions.length}</button>}

        {notesDrawer}

        <div className={'hud hud-char' + (detail ? ' open' : '')}>
          <CharCard s={s} ui={ui} engine={engine} name={name} open={detail} onOpen={setDetail} />
          {detail
            ? <div className="hud-resize e" title="拖动调整宽度" onPointerDown={(e) => resize(e, detailW, setDetailW, (dx) => detailW + dx, 300, W() * 0.6)} />
            : <>
              <div className="hud-resize n" title="拖动调整高度" onPointerDown={(e) => resize(e, charH, setCharH, (_, dy) => charH - dy, 150, H() * 0.75)} />
              <div className="hud-resize e" title="拖动调整宽度" onPointerDown={(e) => resize(e, charW, setCharW, (dx) => charW + dx, 190, 420)} />
            </>}
        </div>

        <div className="hud hud-hot">
          <Hotbar s={s} ui={ui} engine={engine} name={name} turnButton={turnButton} collapsed={!hotShown} onToggle={toggleHot} />
          {hotShown && <div className="hud-resize n" title="拖动调整行动栏高度" onPointerDown={(e) => resize(e, hotH, setHotH, (_, dy) => hotH - dy, 140, H() * 0.7)} />}
        </div>
        <div className="hud-prompt">{prompts}</div>
        {dialogs}
        {notesPreviews}
        <DiceCaption />
        <TokenMenu s={s} ui={ui} engine={engine} name={name} />
      </div>
    );
  }

  return (
    <div className="page">
      <div className="combat-bar">
        <h2 className="serif">{remote ? remote.name : '遭遇'}</h2>
        {remote
          ? <>
            <Tag tone={remote.role === 'dm' ? 'accent' : undefined}>战役遭遇 · {remote.role === 'dm' ? 'DM' : '玩家'}</Tag>
            {!remote.connected && <Tag tone="warn">连接断开，正在重连…</Tag>}
            <MusicBar dm={dm} />
          </>
          : <Tag>本地</Tag>}
        {ui.replay !== null && <Tag tone="accent">回放 #{ui.replay}/{fullS.transactions.length}</Tag>}
        {archived && <Tag tone="warn">已归档（仅可回放）</Tag>}
        {!archived && fullS.locked > 0 && <Tag title="以上记录已写入人物卡并锁定，不可撤销或裁定">前 {fullS.locked} 笔已归档</Tag>}
        <span className="muted small">
          {inCombat ? <>第 <b className="num">{st.round}</b> 轮 · {curName} 的回合</> : count ? `${count} 名参与者，战斗未开始` : '暂无参与者'}
        </span>
        <span style={{ flex: 1 }} />
        {turnButton}
        {!inCombat && dm && !archived && count > 0 && ui.replay === null && (
          <>
            <button className="btn" onClick={() => combat.dispatch({ type: 'rest', kind: 'short' })}>短休</button>
            <button className="btn" onClick={() => combat.dispatch({ type: 'rest', kind: 'long' })}>长休</button>
          </>
        )}
        {inCombat && dm && !archived && (
          <button className={'btn' + (allEnemiesDown ? ' primary' : '')} onClick={endCombat} title={allEnemiesDown ? '场上已无存活敌人，点击结束战斗以解除回合移动限制' : undefined}>
            {allEnemiesDown ? '结束战斗（敌人已清）' : '结束战斗'}
          </button>
        )}
        {dm && !archived && <button className="btn" onClick={confirmArchive} title="将人物卡进度写入原卡，遭遇转为只读回放">归档</button>}
        {remote && <button className="btn" onClick={() => setShowMap(true)}>地图布局</button>}
        {!inSplit && <button className={'btn' + (notesOpen ? ' on' : '')} onClick={() => setNotesOpen((v) => !v)}>备团</button>}
        <button className="btn" onClick={() => setDlg('settings')}>{dm ? '设置' : '我的骰子'}</button>
        {dm && !(remote && archived) && <button className="btn ghost danger" onClick={confirmReset}>{remote ? '清空' : '新遭遇'}</button>}
        {remote
          ? <button className="btn" onClick={leave}>离开遭遇</button>
          : <button className="btn" onClick={() => setLocal(false)}>遭遇列表</button>}
      </div>
      <div className="combat-grid">
        <Roster s={s} ui={ui} onAddPc={() => setDlg('pc')} onAddMonster={() => setDlg('monster')} />
        <Actor s={s} ui={ui} engine={engine} name={name} />
        <Log s={fullS} name={name} />
      </div>
      {notesDrawer}
      {prompts}
      {dialogs}
      {notesPreviews}
      <DiceCaption />
      <TokenMenu s={s} ui={ui} engine={engine} name={name} />
    </div>
  );
}

/** 顶栏左边：遭遇名，点开是菜单（点外面、按 Esc 收起） */
function Menu({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', off);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('mousedown', off); window.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className="hud-menu" ref={box}>
      <button className="hud-title" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="burger" aria-hidden>≡</span><span className="serif">{label}</span>
      </button>
      {open && <div className="menu-pop panel" onClick={(e) => { if ((e.target as Element).closest('button')) setOpen(false); }}>{children}</div>}
    </div>
  );
}

