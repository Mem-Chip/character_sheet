import { Suspense, lazy, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { AccountButton } from './components/Account';
import { SettingsButton } from './components/Settings';
import { TermLayer, setTermEngine } from './components/Term';
import { openLoc, useNotes } from './lib/notes';
import { actions, useApp, type Page } from './lib/store';
import { useEngine } from './lib/useSheet';
import { NotesPreviewLayer, clearHoverNote } from './pages/notes/Preview';

// 6 个大页面按需分块懒加载，减少首屏与独立备团窗口（?notes=1）的同步体积
const CampaignsPage = lazy(() => import('./pages/Campaigns').then((m) => ({ default: m.CampaignsPage })));
const CombatPage = lazy(() => import('./pages/Combat').then((m) => ({ default: m.CombatPage })));
const DataPanel = lazy(() => import('./pages/DataPanel').then((m) => ({ default: m.DataPanel })));
const Library = lazy(() => import('./pages/Library').then((m) => ({ default: m.Library })));
const NotesPage = lazy(() => import('./pages/Notes').then((m) => ({ default: m.NotesPage })));
const NotesPanel = lazy(() => import('./pages/Notes').then((m) => ({ default: m.NotesPanel })));
const SheetPage = lazy(() => import('./pages/Sheet').then((m) => ({ default: m.SheetPage })));

const NAV: Array<[Page, string]> = [['library', '卡片库'], ['data', '资料库'], ['sheet', '人物卡'], ['combat', '战斗'], ['campaigns', '战役'], ['notes', '备团']];
const SPLIT_KEY = 'dnd2024-engine:split';
const SPLIT_RATIO_KEY = 'dnd2024-engine:split-ratio';

export function App() {
  const standaloneNotes = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('notes') === '1';
  return standaloneNotes ? <StandaloneNotes /> : <MainApp />;
}

/** 独立备团窗口（/?notes=1，双屏用）：无顶栏、不等规则数据、跟主窗口同步主题配色 */
function StandaloneNotes() {
  useEffect(() => {
    document.title = '备团资料 · DnD 2024';
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'dnd2024-engine:theme' && (e.newValue === 'light' || e.newValue === 'dark')) {
        document.documentElement.dataset.theme = e.newValue;
      } else if (e.key === 'dnd2024-engine:palette' && e.newValue) {
        document.documentElement.dataset.palette = e.newValue;
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  return (
    <div className="app standalone">
      <main className="main">
        <Suspense fallback={<div className="page empty">正在加载备团资料…</div>}>
          <NotesPage standalone />
        </Suspense>
      </main>
    </div>
  );
}

function MainApp() {
  const app = useApp();
  const { engine, error } = useEngine();
  const notes = useNotes();
  if (engine) setTermEngine(engine);

  const [split, setSplitState] = useState(() => {
    try { return localStorage.getItem(SPLIT_KEY) === '1'; } catch { return false; }
  });
  const [splitRatio, setSplitRatio] = useState(() => {
    try {
      const r = Number(localStorage.getItem(SPLIT_RATIO_KEY));
      return Number.isFinite(r) && r >= 0.2 && r <= 0.8 ? r : 0.5;
    } catch { return 0.5; }
  });
  const [dragging, setDragging] = useState(false);
  const splitRef = useRef<HTMLDivElement>(null);
  const lastMain = useRef<Exclude<Page, 'notes'>>(app.page === 'notes' ? 'sheet' : app.page);
  if (app.page !== 'notes') lastMain.current = app.page;

  const setSplit = (on: boolean) => {
    setSplitState(on);
    try { localStorage.setItem(SPLIT_KEY, on ? '1' : '0'); } catch { /* 无所谓 */ }
  };

  // 分屏模式下左半边不能也是「备团」
  useEffect(() => {
    if (split && app.page === 'notes') actions.go(lastMain.current);
  }, [split, app.page]);

  const toggleSplit = () => {
    if (!split && app.page === 'notes') actions.go(lastMain.current);
    setSplit(!split);
  };

  const navClick = (k: Page) => {
    if (k === 'notes' && split) setSplit(false);
    actions.go(k);
  };

  const startSplitDrag = (e: ReactPointerEvent) => {
    e.preventDefault();
    const wrap = splitRef.current;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const vertical = window.innerWidth <= 720;
    setDragging(true);
    let cur = splitRatio;
    const onMove = (ev: PointerEvent) => {
      const total = vertical ? rect.height : rect.width;
      if (total <= 0) return;
      const minPx = Math.min(vertical ? 180 : 280, total * 0.25);
      const pos = vertical ? ev.clientY - rect.top : ev.clientX - rect.left;
      cur = Math.max(minPx, Math.min(total - minPx, pos)) / total;
      setSplitRatio(cur);
    };
    const onUp = () => {
      setDragging(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try { localStorage.setItem(SPLIT_RATIO_KEY, cur.toFixed(4)); } catch { /* 无所谓 */ }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const resetSplit = () => {
    setSplitRatio(0.5);
    try { localStorage.setItem(SPLIT_RATIO_KEY, '0.5'); } catch { /* 无所谓 */ }
  };

  const activePage = split && app.page === 'notes' ? lastMain.current : app.page;
  const pageContent = (
    <Suspense fallback={<div className="page empty">正在加载页面…</div>}>
      {activePage === 'notes'
        ? <NotesPage />
        : error ? <div className="page dangerline">规则数据加载失败：{error}</div>
          : !engine ? <div className="page empty">正在加载规则数据…</div>
            : activePage === 'library' ? <Library />
              : activePage === 'data' ? <DataPanel engine={engine} />
                : activePage === 'sheet' ? <SheetPage engine={engine} />
                  : activePage === 'campaigns' ? <CampaignsPage />
                    : <CombatPage engine={engine} inSplit={split} />}
    </Suspense>
  );

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">DnD 2024<small>人物卡 · 战斗</small></div>
        <nav className="nav">
          {NAV.map(([k, label]) => (
            <button key={k} aria-current={app.page === k ? 'page' : undefined} onClick={() => navClick(k)}>{label}</button>
          ))}
        </nav>
        <div className="spacer" />
        <button
          className={'btn sm' + (split ? ' on' : '')}
          onClick={toggleSplit}
          title="左右分屏：左侧显示人物卡或战斗，右侧固定显示备团资料，中间分隔线可拖动调整"
        >
          分屏
        </button>
        {engine?.problems.length ? <span className="warnline" title={engine.problems.join('\n')}>规则数据存在 {engine.problems.length} 处异常</span> : null}
        <SettingsButton />
        <AccountButton />
      </header>

      {split ? (
        <div
          ref={splitRef}
          className={'split-wrap' + (dragging ? ' dragging' : '')}
          style={{ '--split': `${(splitRatio * 100).toFixed(2)}%` } as CSSProperties}
        >
          <main className="main split-left">
            {pageContent}
          </main>
          <div
            className="split-handle"
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整分屏比例，双击恢复默认"
            title="拖动调整左右比例，双击恢复 50%"
            onPointerDown={startSplitDrag}
            onDoubleClick={resetSplit}
          />
          <aside className="split-right" aria-label="备团分屏">
            <Suspense fallback={<div className="page empty">正在加载备团资料…</div>}>
              <NotesPanel compact active autoFocus={false} onClose={() => setSplit(false)} />
            </Suspense>
          </aside>
        </div>
      ) : (
        <main className="main">
          {pageContent}
        </main>
      )}

      {split && (
        <NotesPreviewLayer
          vault={notes.vault}
          vaultId={notes.current}
          onOpen={(t, newTab) => { clearHoverNote(); openLoc({ path: t.path, heading: t.heading?.id }, newTab); }}
        />
      )}
      <TermLayer />
    </div>
  );
}
