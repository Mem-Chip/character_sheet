/**
 * DM 把地图上的一个形状变成区域：谁进来 / 在里面开始、结束回合时受伤害（可以带豁免、状态），自动结算或者每次问 DM；也可以只是困难地形。
 * 传 zone = 编辑已有的区域（名字、困难地形、结算方式、剩几轮；勾上「重设效果」才换掉伤害和状态）
 */
import { useState } from 'react';
import { LIGHT_CN, type Node, type Zone, type ZoneLight, type ZoneWhen } from '../../../src/combat';
import { Dialog } from '../../components/ui';
import { combat, useCombat } from '../../lib/combat';
import { CONDITIONS, DAMAGE_TYPES } from './shared';
import { makeKey } from '../../../src/keys';

const ABILS: Array<[string, string]> = [['', '无需豁免'], ['str', '力量'], ['dex', '敏捷'], ['con', '体质'], ['int', '智力'], ['wis', '感知'], ['cha', '魅力']];
const WHEN: Array<[ZoneWhen, string]> = [['enter', '进入时'], ['turnStart', '区域内回合开始时'], ['turnEnd', '区域内回合结束时']];

/** 常用的几种：点一下把下面的设置填好 */
type Preset = { name: string; on: ZoneWhen[]; dice: string; type: string; abil: string; dc: string; cond: string; stay: string; rough: boolean; light?: ZoneLight };
const LIGHT_OPTS: Array<[ZoneLight | '', string]> = [['', '不影响'], ['magicDark', LIGHT_CN.magicDark], ['dark', LIGHT_CN.dark], ['dim', LIGHT_CN.dim], ['bright', LIGHT_CN.bright]];
const PRESETS: Preset[] = [
  { name: '烈焰地带', on: ['enter', 'turnStart'], dice: '2d6', type: '火焰', abil: 'dex', dc: '13', cond: '', stay: '', rough: false },
  { name: '毒雾', on: ['enter', 'turnStart'], dice: '1d6', type: '毒素', abil: 'con', dc: '12', cond: '中毒', stay: '', rough: false },
  { name: '荆棘丛', on: ['enter'], dice: '2d4', type: '穿刺', abil: '', dc: '', cond: '', stay: '', rough: true },
  { name: '泥沼', on: [], dice: '', type: '钝击', abil: '', dc: '', cond: '', stay: '', rough: true },
  { name: '魔法黑暗', on: [], dice: '', type: '钝击', abil: '', dc: '', cond: '', stay: '目盲', rough: false, light: 'magicDark' },
];

