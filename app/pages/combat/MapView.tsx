/**
 * 极简地图（战役遭遇）：格子 + 底图 + 画笔 + 棋子。
 *
 * - 地图 = 格子铺的 cols × rows 格（一格 grid.size 世界像素，格子原点在 (ox, oy)）。
 * - 底图：DM 上传的图片一张张摆在地图上（可以好几张，先放的在下面），画在格线下面。
 *   只有「底图」工具下才点得中：拖着挪（Shift 吸附格线）、拖角缩放（默认保持比例，Shift 自由拉）；别的工具下图片不接鼠标。
 * - 工具：移动（拖棋子，拖空白处平移）、测距（只在自己屏幕上；拖的时候按 Q 打个折点接着量）、形状（方 / 圆 / 锥，大家都看得到）、
 *   画笔、橡皮。滚轮缩放，按住中键 / 空格随时平移。
 * - 回合中，轮到的人这一回合走过的路画成虚线，换人就没了。
 * - 双击地图 = 标点；测距时按 Ctrl = 把这条线分享给所有人。两样都过几秒自己淡出。
 * - 形状和范围法术都把盖住的格子（格子中心在里面）涂上颜色；选中的锥 / 线末端有个把手，拖着转。
 * - 右键棋子开菜单（设为目标、状态、拿下地图、藏起）；棋子右下角的数字 = 身上有几个状态。
 * - 选目标模式里的范围法术：模板跟着鼠标走（锥 / 线 / 贴身立方跟着鼠标转向），点一下定下来，圈里的人自动选中。
 * - 棋子：点一下选中，右键设为目标；能控制的才拖得动，松手吸附到格子，拖的时候显示走了多少尺。选中后方向键一格一格走。
 * - 改动先在本地生效（乐观更新），再发给服务器；服务器广播回来的地图为准。
 */
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LIGHT_CN, WALL_CN, cellsOf, gridSpatial, inPolygon, lightAt, lightCenter, lightEnv, lightMatters, magicDarkBetween, sensesOf, sightWalls, stepBlocked, visibilityPolygon, type LightInput, type Positions, difficultExtra, distToWall, footprint, gridFeet, lineCells, measureOf, moveWalls, nearWall, pathBlockedAt, pathFeet, reachOf, routeAround, type Session, type Wall, type WallKind } from '../../../src/combat';
import { ZoneDialog } from './ZoneDialog';
import { cellHit, coveredCells, directional, snapHalf, snapLen, spellTpl, tplLabel, tplOrigin, tplPath, type Tpl } from '../../lib/area';
import { PING_LIFE } from '../../lib/combat';
import { tokenMenu } from './TokenMenu';
import { woundOf } from './Initiative';
import { LIGHT_PRESETS, avatarOf, effectLabel } from './shared';
import { hoverTerm, leaveTerm } from '../../components/Term';
import { termOfEffect } from '../../lib/terms';
import { NumInput } from '../../components/ui';
import { ThinScroll } from '../../components/ThinScroll';
import { combat, type CombatUi, type MapState, type Remote } from '../../lib/combat';
import type { Namer } from './shared';
import { isCondition } from '../../../src/keys';

type Tool = 'move' | 'measure' | 'shape' | 'pen' | 'erase' | 'fog' | 'terrain' | 'wall' | 'light' | 'bg';
const TOOL_CN: Record<Tool, string> = { move: '移动', measure: '测距', shape: '形状', pen: '画笔', erase: '橡皮', fog: '迷雾', terrain: '地形', wall: '墙', light: '光照', bg: '底图' };
/** 工具条按用途分组：常用 / 标注 / 布置（DM）；视图类（适应、网格）放最下面 */
const TOOL_GROUPS: Array<{ name: string; tools: Tool[]; dm?: boolean }> = [
  { name: '常用', tools: ['move', 'measure'] },
  { name: '标注', tools: ['pen', 'erase', 'shape'] },
  { name: '布置', tools: ['fog', 'terrain', 'wall', 'light', 'bg'], dm: true },
];
/** 选项面板的标题 */
const TOOL_TITLE: Record<Tool, string> = { move: '移动', measure: '测距', shape: '形状', pen: '画笔', erase: '橡皮', fog: '战争迷雾', terrain: '困难地形', wall: '墙、门、窗', light: '光照', bg: '底图' };
const TOOL_TIP: Record<Tool, string> = {
  move: '拖动棋子移动；拖动空白处平移视图', measure: '测量两点距离（仅自己可见）；拖动时按 Q 添加折点',
  shape: '放置方形、圆形或锥形范围标记（所有成员可见）', pen: '自由绘制标记（所有成员可见）', erase: '擦除绘制的线条与形状',
  fog: '战争迷雾：揭开或遮盖格子，玩家仅可见已揭开区域（仅 DM 可用）',
  terrain: '困难地形：按格子刷在底图上，走进去每格多花 5 尺（仅 DM 可用）',
  wall: '墙、门、窗：沿格线画，挡住移动（仅 DM 可用）',
  light: '光照：环境亮度和光源，开着视线时决定谁看得见谁（仅 DM 可用）',
  bg: '底图管理：上传、移动与缩放地图背景图片（仅 DM 可用）',
};
/** 底图选中框的四个角：x、y 方向（-1 = 左 / 上，1 = 右 / 下） */
const CORNERS: Array<[number, number]> = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
type Rect = { x: number; y: number; w: number; h: number };
const FOG_SIZES = [1, 3, 5];
/** 视线遮罩的三档（越黑越清楚）：只靠黑暗视觉、微光、明亮 */
const TONE = ['#575757', '#2b2b2b', '#000'];
type ShapeKind = 'rect' | 'circle' | 'cone';
const SHAPE_CN: Record<ShapeKind, string> = { rect: '方', circle: '圆', cone: '锥' };
const COLORS = ['#c0392b', '#2f5241', '#1f5f99', '#8a5a12', '#2b241a', '#ffffff'];
const WIDTHS = [3, 6, 12];
const MAX_IMG = 4096;

interface View { x: number; y: number; k: number }
type Drag =
  | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number }
  | { kind: 'token'; id: string; n: number; from: { x: number; y: number }; at: { x: number; y: number } }
  | { kind: 'pen'; pts: number[] }
  | { kind: 'measure'; pts: Array<{ x: number; y: number }>; to: { x: number; y: number } }
  | { kind: 'shape'; from: { x: number; y: number }; to: { x: number; y: number } }
  | { kind: 'shapeMove'; id: string; start: { x: number; y: number }; orig: { x: number; y: number }; d: { x: number; y: number } }
  | { kind: 'shapeRot'; id: string; dir: number }
  /** 拖区域：按整格挪，d = 挪了几格 */
  | { kind: 'zoneMove'; id: string; start: { x: number; y: number }; d: { x: number; y: number } }
  | { kind: 'erase'; ids: Set<string> }
  | { kind: 'fog'; last: { x: number; y: number }; cells: Set<string> }
  | { kind: 'terrain'; last: { x: number; y: number }; cells: Set<string> }
  /** 底图：corner = null 是整张挪，否则是拖哪个角（CORNERS 的下标）缩放；r = 现在的样子 */
  | { kind: 'bg'; id: string; corner: number | null; start: { x: number; y: number }; orig: Rect; r: Rect };

