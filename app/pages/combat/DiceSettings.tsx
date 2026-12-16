/**
 * 3D 掷骰动画的设置：一行一个参数，空着 = 默认。
 * - 播谁的、镜头、灯光、外观、时长、一次最多几颗：只影响自己的屏幕，存在本机。
 * - 骰子颜色：战役里存在遭遇上（别人看到你的骰子也是这个颜色）。
 * - 物理（会改变滚法）：战役里只有 DM 能改，大家共用；本地遭遇存在本机。
 * 参数的含义和副作用见 app/lib/dice3d/README.md。
 */
import { useState, type ReactNode } from 'react';
import { combat, type CombatUi } from '../../lib/combat';
import {
  diceColor, diceDarkShow, setDiceDarkShow, type DarkShow, diceFxScope, diceFxStyle, setDiceFxStyle, type DiceFxStyle, diceLocal, diceLocalColor, diceLocalPhys, previewDice, setDiceFxScope, setDiceLocal, warmDice,
  type DiceFxScope, type DiceLocal, type DicePhysics,
} from '../../lib/dicefx';
import { DEFAULT_DICE_OPTIONS as D } from '../../lib/dice3d/options';

type Group = 'camera' | 'lighting' | 'look' | 'timing';

export function DiceSettings({ ui }: { ui: CombatUi }) {
  const r = ui.remote;
  const dm = !r || r.role === 'dm';
  const [scope, setScope] = useState<DiceFxScope>(diceFxScope);
  const [style, setStyle] = useState<DiceFxStyle>(diceFxStyle);
  const [loc, setLoc] = useState<DiceLocal>(diceLocal);
  const [dark, setDark] = useState<DarkShow>(diceDarkShow);
  const phys: DicePhysics = r ? r.dicePhys : diceLocalPhys();
  const myColor = r ? r.diceColors[String(r.me)] ?? '' : diceLocalColor() ?? '';
  const shownColor = myColor || diceColor(r ? r.me : 0);
  const canPhys = dm;

  const putLocal = (g: Group | 'physics', k: string, v: unknown) => {
    const next = { ...loc, [g]: { ...(loc[g] as Record<string, unknown> | undefined), [k]: v } } as DiceLocal;
    if (v === undefined) delete (next[g] as Record<string, unknown>)[k];
    setLoc(next);
    setDiceLocal(next);
  };
  const lnum = (g: Group, k: string, label: string, min: number, max: number, step: number, hint?: string, def?: string) => (
    <NumRow
      key={g + k} label={label} hint={hint} min={min} max={max} step={step}
      def={def ?? String((D[g] as Record<string, unknown>)[k])}
      value={(loc[g] as Record<string, number> | undefined)?.[k]}
      onChange={(v) => putLocal(g, k, v)}
    />
  );
  const pnum = (k: 'tableWidth' | 'tableDepth' | 'dieScale', label: string, min: number, max: number, step: number, def: string, hint?: string) => (
    <NumRow
      key={k} label={label} hint={hint} min={min} max={max} step={step} def={def} value={phys[k]} disabled={!canPhys}
      onChange={(v) => combat.setDicePhys({ ...phys, [k]: v })}
    />
  );
  const pbool = (k: 'tableGrow' | 'layFlat', label: string, yes: string, no: string, hint?: string) => (
    <Row key={k} label={label} hint={hint}>
      <select disabled={!canPhys} value={phys[k] === false ? 'n' : 'y'} onChange={(e) => combat.setDicePhys({ ...phys, [k]: e.target.value === 'y' })}>
        <option value="y">{yes}（默认）</option>
        <option value="n">{no}</option>
      </select>
    </Row>
  );

  return (
    <div className="optrows">
      <h4>播放</h4>
      <Row label="播谁的骰子" hint="仅作用于当前设备">
        <select value={scope} onChange={(e) => { const v = e.target.value as DiceFxScope; setScope(v); setDiceFxScope(v); if (v !== 'off') warmDice(); }}>
          <option value="all">所有人</option>
          <option value="mine">仅自己</option>
          <option value="off">关闭</option>
        </select>
      </Row>
      <Row label="显示模式" hint="轻量 2D 模式不加载 3D/WebGL，低配或核显设备更流畅">
        <select value={style} onChange={(e) => { const v = e.target.value as DiceFxStyle; setStyle(v); setDiceFxStyle(v); if (v === '3d') warmDice(); }}>
          <option value="3d">3D 物理骰子</option>
          <option value="lite">轻量 2D（极速无 WebGL）</option>
        </select>
      </Row>
      <Row label="他人暗骰" hint="包括 /pr、DM 暗骰与怪物掷骰">
        <select value={dark} onChange={(e) => { const v = e.target.value as DarkShow; setDark(v); setDiceDarkShow(v); }}>
          <option value="blank">显示空白骰子</option>
          <option value="none">不显示</option>
        </select>
      </Row>
      {r && dm && (
        <Row label="怪物 / NPC 的骰子" hint="控制玩家端 3D 骰子是否显示点数（日志仍隐藏明细）；也可在掷骰弹窗中单次覆盖">
          <select value={r.diceOpen ? 'open' : 'dark'} onChange={(e) => combat.setDiceOpen(e.target.value === 'open')}>
            <option value="dark">暗骰（默认）</option>
            <option value="open">明骰</option>
          </select>
        </Row>
      )}
      <Row label="我的骰子颜色" hint={r ? '其他成员也会看到此颜色的骰子' : undefined}>
        <i className="hex-dot" style={{ background: shownColor }} />
        <HexBox value={myColor} placeholder={shownColor} onChange={(v) => combat.setDiceColor(v)} />
        <button className="btn sm" onClick={() => previewDice(shownColor, phys)}>试掷</button>
      </Row>
      {lnum('timing', 'maxRollMs', '最长滚动时间（毫秒）', 200, 10000, 100, '物理模拟超时将加速播放，过小会导致视觉快进')}
      {lnum('timing', 'holdMs', '停稳后停留（毫秒）', 0, 20000, 100)}
      {lnum('timing', 'skipHoldMs', '跳过后停留（毫秒）', 0, 20000, 50)}
      {lnum('timing', 'dimMs', '未采用骰子变暗耗时（毫秒）', 0, 5000, 50)}
      {lnum('timing', 'fadeMs', '淡出耗时（毫秒）', 0, 5000, 50)}
      <NumRow label="单次上限（颗）" hint="d100 计为 2 颗，超出部分不播放动画" min={1} max={100} step={1} def={String(D.physics.maxDice)}
        value={loc.physics?.maxDice} onChange={(v) => putLocal('physics', 'maxDice', v)} />

      <h4>镜头</h4>
      {lnum('camera', 'fov', '视场角（度）', 1, 90, 1, '过小接近正俯视，过大则边缘透视变形')}
      {lnum('camera', 'tilt', '倾斜角（度）', 0, 80, 1, '0 表示正上方俯视，过大可能导致数字压扁')}
      {lnum('camera', 'fill', '桌面占屏幕比例', 0.2, 1, 0.05, '接近 1 时高弹起的骰子可能短暂超出屏幕')}

      <h4>灯光</h4>
      {lnum('lighting', 'ambient', '环境光', 0, 10, 0.1, '过低会导致背光面过暗')}
      {lnum('lighting', 'sun', '主光', 0, 10, 0.1, '过高会导致浅色骰子过曝')}
      {lnum('lighting', 'shadowOpacity', '阴影浓度', 0, 1, 0.05, undefined, '跟随主题（浅色 0.28 / 深色 0.5）')}

      <h4>外观</h4>
      {lnum('look', 'roughness', '表面粗糙度', 0, 1, 0.02, '过低可能导致反光遮挡数字')}
      {lnum('look', 'droppedBrightness', '未采用骰子亮度', 0, 1, 0.05, '1 = 不变暗')}
      {lnum('look', 'droppedOpacity', '未采用骰子不透明度', 0, 1, 0.05, '1 = 不透明')}
      <Row label="标签位置" hint="显示掷骰者与动作名称的提示条位置">
        <select value={loc.look?.labelPosition ?? ''} onChange={(e) => putLocal('look', 'labelPosition', e.target.value || undefined)}>
          <option value="">左上（默认）</option>
          <option value="top-right">右上</option>
          <option value="bottom-left">左下</option>
          <option value="bottom-right">右下</option>
        </select>
      </Row>
      {lnum('look', 'maxPixelRatio', '渲染分辨率上限', 0.5, 4, 0.25, '高分辨率屏幕下调高更清晰，但会增加性能开销')}

      <h4>物理 <span className="tiny faint">（影响骰子滚动方式{r ? '；全局共享，仅 DM 可修改' : ''}）</span></h4>
      {pnum('tableWidth', '桌面宽', 4, 200, 0.5, String(D.physics.tableWidth), '骰子直径约 1.7')}
      {pnum('tableDepth', '桌面纵深', 4, 200, 0.5, String(D.physics.tableDepth))}
      {pbool('tableGrow', '多骰自动扩展桌面', '超过 9 颗时扩展', '固定大小', '不扩展时骰子过多可能互相挤压')}
      {pnum('dieScale', '骰子缩放倍数', 0.2, 5, 0.1, '1', '过大呈慢动作效果，过小影响数字辨识度')}
      {pbool('layFlat', '停稳后自动放平斜靠骰子', '放平', '不放平', '关闭后斜靠的骰子将保持倾斜状态')}
      <div className="tiny faint">以上参数仅影响视觉表现，不影响最终掷骰点数；留空则使用默认值。播放期间点击屏幕或按 Esc 可跳过动画。</div>
    </div>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="optrow">
      <span className="k">{label}</span>
      <span className="v">{children}</span>
      <span className="h tiny faint">{hint}</span>
    </div>
  );
}