export function ZoneDialog({ cells, tpl, zone, round, onDone, onClose }: {
  cells?: string[];
  tpl?: Record<string, unknown>;
  zone?: Zone;
  round?: number | null;
  onDone: () => void;
  onClose: () => void;
}) {
  const editing = !!zone;
  const [name, setName] = useState(zone?.name ?? '危险区域');
  const [on, setOn] = useState<ZoneWhen[]>(['enter', 'turnStart']);
  const [dice, setDice] = useState('2d6');
  const [type, setType] = useState('火焰');
  const [abil, setAbil] = useState('dex');
  const [dc, setDc] = useState('13');
  const [onSave, setOnSave] = useState<'half' | 'none'>('half');
  const [cond, setCond] = useState('');
  /** 待在里面就有的状态（离开自动解除） */
  const [stay, setStay] = useState('');
  /** 编辑时：要不要换掉伤害和状态设置（法术留下的区域一般别换） */
  const [redo, setRedo] = useState(!editing);
  const [once, setOnce] = useState(zone?.oncePerTurn ?? true);
  const [confirmEach, setConfirmEach] = useState(zone?.confirm ?? true);
  const [rounds, setRounds] = useState(zone?.untilRound != null && round != null ? String(Math.max(1, zone.untilRound - round)) : '');
  const [rough, setRough] = useState(zone?.difficult ?? false);
  const [light, setLight] = useState<ZoneLight | ''>(zone?.light ?? '');
  const preset = (p: Preset) => { setName(p.name); setOn(p.on); setDice(p.dice); setType(p.type); setAbil(p.abil); setDc(p.dc || '13'); setCond(p.cond); setStay(p.stay); setRough(p.rough); setLight(p.light ?? ''); };
  const [err, setErr] = useState('');
  const pending = !!useCombat().session?.pending;

  const build = (): Node[] => {
    const hit: Node[] = [];
    if (dice.trim()) hit.push({ kind: 'damage', id: 'z', dice: dice.trim(), type });
    if (cond) hit.push({ kind: 'applyEffect', template: makeKey('condition', 'XPHB', cond) });
    if (!abil) return hit;
    return [{
      kind: 'save', ability: abil as 'dex', dc: String(Number(dc) || 10), onFail: hit,
      onSuccess: dice.trim() && onSave === 'half' ? [{ kind: 'damage', ref: 'z', scale: 0.5 }] : [],
    }];
  };
  const stayNodes = (): Node[] => (stay ? [{ kind: 'applyEffect', template: makeKey('condition', 'XPHB', stay) }] : []);
  const create = () => {
    if (pending) { setErr('当前有待处理的决策，请先完成处理。'); return; }
    if (!name.trim()) { setErr('请输入区域名称。'); return; }
    const hits = !!(dice.trim() || cond);
    if (redo) {
      if (dice.trim() && !/^[\d\s+\-d]+$/i.test(dice.trim())) { setErr('伤害格式无效，请使用如 2d6 或 1d10+3 的骰子表达式。'); return; }
      if (!hits && !rough && !stay && !light) { setErr('伤害、附加状态、待在里面的状态、困难地形与光照至少需配置一项。'); return; }
      if (hits && !on.length) { setErr('请至少选择一个生效时机。'); return; }
    }
    if (zone) {
      combat.dispatch({
        type: 'editZone', id: zone.id,
        patch: {
          name: name.trim(), difficult: rough, light: light || null, confirm: confirmEach, oncePerTurn: once, rounds: Number(rounds) > 0 ? Number(rounds) : null,
          ...(redo ? { on: hits ? on : [], do: hits ? build() : [], while: stayNodes() } : {}),
        },
      });
      onDone();
      return;
    }
    combat.dispatch({
      type: 'createZone',
      zone: {
        name: name.trim(), cells: cells ?? [], tpl, on: hits ? on : [], do: hits ? build() : [], affects: 'all', oncePerTurn: once, confirm: confirmEach,
        ...(stay ? { while: stayNodes() } : {}),
        ...(rough ? { difficult: true } : {}),
        ...(light ? { light } : {}),
        ...(Number(rounds) > 0 ? { rounds: Number(rounds) } : {}),
      },
    });
    onDone();
  };
  const remove = () => {
    if (!zone || !confirm(`删除区域「${zone.name}」？`)) return;
    combat.dispatch({ type: 'removeZone', id: zone.id });
    onDone();
  };
  const toggle = (w: ZoneWhen) => setOn(on.includes(w) ? on.filter((x) => x !== w) : [...on, w]);

  return (
    <Dialog title={editing ? `编辑区域「${zone!.name}」` : '创建地形区域'} onClose={onClose} footer={<>
      {editing && <button className="btn ghost danger" style={{ marginRight: 'auto' }} onClick={remove}>删除区域</button>}
      <button className="btn" onClick={onClose}>取消</button>
      <button className="btn primary" onClick={create}>{editing ? '保存修改' : '添加到地图'}</button>
    </>}>
      {redo && (
        <div className="row" style={{ marginBottom: 6 }}>
          <span className="tiny faint">常用</span>
          {PRESETS.map((p) => <button key={p.name} className="chip" onClick={() => preset(p)}>{p.name}</button>)}
        </div>
      )}
      <div className="optrows">
        <label className="optrow"><span>名称</span><input value={name} onChange={(e) => setName(e.target.value)} /></label>
        {editing && (
          <label className="optrow"><span>重设效果</span>
            <span className="row" style={{ gap: 6 }}>
              <input type="checkbox" checked={redo} onChange={(e) => setRedo(e.target.checked)} />
              <span className="tiny faint">勾上后按下面的设置换掉原来的伤害和状态{zone!.source ? '（这是法术留下的区域，换掉后不再按法术结算）' : ''}</span>
            </span>
          </label>
        )}
        {redo && <>
        <div className="optrow"><span>生效时机</span>
          <span className="row" style={{ gap: 10 }}>
            {WHEN.map(([w, l]) => <label key={w} className="tiny"><input type="checkbox" checked={on.includes(w)} onChange={() => toggle(w)} /> {l}</label>)}
          </span>
        </div>
        <label className="optrow"><span>伤害</span>
          <span className="row" style={{ gap: 6 }}>
            <input value={dice} onChange={(e) => setDice(e.target.value)} placeholder="留空表示无伤害" style={{ width: 110 }} />
            <select value={type} onChange={(e) => setType(e.target.value)}>{DAMAGE_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
          </span>
        </label>
        <label className="optrow"><span>豁免</span>
          <span className="row" style={{ gap: 6 }}>
            <select value={abil} onChange={(e) => setAbil(e.target.value)}>{ABILS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            {abil && <>DC <input type="number" value={dc} onChange={(e) => setDc(e.target.value)} style={{ width: 56 }} />
              <select value={onSave} onChange={(e) => setOnSave(e.target.value as 'half')}>
                <option value="half">成功减半</option><option value="none">成功不受影响</option>
              </select></>}
          </span>
        </label>
        <label className="optrow"><span>{abil ? '失败时附加状态' : '附加状态'}</span>
          <select value={cond} onChange={(e) => setCond(e.target.value)}>
            <option value="">无</option>{CONDITIONS.map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
        <label className="optrow"><span>待在里面时</span>
          <span className="row" style={{ gap: 6 }}>
            <select value={stay} onChange={(e) => setStay(e.target.value)}>
              <option value="">无</option>{CONDITIONS.map((c) => <option key={c}>{c}</option>)}
            </select>
            <span className="tiny faint">在区域里就有这个状态，离开或区域消失时自动解除</span>
          </span>
        </label>
        </>}
        <label className="optrow"><span>困难地形</span>
          <span className="row" style={{ gap: 6 }}>
            <input type="checkbox" checked={rough} onChange={(e) => setRough(e.target.checked)} />
            <span className="tiny faint">进入时每格额外消耗 5 尺移动力{redo ? '（若仅作地形使用，请清空伤害并将状态设为无）' : ''}</span>
          </span>
        </label>
        <label className="optrow"><span>光照</span>
          <span className="row" style={{ gap: 6 }}>
            <select value={light} onChange={(e) => setLight(e.target.value as ZoneLight | '')}>{LIGHT_OPTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <span className="tiny faint">地图开着视线时生效。魔法黑暗：光照不亮、黑暗视觉看不穿</span>
          </span>
        </label>
        <label className="optrow"><span>每回合限触发一次</span><input type="checkbox" checked={once} onChange={(e) => setOnce(e.target.checked)} /></label>
        <label className="optrow"><span>结算方式</span>
          <select value={confirmEach ? 'ask' : 'auto'} onChange={(e) => setConfirmEach(e.target.value === 'ask')}>
            <option value="ask">每次询问确认</option><option value="auto">自动结算</option>
          </select>
        </label>
        <label className="optrow"><span>持续轮数</span><input type="number" min={0} value={rounds} onChange={(e) => setRounds(e.target.value)} placeholder="留空表示永久" style={{ width: 110 }} /></label>
      </div>
      {cond && <div className="tiny faint">附加的状态不会自动结束，需手动移除。</div>}
      {err && <div className="dangerline tiny">{err}</div>}
    </Dialog>
  );
}