export function MapView({ s, ui, remote, name }: { s: Session; ui: CombatUi; remote: Remote; name: Namer }) {
  const map = remote.map;
  const dm = remote.role === 'dm';
  const g = map.grid.size;
  /** 怎么量距离：斜向规则，或者自由移动时按直线 */
  const diagonal = measureOf(map.grid);
  const freeMove = !!map.grid.free;
  const worldW = map.grid.ox + map.grid.cols * g;
  const worldH = map.grid.oy + map.grid.rows * g;
  const bgs = map.bgs ?? [];

  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [tool, setTool] = useState<Tool>('move');
  const [color, setColor] = useState(COLORS[0]);
  const [width, setWidth] = useState(WIDTHS[0]);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [placing, setPlacing] = useState<string | null>(null);
  const [setup, setSetup] = useState(false);
  const [shapeKind, setShapeKind] = useState<ShapeKind>('rect');
  /** 迷雾笔刷：揭开还是盖上、几格宽 */
  const [fogOpen, setFogOpen] = useState(true);
  const [fogSize, setFogSize] = useState(3);
  /** 地形笔刷：刷上还是擦掉、几格宽 */
  const [roughAdd, setRoughAdd] = useState(true);
  const [roughSize, setRoughSize] = useState(1);
  /** 墙工具：画什么（墙 / 门 / 窗）、在删还是在画；连着画时上一个点（null = 还没开始）、起点（点回起点 = 围成一圈，结束） */
  const [wallKind, setWallKind] = useState<WallKind>('wall');
  const [wallDel, setWallDel] = useState(false);
  const [chain, setChain] = useState<{ at: { x: number; y: number }; start: { x: number; y: number } } | null>(null);
  /** 鼠标停在哪个格角（墙工具的预览） */
  const [corner, setCorner] = useState<{ x: number; y: number } | null>(null);
  /** DM：按队伍的视线预览玩家看到的样子 */
  const [visPreview, setVisPreview] = useState(false);
  /** 光照工具：放哪种光源（LIGHT_PRESETS 的下标）、删除模式 */
  const [lightPick, setLightPick] = useState(1);
  const [lightDel, setLightDel] = useState(false);
  /** 范围法术：鼠标在哪（预览），点了之后定下来的模板 */
  const [pt, setPt] = useState<{ x: number; y: number } | null>(null);
  const [fixed, setFixed] = useState<Tpl | null>(null);
  /** 选中的形状（移动工具下点一下）：拖着挪，Delete 删，Esc 取消 */
  const [selShape, setSelShape] = useState<string | null>(null);
  /** DM 正在把哪个形状变成区域 */
  const [zoneOf, setZoneOf] = useState<string | null>(null);
  /** 正在编辑的区域（右键「编辑」） */
  const [zoneEdit, setZoneEdit] = useState<string | null>(null);
  const selShapeRef = useRef<string | null>(null);
  selShapeRef.current = selShape;
  /** 底图工具下选中的那张图 */
  const [selBg, setSelBg] = useState<string | null>(null);
  const selBgRef = useRef<string | null>(null);
  selBgRef.current = tool === 'bg' && selBg && bgs.some((x) => x.id === selBg) ? selBg : null;
  const space = useRef(false);
  /** Shift：放形状、范围法术时吸附到九点（格子中心、边中点、角） */
  const [shift, setShift] = useState(false);
  /** 范围法术：按住拖着调（转向 / 挪位置），松手定下来 */
  const aimDrag = useRef(false);
  const dragRef = useRef<Drag | null>(null);
  dragRef.current = drag;

  // 第一次打开、换了底图：缩放到正好放得下
  const fitKey = `${worldW}x${worldH}`;
  const fit = () => {
    const el = box.current;
    if (!el) return;
    const k = Math.min(el.clientWidth / worldW, el.clientHeight / worldH, 2);
    setView({ k, x: (el.clientWidth - worldW * k) / 2, y: (el.clientHeight - worldH * k) / 2 });
  };
  useEffect(fit, [fitKey]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === 'Space') space.current = true;
      if (e.key === 'Shift') setShift(true);
      if (e.key === 'Escape') { setSelShape(null); setSelBg(null); setSetup(false); setChain(null); combat.cancelTeleport(); }
      // 测距时按 Ctrl：把现在这条线分享给所有人
      if (e.key === 'Control' && !e.repeat) {
        const d = dragRef.current;
        if (d?.kind === 'measure' && !(d.pts.length === 1 && sameCell(d.pts[0], d.to))) { combat.ping({ kind: 'measure', cells: [...d.pts, d.to] }); combat.toast('已将测距分享给所有成员。'); }
      }
      // 测距时按 Q：在当前格打个折点，接着量
      if (e.code === 'KeyQ') setDrag((d) => (d?.kind === 'measure' && !sameCell(d.to, d.pts[d.pts.length - 1]) ? { ...d, pts: [...d.pts, d.to] } : d));
    };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') space.current = false; if (e.key === 'Shift') setShift(false); };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, []);

  // Delete：把选中的棋子拿下地图（要确认）
  const selRef = useRef<string | null>(null);
  selRef.current = ui.selected && map.tokens[ui.selected] && combat.canControl(ui.selected) ? ui.selected : null;
  useEffect(() => {
    const del = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
      if (e.target instanceof Element && e.target.closest('.nt-drawer, .nt-preview, .split-right')) return;
      const bid = selBgRef.current;
      if (bid) {
        if (confirm('删除该底图？')) delBg(bid);
        return;
      }
      const sh = selShapeRef.current;
      if (sh) {
        setSelShape(null);
        combat.patchMap((m) => { m.shapes = (m.shapes ?? []).filter((x) => x.id !== sh); });
        void combat.map({ action: 'erase', ids: [sh] });
        return;
      }
      const id = selRef.current;
      if (!id || !confirm(`将「${name(id)}」移出地图？该单位仍保留在遭遇中，后续可重新放置。`)) return;
      combat.patchMap((m) => { delete m.tokens[id]; });
      void combat.map({ action: 'token', id, x: null });
    };
    window.addEventListener('keydown', del);
    return () => window.removeEventListener('keydown', del);
  }, [name]);

  // 方向键：选中的棋子（自己能控制的）走一格，和拖过去一格一样算移动；DM 按住 Shift = 纯摆位置。
  // 上一步服务器还没回话就不接下一步（按住不放时不会抢跑）
  const stepRef = useRef<(dx: number, dy: number, free: boolean) => void>(() => {});
  const elevRef = useRef<(dz: number) => void>(() => {});
  useEffect(() => {
    const DIR: Record<string, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    const walk = (e: KeyboardEvent) => {
      const d = DIR[e.key];
      const up = e.key === 'PageUp' ? 5 : e.key === 'PageDown' ? -5 : 0;
      if ((!d && !up) || e.ctrlKey || e.altKey || e.metaKey) return;
      const el = e.target;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLElement && el.isContentEditable)) return;
      // 焦点在备团抽屉 / 分屏 / 固定预览里时，方向键留给备团面板（翻节 / 滚动），不走棋子
      if (el instanceof Element && el.closest('.nt-drawer, .nt-preview, .split-right')) return;
      // 开着对话框（弹窗里的单选、下拉也用方向键）时不走
      if (!selRef.current || document.querySelector('.overlay')) return;
      e.preventDefault();
      // PageUp / PageDown：选中的棋子升高 / 降低 5 尺
      if (up) { elevRef.current(up); return; }
      stepRef.current(d[0], d[1], e.shiftKey);
    };
    window.addEventListener('keydown', walk);
    return () => window.removeEventListener('keydown', walk);
  }, []);

  // 滚轮缩放（以鼠标为中心）；要非被动监听才能拦住页面滚动
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      setView((v) => {
        const k = Math.max(0.1, Math.min(6, v.k * Math.exp(-e.deltaY * 0.0015)));
        return { k, x: mx - ((mx - v.x) * k) / v.k, y: my - ((my - v.y) * k) / v.k };
      });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);

  const toWorld = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left - view.x) / view.k, y: (e.clientY - r.top - view.y) / view.k };
  };
  const toCell = (p: { x: number; y: number }) => ({ x: Math.floor((p.x - map.grid.ox) / g), y: Math.floor((p.y - map.grid.oy) / g) });
  /** 世界坐标 → 格子单位：吸附到最近的格角；按住 Alt 不吸附（留两位小数） */
  const toCorner = (p: { x: number; y: number }, free = false) => {
    const r = (v: number) => (free ? Math.round(v * 100) / 100 : Math.round(v));
    return { x: r((p.x - map.grid.ox) / g), y: r((p.y - map.grid.oy) / g) };
  };
  /** 迷雾笔刷盖到的格子（以鼠标所在格为中心的方块） */
  const brush = (c: { x: number; y: number }, into: Set<string>, size = fogSize) => {
    const h = Math.floor(size / 2);
    for (let dy = -h; dy <= h; dy++) for (let dx = -h; dx <= h; dx++) into.add(`${c.x + dx},${c.y + dy}`);
    return into;
  };

  const st = s.state;
  const current = st.round !== null ? st.order[st.turnIndex] : null;
  const visible = (id: string) => !st.combatants[id] || dm || !remote.hidden.includes(id);
  // 战争迷雾：揭开了的格子；玩家看不到整个身子都在迷雾里的别人的棋子（自己能操控的照样看得到）
  const fog = map.fog?.on ? map.fog : null;
  const fogOpenSet = useMemo(() => new Set(fog?.open ?? []), [fog]);
  const inFog = (id: string, t: { x: number; y: number }) => {
    const n = footprint(s.view(id).size);
    // 自由移动时棋子可能不在格点上：按它压住的格子看
    return !cellsOf({ x: t.x, y: t.y, s: n }).some((k) => fogOpenSet.has(k));
  };
  /*
   * 视线（按墙遮挡）：玩家只看得到自己角色看得见的（DM 可以按整个队伍预览）。
   * 看得见的范围从每个「眼睛」（自己的棋子中心）打射线算；别的棋子看不看得见和引擎一样用 lineOfSight（墙挡、窗不挡）。
   * 看过的格子存在自己浏览器里（换了遭遇、DM 重置探索就作废），画成半暗。
   */
  const visionOn = !!map.vision?.on && (!dm || visPreview);
  const eyes = useMemo(
    () =>
      visionOn
        ? Object.keys(map.tokens).filter((id) => st.combatants[id] && !st.combatants[id].live.dead && (dm ? st.combatants[id].side === 'party' : combat.canControl(id)))
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visionOn, map.tokens, st.combatants, dm, remote.owners, remote.me],
  );
  const wallsKey = Object.entries(st.walls ?? {}).map(([id, w]) => `${id}:${w.a[0]},${w.a[1]}-${w.b[0]},${w.b[1]}:${w.kind}:${w.open ? 1 : 0}`).join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const sw = useMemo(() => sightWalls(st.walls), [wallsKey]);
  const posOf = (id: string) => { const t = map.tokens[id]; return { x: t.x, y: t.y, s: footprint(s.view(id).size) }; };
  /*
   * 光照（开着视线才算）：和服务器记在操作上的那份一样（环境光 + 光源 + 区域的光照）。
   * 别的棋子看不看得见直接问引擎的 gridSpatial（墙、光照、感官都算上，和规则结算是同一个答案）。
   */
  const tokKey = Object.entries(map.tokens).map(([id, t]) => `${id}@${t.x},${t.y}:${st.combatants[id] ? footprint(s.view(id).size) : 0}`).join('|');
  const allPos = useMemo(() => {
    const out: Positions = {};
    for (const id of Object.keys(map.tokens)) if (st.combatants[id]) out[id] = posOf(id);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokKey]);
  /** 视线与光照的格子范围：默认 0..cols / 0..rows，但如果底图、棋子、光源或墙延伸到网格外（如地下室拼图），自动扩进去 */
  const visBounds = useMemo(() => {
    let x0 = 0, y0 = 0, x1 = map.grid.cols, y1 = map.grid.rows;
    const grow = (x: number, y: number, pad = 1) => {
      if (x - pad < x0) x0 = Math.floor(x - pad);
      if (y - pad < y0) y0 = Math.floor(y - pad);
      if (x + pad > x1) x1 = Math.ceil(x + pad);
      if (y + pad > y1) y1 = Math.ceil(y + pad);
    };
    for (const p of Object.values(allPos)) { grow(p.x, p.y, 1); grow(p.x + p.s, p.y + p.s, 1); }
    for (const l of Object.values(map.light?.sources ?? {})) {
      if (l.x != null && l.y != null) {
        const r = Math.ceil((l.bright + l.dim) / 5) + 1;
        grow(l.x - r, l.y - r, 0); grow(l.x + r, l.y + r, 0);
      }
    }
    for (const im of bgs) {
      grow((im.x - map.grid.ox) / g, (im.y - map.grid.oy) / g, 0);
      grow((im.x + im.w - map.grid.ox) / g, (im.y + im.h - map.grid.oy) / g, 0);
    }
    // 防止异常坐标导致内存爆炸
    return {
      x0: Math.max(-200, x0), y0: Math.max(-200, y0),
      x1: Math.min(x0 + 300, Math.max(x0 + 1, x1)), y1: Math.min(y0 + 300, Math.max(y0 + 1, y1)),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map.grid.cols, map.grid.rows, map.grid.ox, map.grid.oy, g, allPos, bgs, map.light?.sources]);
  const lightKey = JSON.stringify(map.light ?? null);
  const lightIn = useMemo<LightInput | null>(() => {
    const a = map.light?.ambient ?? 'bright', src = Object.values(map.light?.sources ?? {});
    return map.vision?.on && (a !== 'bright' || src.length) ? { ambient: a, lights: src.map(({ name: _n, ...l }) => l) } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lightKey, map.vision?.on]);
  const zonesLightKey = Object.values(st.zones ?? {})
    .filter((z) => z.light)
    .map((z) => `${z.id}:${z.light}:${z.cells.join(',')}`)
    .join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const lenv = useMemo(() => lightEnv(st, allPos, lightIn), [wallsKey, zonesLightKey, allPos, lightIn]);
  /** 光照要不要一格格算（环境全亮、也没有黑暗区域时只看墙） */
  const lit = !!map.vision?.on && lightMatters(lenv);
  const sp = useMemo(() => gridSpatial(allPos, st, measureOf(map.grid), true, lightIn ?? undefined), [allPos, st, map.grid, lightIn]);
  const eyeKey = eyes.map((id) => `${id}@${map.tokens[id].x},${map.tokens[id].y}`).join('|');
  const visPolys = useMemo(() => {
    if (!visionOn) return [];
    return eyes.map((id) => { const p = posOf(id); return visibilityPolygon({ x: p.x + p.s / 2, y: p.y + p.s / 2 }, sw, visBounds); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visionOn, eyeKey, sw, visBounds]);
  const sensesKey = visionOn && lit ? eyes.map((id) => `${id}:${JSON.stringify(sensesOf(st, id) ?? null)}`).join('|') : '';
  /**
   * 开着光照时每只眼睛看得见的格子（墙挡的范围里）分三档：3 = 明亮、2 = 微光、1 = 只靠黑暗视觉 / 盲视看得见（画得灰一些）。
   * 规则和引擎的 seesWith 一样：黑暗里要黑暗视觉够得着，魔法黑暗（包括隔着它）只有魔鬼视界、真实视觉、盲视行。
   * 优化：多只眼睛共享一份 visBounds 格子亮度缓存表（lightAt 与眼睛无关），且每只眼睛先按 visPolys[i] 的 AABB 裁剪候选格。
   */
  const eyeTones = useMemo(() => {
    if (!visionOn || !lit) return [];
    const diag = diagonal;
    const hasMD = lenv.hasMagicDark;
    const bw = visBounds.x1 - visBounds.x0;
    const bh = visBounds.y1 - visBounds.y0;
    // 0 = 未算, 1 = magicDark, 2 = dark, 3 = dim, 4 = bright
    const lightCache = new Uint8Array(Math.max(0, bw * bh));
    const ptBuf = { x: 0, y: 0 };
    return eyes.map((id, i) => {
      const poly = visPolys[i], me = posOf(id), sen = sensesOf(st, id);
      const tones = new Map<string, number>();
      if (!poly || poly.length < 3) return tones;
      const box = polyCellBounds(poly, visBounds);
      if (!box) return tones;
      const maxMagicSense = Math.max(sen?.devilsight ?? 0, sen?.truesight ?? 0, sen?.blindsight ?? 0);
      const maxDarkSense = Math.max(sen?.darkvision ?? 0, maxMagicSense);
      const meX1 = me.x + me.s - 1, meY1 = me.y + me.s - 1;
      for (let y = box.y0; y < box.y1; y++) {
        ptBuf.y = y + 0.5;
        const rowOff = (y - visBounds.y0) * bw;
        for (let x = box.x0; x < box.x1; x++) {
          ptBuf.x = x + 0.5;
          if (!inPolygon(ptBuf, poly)) continue;
          const idx = rowOff + (x - visBounds.x0);
          let code = lightCache[idx];
          if (!code) {
            const lv = lightAt(ptBuf, lenv);
            code = lv === 'bright' ? 4 : lv === 'dim' ? 3 : lv === 'dark' ? 2 : 1;
            lightCache[idx] = code;
          }
          let t = 0;
          if (code === 1 || (hasMD && magicDarkBetween(me, { x, y, s: 1 }, lenv))) {
            if (maxMagicSense > 0) {
              const dx = Math.max(0, x - meX1, me.x - x), dy = Math.max(0, y - meY1, me.y - y);
              if (gridFeet(dx, dy, diag) <= maxMagicSense) t = 1;
            }
          } else if (code === 4) {
            t = 3;
          } else if (code === 3) {
            t = 2;
          } else if (maxDarkSense > 0) {
            const dx = Math.max(0, x - meX1, me.x - x), dy = Math.max(0, y - meY1, me.y - y);
            if (gridFeet(dx, dy, diag) <= maxDarkSense) t = 1;
          }
          if (t) tones.set(`${x},${y}`, t);
        }
      }
      return tones;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visionOn, lit, visPolys, lenv, sensesKey, visBounds, diagonal]);
  /** 视线可见棋子集合缓存：避免平移/缩放/悬停每帧重复跑 sp.canSee */
  const seenSet = useMemo(() => {
    if (!visionOn) return null;
    const out = new Set<string>(eyes);
    for (const id of Object.keys(map.tokens)) {
      if (out.has(id) || !st.combatants[id]) continue;
      if (eyes.some((e) => sp.canSee(e, id) === true)) out.add(id);
    }
    return out;
  }, [visionOn, eyes, map.tokens, st.combatants, sp]);
  // 看过的格子：同时持久化在服务器与 localStorage，刷新页面或换设备不再丢失
  const exploredKey = map.vision?.on ? `vtt-explored:${remote.id}:${remote.me}:${dm ? 'dm' : ''}:${map.vision.epoch ?? 0}` : '';
  const serverExpKey = dm ? `${remote.me}:dm` : String(remote.me);
  const serverExp = map.vision?.explored?.[serverExpKey];
  const [explored, setExplored] = useState<Set<string>>(new Set());
  const pendingExp = useRef<Set<string>>(new Set());
  const flushExpTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    pendingExp.current.clear();
    if (flushExpTimer.current) { clearTimeout(flushExpTimer.current); flushExpTimer.current = null; }
    let local: string[] = [];
    try { local = exploredKey ? JSON.parse(localStorage.getItem(exploredKey) || '[]') as string[] : []; } catch { local = []; }
    const merged = new Set([...(serverExp ?? []), ...local]);
    setExplored(merged);
    if (exploredKey && merged.size) {
      try { localStorage.setItem(exploredKey, JSON.stringify([...merged])); } catch { /* 存不下就只在这次打开时记着 */ }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exploredKey]);
  useEffect(() => {
    if (!serverExp?.length || !exploredKey) return;
    setExplored((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const k of serverExp) if (!next.has(k)) { next.add(k); changed = true; }
      if (!changed) return prev;
      try { localStorage.setItem(exploredKey, JSON.stringify([...next])); } catch { /* ignore */ }
      return next;
    });
  }, [serverExp, exploredKey]);
  useEffect(() => () => { if (flushExpTimer.current) clearTimeout(flushExpTimer.current); }, []);
  useEffect(() => {
    if (!visPolys.length || !exploredKey) return;
    const add: string[] = [];
    if (lit) {
      for (const t of eyeTones) for (const k of t.keys()) if (!explored.has(k)) add.push(k);
    } else {
      const added = new Set<string>();
      const ptBuf = { x: 0, y: 0 };
      for (const pl of visPolys) {
        const box = polyCellBounds(pl, visBounds);
        if (!box) continue;
        for (let y = box.y0; y < box.y1; y++) {
          ptBuf.y = y + 0.5;
          for (let x = box.x0; x < box.x1; x++) {
            const k = `${x},${y}`;
            if (explored.has(k) || added.has(k)) continue;
            ptBuf.x = x + 0.5;
            if (inPolygon(ptBuf, pl)) { added.add(k); add.push(k); }
          }
        }
      }
    }
    if (!add.length) return;
    const next = new Set([...explored, ...add]);
    setExplored(next);
    try { localStorage.setItem(exploredKey, JSON.stringify([...next])); } catch { /* 存不下就只在这次打开时记着 */ }
    for (const k of add) pendingExp.current.add(k);
    if (!flushExpTimer.current) {
      flushExpTimer.current = setTimeout(() => {
        flushExpTimer.current = null;
        const batch = [...pendingExp.current].slice(0, 5000);
        pendingExp.current.clear();
        if (batch.length) void combat.map({ action: 'vision', explore: batch });
      }, 400);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visPolys, eyeTones, exploredKey, visBounds]);
  /** 遮罩：没看过的全黑，看过的半暗，看得见的透明（开着光照时按亮度分档） */
  const visPolyPaths = useMemo(
    () => visPolys.map((pl) => pl.map((p, i) => `${i ? 'L' : 'M'}${map.grid.ox + p.x * g} ${map.grid.oy + p.y * g}`).join('') + 'Z'),
    [visPolys, map.grid.ox, map.grid.oy, g],
  );
  const visPath = useMemo(() => visPolyPaths.join(''), [visPolyPaths]);
  const cellPath = (keys: Iterable<string>) => mergedCellKeysPath(keys, map.grid.ox, map.grid.oy, g);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const exploredPath = useMemo(() => cellPath(explored), [explored, map.grid.ox, map.grid.oy, g]);
  const tonePaths = useMemo(
    () => eyeTones.map((t) => {
      const b1: string[] = [], b2: string[] = [], b3: string[] = [];
      for (const [k, v] of t) {
        if (v === 1) b1.push(k);
        else if (v === 2) b2.push(k);
        else if (v === 3) b3.push(k);
      }
      return [
        b1.length ? mergedCellKeysPath(b1, map.grid.ox, map.grid.oy, g) : '',
        b2.length ? mergedCellKeysPath(b2, map.grid.ox, map.grid.oy, g) : '',
        b3.length ? mergedCellKeysPath(b3, map.grid.ox, map.grid.oy, g) : '',
      ];
    }),
    [eyeTones, map.grid.ox, map.grid.oy, g],
  );
  /** DM（没在预览时）：地图不是全亮的话，把暗处压暗一点，看得出光照到哪 */
  const dmShade = useMemo(() => {
    if (!dm || visionOn || !lit) return null;
    const dim: string[] = [], dark: string[] = [];
    const ptBuf = { x: 0, y: 0 };
    for (let y = visBounds.y0; y < visBounds.y1; y++) {
      ptBuf.y = y + 0.5;
      for (let x = visBounds.x0; x < visBounds.x1; x++) {
        ptBuf.x = x + 0.5;
        const lv = lightAt(ptBuf, lenv);
        if (lv === 'dim') dim.push(`${x},${y}`); else if (lv !== 'bright') dark.push(`${x},${y}`);
      }
    }
    return { dim: mergedCellKeysPath(dim, map.grid.ox, map.grid.oy, g), dark: mergedCellKeysPath(dark, map.grid.ox, map.grid.oy, g) };
  }, [dm, visionOn, lit, lenv, visBounds, map.grid.ox, map.grid.oy, g]);
  const tokens = useMemo(() => {
    const hiddenSet = dm ? null : new Set(remote.hidden);
    return Object.entries(map.tokens).filter(([id, t]) => {
      if (!st.combatants[id]) return false;
      if (hiddenSet?.has(id)) return false;
      if (!dm && fog && !combat.canControl(id) && inFog(id, t)) return false;
      return !seenSet || seenSet.has(id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map.tokens, st, dm, remote.hidden, remote.owners, remote.me, fog, fogOpenSet, seenSet, s]);
  // 玩家看不见的怪物、NPC（迷雾、视线挡着）：先攻条、参与者列表、人物框、骰子动画也跟着藏（combat.isHidden）；队友照样列着
  const unseenKey = useMemo(() => {
    if (dm) return '';
    const visIds = new Set(tokens.map(([id]) => id));
    return Object.keys(map.tokens).filter((id) => st.combatants[id] && st.combatants[id].side !== 'party' && !visIds.has(id)).sort().join('|');
  }, [dm, map.tokens, st.combatants, tokens]);
  useEffect(() => { if (!dm) combat.setUnseen(unseenKey ? unseenKey.split('|') : []); }, [dm, unseenKey]);
  /** 某个点（格子坐标）是否已探索或当前可见 */
  const ptKnown = (p: { x: number; y: number }) =>
    explored.has(`${Math.floor(p.x)},${Math.floor(p.y)}`) || visPolys.some((pl) => inPolygon(p, pl));
  /** 开着视线时，没看见过的门点不了、未探索的墙不参与玩家绕路探测 */
  const wallKnown = (w: Wall) => {
    if (!visionOn) return true;
    const m = { x: (w.a[0] + w.b[0]) / 2, y: (w.a[1] + w.b[1]) / 2 };
    const pts = [
      { x: w.a[0], y: w.a[1] }, m, { x: w.b[0], y: w.b[1] },
    ].flatMap((q) => [[-0.3, -0.3], [0.3, -0.3], [-0.3, 0.3], [0.3, 0.3]].map(([dx, dy]) => ({ x: q.x + dx, y: q.y + dy })));
    return pts.some(ptKnown);
  };
  /** 已知门 ID 集合缓存（null 表示未开视线、全部门已知），避免每帧对每扇门重复多边形检测 */
  const knownDoorIds = useMemo(() => {
    if (!visionOn) return null;
    const out = new Set<string>();
    for (const w of Object.values(st.walls ?? {})) {
      if (w.kind === 'door' && wallKnown(w)) out.add(w.id);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visionOn, st.walls, explored, visPolys]);
  /** 选中的棋子在哪些敌人的触及范围里：把那些敌人的触及范围框出来（走出去会被借机攻击），单次 s.read 复用同一只读 Tx */
  const threats = useMemo<Array<{ id: string; x: number; y: number; w: number }>>(() => {
    const id = ui.selected, me = id ? map.tokens[id] : undefined, c = id ? st.combatants[id] : undefined;
    if (!id || !me || !c || c.live.dead) return [];
    return s.read((tx) => {
      const out: Array<{ id: string; x: number; y: number; w: number }> = [];
      for (const [eid, t] of tokens) {
        const e = st.combatants[eid];
        if (eid === id || e.live.dead || e.side === c.side) continue;
        const reach = reachOf(tx, eid);
        if (reach == null) continue;
        const m = footprint(s.view(eid).size);
        const d = combat.distance(id, eid);
        if (d == null || d > reach) continue;
        const r = reach / 5;
        out.push({ id: eid, x: t.x - r, y: t.y - r, w: m + 2 * r });
      }
      return out;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ui.selected, tokens, st, s, diagonal]);
  const offMap = Object.keys(st.combatants).filter((id) => !map.tokens[id] && visible(id) && (dm || combat.canControl(id)));

  /* ───── 范围法术的模板 ───── */
  const aim = ui.aim;
  const areaAim = aim?.area ?? null;
  const aimKey = aim ? `${aim.actor}|${aim.ref}` : '';
  const casterTok = aim ? map.tokens[aim.actor] : undefined;
  const casterN = aim ? footprint(s.view(aim.actor).size) : 1;
  const caster = casterTok ? { x: map.grid.ox + (casterTok.x + casterN / 2) * g, y: map.grid.oy + (casterTok.y + casterN / 2) * g, half: (casterN * g) / 2 } : null;
  const tplAt = (p: { x: number; y: number }, snap = shift) => (areaAim ? spellTpl(areaAim, map.grid, caster, p, undefined, snap) : null);
  /** 模板的原点离施法者多远（尺）；自身出发的不算 */
  const originFeet = (t: Tpl): number | null => {
    if (!areaAim || areaAim.self || !casterTok) return null;
    const o = toCell(tplOrigin(t));
    const dx = Math.max(0, o.x - (casterTok.x + casterN - 1), casterTok.x - o.x);
    const dy = Math.max(0, o.y - (casterTok.y + casterN - 1), casterTok.y - o.y);
    return gridFeet(dx, dy, diagonal);
  };
  const outOfRange = (t: Tpl) => { const d = originFeet(t); return d != null && aim?.range != null && d > aim.range; };
  /** 圈到的人：占的格子有一格中心在模板里；自身出发的不含自己；死了的不算 */
  const caught = (t: Tpl) => Object.entries(map.tokens).filter(([id, tk]) => {
    const c = st.combatants[id];
    if (!c || c.live.dead || (areaAim?.self && id === aim?.actor)) return false;
    const n = footprint(s.view(id).size);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (cellHit(t, map.grid, tk.x + i, tk.y + j)) return true;
    return false;
  }).map(([id]) => id);
  const fix = (t: Tpl) => {
    setFixed(t);
    // 原点（格子坐标）：引擎按它算范围效果的掩护
    const o = tplOrigin(t);
    combat.aimSet(caught(t), { cells: coveredCells(t, map.grid).map((c) => `${c.x},${c.y}`), tpl: t as unknown as Record<string, unknown>, origin: { x: (o.x - map.grid.ox) / g, y: (o.y - map.grid.oy) / g } });
  };
  // 换了动作：模板重来；不用选方向的贴身范围（光环、身边一圈）直接定下来
  useEffect(() => {
    setFixed(null);
    if (areaAim?.self && !directional(areaAim.area) && caster) { const t = tplAt({ x: caster.x, y: caster.y }); if (t) fix(t); }
  }, [aimKey]);

  /* ───── 指针 ───── */
  /** 传送模式的落点：点到的格子必须空着（含多格棋子的占位），其余交给服务器查距离 */
  const doTeleport = async (cx: number, cy: number) => {
    const tp = ui.tp;
    if (!tp) return;
    const me = footprint(s.view(tp.id).size);
    const taken = Object.entries(map.tokens).some(([oid, t]) => {
      if (oid === tp.id) return false;
      const m2 = footprint(s.view(oid).size);
      return cx < t.x + m2 && t.x < cx + me && cy < t.y + m2 && t.y < cy + me;
    });
    if (taken) { combat.toast('目标位置已有其他棋子，请选择空闲格子。'); return; }
    const ok = await combat.teleport(tp.id, cx, cy, tp.maxFt);
    if (ok) { combat.toast(`${name(tp.id)} 传送完成`, 'ok'); combat.cancelTeleport(); }
  };
  const onDown = (e: React.PointerEvent) => {
    if (e.button === 2) return;
    const p = toWorld(e);
    if (ui.tp && e.button === 0) {
      const c = toCell(p);
      void doTeleport(c.x, c.y);
      return;
    }
    if (areaAim && e.button === 0 && !space.current) {
      if (!tplAt(p)) { combat.toast('施法者未放置在地图上，请在先攻条或列表中选择目标。'); return; }
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      aimDrag.current = true;
      setFixed(null);
      setPt(p);
      return;
    }
    if (placing) {
      const c = toCell(p);
      void placeToken(placing, c.x, c.y);
      setPlacing(null);
      return;
    }
    if (tool === 'move' && e.button === 0) setSelShape(null);
    if (tool === 'bg' && e.button === 0) setSelBg(null);
    // 底图工具下点空白处也是平移（点到图的在 bgDown 里拦下了）
    if (e.button === 1 || space.current || (tool === 'move' && !(e.target as Element).closest('[data-token]')) || tool === 'bg') {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      setDrag({ kind: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y });
      return;
    }
    if (tool === 'measure') {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      const c = toCell(p);
      setDrag({ kind: 'measure', pts: [c], to: c });
    } else if (tool === 'shape') {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      // 起点默认就在鼠标处；按住 Shift 吸附到九点
      const s0 = e.shiftKey ? snapHalf(map.grid, p.x, p.y) : p;
      setDrag({ kind: 'shape', from: s0, to: s0 });
    } else if (tool === 'pen') {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      setDrag({ kind: 'pen', pts: [p.x, p.y] });
    } else if (tool === 'fog') {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      const c = toCell(p);
      setDrag({ kind: 'fog', last: c, cells: brush(c, new Set()) });
    } else if (tool === 'terrain') {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      const c = toCell(p);
      setDrag({ kind: 'terrain', last: c, cells: brush(c, new Set(), roughSize) });
    } else if (tool === 'wall' && dm) {
      const p2 = { x: (p.x - map.grid.ox) / g, y: (p.y - map.grid.oy) / g };
      if (wallDel) {
        // 删：点到离鼠标最近的那段（三分之一格以内）
        let best: Wall | null = null, bd = 0.35;
        for (const w of Object.values(st.walls ?? {})) { const d = distToWall(w, p2); if (d < bd) { bd = d; best = w; } }
        if (best) combat.dispatch({ type: 'setWalls', remove: [best.id] });
        return;
      }
      const c = toCorner(p, e.altKey);
      if (!chain) { setChain({ at: c, start: c }); return; }
      if (sameCell(c, chain.at)) { setChain(null); return; }   // 同一个点点两下 = 结束
      combat.dispatch({ type: 'setWalls', add: [{ a: [chain.at.x, chain.at.y], b: [c.x, c.y], kind: wallKind }] });
      // 点回起点 = 围成一圈，结束；否则接着从这个点画
      setChain(sameCell(c, chain.start) ? null : { at: c, start: chain.start });
    } else if (tool === 'light' && dm) {
      const p2 = { x: (p.x - map.grid.ox) / g, y: (p.y - map.grid.oy) / g };
      if (lightDel) {
        // 删：点到离鼠标最近的那盏（半格多以内；带在角色身上的在右键菜单里关）
        let best: string | null = null, bd = 0.6;
        for (const [id, l] of Object.entries(map.light?.sources ?? {})) {
          if (l.on || l.x == null || l.y == null) continue;
          const d = Math.hypot(l.x - p2.x, l.y - p2.y);
          if (d < bd) { bd = d; best = id; }
        }
        if (best) { const id = best; combat.patchMap((m) => { delete m.light?.sources?.[id]; }); void combat.map({ action: 'light', id, del: true }); }
        return;
      }
      const at = e.altKey ? p2 : { x: Math.floor(p2.x) + 0.5, y: Math.floor(p2.y) + 0.5 };
      const pr = LIGHT_PRESETS[lightPick];
      combat.patchMap((m) => {
        const src = ((m.light ??= {}).sources ??= {});
        src[`tmp-${Date.now()}`] = { x: at.x, y: at.y, bright: pr.bright, dim: pr.dim, name: pr.name };
      });
      void combat.map({ action: 'light', x: at.x, y: at.y, bright: pr.bright, dim: pr.dim, name: pr.name });
    } else if (tool === 'erase') {
      const ids = new Set<string>();
      const id = eraseTarget(e.target);
      if (id) ids.add(id);
      setDrag({ kind: 'erase', ids });
    }
  };
  const onMove = (e: React.PointerEvent) => {
    if (e.shiftKey !== shift) setShift(e.shiftKey);
    if (areaAim && !fixed) setPt(toWorld(e));
    if (tool === 'wall' && dm && !wallDel) {
      const c = toCorner(toWorld(e), e.altKey);
      if (!corner || !sameCell(c, corner)) setCorner(c);
    }
    if (!drag) return;
    if (drag.kind === 'pan') setView({ ...view, x: drag.vx + e.clientX - drag.sx, y: drag.vy + e.clientY - drag.sy });
    else if (drag.kind === 'pen') {
      const p = toWorld(e);
      const n = drag.pts.length;
      // 太密的点不要（屏幕上 2 像素以内）
      if (Math.hypot(p.x - drag.pts[n - 2], p.y - drag.pts[n - 1]) * view.k >= 2) setDrag({ kind: 'pen', pts: [...drag.pts, p.x, p.y] });
    } else if (drag.kind === 'erase') {
      const id = eraseTarget(document.elementFromPoint(e.clientX, e.clientY));
      if (id && !drag.ids.has(id)) setDrag({ kind: 'erase', ids: new Set([...drag.ids, id]) });
    } else if (drag.kind === 'fog') {
      // 鼠标一次跳了好几格：中间经过的格子也刷上
      const c = toCell(toWorld(e));
      if (!sameCell(c, drag.last)) {
        const cells = new Set(drag.cells);
        for (const x of lineCells(drag.last, c)) brush(x, cells);
        setDrag({ kind: 'fog', last: c, cells });
      }
    } else if (drag.kind === 'terrain') {
      const c = toCell(toWorld(e));
      if (!sameCell(c, drag.last)) {
        const cells = new Set(drag.cells);
        for (const x of lineCells(drag.last, c)) brush(x, cells, roughSize);
        setDrag({ kind: 'terrain', last: c, cells });
      }
    } else if (drag.kind === 'measure') {
      const c = toCell(toWorld(e));
      if (!sameCell(c, drag.to)) setDrag({ ...drag, to: c });
    } else if (drag.kind === 'shape') {
      setDrag({ ...drag, to: toWorld(e) });
    } else if (drag.kind === 'shapeRot') {
      const sh = (map.shapes ?? []).find((x) => x.id === drag.id);
      const p = toWorld(e);
      if (sh && 'dir' in sh.tpl) setDrag({ ...drag, dir: Math.atan2(p.y - sh.tpl.y, p.x - sh.tpl.x) });
    } else if (drag.kind === 'zoneMove') {
      const c = toCell(toWorld(e));
      const d = { x: c.x - drag.start.x, y: c.y - drag.start.y };
      if (d.x !== drag.d.x || d.y !== drag.d.y) setDrag({ ...drag, d });
    } else if (drag.kind === 'shapeMove') {
      // 自由挪；按住 Shift 按整格挪（和格子的相对位置不变）
      const p = toWorld(e);
      let d = { x: p.x - drag.start.x, y: p.y - drag.start.y };
      if (e.shiftKey) {
        // 吸附到**地图网格**：把移动后的锚点四舍五入到最近的格点（以地图原点 ox/oy 为基准）
        const sx = Math.round((drag.orig.x + d.x - map.grid.ox) / g) * g + map.grid.ox;
        const sy = Math.round((drag.orig.y + d.y - map.grid.oy) / g) * g + map.grid.oy;
        d = { x: sx - drag.orig.x, y: sy - drag.orig.y };
      }
      if (d.x !== drag.d.x || d.y !== drag.d.y) setDrag({ ...drag, d });
    } else if (drag.kind === 'bg') {
      const r = bgRect(drag, toWorld(e), e.shiftKey);
      if (r.x !== drag.r.x || r.y !== drag.r.y || r.w !== drag.r.w || r.h !== drag.r.h) setDrag({ ...drag, r });
    } else if (drag.kind === 'token') {
      // 鼠标在哪，棋子的中心就在哪（不管当初按在棋子的哪个位置）
      const p = toWorld(e);
      // 自由移动：不吸附格子（留两位小数）；按住 Alt 临时吸附
      const snap = !freeMove || e.altKey;
      const r = (v: number) => (snap ? Math.round(v) : Math.round(v * 100) / 100);
      const at = { x: r((p.x - map.grid.ox) / g - drag.n / 2), y: r((p.y - map.grid.oy) / g - drag.n / 2) };
      if (at.x !== drag.at.x || at.y !== drag.at.y) setDrag({ ...drag, at });
    }
  };
  const onUp = (e?: React.PointerEvent) => {
    if (aimDrag.current) {
      aimDrag.current = false;
      const t = e ? tplAt(toWorld(e), e.shiftKey) : pt ? tplAt(pt) : null;
      if (t && outOfRange(t)) combat.toast(`超出「${aim!.name}」的射程（${aim!.range} 尺）。`);
      else if (t) fix(t);
      return;
    }
    if (!drag) return;
    if (drag.kind === 'pen' && drag.pts.length >= 4) {
      const pts = drag.pts.map((v) => Math.round(v * 10) / 10);
      combat.patchMap((m) => { m.strokes.push({ id: `tmp-${Date.now()}`, by: remote.me, color, width, pts }); });
      void combat.map({ action: 'stroke', color, width, pts });
    } else if (drag.kind === 'fog') {
      const cells = [...drag.cells];
      combat.patchMap((m) => {
        const f = (m.fog ??= { on: true, open: [] });
        const set = new Set(f.open);
        for (const k of cells) if (fogOpen) set.add(k); else set.delete(k);
        f.open = [...set];
      });
      void combat.map({ action: 'fog', [fogOpen ? 'open' : 'hide']: cells.slice(0, 5000) });
    } else if (drag.kind === 'terrain') {
      const cells = [...drag.cells].slice(0, 5000);
      combat.dispatch(roughAdd ? { type: 'setTerrain', add: cells } : { type: 'setTerrain', remove: cells });
    } else if (drag.kind === 'erase' && drag.ids.size) {
      const ids = [...drag.ids];
      combat.patchMap((m) => { m.strokes = m.strokes.filter((x) => !drag.ids.has(x.id)); });
      void combat.map({ action: 'erase', ids });
    } else if (drag.kind === 'shapeRot') {
      const { id, dir } = drag;
      combat.patchMap((m) => { m.shapes = (m.shapes ?? []).map((x) => (x.id === id && 'dir' in x.tpl ? { ...x, tpl: { ...x.tpl, dir } } : x)); });
      void combat.map({ action: 'shapeRotate', id, dir });
    } else if (drag.kind === 'zoneMove' && (drag.d.x || drag.d.y)) {
      const z = st.zones?.[drag.id];
      if (z) {
        const { d } = drag;
        const cells = z.cells.map((k) => { const [x, y] = k.split(',').map(Number); return `${x + d.x},${y + d.y}`; });
        const tpl = z.tpl ? shiftTpl(z.tpl as unknown as Tpl, d.x * g, d.y * g) as unknown as Record<string, unknown> : undefined;
        combat.dispatch({ type: 'moveZone', id: z.id, cells, ...(tpl ? { tpl } : {}) });
      }
    } else if (drag.kind === 'shapeMove' && (drag.d.x || drag.d.y)) {
      const { id, d } = drag;
      combat.patchMap((m) => { m.shapes = (m.shapes ?? []).map((x) => (x.id === id ? { ...x, tpl: shiftTpl(x.tpl, d.x, d.y) } : x)); });
      void combat.map({ action: 'shapeMove', id, dx: d.x, dy: d.y });
    } else if (drag.kind === 'shape') {
      const t = shapeTpl(drag.from, drag.to);
      if (t) {
        combat.patchMap((m) => { m.shapes = [...(m.shapes ?? []), { id: `tmp-${Date.now()}`, by: remote.me, color, tpl: t }]; });
        void combat.map({ action: 'shape', color, tpl: t });
      }
    } else if (drag.kind === 'bg' && (drag.r.x !== drag.orig.x || drag.r.y !== drag.orig.y || drag.r.w !== drag.orig.w || drag.r.h !== drag.orig.h)) {
      setBg(drag.id, drag.r);
    } else if (drag.kind === 'token' && (drag.at.x !== drag.from.x || drag.at.y !== drag.from.y)) {
      const free = !!e?.shiftKey && dm;
      // 前端即时拦截撞墙：避免先把棋子乐观放到墙对面、再等后端拒绝回弹
      if (!free && moveRoute?.blocked) {
        combat.toast('有墙挡着，过不去' + (dm ? '（按住 Shift 拖可以穿过）' : ''));
      } else {
        void placeToken(drag.id, drag.at.x, drag.at.y, free);
      }
    }
    setDrag(null);
  };
  /** 橡皮擦得到的线和形状：DM 都能擦，玩家只能擦自己的 */
  const eraseTarget = (el: EventTarget | Element | null): string | null => {
    const id = el instanceof Element ? el.getAttribute('data-stroke') ?? el.getAttribute('data-shape') : null;
    if (!id) return null;
    const hit = [...map.strokes, ...(map.shapes ?? [])].find((x) => x.id === id);
    return hit && (dm || hit.by === remote.me) ? id : null;
  };
  /** 拖出来的形状：方 = 从一角拖到对角；圆 = 中心 + 半径；锥 = 顶点 + 长度 + 朝向。边长、半径、长度按 5 尺取整 */
  const shapeTpl = (a: { x: number; y: number }, b: { x: number; y: number }): Tpl | null => {
    if (shapeKind === 'rect') {
      const dx = b.x - a.x, dy = b.y - a.y;
      if (Math.abs(dx) < g / 2 || Math.abs(dy) < g / 2) return null;
      const w = snapLen(Math.abs(dx), g), h = snapLen(Math.abs(dy), g);
      return { shape: 'rect', x: dx < 0 ? a.x - w : a.x, y: dy < 0 ? a.y - h : a.y, w, h };
    }
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (d < g / 2) return null;
    if (shapeKind === 'circle') return { shape: 'circle', cx: a.x, cy: a.y, r: snapLen(d, g) };
    return { shape: 'cone', x: a.x, y: a.y, len: snapLen(d, g), dir: Math.atan2(b.y - a.y, b.x - a.x) };
  };
  /**
   * 点门：DM 直接开关（按住 Shift = 上锁 / 开锁）；玩家要用自己站在门边的角色去开
   * （先看选中的那个，再看轮到的，再看别的自己的）
   */
  const doorClick = (w: Wall, shiftKey: boolean) => {
    if (dm) {
      combat.dispatch(shiftKey ? { type: 'door', id: w.id, locked: !w.locked } : { type: 'door', id: w.id });
      return;
    }
    const near = (id: string) => {
      const t = map.tokens[id];
      return !!t && combat.canControl(id) && nearWall(w, { x: t.x, y: t.y, s: footprint(s.view(id).size) });
    };
    const order = [ui.selected, current, ...Object.keys(map.tokens)].filter((x): x is string => !!x);
    const by = order.find(near);
    if (!by) { combat.toast('要先让你的角色走到门边。'); return; }
    if (w.locked && !w.open) { combat.toast('门锁着，打不开。'); return; }
    combat.dispatch({ type: 'door', id: w.id, by });
  };
  /** free：DM 按住 Shift 放下 = 不扣移动力。服务器拒绝了（移动力不够）就退回原位 */
  const placeToken = (id: string, x: number, y: number, free = false) => {
    const prev = map.tokens[id];
    combat.patchMap((m) => { m.tokens[id] = { x, y, ...(prev?.z ? { z: prev.z } : {}) }; });
    return combat.map({ action: 'token', id, x, y, free: free || undefined }).then((ok) => {
      if (!ok) combat.patchMap((m) => { if (prev) m.tokens[id] = prev; else delete m.tokens[id]; });
    });
  };
  elevRef.current = (dz) => {
    const id = selRef.current;
    const t = id ? map.tokens[id] : null;
    if (!id || !t || !combat.canControl(id)) return;
    combat.setElevation(id, (t.z ?? 0) + dz);
  };
  const stepping = useRef(false);
  stepRef.current = (dx, dy, free) => {
    const id = selRef.current;
    const t = id ? map.tokens[id] : null;
    if (!id || !t || stepping.current || drag || placing || ui.aim) return;
    const n = footprint(s.view(id).size);
    const { cols, rows } = map.grid;
    const x = Math.max(0, Math.min(cols - n, t.x + dx)), y = Math.max(0, Math.min(rows - n, t.y + dy));
    if (x === t.x && y === t.y) return;
    // 方向键也做本地穿墙预判，撞墙当场拦住不再回弹
    const turn = st.round !== null && id === current;
    const freeMoveOk = free && dm;
    if (!(dm && (!turn || freeMoveOk))) {
      const ws = moveWalls(st.walls);
      if (ws.length && stepBlocked(ws, t, { x, y }, n)) {
        combat.toast('有墙挡着，过不去' + (dm ? '（按住 Shift 移动可以穿过）' : ''));
        return;
      }
    }
    stepping.current = true;
    void placeToken(id, x, y, freeMoveOk).finally(() => { stepping.current = false; });
  };

  const shapeDown = (e: React.PointerEvent, id: string, by: number) => {
    // 别人的形状不接（照样拖地图平移）
    if (e.button !== 0 || tool !== 'move' || placing || ui.aim || space.current || (!dm && by !== remote.me)) return;
    e.stopPropagation();
    setSelShape(id);
    box.current!.setPointerCapture(e.pointerId);
    const sh0 = (map.shapes ?? []).find((x) => x.id === id);
    const o0 = sh0 ? tplOrigin(sh0.tpl) : null;
    setDrag({ kind: 'shapeMove', id, start: toWorld(e), orig: o0 ?? { x: 0, y: 0 }, d: { x: 0, y: 0 } });
  };
  /** 区域：DM 和放下它的人能拖（按整格）；别人的照样拖地图平移 */
  const zoneMovable = (z: { source: string | null }) => dm || (!!z.source && combat.canControl(z.source));
  const zoneDown = (e: React.PointerEvent, id: string) => {
    const z = st.zones?.[id];
    if (!z || e.button !== 0 || tool !== 'move' || placing || ui.aim || space.current || !zoneMovable(z)) return;
    e.stopPropagation();
    box.current!.setPointerCapture(e.pointerId);
    setDrag({ kind: 'zoneMove', id, start: toCell(toWorld(e)), d: { x: 0, y: 0 } });
  };
  const zoneMenu = (e: React.MouseEvent, id: string) => {
    const z = st.zones?.[id];
    if (!z || !zoneMovable(z)) return;
    e.preventDefault();
    e.stopPropagation();
    if (dm) setZoneEdit(id);
    else if (confirm(`撤掉区域「${z.name}」？`)) combat.dispatch({ type: 'removeZone', id });
  };
  /** 底图工具：按在图上 = 选中并开始挪；按在选中框的角上 = 开始缩放 */
  const bgDown = (e: React.PointerEvent, id: string, corner: number | null) => {
    if (e.button !== 0 || tool !== 'bg' || space.current) return;
    const im = bgs.find((x) => x.id === id);
    if (!im) return;
    e.stopPropagation();
    setSelBg(id);
    box.current!.setPointerCapture(e.pointerId);
    const orig = { x: im.x, y: im.y, w: im.w, h: im.h };
    setDrag({ kind: 'bg', id, corner, start: toWorld(e), orig, r: orig });
  };
  /** 拖到 p 时图的样子。挪：Shift 让左上角吸附格线。缩放：对角不动，默认保持比例，Shift 自由拉 */
  const bgRect = (d: Extract<Drag, { kind: 'bg' }>, p: { x: number; y: number }, shiftOn: boolean): Rect => {
    const o = d.orig;
    if (d.corner == null) {
      let x = o.x + p.x - d.start.x, y = o.y + p.y - d.start.y;
      if (shiftOn) { x = Math.round((x - map.grid.ox) / g) * g + map.grid.ox; y = Math.round((y - map.grid.oy) / g) * g + map.grid.oy; }
      return { x: Math.round(x), y: Math.round(y), w: o.w, h: o.h };
    }
    const [sx, sy] = CORNERS[d.corner];
    // 对角（不动的那个角）
    const ax = sx > 0 ? o.x : o.x + o.w, ay = sy > 0 ? o.y : o.y + o.h;
    let w = Math.max(8, (p.x - ax) * sx), h = Math.max(8, (p.y - ay) * sy);
    if (!shiftOn) { const k = Math.max(w / o.w, h / o.h); w = o.w * k; h = o.h * k; }
    w = Math.round(w); h = Math.round(h);
    return { x: sx > 0 ? ax : ax - w, y: sy > 0 ? ay : ay - h, w, h };
  };
  const rotDown = (e: React.PointerEvent, id: string, dir: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    box.current!.setPointerCapture(e.pointerId);
    setDrag({ kind: 'shapeRot', id, dir });
  };
  /** 双击空白处：标点（所有人看得到） */
  const onDbl = (e: React.MouseEvent) => {
    if (ui.aim || placing || (e.target as Element).closest('[data-token]')) return;
    const p = toWorld(e);
    combat.ping({ kind: 'point', x: p.x, y: p.y });
  };
  const tokenDown = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0 || placing || space.current) return;
    // 传送模式：点到棋子就是「落点被占」，别拖它
    if (ui.tp) { e.stopPropagation(); combat.toast('目标位置已有其他棋子，请选择空闲格子。'); return; }
    // 范围法术：交给地图（放模板）
    if (ui.aim?.area) return;
    if (ui.aim) { e.stopPropagation(); combat.aimPick(id); return; }
    if (tool !== 'move') return;
    e.stopPropagation();
    combat.select(id, e.shiftKey);
    if (!combat.canControl(id)) return;
    const t = map.tokens[id];
    box.current!.setPointerCapture(e.pointerId);
    setDrag({ kind: 'token', id, n: footprint(s.view(id).size), from: t, at: t });
  };

  const doorClickRef = useRef(doorClick);
  doorClickRef.current = doorClick;
  const onDoorClickStable = useCallback((w: Wall, shiftKey: boolean) => doorClickRef.current(w, shiftKey), []);

  /* ───── 画 ───── */
  /** 网格路径缓存：使用 vectorEffect="non-scaling-stroke" 避免缩放时重建整张网格 d 字符串 */
  const gridLines = useMemo(() => {
    if (!map.grid.show) return null;
    const { ox, oy, cols, rows } = map.grid;
    let d = '';
    for (let i = 0; i <= cols; i++) d += `M${ox + i * g} ${oy}V${oy + rows * g}`;
    for (let j = 0; j <= rows; j++) d += `M${ox} ${oy + j * g}H${ox + cols * g}`;
    return <path d={d} className="map-grid" strokeWidth={1} vectorEffect="non-scaling-stroke" style={map.grid.line ? { stroke: map.grid.line, strokeOpacity: 1 } : undefined} />;
  }, [map.grid.show, map.grid.ox, map.grid.oy, map.grid.cols, map.grid.rows, map.grid.line, g]);

  /** 线条点串预拼接缓存，配合 StrokesLayer 避免平移/缩放/悬停时每帧重算 pts.join(' ') */
  const strokeViews = useMemo<StrokeView[]>(
    () => map.strokes.map((x) => ({ id: x.id, color: x.color, width: x.width, points: x.pts.join(' ') })),
    [map.strokes],
  );
  const erasingIds = drag?.kind === 'erase' ? drag.ids : null;

  /** 区域路径与标签位置缓存，避免每帧重新解析格子与生成 cellsPath */
  const zoneGeoms = useMemo(() => {
    const ox = map.grid.ox, oy = map.grid.oy;
    return Object.values(st.zones ?? {}).map((z) => {
      const pathD = mergedCellKeysPath(z.cells, ox, oy, g);
      const tpl = z.tpl as Tpl | undefined;
      const tplD = tpl ? tplPath(tpl) : '';
      let lb: { x: number; y: number };
      if (tpl) {
        lb = tplLabel(tpl, g);
      } else {
        const first = z.cells[0] ?? '0,0';
        const comma = first.indexOf(',');
        const fx = comma >= 0 ? Number(first.slice(0, comma)) : 0;
        const fy = comma >= 0 ? Number(first.slice(comma + 1)) : 0;
        lb = { x: ox + (fx + 0.5) * g, y: oy + (fy + 0.5) * g };
      }
      return { z, pathD, tplD, lb };
    });
  }, [st.zones, map.grid.ox, map.grid.oy, g]);

  /** 静止形状的覆盖格与轮廓路径缓存（仅对正在拖动/旋转的单个形状实时重算） */
  const staticShapeGeoms = useMemo(() => {
    const out = new Map<string, { cellsD: string; outlineD: string; lb: { x: number; y: number; text: string } }>();
    for (const x of map.shapes ?? []) {
      out.set(x.id, {
        cellsD: cellsPath(coveredCells(x.tpl, map.grid), map.grid),
        outlineD: tplPath(x.tpl),
        lb: tplLabel(x.tpl, g),
      });
    }
    return out;
  }, [map.shapes, map.grid, g]);

  const bgUrl = (id: string) => new URL('api/', document.baseURI).pathname + `encounters/${remote.id}/bg?v=${id}`;
  /** 底图现在的样子（正在拖的按拖到的算） */
  const bgOf = (im: Rect & { id: string }): Rect => (drag?.kind === 'bg' && drag.id === im.id ? drag.r : im);
  const selBgRect = (() => { const im = selBgRef.current ? bgs.find((x) => x.id === selBgRef.current) : null; return im ? bgOf(im) : null; })();
  const moving = drag?.kind === 'token' ? drag : null;
  /**
   * 拖棋子的路线：直线被墙挡住就按格子绕（和服务器同一套规则：玩家什么时候都管；DM 只在轮到它、没按 Shift 时管）。
   * blocked = 绕不过去（松手会被拒）
   */
  const turnMove = !!moving && st.round !== null && moving.id === current;
  const wallsOn = !!moving && !(dm && (!turnMove || shift));
  const routeKey = moving ? `${moving.from.x},${moving.from.y}>${moving.at.x},${moving.at.y}:${moving.n}:${wallsOn}` : '';
  const moveRoute = useMemo(() => {
    if (!moving) return null;
    const straight = lineCells(moving.from, moving.at);
    const rawWalls = wallsOn ? moveWalls(st.walls) : [];
    // 玩家开着视线时：预览只按已看见 / 已探索的墙和格子绕路，避免拖棋子探测黑区里的房间轮廓
    const walls = visionOn && !dm ? rawWalls.filter(wallKnown) : rawWalls;
    if (!walls.length || pathBlockedAt(walls, straight, moving.n) < 0) return { path: straight, routed: false, blocked: false };
    const allowed = visionOn && !dm
      ? (x: number, y: number) => (x === moving.from.x && y === moving.from.y) || ptKnown({ x: x + 0.5, y: y + 0.5 })
      : undefined;
    const bounds = { x0: 0, y0: 0, x1: Math.max(0, map.grid.cols - moving.n), y1: Math.max(0, map.grid.rows - moving.n) };
    const r = routeAround(walls, moving.from, moving.at, moving.n, diagonal, 20, allowed, bounds);
    return r ? { path: r, routed: true, blocked: false } : { path: straight, routed: false, blocked: true };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey, st.walls, diagonal, visionOn, explored]);
  /** 形状现在的样子（正在拖 / 转的按拖到的算） */
  const tplOf = (x: { id: string; tpl: Tpl }): Tpl => {
    if (drag?.kind === 'shapeMove' && drag.id === x.id) return shiftTpl(x.tpl, drag.d.x, drag.d.y);
    if (drag?.kind === 'shapeRot' && drag.id === x.id && 'dir' in x.tpl) return { ...x.tpl, dir: drag.dir };
    return x.tpl;
  };
  /** 每个人身上的状态（棋子角标与悬浮窗用），按 st.effects 缓存 */
  const { effOf, rawEffOf, concOf, proneOf } = useMemo(() => {
    const effOf: Record<string, string[]> = {};
    const rawEffOf: Record<string, Array<(typeof st.effects)[string]>> = {};
    const concOf: Record<string, (typeof st.effects)[string]> = {};
    const proneOf: Record<string, boolean> = {};
    for (const e of Object.values(st.effects)) {
      if (e.suppressed) continue;
      if (e.key === 'concentration') { concOf[e.bearer] = e; continue; }
      const lb = effectLabel(e.name);
      if (lb.cond === '倒地' || isCondition(e.key, '倒地') || isCondition(e.origin?.ref, '倒地')) proneOf[e.bearer] = true;
      (effOf[e.bearer] ??= []).push(lb.text);
      (rawEffOf[e.bearer] ??= []).push(e);
    }
    return { effOf, rawEffOf, concOf, proneOf };
  }, [st.effects]);
  // 当前回合的人这一回合走过的路（服务器记的；换人 / 换轮作废），缓存折线与尺数避免缩放/悬停重算
  const trailGeom = useMemo(() => {
    const tr = map.trail;
    if (!tr || st.round === null || tr.id !== current || tr.key !== `${st.round}:${st.turnIndex}` || !tokens.some(([id]) => id === tr.id) || tr.cells.length < 2) return null;
    // 开着视线：别人走过的路不画（会把黑暗里走的那段露出来）
    if (visionOn && !eyes.includes(tr.id)) return null;
    const n = footprint(s.view(tr.id).size);
    const half = (n * g) / 2;
    const pts = tr.cells.map((c) => `${map.grid.ox + c.x * g + half},${map.grid.oy + c.y * g + half}`).join(' ');
    const last = tr.cells[tr.cells.length - 1];
    // 困难地形多花的也算上（每段按引擎同样的直线逐格走）
    const steps = tr.cells.flatMap((c, i) => (i ? lineCells(tr.cells[i - 1], c).slice(1) : [c]));
    const ft = Math.round(pathFeet(tr.cells, diagonal) + difficultExtra(st.zones, steps, n, st.terrain));
    return { pts, lx: map.grid.ox + last.x * g + half, ly: map.grid.oy + last.y * g, ft };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map.trail, st.round, st.turnIndex, current, tokens, visionOn, eyes, s, st.zones, st.terrain, diagonal, map.grid.ox, map.grid.oy, g]);
  const aimed: Record<string, number> = {};
  for (const p of ui.aim?.picks ?? []) aimed[p] = (aimed[p] ?? 0) + 1;

  /** 迷雾：整张图减去揭开的格子（evenodd 挖洞；每行相邻的揭开格子并成一段）。DM 正在刷的也算上 */
  const fogDrag = drag?.kind === 'fog' ? drag.cells : null;
  const fogPath = useMemo(() => {
    if (!fog) return null;
    let open = fogOpenSet;
    if (fogDrag) {
      open = new Set(open);
      for (const k of fogDrag) if (fogOpen) open.add(k); else open.delete(k);
    }
    return `M0 0H${worldW}V${worldH}H0Z` + mergedCellKeysPath(open, map.grid.ox, map.grid.oy, g);
  }, [fog, fogOpenSet, fogDrag, fogOpen, worldW, worldH, map.grid.ox, map.grid.oy, g]);

  /** 底图困难地形：每行相邻的格子并成一段画斜线底纹；DM 正在刷的也算上 */
  const roughDrag = drag?.kind === 'terrain' ? drag.cells : null;
  const roughPath = useMemo(() => {
    let cells = new Set(st.terrain?.difficult ?? []);
    if (roughDrag) {
      cells = new Set(cells);
      for (const k of roughDrag) if (roughAdd) cells.add(k); else cells.delete(k);
    }
    if (!cells.size) return null;
    return mergedCellKeysPath(cells, map.grid.ox, map.grid.oy, g);
  }, [st.terrain, roughDrag, roughAdd, map.grid.ox, map.grid.oy, g]);

  /** 移动工具面板：选中的形状（可以设为区域）、地图上的区域清单 */
  const selShapeOn = !!selShape && (map.shapes ?? []).some((x) => x.id === selShape);
  const zoneList = Object.values(st.zones ?? {});
  const hint = `滚轮缩放 · 拖动空白处或按住空格平移 · 放置形状/范围法术时按住 Shift 吸附网格 · 点击棋子选中，方向键移动，右键打开菜单，Delete 移出地图，Esc 取消选中 · 双击地图标点 · 测距时按 Q 添加折点、Ctrl 分享 · DM 按住 Shift 拖动棋子不消耗移动力 · ${freeMove ? '自由移动：棋子不吸附格子，按直线量距离，拖动时按住 Alt 吸附格子' : `每格 5 尺（斜向${diagonal === '5' ? '计 5 尺' : '交替计 5/10 尺'}）`}`;
  return (
    <div className="map-root">
      {/* 左边工具条：按用途分组；放不下时按钮先变矮、组名收成分隔线，再不够才滚（细滚动条） */}
      <div className="hud map-rail" title={hint}>
        <ThinScroll bodyClass="map-rail-body">
          {TOOL_GROUPS.filter((gp) => dm || !gp.dm).map((gp) => (
            <Fragment key={gp.name}>
              <div className="map-rail-grp">{gp.name}</div>
              {gp.tools.map((t) => (
                <button key={t} className={tool === t ? 'on' : ''} onClick={() => { setTool(t); setChain(null); if (t !== 'bg') setSelBg(null); }} title={TOOL_TIP[t]}>{TOOL_CN[t]}</button>
              ))}
            </Fragment>
          ))}
          <div className="map-rail-grp">视图</div>
          <button onClick={fit} title="缩放以适应整个地图">适应</button>
          {dm && map.vision?.on && (
            <button className={visPreview ? 'on' : ''} onClick={() => setVisPreview(!visPreview)} title="切换本地预览队伍视线（不影响玩家，无需关闭全局视线遮挡）">
              视线
            </button>
          )}
          {dm && <button className={setup ? 'on' : ''} onClick={() => setSetup(!setup)} title="配置地图尺寸、网格对齐、底色与斜向移动规则">网格</button>}
        </ThinScroll>
      </div>
      {/* 工具条右边：当前工具的选项面板，和传送、摆棋子这类临时提示 */}
      <div className="map-fly">
      {visionOn && !dm && !eyes.length && (
        <div className="hud map-bar tiny">你的角色不在地图上，看不到地图。</div>
      )}
      {ui.tp && (
        <div className="hud map-bar" style={{ gap: 8 }}>
          <b className="serif">传送「{name(ui.tp.id)}」</b>
          <span className="tiny">点击地图上的空闲格子以传送{ui.tp.maxFt != null ? `（最多 ${ui.tp.maxFt} 尺）` : ''}</span>
          <button className="btn sm ghost" onClick={() => combat.cancelTeleport()}>取消（Esc）</button>
        </div>
      )}
      {dm && tool === 'move' && (selShapeOn || zoneList.length > 0) && (
        <ToolPanel title={TOOL_TITLE.move} hint="区域可以直接拖动整体挪位，右键区域可编辑。">
          {selShapeOn && (
            <div className="map-opts-row">
              <span className="lbl">选中的形状</span>
              <button className="btn sm" onClick={() => setZoneOf(selShape)} title="将该形状转换为持续地形区域（支持进出或回合触发伤害/状态）">设为区域…</button>
            </div>
          )}
          {zoneList.length > 0 && (
            <div className="stack" style={{ gap: 2 }}>
              <span className="lbl">区域</span>
              {zoneList.map((z) => (
                <div key={z.id} className="map-opts-row">
                  <span className="tiny" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={z.name}>{z.name}</span>
                  <button className="btn ghost sm" onClick={() => setZoneEdit(z.id)}>编辑</button>
                  <button
                    className="btn ghost sm danger"
                    onClick={() => { if (confirm(`删除区域「${z.name}」？`)) combat.dispatch({ type: 'removeZone', id: z.id }); }}
                  >删除</button>
                </div>
              ))}
            </div>
          )}
        </ToolPanel>
      )}
      {tool === 'measure' && (
        <ToolPanel title={TOOL_TITLE.measure} hint="拖动测量距离，只有你看得到。拖动时按 Q 添加折点，按 Ctrl 分享给所有人。" />
      )}
      {tool === 'shape' && (
        <ToolPanel title={TOOL_TITLE.shape} hint={shapeKind === 'rect' ? '从一角拖到对角。所有人可见，按住 Shift 吸附网格。' : shapeKind === 'circle' ? '从圆心往外拖。所有人可见，按住 Shift 吸附网格。' : '从顶点往外拖。所有人可见，按住 Shift 吸附网格。'}>
          <div className="map-opts-row">
            {(['rect', 'circle', 'cone'] as ShapeKind[]).map((k) => <button key={k} className={'btn sm' + (k === shapeKind ? ' on' : '')} onClick={() => setShapeKind(k)}>{SHAPE_CN[k]}</button>)}
          </div>
          <div className="map-opts-row"><ColorPick color={color} onChange={setColor} /></div>
        </ToolPanel>
      )}
      {tool === 'pen' && (
        <ToolPanel title={TOOL_TITLE.pen} hint="所有人可见。要擦掉，用「橡皮」。">
          <div className="map-opts-row"><ColorPick color={color} onChange={setColor} /></div>
          <div className="map-opts-row">
            <span className="lbl">粗细</span>
            {WIDTHS.map((w) => <button key={w} className={'btn sm' + (w === width ? ' on' : '')} onClick={() => setWidth(w)}>{w === 3 ? '细' : w === 6 ? '中' : '粗'}</button>)}
          </div>
        </ToolPanel>
      )}
      {tool === 'erase' && (
        <ToolPanel title={TOOL_TITLE.erase} hint={`按住拖动经过线条或形状即可擦除。${dm ? '' : '只能擦掉自己画的。'}`}>
          <div className="map-opts-row">
            <button className="btn ghost sm" onClick={() => { if (confirm('清除你绘制的所有线条与形状？')) void combat.map({ action: 'clear', mine: true }); }}>擦掉我画的</button>
            {dm && <button className="btn ghost sm danger" onClick={() => { if (confirm('清除所有成员绘制的线条与形状？')) void combat.map({ action: 'clear' }); }}>全部擦掉</button>}
          </div>
        </ToolPanel>
      )}
      {zoneOf && (() => {
        const sh = (map.shapes ?? []).find((x) => x.id === zoneOf);
        if (!sh) return null;
        const t = tplOf(sh);
        return (
          <ZoneDialog
            cells={coveredCells(t, map.grid).map((c) => `${c.x},${c.y}`)} tpl={t as unknown as Record<string, unknown>}
            onClose={() => setZoneOf(null)}
            onDone={() => {
              setZoneOf(null); setSelShape(null);
              combat.patchMap((m) => { m.shapes = (m.shapes ?? []).filter((x) => x.id !== sh.id); });
              void combat.map({ action: 'erase', ids: [sh.id] });
            }}
          />
        );
      })()}
      {zoneEdit && st.zones?.[zoneEdit] && (
        <ZoneDialog zone={st.zones[zoneEdit]} round={st.round} onClose={() => setZoneEdit(null)} onDone={() => setZoneEdit(null)} />
      )}
      {tool === 'fog' && dm && (
        <ToolPanel
          title={TOOL_TITLE.fog}
          hint={map.fog?.on ? '按住拖动刷格子。你看到的是半透明的，玩家看到的是全黑，迷雾里的敌人也看不到。' : '没开：勾上「开启迷雾」后，玩家默认看不到整张地图。'}
        >
          <label className="map-opts-row tiny">
            <input type="checkbox" checked={!!map.fog?.on} onChange={(e) => {
              const on = e.target.checked;
              combat.patchMap((m) => { m.fog = { on, open: m.fog?.open ?? [] }; });
              void combat.map({ action: 'fog', on });
            }} /> 开启迷雾
          </label>
          <div className="map-opts-row">
            <button className={'btn sm' + (fogOpen ? ' on' : '')} onClick={() => setFogOpen(true)}>揭开</button>
            <button className={'btn sm' + (!fogOpen ? ' on' : '')} onClick={() => setFogOpen(false)}>遮盖</button>
          </div>
          <div className="map-opts-row">
            <span className="lbl">笔刷</span>
            {FOG_SIZES.map((n) => <button key={n} className={'btn sm' + (n === fogSize ? ' on' : '')} onClick={() => setFogSize(n)} title={`笔刷 ${n}×${n} 格`}>{n} 格</button>)}
          </div>
          <div className="map-opts-row">
            <button className="btn ghost sm" onClick={() => {
              if (!confirm('将整张地图覆盖战争迷雾？')) return;
              combat.patchMap((m) => { m.fog = { on: true, open: [] }; });
              void combat.map({ action: 'fog', on: true, all: 'hide' });
            }}>全部遮盖</button>
            <button className="btn ghost sm" onClick={() => {
              const open: string[] = [];
              for (let y = 0; y < map.grid.rows; y++) for (let x = 0; x < map.grid.cols; x++) open.push(`${x},${y}`);
              combat.patchMap((m) => { m.fog = { on: m.fog?.on ?? true, open }; });
              void combat.map({ action: 'fog', all: 'open' });
            }}>全部揭开</button>
          </div>
          <div className="map-opts-head" style={{ marginTop: 6 }}><b>视线</b></div>
          <label className="map-opts-row tiny" title="玩家只看得到自己角色看得见的地方，墙和关着的门挡视线、窗不挡；看过的地方变暗留着">
            <input type="checkbox" checked={!!map.vision?.on} onChange={(e) => {
              const on = e.target.checked;
              combat.patchMap((m) => { m.vision = { ...(m.vision ?? {}), on }; });
              void combat.map({ action: 'vision', on });
            }} /> 按视线遮挡
          </label>
          {map.vision?.on && (
            <>
              <label className="map-opts-row tiny">
                <input type="checkbox" checked={visPreview} onChange={(e) => setVisPreview(e.target.checked)} /> 用队伍的视线预览
              </label>
              <div className="map-opts-row">
                <button className="btn ghost sm" onClick={() => {
                  if (!confirm('清掉所有人「看过的地方」？玩家那边会重新变黑，只剩现在看得见的。')) return;
                  combat.patchMap((m) => { m.vision = { on: true, epoch: (m.vision?.epoch ?? 0) + 1 }; });
                  void combat.map({ action: 'vision', reset: true });
                }}>重置探索记录</button>
              </div>
              <div className="tiny muted">开着时，「能不能看见」按墙自动判断，不再问；目盲、隐形的照旧问。</div>
            </>
          )}
          <div className="map-opts-head" style={{ marginTop: 6 }}><b>掩护</b></div>
          <label className="map-opts-row tiny" title="攻击和敏捷豁免按墙、门、窗和中间的生物自动给半身（+2）、四分之三（+5）或全身掩护（打不到）">
            <input type="checkbox" checked={!!map.cover} onChange={(e) => {
              const on = e.target.checked;
              combat.patchMap((m) => { m.cover = on; });
              void combat.map({ action: 'cover', on });
            }} /> 自动算掩护
          </label>
        </ToolPanel>
      )}
      {tool === 'terrain' && dm && (
        <ToolPanel title={TOOL_TITLE.terrain} hint="按住拖动刷格子。所有人可见，走进去每格多花 5 尺；可以撤销。">
          <div className="map-opts-row">
            <button className={'btn sm' + (roughAdd ? ' on' : '')} onClick={() => setRoughAdd(true)}>刷上</button>
            <button className={'btn sm' + (!roughAdd ? ' on' : '')} onClick={() => setRoughAdd(false)}>擦掉</button>
          </div>
          <div className="map-opts-row">
            <span className="lbl">笔刷</span>
            {FOG_SIZES.map((n) => <button key={n} className={'btn sm' + (n === roughSize ? ' on' : '')} onClick={() => setRoughSize(n)} title={`笔刷 ${n}×${n} 格`}>{n} 格</button>)}
          </div>
          <div className="map-opts-row">
            <button className="btn ghost sm danger" disabled={!st.terrain?.difficult.length} onClick={() => {
              if (!confirm('擦掉地图上所有的困难地形？')) return;
              combat.dispatch({ type: 'setTerrain', clear: true });
            }}>全部擦掉</button>
          </div>
        </ToolPanel>
      )}
      {tool === 'wall' && dm && (
        <ToolPanel title={TOOL_TITLE.wall} hint={wallDel
          ? '点击要删的那一段。'
          : '在格子的角上逐点点击，连成一段段墙；点回起点、同一点点两下、右键或 Esc 结束。按住 Alt 不吸附格角。墙、关着的门、窗都挡住移动；矮墙不挡移动和视线，只给后面的人半身掩护。切到移动工具点门开关，按住 Shift 点门上锁。'}>
          <div className="map-opts-row">
            {(['wall', 'door', 'window', 'low'] as WallKind[]).map((k) => (
              <button key={k} className={'btn sm' + (!wallDel && wallKind === k ? ' on' : '')} onClick={() => { setWallKind(k); setWallDel(false); }}>{WALL_CN[k]}</button>
            ))}
            <button className={'btn sm' + (wallDel ? ' on' : '')} onClick={() => { setWallDel(true); setChain(null); }}>删除</button>
          </div>
          <div className="map-opts-row">
            <button className="btn ghost sm danger" disabled={!Object.keys(st.walls ?? {}).length} onClick={() => {
              if (!confirm('删掉地图上所有的墙、门、窗？')) return;
              setChain(null);
              combat.dispatch({ type: 'setWalls', clear: true });
            }}>全部删掉</button>
          </div>
        </ToolPanel>
      )}
      {tool === 'light' && dm && (
        <ToolPanel title={TOOL_TITLE.light} hint={lightDel ? '点击要删的光源。' : '选一种光源，点地图放在格子中间（按住 Alt 不吸附）。角色身上带的光源在棋子的右键菜单里设置。'}>
          <div className="map-opts-row">
            <span className="lbl">环境</span>
            {(['bright', 'dim', 'dark'] as const).map((a) => (
              <button key={a} className={'btn sm' + ((map.light?.ambient ?? 'bright') === a ? ' on' : '')} onClick={() => {
                combat.patchMap((m) => { m.light = { ...(m.light ?? {}), ambient: a }; });
                void combat.map({ action: 'light', ambient: a });
              }}>{LIGHT_CN[a]}</button>
            ))}
          </div>
          <div className="map-opts-row" style={{ flexWrap: 'wrap' }}>
            {LIGHT_PRESETS.map((pr, i) => (
              <button key={pr.name} className={'btn sm' + (!lightDel && lightPick === i ? ' on' : '')} title={`明亮 ${pr.bright} 尺，再往外微光 ${pr.dim} 尺`}
                onClick={() => { setLightPick(i); setLightDel(false); }}>{pr.name}</button>
            ))}
            <button className={'btn sm' + (lightDel ? ' on' : '')} onClick={() => setLightDel(true)}>删除</button>
          </div>
          <div className="map-opts-row">
            <button className="btn ghost sm danger" disabled={!Object.values(map.light?.sources ?? {}).some((l) => !l.on)} onClick={() => {
              if (!confirm('删掉地图上摆的所有光源？（角色身上带的不删）')) return;
              combat.patchMap((m) => { for (const [id, l] of Object.entries(m.light?.sources ?? {})) if (!l.on) delete m.light!.sources![id]; });
              void combat.map({ action: 'light', delAll: true });
            }}>删掉所有光源</button>
          </div>
          {map.fog?.on && (
            <div className="map-opts-row" style={{ flexWrap: 'wrap', gap: 4 }}>
              <span className="tiny dangerline" style={{ padding: '2px 6px' }}>当前同时开启了「战争迷雾」，未手动揭开的区域会保持全黑，光源无法穿透战争迷雾。</span>
              <button className="btn ghost sm" onClick={() => {
                combat.patchMap((m) => { m.fog = { on: false, open: m.fog?.open ?? [] }; });
                void combat.map({ action: 'fog', on: false });
              }}>关闭战争迷雾（仅用视线与光照）</button>
            </div>
          )}
          <div className="tiny muted">
            {map.vision?.on
              ? '黑暗里要有光或黑暗视觉才看得见；魔法黑暗用「形状 → 区域」画，光照选「魔法黑暗」。'
              : '光照要在「迷雾」里勾上「按视线遮挡」后才生效。'}
          </div>
        </ToolPanel>
      )}
      {tool === 'bg' && dm && (
        <ToolPanel title={TOOL_TITLE.bg}>
          <BgBar
            map={map} sel={selBgRef.current} onSel={setSelBg}
            center={() => { const el = box.current!; return { x: (el.clientWidth / 2 - view.x) / view.k, y: (el.clientHeight / 2 - view.y) / view.k }; }}
          />
        </ToolPanel>
      )}
      {setup && dm && <ToolPanel title="网格" onClose={() => setSetup(false)}><MapSetup map={map} /></ToolPanel>}
      {offMap.length > 0 && (
        <div className="hud map-bar">
          <span className="tiny faint">未放置：</span>
          {offMap.map((id) => (
            <button key={id} className={'btn sm' + (placing === id ? ' on' : '')} onClick={() => setPlacing(placing === id ? null : id)}>{name(id)}</button>
          ))}
          {placing && <span className="tiny">点击网格放置「{name(placing)}」</span>}
        </div>
      )}
      </div>
      <div
        ref={box}
        className={'map-box tool-' + (placing ? 'place' : ui.aim ? 'aim' : tool === 'shape' ? 'measure' : tool) + (drag?.kind === 'pan' ? ' panning' : '')}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onPointerLeave={() => { if (areaAim && !fixed) setPt(null); }}
        onContextMenu={(e) => { e.preventDefault(); if (chain) setChain(null); }}
        onDoubleClick={onDbl}
      >
        <svg width="100%" height="100%">
          <defs>
            <pattern id="map-rough-hatch" patternUnits="userSpaceOnUse" width={g / 4} height={g / 4} patternTransform="rotate(45)">
              <line x1="0" y1="0" x2="0" y2={g / 4} className="map-rough-line" strokeWidth={g / 20} />
            </pattern>
          </defs>
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            <rect x={map.grid.ox} y={map.grid.oy} width={map.grid.cols * g} height={map.grid.rows * g} className="map-paper" style={map.grid.paper ? { fill: map.grid.paper } : undefined} />
            {bgs.map((im) => {
              const r = bgOf(im);
              return (
                <image
                  key={im.id} data-bg={im.id} href={bgUrl(im.id)} x={r.x} y={r.y} width={r.w} height={r.h} preserveAspectRatio="none"
                  className="map-bg" style={{ pointerEvents: tool === 'bg' && !placing && !ui.aim && !ui.tp ? 'auto' : 'none' }}
                  onPointerDown={(e) => bgDown(e, im.id, null)}
                />
              );
            })}
            {gridLines}
            <StrokesLayer strokes={strokeViews} erasingIds={erasingIds} eraseMode={tool === 'erase'} />
            {zoneGeoms.map(({ z, pathD, tplD, lb }) => {
              const movable = zoneMovable(z);
              return (
                <g key={z.id} className={'map-zone' + (z.difficult ? ' rough' : '') + (drag?.kind === 'zoneMove' && drag.id === z.id ? ' moving' : '')}
                  transform={drag?.kind === 'zoneMove' && drag.id === z.id ? `translate(${drag.d.x * g} ${drag.d.y * g})` : undefined}>
                  <path d={pathD} className="zcells"
                    style={tool === 'move' && movable ? { pointerEvents: 'fill', cursor: 'move' } : undefined}
                    onPointerDown={(e) => zoneDown(e, z.id)} onContextMenu={(e) => zoneMenu(e, z.id)}>
                    {movable && <title>{`${z.name}：拖动挪位置${dm ? '，右键编辑' : '，右键撤掉'}`}</title>}
                  </path>
                  {tplD && <path d={tplD} className="zline" strokeWidth={2 / view.k} strokeDasharray={`${8 / view.k} ${4 / view.k}`} />}
                  <text className={'map-dist zname' + (dm ? ' del' : '')} fontSize={13 / view.k} x={lb.x} y={lb.y - 16 / view.k}
                    style={{ pointerEvents: dm ? 'auto' : 'none' }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => { if (dm && confirm(`删除区域「${z.name}」？`)) combat.dispatch({ type: 'removeZone', id: z.id }); }}>
                    {z.name}{z.difficult ? '（困难地形）' : ''}{dm && <title>点击删除</title>}
                  </text>
                </g>
              );
            })}
            <WallsLayer
              walls={st.walls} ox={map.grid.ox} oy={map.grid.oy} g={g}
              canClickDoor={tool === 'move' && !placing && !ui.aim && !ui.tp}
              dm={dm} wallDelMode={tool === 'wall' && wallDel}
              knownDoorIds={knownDoorIds} onDoorClick={onDoorClickStable}
            />
            {tool === 'wall' && dm && !wallDel && corner && (
              <g className={`map-wall preview ${wallKind}`}>
                {chain && (
                  <line x1={map.grid.ox + chain.at.x * g} y1={map.grid.oy + chain.at.y * g} x2={map.grid.ox + corner.x * g} y2={map.grid.oy + corner.y * g}
                    className="wl" strokeWidth={g * 0.12} strokeDasharray={`${g * 0.2} ${g * 0.12}`} />
                )}
                <circle cx={map.grid.ox + corner.x * g} cy={map.grid.oy + corner.y * g} r={g * 0.1} className="dot" />
              </g>
            )}
            {threats.map((t) => (
              <rect key={'th' + t.id} className="map-threat" x={map.grid.ox + t.x * g} y={map.grid.oy + t.y * g} width={t.w * g} height={t.w * g}
                strokeWidth={2 / view.k} strokeDasharray={`${6 / view.k} ${4 / view.k}`}><title>{name(t.id)} 的触及范围（离开将引发借机攻击）</title></rect>
            ))}
            {(map.shapes ?? []).map((x) => {
              const liveDrag = (drag?.kind === 'shapeMove' || drag?.kind === 'shapeRot') && drag.id === x.id;
              const tpl = liveDrag ? tplOf(x) : x.tpl;
              const geom = liveDrag ? null : staticShapeGeoms.get(x.id);
              const cellsD = geom ? geom.cellsD : cellsPath(coveredCells(tpl, map.grid), map.grid);
              const outlineD = geom ? geom.outlineD : tplPath(tpl);
              const lb = geom ? geom.lb : tplLabel(tpl, g);
              const mine = dm || x.by === remote.me;
              return (
                <g key={x.id} className={'map-shape' + (drag?.kind === 'erase' && drag.ids.has(x.id) ? ' erasing' : '') + (selShape === x.id ? ' sel' : '') + (mine && tool === 'move' ? ' mine' : '')}>
                  <path d={cellsD} fill={x.color} fillOpacity={0.16} className="cells" />
                  <path d={outlineD} data-shape={x.id} fill={x.color} fillOpacity={0.14} stroke={x.color} strokeWidth={(selShape === x.id ? 3 : 2) / view.k}
                    onPointerDown={(e) => shapeDown(e, x.id, x.by)}
                    style={{ pointerEvents: tool === 'erase' || (tool === 'move' && !ui.aim && !placing) ? 'visiblePainted' : 'none' }} />
                  <OriginDot t={tpl} k={view.k} color={x.color} />
                  <text className="map-dist" fontSize={12 / view.k} x={lb.x} y={lb.y}>{lb.text}</text>
                  {selShape === x.id && mine && tool === 'move' && 'dir' in tpl && (
                    <circle className="rot-handle" cx={tpl.x + tpl.len * Math.cos(tpl.dir)} cy={tpl.y + tpl.len * Math.sin(tpl.dir)} r={7 / view.k}
                      strokeWidth={2 / view.k} onPointerDown={(e) => rotDown(e, x.id, tpl.dir)}><title>拖动旋转</title></circle>
                  )}
                </g>
              );
            })}
            {drag?.kind === 'shape' && (() => {
              const t = shapeTpl(drag.from, drag.to);
              if (!t) return null;
              const lb = tplLabel(t, g);
              return (
                <g className="map-shape">
                  <path d={cellsPath(coveredCells(t, map.grid), map.grid)} fill={color} fillOpacity={0.16} className="cells" />
                  <path d={tplPath(t)} fill={color} fillOpacity={0.14} stroke={color} strokeWidth={2 / view.k} strokeDasharray={`${6 / view.k} ${4 / view.k}`} />
                  <OriginDot t={t} k={view.k} color={color} />
                  <text className="map-dist" fontSize={14 / view.k} x={lb.x} y={lb.y}>{lb.text}</text>
                </g>
              );
            })()}
            {trailGeom && (
              <g className="map-trail">
                <polyline points={trailGeom.pts} fill="none" strokeWidth={3 / view.k} strokeDasharray={`${2 / view.k} ${6 / view.k}`} strokeLinecap="round" />
                <text className="map-dist" fontSize={12 / view.k} x={trailGeom.lx} y={trailGeom.ly - 4 / view.k}>本回合 {trailGeom.ft} 尺</text>
              </g>
            )}
            {drag?.kind === 'pen' && <polyline points={drag.pts.join(' ')} fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />}
            {roughPath && <path d={roughPath} className="map-rough" fill="url(#map-rough-hatch)" />}
            {fogPath && <path d={fogPath} fillRule="evenodd" className={'map-fog' + (dm ? ' dm' : '')} />}
            {visionOn && (
              <VisionMaskLayer
                ox={map.grid.ox} oy={map.grid.oy} g={g} visBounds={visBounds}
                lit={lit} visPolyPaths={visPolyPaths} visPath={visPath}
                exploredPath={exploredPath} tonePaths={tonePaths} dm={dm}
              />
            )}
            {dmShade && (
              <g className="map-shade">
                {dmShade.dark && <path d={dmShade.dark} className="dark" />}
                {dmShade.dim && <path d={dmShade.dim} className="dim" />}
              </g>
            )}
            {dm && tool === 'light' && Object.entries(map.light?.sources ?? {}).map(([id, l]) => {
              const c = lightCenter(l, allPos);
              if (!c) return null;
              const cx = map.grid.ox + c.x * g, cy = map.grid.oy + c.y * g;
              return (
                <g key={id} className={'map-light' + (lightDel && !l.on ? ' del' : '')}>
                  <circle cx={cx} cy={cy} r={((l.bright + l.dim) / 5) * g} className="dim" strokeWidth={1.5 / view.k} />
                  <circle cx={cx} cy={cy} r={(l.bright / 5) * g} className="bright" strokeWidth={1.5 / view.k} />
                  {!l.on && <circle cx={cx} cy={cy} r={g * 0.16} className="dot" />}
                  {!l.on && l.name && <text x={cx} y={cy - g * 0.26} fontSize={11 / view.k}>{l.name}</text>}
                </g>
              );
            })}
            {tokens.map(([id, t]) => {
              const c = st.combatants[id];
              const v = s.view(id);
              const at = moving?.id === id ? (moveRoute?.blocked ? moving.from : moving.at) : t;
              const n = footprint(v.size);
              const r = (n * g) / 2;
              const bodyR = r * 0.86;
              const av = avatarOf(s, ui, id);
              const wound = c.live.dead ? '死亡' : woundOf(c.live.hp, v.hpMax);
              const woundCls = c.live.dead ? 'dead' : c.live.hp <= 0 ? 'down' : c.live.hp >= v.hpMax ? 'full' : c.live.hp * 2 <= v.hpMax ? 'bloodied' : 'hurt';
              const conc = concOf[id];
              const down = !c.live.dead && c.live.hp <= 0;
              const prone = !c.live.dead && (proneOf[id] || down);
              const effs = rawEffOf[id] ?? [];
              const firstTerm = effs.map((e) => {
                const lb = effectLabel(e.name);
                return lb.cond ? { kind: 'condition', name: lb.cond } : termOfEffect(e);
              }).find(Boolean);
              const tipParts = [
                t.z ? `离地 ${t.z} 尺` : '',
                conc ? `专注·${conc.name}` : '',
                down && !proneOf[id] ? (c.live.stable ? '倒地（稳定）' : '倒地（濒死）') : '',
                ...(effOf[id] ?? []),
              ].filter(Boolean);
              const multi = (ui.manySel ?? []).includes(id);
    const cls = ['token', c.side === 'party' ? 'party' : c.side === 'enemy' ? 'enemy' : 'other', (id === ui.selected || multi) && 'sel', id === current && 'turn',
                ui.targets.includes(id) && 'tgt', c.live.dead && 'dead', prone && 'prone', conc && 'conc', remote.hidden.includes(id) && 'hid', combat.canControl(id) && 'mine'].filter(Boolean).join(' ');
              return (
                <g
                  key={id} data-token={id} className={cls}
                  transform={`translate(${map.grid.ox + at.x * g + r} ${map.grid.oy + at.y * g + r})`}
                  onPointerDown={(e) => tokenDown(e, id)}
                  onContextMenu={(e) => tokenMenu(e, id, ui)}
                >
                  <title>{c.name}（{wound}）{tipParts.length ? `：${tipParts.join('、')}` : ''}</title>
                  {(id === ui.selected || multi) && <circle className="ring-sel" r={bodyR + 5} />}
                  {ui.targets.includes(id) && <circle className="ring-tgt" r={bodyR + (id === ui.selected ? 10 : 5)} />}
                  {conc && <circle className="ring-conc" r={bodyR + 2.5} />}
                  {av && (
                    <>
                      <clipPath id={`tok-clip-${id}`}><circle r={bodyR} /></clipPath>
                      <image
                        href={av} x={-bodyR} y={-bodyR} width={bodyR * 2} height={bodyR * 2}
                        preserveAspectRatio="xMidYMid slice" clipPath={`url(#tok-clip-${id})`}
                        style={{ pointerEvents: 'none' }}
                      />
                    </>
                  )}
                  <circle className="body" r={bodyR} style={av ? { fill: 'transparent' } : undefined} />{/* 透明而不是 none：none 的圆里面接不到点击，点在立绘上就选不中 */}
                  {!av && <text dy="0.35em" fontSize={Math.max(10 / view.k, r * 0.62)}>{c.name.slice(0, n > 1 ? 4 : 2)}</text>}
                  <text className={'tok-hp ' + woundCls} y={bodyR + Math.max(10 / view.k, r * 0.34)} fontSize={Math.max(9.5 / view.k, r * 0.32)}>{wound}</text>
                  {prone && (
                    <g
                      className="prone-badge"
                      transform={`translate(${-r * 0.62} ${-r * 0.62})`}
                      onMouseEnter={(ev) => hoverTerm({ kind: 'condition', name: down && !proneOf[id] ? '昏迷' : '倒地' }, ev.currentTarget)}
                      onMouseLeave={leaveTerm}
                    >
                      <title>{down ? (c.live.stable ? '倒地（稳定）' : '倒地（濒死）') : '倒地'}</title>
                      <circle r={Math.max(7 / view.k, r * 0.28)} />
                      <text dy="0.35em" fontSize={Math.max(9 / view.k, r * 0.28)}>倒</text>
                    </g>
                  )}
                  {conc && (
                    <g
                      className="conc-badge"
                      transform={`translate(${-r * 0.62} ${r * 0.62})`}
                      onMouseEnter={(ev) => hoverTerm(termOfEffect(conc), ev.currentTarget)}
                      onMouseLeave={leaveTerm}
                    >
                      <title>专注：{conc.name}</title>
                      <circle r={Math.max(7 / view.k, r * 0.28)} />
                      <text dy="0.35em" fontSize={Math.max(9 / view.k, r * 0.28)}>专</text>
                    </g>
                  )}
                  {effOf[id]?.length > 0 && (
                    <g
                      className="eff-badge"
                      transform={`translate(${r * 0.62} ${r * 0.62})`}
                      onMouseEnter={(ev) => hoverTerm(firstTerm, ev.currentTarget)}
                      onMouseLeave={leaveTerm}
                    >
                      <title>{effOf[id].join('、')}</title>
                      <circle r={Math.max(7 / view.k, r * 0.28)} />
                      <text dy="0.35em" fontSize={Math.max(9 / view.k, r * 0.3)}>{effOf[id].length}</text>
                    </g>
                  )}
                  {/* 离地高度：棋子上方一个小标签（↑ 飞着 / ↓ 在地下） */}
                  {!!t.z && (
                    <text className="elev-badge" y={-bodyR - Math.max(4 / view.k, r * 0.08)} fontSize={Math.max(10 / view.k, r * 0.3)}>
                      {t.z > 0 ? '↑' : '↓'}{Math.abs(t.z)} 尺
                    </text>
                  )}
                  {aimed[id] && (
                    <g className="aim-badge" transform={`translate(${r * 0.62} ${-r * 0.62})`}>
                      <circle r={Math.max(7 / view.k, r * 0.3)} />
                      <text dy="0.35em" fontSize={Math.max(9 / view.k, r * 0.32)}>{aimed[id] > 1 ? aimed[id] : '✓'}</text>
                    </g>
                  )}
                </g>
              );
            })}
            {moving && (() => {
              // 从哪来：原位置的中心 → 现在的中心
              const half = (moving.n * g) / 2;
              const c = (p: { x: number; y: number }) => ({ x: map.grid.ox + p.x * g + half, y: map.grid.oy + p.y * g + half });
              const a = c(moving.from);
              // 绕墙的话画真走的路
              const pts = (moveRoute?.routed ? moveRoute.path : [moving.from, moving.at]).map((p) => { const q = c(p); return `${q.x},${q.y}`; }).join(' ');
              return (
                <g className={'map-measure' + (moveRoute?.blocked ? ' blocked' : '')}>
                  <circle cx={a.x} cy={a.y} r={half * 0.86} className="map-ghost" />
                  <polyline points={pts} fill="none" strokeWidth={3 / view.k} strokeDasharray={`${8 / view.k} ${5 / view.k}`} />
                </g>
              );
            })()}
            {moving && (
              <text
                className="map-dist" fontSize={14 / view.k}
                x={map.grid.ox + (moving.at.x + moving.n / 2) * g} y={map.grid.oy + moving.at.y * g - 6 / view.k}
              >{(() => {
                // 回合中轮到的人：顺便显示还剩多少移动
                // 困难地形多花的（和引擎扣的算法一样；无视困难地形的效应这里不管，以引擎为准）
                if (moveRoute?.blocked) return '有墙挡着，过不去';
                const route = moveRoute?.routed ? moveRoute.path : null;
                const extra = difficultExtra(st.zones, route ?? lineCells(moving.from, moving.at), moving.n, st.terrain);
                const ft = (route ? pathFeet(route, diagonal) : gridFeet(moving.at.x - moving.from.x, moving.at.y - moving.from.y, diagonal)) + extra;
                const rough = extra ? `（困难地形 +${extra}）` : '';
                const left = moving.id === current ? st.combatants[moving.id]?.economy.move : undefined;
                // 能力给的免费移动（灵感织衣、推击剑舞）：这个回合内有效，先花它
                const fm = st.combatants[moving.id]?.freeMove;
                const free = fm && fm.at === `${st.round ?? 0}:${st.turnIndex}` ? `（${fm.label}免费 ${fm.ft} 尺）` : '';
                return left != null ? `${ft}${rough} / 剩 ${left} 尺${free}` : `${ft}${rough} 尺${free}`;
              })()}</text>
            )}
            {drag?.kind === 'measure' && (() => {
              const cx = (c: { x: number }) => map.grid.ox + (c.x + 0.5) * g;
              const cy = (c: { y: number }) => map.grid.oy + (c.y + 0.5) * g;
              const all = [...drag.pts, drag.to];
              const last = drag.pts[drag.pts.length - 1];
              return (
                <g className="map-measure">
                  <polyline points={all.map((c) => `${cx(c)},${cy(c)}`).join(' ')} fill="none" strokeWidth={3 / view.k} strokeDasharray={`${8 / view.k} ${5 / view.k}`} />
                  {drag.pts.map((c, i) => <circle key={i} cx={cx(c)} cy={cy(c)} r={5 / view.k} />)}
                  <text className="map-dist" fontSize={16 / view.k} x={cx(drag.to)} y={cy(drag.to) - g * 0.6}>
                    {pathFeet(all, diagonal)} 尺{drag.pts.length > 1 ? `（${gridFeet(drag.to.x - last.x, drag.to.y - last.y, diagonal)}）` : ''}
                  </text>
                </g>
              );
            })()}
            {areaAim && (() => {
              const t = fixed ?? (pt ? tplAt(pt) : null);
              if (!t) return null;
              const bad = !fixed && outOfRange(t);
              const d = originFeet(t);
              const lb = tplLabel(t, g);
              return (
                <g className={'map-aoe' + (fixed ? ' fixed' : '') + (bad ? ' bad' : '')}>
                  <path d={cellsPath(coveredCells(t, map.grid), map.grid)} className="cells" />
                  <path d={tplPath(t)} strokeWidth={2 / view.k} />
                  <OriginDot t={t} k={view.k} />
                  <text className="map-dist" fontSize={13 / view.k} x={lb.x} y={lb.y}>{lb.text}{d != null ? ` · 距你 ${d} 尺` : ''}</text>
                </g>
              );
            })()}
            {remote.pings.map((p) => {
              const life = PING_LIFE[p.kind];
              const style = { animationDuration: `${life}ms` };
              if (p.kind === 'point') {
                return (
                  <g key={p.id} className="map-ping" style={style} transform={`translate(${p.x} ${p.y})`}>
                    <circle className="wave" r={g * 0.9} strokeWidth={3 / view.k} />
                    <circle r={5 / view.k} />
                    <text className="map-dist" fontSize={12 / view.k} y={-g * 0.6}>{p.byName}</text>
                  </g>
                );
              }
              const cx = (c: { x: number }) => map.grid.ox + (c.x + 0.5) * g;
              const cy = (c: { y: number }) => map.grid.oy + (c.y + 0.5) * g;
              const end = p.cells[p.cells.length - 1];
              return (
                <g key={p.id} className="map-ping measure" style={style}>
                  <polyline points={p.cells.map((c) => `${cx(c)},${cy(c)}`).join(' ')} fill="none" strokeWidth={3 / view.k} strokeDasharray={`${8 / view.k} ${5 / view.k}`} />
                  {p.cells.slice(0, -1).map((c, i) => <circle key={i} cx={cx(c)} cy={cy(c)} r={5 / view.k} />)}
                  <text className="map-dist" fontSize={14 / view.k} x={cx(end)} y={cy(end) - g * 0.6}>{p.byName}：{pathFeet(p.cells, diagonal)} 尺</text>
                </g>
              );
            })}
            {selBgRect && (
              <g className="map-bg-sel">
                <rect x={selBgRect.x} y={selBgRect.y} width={selBgRect.w} height={selBgRect.h} strokeWidth={2 / view.k} strokeDasharray={`${8 / view.k} ${4 / view.k}`} />
                {CORNERS.map(([sx, sy], i) => (
                  <rect
                    key={i} className={'bg-handle ' + (sx === sy ? 'nwse' : 'nesw')}
                    x={selBgRect.x + (sx > 0 ? selBgRect.w : 0) - 6 / view.k} y={selBgRect.y + (sy > 0 ? selBgRect.h : 0) - 6 / view.k}
                    width={12 / view.k} height={12 / view.k} strokeWidth={2 / view.k}
                    onPointerDown={(e) => bgDown(e, selBgRef.current!, i)}
                  ><title>拖动缩放（按住 Shift 自由调整比例）</title></rect>
                ))}
              </g>
            )}
          </g>
        </svg>
      </div>
    </div>
  );
}

/** 改一张底图（先在本地生效，再发给服务器） */
function setBg(id: string, p: Partial<Rect> & { layer?: 'top' | 'bottom' | 'up' | 'down' }) {
  combat.patchMap((m) => {
    const list = m.bgs ?? [];
    const i = list.findIndex((x) => x.id === id);
    if (i < 0) return;
    const { layer, ...r } = p;
    const im = { ...list[i], ...r };
    const next = list.filter((_, j) => j !== i);
    const last = next.length;
    const to = layer === 'top' ? last : layer === 'bottom' ? 0 : layer === 'up' ? Math.min(last, i + 1) : layer === 'down' ? Math.max(0, i - 1) : i;
    next.splice(to, 0, im);
    m.bgs = next;
  });
  void combat.map({ action: 'bgSet', id, ...p });
}
function delBg(id: string) {
  combat.patchMap((m) => { m.bgs = (m.bgs ?? []).filter((x) => x.id !== id); });
  void combat.map({ action: 'bgDel', id });
}

/** 读一张图：太大的缩到 4096 以内，转成 webp（不支持就 jpg），基本都在 2MB 以下 */
async function readImage(file: File): Promise<{ dataUrl: string; w: number; h: number }> {
  const img = await createImageBitmap(file);
  const k = Math.min(1, MAX_IMG / Math.max(img.width, img.height));
  const w = Math.round(img.width * k), h = Math.round(img.height * k);
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  cv.getContext('2d')!.drawImage(img, 0, 0, w, h);
  let dataUrl = cv.toDataURL('image/webp', 0.85);
  if (!dataUrl.startsWith('data:image/webp')) dataUrl = cv.toDataURL('image/jpeg', 0.85);
  if (dataUrl.length > 7.5 * 1024 * 1024) throw new Error('图片体积过大，请更换较小的图片。');
  return { dataUrl, w, h };
}

/** DM 的底图工具条：上传（可以一次选好几张）、选中的那张调大小 / 上下层 / 删除 */
function BgBar({ map, sel, onSel, center }: { map: MapState; sel: string | null; onSel: (id: string | null) => void; center: () => { x: number; y: number } }) {
  const [busy, setBusy] = useState(0);
  const gr = map.grid;
  const bgs = map.bgs ?? [];
  const im = sel ? bgs.find((x) => x.id === sel) ?? null : null;
  const gridW = gr.cols * gr.size, gridH = gr.rows * gr.size;
  const upload = async (files: File[]) => {
    const c = center();
    for (const [i, file] of files.entries()) {
      setBusy(files.length - i);
      try {
        const { dataUrl, w, h } = await readImage(file);
        // 放在屏幕正中（好几张就错开一点）；比地图大的按比例缩到放得进地图
        const k = Math.min(1, gridW / w, gridH / h);
        const dw = Math.round(w * k), dh = Math.round(h * k);
        const off = i * gr.size;
        const ok = await combat.map({ action: 'bgAdd', dataUrl, x: Math.round(c.x - dw / 2 + off), y: Math.round(c.y - dh / 2 + off), w: dw, h: dh });
        if (!ok) break;
      } catch (e) {
        combat.toast(`无法读取「${file.name}」：${(e as Error).message}`);
      }
    }
    setBusy(0);
  };
  const fitIn = (r: Rect) => {
    // 按比例放进地图，居中
    const k = Math.min(gridW / r.w, gridH / r.h);
    const w = Math.round(r.w * k), h = Math.round(r.h * k);
    return { x: Math.round(gr.ox + (gridW - w) / 2), y: Math.round(gr.oy + (gridH - h) / 2), w, h };
  };
  return (
    <div className="map-opts-row">
      <label className="btn sm" title="支持多选图片，新底图将置于当前视图中心">
        {busy ? `上传中…（还剩 ${busy} 张）` : '上传底图'}
        <input type="file" accept="image/*" multiple hidden disabled={!!busy} onChange={(e) => { const fs = [...(e.target.files ?? [])]; e.target.value = ''; if (fs.length) void upload(fs); }} />
      </label>
      {im ? (
        <>
          <label className="row tiny" style={{ gap: 4 }} title="显示大小（世界像素，一格 = 格子大小）">
            宽<NumInput min={4} max={40000} value={im.w} onChange={(n) => setBg(im.id, { w: n })} />
            高<NumInput min={4} max={40000} value={im.h} onChange={(n) => setBg(im.id, { h: n })} />
            <span className="faint">≈ {(im.w / gr.size).toFixed(1)} × {(im.h / gr.size).toFixed(1)} 格</span>
          </label>
          <button className="btn sm" onClick={() => setBg(im.id, fitIn(im))} title="按比例缩放并居中适应地图尺寸">放进地图</button>
          <button
            className="btn sm" title="自动调整地图网格数量以匹配该底图尺寸"
            onClick={() => {
              setBg(im.id, { x: gr.ox, y: gr.oy });
              void combat.map({ action: 'grid', ...gr, cols: Math.min(200, Math.max(1, Math.ceil(im.w / gr.size))), rows: Math.min(200, Math.max(1, Math.ceil(im.h / gr.size))) });
            }}
          >网格匹配底图</button>
          <button className="btn ghost sm" onClick={() => setBg(im.id, { layer: 'up' })} title="上移一层">上移一层</button>
          <button className="btn ghost sm" onClick={() => setBg(im.id, { layer: 'down' })} title="下移一层">下移一层</button>
          <button className="btn ghost sm danger" onClick={() => { if (confirm('删除该底图？')) { delBg(im.id); onSel(null); } }}>删除</button>
        </>
      ) : (
        <span className="tiny faint">{bgs.length ? `当前共 ${bgs.length} 张底图。点击选中后可拖动移动（Shift 吸附格线）、拖拽四角缩放（Shift 自由比例）或按 Delete 删除。` : '暂无底图，上传的图片将显示在网格下方。'}</span>
      )}
    </div>
  );
}

/** DM：地图大小、对齐格子 */
function MapSetup({ map }: { map: MapState }) {
  const gr = map.grid;
  const put = (p: Partial<MapState['grid']>) => void combat.map({ action: 'grid', ...gr, ...p });
  return (
    <>
      <label className="row tiny" style={{ gap: 4 }}>大小<NumInput min={1} max={200} value={gr.cols} onChange={(n) => put({ cols: n })} />×<NumInput min={1} max={200} value={gr.rows} onChange={(n) => put({ rows: n })} />格</label>
      <label className="row tiny" style={{ gap: 4 }}>一格<NumInput min={8} max={400} value={gr.size} onChange={(n) => put({ size: n })} />像素</label>
      <label className="row tiny" style={{ gap: 4 }}>偏移<NumInput min={-400} max={400} value={gr.ox} onChange={(n) => put({ ox: n })} /><NumInput min={-400} max={400} value={gr.oy} onChange={(n) => put({ oy: n })} /></label>
      <HexInput label="底色" value={gr.paper} onChange={(v) => put({ paper: v })} />
      <HexInput label="格线" value={gr.line} onChange={(v) => put({ line: v })} />
      <label className="row tiny" style={{ gap: 4 }} title="设置形状与范围法术覆盖格子的判定方式">
        范围判定
        <select value={gr.cover ?? 'center'} onChange={(e) => put({ cover: e.target.value as 'center' | 'corners' })}>
          <option value="center">格子中心</option>
          <option value="corners">中心或内框四角</option>
        </select>
        {gr.cover === 'corners' && <><NumInput min={10} max={100} value={Math.round((gr.coverK ?? 0.75) * 100)} onChange={(n) => put({ coverK: n / 100 })} />%</>}
      </label>
      <label className="row tiny" style={{ gap: 4 }}><input type="checkbox" checked={gr.show} onChange={(e) => put({ show: e.target.checked })} />显示格子</label>
      <label className="row tiny" style={{ gap: 4 }} title="棋子可以停在任意位置，移动和距离按直线量（取整到尺）；生物之间的距离取整到 5 尺。区域、困难地形仍按格子算。关掉时棋子吸回最近的格子">
        <input type="checkbox" checked={!!gr.free} onChange={(e) => put({ free: e.target.checked })} />自由移动（不吸附格子）
      </label>
      <label className="row tiny" style={{ gap: 4, opacity: gr.free ? 0.5 : 1 }}>
        斜向移动
        <select disabled={!!gr.free} value={gr.diagonal ?? '5'} onChange={(e) => put({ diagonal: e.target.value as '5' | '5-10-5' })}>
          <option value="5">每格 5 尺（2024 规则）</option>
          <option value="5-10-5">交替 5 / 10 尺</option>
        </select>
      </label>
    </>
  );
}

const MY_COLOR = 'dnd2024-engine:map:color';
/** 画笔 / 形状的颜色：固定的几个色块，最后那个彩圈点开是浏览器的调色盘，任意挑（挑过的记在本机，下次还在） */
function ColorPick({ color, onChange }: { color: string; onChange: (c: string) => void }) {
  const [mine, setMine] = useState(() => { try { return localStorage.getItem(MY_COLOR) || '#8e44ad'; } catch { return '#8e44ad'; } });
  const custom = !COLORS.includes(color);
  const pick = (c: string) => {
    setMine(c);
    try { localStorage.setItem(MY_COLOR, c); } catch { /* 无所谓 */ }
    onChange(c);
  };
  return (
    <>
      {COLORS.map((c) => <button key={c} className={'swatch' + (c === color ? ' on' : '')} style={{ background: c }} onClick={() => onChange(c)} aria-label={`颜色 ${c}`} />)}
      <label className={'swatch custom' + (custom ? ' on' : '')} title="自定义颜色">
        <i style={{ background: custom ? color : mine }} />
        <input type="color" value={custom ? color : mine} aria-label="自选颜色" onClick={() => { if (!custom) onChange(mine); }} onChange={(e) => pick(e.target.value)} />
      </label>
    </>
  );
}

/** 颜色：直接写 hex（#334、#2a3b4c、带透明度 #2a3b4c80），空着 = 默认；回车或离开输入框生效 */
function HexInput({ label, value, onChange }: { label: string; value?: string; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? value ?? '';
  const ok = (v: string) => v === '' || /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v);
  const commit = () => {
    if (draft == null) return;
    let v = draft.trim();
    if (v && !v.startsWith('#')) v = '#' + v;
    if (ok(v) && v !== (value ?? '')) onChange(v);
    setDraft(null);
  };
  return (
    <label className="row tiny" style={{ gap: 4 }}>
      {label}
      {value && <i className="hex-dot" style={{ background: value }} />}
      <input
        className={'hex' + (draft != null && !ok(draft.trim() && !draft.trim().startsWith('#') ? '#' + draft.trim() : draft.trim()) ? ' bad' : '')}
        value={text} placeholder="默认" size={9} spellCheck={false}
        onChange={(e) => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') commit(); else if (e.key === 'Escape') setDraft(null); }}
      />
    </label>
  );
}

const sameCell = (a: { x: number; y: number }, b: { x: number; y: number }) => a.x === b.x && a.y === b.y;

/** 平移一个形状 */
const shiftTpl = (t: Tpl, dx: number, dy: number): Tpl => (t.shape === 'circle' ? { ...t, cx: t.cx + dx, cy: t.cy + dy } : { ...t, x: t.x + dx, y: t.y + dy });

/** 计算多边形在 visBounds 内的整数格 AABB 裁剪范围 [x0, x1) × [y0, y1) */
function polyCellBounds(
  poly: Array<{ x: number; y: number }>,
  bounds: { x0: number; y0: number; x1: number; y1: number },
): { x0: number; y0: number; x1: number; y1: number } | null {
  if (!poly.length) return null;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const x0 = Math.max(bounds.x0, Math.floor(minX));
  const y0 = Math.max(bounds.y0, Math.floor(minY));
  const x1 = Math.min(bounds.x1, Math.ceil(maxX));
  const y1 = Math.min(bounds.y1, Math.ceil(maxY));
  return x0 < x1 && y0 < y1 ? { x0, y0, x1, y1 } : null;
}

/** 同行相邻格合并为横向矩形 span 的 SVG 路径（接受 "x,y" 键集合） */
function mergedCellKeysPath(keys: Iterable<string>, ox: number, oy: number, g: number): string {
  const rows = new Map<number, number[]>();
  for (const k of keys) {
    const comma = k.indexOf(',');
    if (comma < 0) continue;
    const x = Number(k.slice(0, comma));
    const y = Number(k.slice(comma + 1));
    const r = rows.get(y);
    if (r) r.push(x); else rows.set(y, [x]);
  }
  let d = '';
  for (const [y, xs] of rows) {
    xs.sort((a, b) => a - b);
    for (let i = 0; i < xs.length; ) {
      const start = xs[i];
      let end = start;
      i++;
      while (i < xs.length && xs[i] <= end + 1) {
        if (xs[i] > end) end = xs[i];
        i++;
      }
      const w = (end - start + 1) * g;
      d += `M${ox + start * g} ${oy + y * g}h${w}v${g}h${-w}Z`;
    }
  }
  return d;
}

/** 一串格子 → 一条 SVG 路径（同行相邻格合并为横向矩形 span，压缩路径指令数） */
function cellsPath(cells: Array<{ x: number; y: number }>, gr: { size: number; ox: number; oy: number }): string {
  if (!cells.length) return '';
  const rows = new Map<number, number[]>();
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    const r = rows.get(c.y);
    if (r) r.push(c.x); else rows.set(c.y, [c.x]);
  }
  const g = gr.size, ox = gr.ox, oy = gr.oy;
  let d = '';
  for (const [y, xs] of rows) {
    xs.sort((a, b) => a - b);
    for (let i = 0; i < xs.length; ) {
      const start = xs[i];
      let end = start;
      i++;
      while (i < xs.length && xs[i] <= end + 1) {
        if (xs[i] > end) end = xs[i];
        i++;
      }
      const w = (end - start + 1) * g;
      d += `M${ox + start * g} ${oy + y * g}h${w}v${g}h${-w}Z`;
    }
  }
  return d;
}

interface StrokeView { id: string; color: string; width: number; points: string }

/** 画笔线条独立图层：隔离 view 缩放/平移重渲染 */
const StrokesLayer = memo(function StrokesLayer({
  strokes, erasingIds, eraseMode,
}: {
  strokes: StrokeView[]; erasingIds: Set<string> | null; eraseMode: boolean;
}) {
  return (
    <>
      {strokes.map((x) => (
        <polyline
          key={x.id} data-stroke={x.id} points={x.points} fill="none" stroke={x.color} strokeWidth={x.width}
          strokeLinecap="round" strokeLinejoin="round"
          className={erasingIds?.has(x.id) ? 'erasing' : undefined}
          style={{ pointerEvents: eraseMode ? 'stroke' : 'none' }}
        />
      ))}
    </>
  );
});

/** 墙/门/窗独立图层：不依赖 view.k，平移/缩放/悬停时完全跳过重渲染 */
const WallsLayer = memo(function WallsLayer({
  walls, ox, oy, g, canClickDoor, dm, wallDelMode, knownDoorIds, onDoorClick,
}: {
  walls: Record<string, Wall> | undefined; ox: number; oy: number; g: number;
  canClickDoor: boolean; dm: boolean; wallDelMode: boolean;
  knownDoorIds: Set<string> | null; onDoorClick: (w: Wall, shiftKey: boolean) => void;
}) {
  if (!walls) return null;
  return (
    <>
      {Object.values(walls).map((w) => {
        const x1 = ox + w.a[0] * g, y1 = oy + w.a[1] * g, x2 = ox + w.b[0] * g, y2 = oy + w.b[1] * g;
        const doorHit = w.kind === 'door' && canClickDoor && (dm || !w.locked || !!w.open) && (!knownDoorIds || knownDoorIds.has(w.id));
        const tip = w.kind === 'door'
          ? (w.open ? '开着的门' : w.locked ? '锁着的门' : '关着的门') + (dm ? '：点击开关，按住 Shift 点击上锁 / 开锁' : w.locked && !w.open ? '' : '：点击开关（要站在门边）')
          : WALL_CN[w.kind];
        return (
          <g key={w.id} className={`map-wall ${w.kind}${w.open ? ' open' : ''}${w.locked ? ' locked' : ''}${wallDelMode ? ' del' : ''}`}>
            <line x1={x1} y1={y1} x2={x2} y2={y2} className="wl" strokeWidth={g * (w.kind === 'door' && w.open ? 0.05 : w.kind === 'low' ? 0.08 : 0.12)}
              strokeDasharray={w.kind === 'door' && w.open ? `${g * 0.12} ${g * 0.1}` : w.kind === 'low' ? `${g * 0.2} ${g * 0.08}` : undefined}>
              <title>{tip}</title>
            </line>
            {w.kind === 'window' && <line x1={x1} y1={y1} x2={x2} y2={y2} className="wl2" strokeWidth={g * 0.04} />}
            {w.kind === 'door' && w.locked && <circle cx={(x1 + x2) / 2} cy={(y1 + y2) / 2} r={g * 0.11} className="lock" strokeWidth={g * 0.04} />}
            {doorHit && (
              <line x1={x1} y1={y1} x2={x2} y2={y2} className="hit" strokeWidth={g * 0.4}
                onPointerDown={(e) => e.stopPropagation()} onClick={(e) => onDoorClick(w, e.shiftKey)}>
                <title>{tip}</title>
              </line>
            )}
          </g>
        );
      })}
    </>
  );
});

/** 视线遮罩独立图层：不依赖 view，平移/缩放时避免重建 mask 与 clipPath */
const VisionMaskLayer = memo(function VisionMaskLayer({
  ox, oy, g, visBounds, lit, visPolyPaths, visPath, exploredPath, tonePaths, dm,
}: {
  ox: number; oy: number; g: number; visBounds: { x0: number; y0: number; x1: number; y1: number };
  lit: boolean; visPolyPaths: string[]; visPath: string; exploredPath: string; tonePaths: string[][]; dm: boolean;
}) {
  const vx = ox + (visBounds.x0 - 1) * g;
  const vy = oy + (visBounds.y0 - 1) * g;
  const vw = (visBounds.x1 - visBounds.x0 + 2) * g;
  const vh = (visBounds.y1 - visBounds.y0 + 2) * g;
  return (
    <>
      <defs>
        {lit && visPolyPaths.map((d, i) => <clipPath key={i} id={`map-eye-${i}`}><path d={d} /></clipPath>)}
        <mask id="map-vis-mask" maskUnits="userSpaceOnUse" x={vx} y={vy} width={vw} height={vh}>
          <rect x={vx} y={vy} width={vw} height={vh} fill="white" />
          {exploredPath && <path d={exploredPath} fill="#8c8c8c" />}
          {!lit && visPath && <path d={visPath} fill="black" />}
          {lit && [0, 1, 2].map((n) => tonePaths.map((tp, i) => tp[n] && <path key={`${n}-${i}`} d={tp[n]} fill={TONE[n]} clipPath={`url(#map-eye-${i})`} />))}
        </mask>
      </defs>
      <rect className={'map-vision' + (dm ? ' dm' : '')} mask="url(#map-vis-mask)" x={vx} y={vy} width={vw} height={vh} />
    </>
  );
});

/** 形状的原点：圆心、锥 / 线的顶点（画个小十字点，看得出从哪出发）；方的不画（中间是尺寸标签） */
function OriginDot({ t, k, color }: { t: Tpl; k: number; color?: string }) {
  if (t.shape === 'rect') return null;
  const o = tplOrigin(t);
  const r = 4 / k, a = 7 / k;
  return (
    <g className="origin-dot" style={color ? { color } : undefined}>
      <path d={`M${o.x - a} ${o.y}H${o.x + a}M${o.x} ${o.y - a}V${o.y + a}`} strokeWidth={1.5 / k} />
      <circle cx={o.x} cy={o.y} r={r} strokeWidth={1.5 / k} />
    </g>
  );
}

/** 工具选项面板：贴在工具条右边，标题 + 几行选项 + 一句提示；放不下时里面滚（细滚动条） */
function ToolPanel({ title, hint, onClose, children }: { title: string; hint?: string; onClose?: () => void; children?: React.ReactNode }) {
  return (
    <div className="hud map-opts">
      <div className="map-opts-head">
        <span>{title}</span>
        {onClose && <button className="map-opts-x" onClick={onClose} title="收起" aria-label="收起">×</button>}
      </div>
      <ThinScroll bodyClass="map-opts-body">
        {children}
        {hint && <div className="tiny faint">{hint}</div>}
      </ThinScroll>
    </div>
  );
}
