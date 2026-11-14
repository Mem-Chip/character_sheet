import { useEffect } from 'react';
import { AccountButton } from './components/Account';
import { SettingsButton } from './components/Settings';
import { TermLayer, setTermEngine } from './components/Term';
import { CampaignsPage } from './pages/Campaigns';
import { CombatPage } from './pages/Combat';
import { DataPanel } from './pages/DataPanel';
import { Library } from './pages/Library';
import { NotesPage } from './pages/Notes';
import { SheetPage } from './pages/Sheet';
import { actions, useApp, type Page } from './lib/store';
import { useEngine } from './lib/useSheet';

const NAV: Array<[Page, string]> = [['library', '卡片库'], ['data', '资料库'], ['sheet', '人物卡'], ['combat', '战斗'], ['campaigns', '战役'], ['notes', '备团']];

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
        <NotesPage standalone />
      </main>
    </div>
  );
}

function MainApp() {
  const app = useApp();
  const { engine, error } = useEngine();
  if (engine) setTermEngine(engine);
  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">DnD 2024<small>人物卡 · 战斗</small></div>
        <nav className="nav">
          {NAV.map(([k, label]) => (
            <button key={k} aria-current={app.page === k ? 'page' : undefined} onClick={() => actions.go(k)}>{label}</button>
          ))}
        </nav>
        <div className="spacer" />
        {engine?.problems.length ? <span className="warnline" title={engine.problems.join('\n')}>数据有 {engine.problems.length} 处问题</span> : null}
        <SettingsButton />
        <AccountButton />
      </header>
      <main className="main">
        {/* 备团页不用规则数据，不等它装载 */}
        {app.page === 'notes' ? <NotesPage />
          : error ? <div className="page dangerline">规则数据装载失败：{error}</div>
          : !engine ? <div className="page empty">正在装载规则数据…</div>
            : app.page === 'library' ? <Library />
              : app.page === 'data' ? <DataPanel engine={engine} />
                : app.page === 'sheet' ? <SheetPage engine={engine} />
                  : app.page === 'campaigns' ? <CampaignsPage />
                    : <CombatPage engine={engine} />}
      </main>
      <TermLayer />
    </div>
  );
}