/** 数字：空着 = 默认（占位符写默认值）；回车或离开输入框生效，超出范围截到范围内 */
function NumRow({ label, hint, value, def, min, max, step, disabled, onChange }: {
  label: string; hint?: string; value?: number; def: string; min: number; max: number; step: number; disabled?: boolean;
  onChange: (v: number | undefined) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft == null) return;
    const t = draft.trim();
    setDraft(null);
    if (t === '') { if (value !== undefined) onChange(undefined); return; }
    const n = Number(t);
    if (!Number.isFinite(n)) return;
    const v = Math.min(max, Math.max(min, n));
    if (v !== value) onChange(v);
  };
  return (
    <Row label={label} hint={[hint, `${min}–${max}`].filter(Boolean).join('；')}>
      <input
        type="number" min={min} max={max} step={step} placeholder={`默认 ${def}`} disabled={disabled}
        value={draft ?? (value ?? '')} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') commit(); }}
      />
    </Row>
  );
}

function HexBox({ value, placeholder, onChange }: { value: string; placeholder: string; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft == null) return;
    let v = draft.trim();
    setDraft(null);
    if (v && !v.startsWith('#')) v = '#' + v;
    if (v === '' || /^#[0-9a-f]{6}$/i.test(v)) { if (v !== value) onChange(v); }
    else combat.toast('颜色格式无效，请使用 #rrggbb 格式。');
  };
  return (
    <input
      className="hex" value={draft ?? value} placeholder={placeholder} size={9} spellCheck={false}
      onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); }}
    />
  );
}
