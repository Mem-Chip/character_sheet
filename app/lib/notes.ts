/**
 * 备团面板（DM 面板）的状态和存储：资料夹存在浏览器的 IndexedDB 里，不上传服务器。
 *
 * - 导入三种方式：关联文件夹（Chrome / Edge 的 showDirectoryPicker，记住文件夹，之后点「刷新」只重读改过的文件）、
 *   选文件夹（<input webkitdirectory>，一次性快照）、把文件夹拖进来；
 * - 面板对文件夹只读，不往里写；
 * - 打开的标签、置顶、最近打开这些是每个人自己的方便，存 localStorage（坏了、没了都不要紧）。
 * 解析、链接、搜索是纯逻辑，在 src/notes。
 */
import { useSyncExternalStore } from 'react';
import { MAX_FILE, buildVault, isImage, isPdf, isText, skipDir, wanted, type NoteFile, type Vault } from '../../src/notes';

export interface VaultInfo {
  id: string;
  name: string;
  importedAt: number;
  /** 关联的文件夹（只有 showDirectoryPicker 导入的有） */
  handle?: FileSystemDirectoryHandle;
  fileCount: number;
  /** 正文里自动给人物、地点的名字加链接 */
  autoLink: boolean;
  /** 打开资料夹时先显示的文件 */
  home?: string;
  /** 绑定的战役 id（纯本地，进这个战役的遭遇时默认打开它） */
  campaignId?: string;
}

/** 一个标签页里的位置：哪个文件、哪个标题；focus = 只看这一节 */
export interface Loc { path: string; heading?: string; focus?: boolean }
export interface Tab { id: string; stack: Loc[]; pos: number; pinned?: boolean }

interface View { tabs: Tab[]; active: string | null; recent: string[]; starred: string[] }

interface State {
  ready: boolean;
  vaults: VaultInfo[];
  current: string | null;
  vault: Vault | null;
  view: View;
  busy: string;
  error: string;
}

// ---------------- IndexedDB（很薄的一层） ----------------

const DB = 'dnd2024-notes';
let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbp ??= new Promise((ok, bad) => {
    const r = indexedDB.open(DB, 2);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('vaults')) d.createObjectStore('vaults', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('files')) d.createObjectStore('files');
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => bad(r.error);
  });
  return dbp;
}
async function idb<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const d = await db();
  return new Promise((ok, bad) => {
    const tx = d.transaction(store, mode);
    const r = fn(tx.objectStore(store));
    tx.oncomplete = () => ok(r.result as T);
    tx.onerror = () => bad(tx.error);
  });
}

// ---------------- 状态 ----------------

const VIEW_KEY = (id: string) => `dnd2024-notes:view:${id}`;
const CUR_KEY = 'dnd2024-notes:current';
const blankView = (): View => ({ tabs: [], active: null, recent: [], starred: [] });

let state: State = { ready: false, vaults: [], current: null, vault: null, view: blankView(), busy: '', error: '' };
const listeners = new Set<() => void>();
function set(next: Partial<State>): void {
  state = { ...state, ...next };
  if (next.view && state.current) { try { localStorage.setItem(VIEW_KEY(state.current), JSON.stringify(state.view)); } catch { /* 存不下就算了 */ } }
  for (const l of listeners) l();
}
export function useNotes(): State {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => state);
}
export const notesNow = () => state;

function loadView(id: string): View {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY(id)) ?? 'null') as View | null;
    if (v && Array.isArray(v.tabs)) return { ...blankView(), ...v };
  } catch { /* 用空的 */ }
  return blankView();
}

/** 图片的 blob URL，按路径缓存（换资料夹时释放） */
const urls = new Map<string, string>();
export function fileUrl(path: string): string | null {
  const f = state.vault?.files.get(path);
  if (!f?.blob) return null;
  let u = urls.get(path);
  if (!u) { u = URL.createObjectURL(f.blob); urls.set(path, u); }
  return u;
}
function freeUrls() { for (const u of urls.values()) URL.revokeObjectURL(u); urls.clear(); }

let started = false;
let openSeq = 0;
/** 第一次进页面时读出资料夹列表、打开上次那个（或绑到指定战役的） */
export async function initNotes(preferredCampaignId?: string): Promise<void> {
  if (started) return;
  started = true;
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.current) {
        void refreshVault(state.current, { silent: true });
      }
    });
  }
  try {
    const vaults = await idb<VaultInfo[]>('vaults', 'readonly', (s) => s.getAll());
    vaults.sort((a, b) => b.importedAt - a.importedAt);
    let cur: string | null = null;
    try { cur = localStorage.getItem(CUR_KEY); } catch { /* 无 */ }
    set({ vaults });
    const pick = (preferredCampaignId ? vaults.find((v) => v.campaignId === preferredCampaignId) : undefined)
      ?? vaults.find((v) => v.id === cur)
      ?? vaults[0];
    if (pick) await openVault(pick.id);
    set({ ready: true });
  } catch (e) {
    set({ ready: true, error: '无法访问浏览器本地存储（请检查是否处于隐私模式）：' + (e as Error).message });
  }
}

export async function openVault(id: string): Promise<void> {
  const info = state.vaults.find((v) => v.id === id);
  if (!info) return;
  const seq = ++openSeq;
  const files = (await idb<NoteFile[] | undefined>('files', 'readonly', (s) => s.get(id))) ?? [];
  if (seq !== openSeq) return;
  freeUrls();
  try { localStorage.setItem(CUR_KEY, id); } catch { /* 无 */ }
  const view = state.current === id ? { ...state.view } : loadView(id);
  const vault = buildVault(files, { autoTypes: info.autoLink ? undefined : [] });
  // 文件没了（刷新后删掉、改名）的位置丢掉；整个标签都没了就关掉
  view.tabs = view.tabs.map((t) => {
    const stack = t.stack.filter((l) => vault.files.has(l.path));
    return { ...t, stack, pos: Math.max(0, Math.min(stack.length - 1, t.pos - t.stack.slice(0, t.pos).filter((l) => !vault.files.has(l.path)).length)) };
  }).filter((t) => t.stack.length);
  if (!view.tabs.some((t) => t.id === view.active)) view.active = view.tabs[0]?.id ?? null;
  set({ current: id, vault, view, error: '' });
  if (!view.tabs.length) {
    const home = info.home && vault.files.has(info.home) ? info.home : pickHome(vault);
    if (home) openLoc({ path: home });
  }
}

/** 没指定首页时：根目录下名字像「当前状态 / README / 首页 / index」的，再不行就不开 */
function pickHome(v: Vault): string | undefined {
  const top = [...v.docs.keys()].filter((p) => !p.includes('/'));
  return top.find((p) => /^(当前状态|首页|主页|目录|readme|index|home)\.md$/i.test(p));
}

async function saveVault(info: VaultInfo, files: NoteFile[]): Promise<void> {
  await idb('files', 'readwrite', (s) => s.put(files, info.id));
  await idb('vaults', 'readwrite', (s) => s.put(info));
  const vaults = [info, ...state.vaults.filter((v) => v.id !== info.id)];
  set({ vaults });
  await openVault(info.id);
}

export async function updateVault(id: string, patch: Partial<Pick<VaultInfo, 'name' | 'autoLink' | 'home' | 'campaignId'>>): Promise<void> {
  const info = state.vaults.find((v) => v.id === id);
  if (!info) return;
  const next = { ...info, ...patch };
  if ('campaignId' in patch && !next.campaignId) delete next.campaignId;
  await idb('vaults', 'readwrite', (s) => s.put(next));
  set({ vaults: state.vaults.map((v) => (v.id === id ? next : v)) });
  if ('autoLink' in patch && state.current === id) {
    const files = [...(state.vault?.files.values() ?? [])];
    set({ vault: buildVault(files, { autoTypes: next.autoLink ? undefined : [] }) });
  }
}

/** 只删浏览器里存的这一份，不碰硬盘上的文件夹 */
export async function removeVault(id: string): Promise<void> {
  await idb('files', 'readwrite', (s) => s.delete(id));
  await idb('vaults', 'readwrite', (s) => s.delete(id));
  try { localStorage.removeItem(VIEW_KEY(id)); } catch { /* 无 */ }
  const vaults = state.vaults.filter((v) => v.id !== id);
  if (state.current === id) { freeUrls(); set({ vaults, current: null, vault: null, view: blankView() }); if (vaults[0]) await openVault(vaults[0].id); }
  else set({ vaults });
}

// ---------------- 读文件 ----------------

interface Raw { path: string; file: File }
interface Read { files: NoteFile[]; skipped: number }

async function readAll(raws: Raw[], old?: Map<string, NoteFile>): Promise<Read> {
  const files: NoteFile[] = [];
  let skipped = 0;
  for (const { path, file } of raws) {
    if (!wanted(path) || file.size > MAX_FILE) { skipped++; continue; }
    const prev = old?.get(path);
    if (prev && prev.mtime === file.lastModified && prev.size === file.size) { files.push(prev); continue; }
    if (isText(path)) files.push({ path, text: await file.text(), size: file.size, mtime: file.lastModified });
    else if (isImage(path) || isPdf(path)) files.push({ path, blob: file.slice(0, file.size, file.type), size: file.size, mtime: file.lastModified });
  }
  return { files, skipped };
}

async function walkHandle(dir: FileSystemDirectoryHandle, prefix = '', out: Raw[] = []): Promise<Raw[]> {
  for await (const [name, h] of (dir as unknown as AsyncIterable<[string, FileSystemHandle]>)) {
    if (h.kind === 'directory') { if (!skipDir(name)) await walkHandle(h as FileSystemDirectoryHandle, prefix + name + '/', out); }
    else if (wanted(name)) out.push({ path: prefix + name, file: await (h as FileSystemFileHandle).getFile() });
  }
  return out;
}

async function walkEntry(entry: FileSystemEntry, prefix: string, out: Raw[]): Promise<void> {
  if (entry.isFile) {
    if (!wanted(entry.name)) return;
    const file = await new Promise<File>((ok, bad) => (entry as FileSystemFileEntry).file(ok, bad));
    out.push({ path: prefix + entry.name, file });
    return;
  }
  if (skipDir(entry.name)) return;
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  // readEntries 一次只给一批，要读到空为止
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((ok, bad) => reader.readEntries(ok, bad));
    if (!batch.length) break;
    for (const e of batch) await walkEntry(e, prefix + entry.name + '/', out);
  }
}

const newVaultId = () => 'v-' + crypto.randomUUID();
const baseInfo = (name: string, n: number, handle?: FileSystemDirectoryHandle): VaultInfo =>
  ({ id: newVaultId(), name, importedAt: Date.now(), handle, fileCount: n, autoLink: true });

async function finish(name: string, read: Read, handle?: FileSystemDirectoryHandle, existing?: VaultInfo): Promise<string> {
  if (!read.files.some((f) => f.text != null)) throw new Error('所选文件夹中没有 .md 或 .txt 文件');
  const info = existing ? { ...existing, importedAt: Date.now(), fileCount: read.files.length, handle: handle ?? existing.handle } : baseInfo(name, read.files.length, handle);
  await saveVault(info, read.files);
  return `已${existing ? '刷新' : '导入'} ${read.files.length} 个文件` + (read.skipped ? `，跳过 ${read.skipped} 个不支持或超过 5 MB 的文件` : '');
}

async function run(label: string, fn: () => Promise<string | null>): Promise<string | null> {
  set({ busy: label, error: '' });
  try { return await fn(); }
  catch (e) {
    if ((e as Error).name === 'AbortError') return null; // 用户取消了选择
    set({ error: (e as Error).message });
    return null;
  } finally { set({ busy: '' }); }
}

type Picker = (o?: { id?: string; mode?: 'read' }) => Promise<FileSystemDirectoryHandle>;
export const canLinkFolder = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window;

/** 关联文件夹：记住它，以后能刷新 */
export function linkFolder(): Promise<string | null> {
  return run('正在读取文件夹…', async () => {
    const h = await (window as unknown as { showDirectoryPicker: Picker }).showDirectoryPicker({ id: 'dnd-notes', mode: 'read' });
    const same = state.vaults.find((v) => v.name === h.name && v.handle);
    const isSame = same?.handle && await same.handle.isSameEntry(h);
    return finish(h.name, await readAll(await walkHandle(h)), h, isSame ? same : undefined);
  });
}

/** <input webkitdirectory> 选出来的文件：路径第一段是文件夹名 */
export function importFileList(list: FileList): Promise<string | null> {
  return run('正在读取文件…', async () => {
    const raws: Raw[] = [];
    let name = '资料夹';
    for (const file of Array.from(list)) {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      const parts = rel.split('/');
      if (parts.length > 1) name = parts[0];
      const inner = parts.length > 1 ? parts.slice(1) : parts;
      if (inner.slice(0, -1).some(skipDir)) continue;
      raws.push({ path: inner.join('/'), file });
    }
    return finish(name, await readAll(raws));
  });
}

/** 拖进来的：一个文件夹（拖一堆文件也行，都放在根目录） */
export function importDrop(dt: DataTransfer): Promise<string | null> {
  const items = Array.from(dt.items).filter((i) => i.kind === 'file');
  const entries = items.map((i) => i.webkitGetAsEntry()).filter((e): e is FileSystemEntry => !!e);
  // Chrome 能拿到文件夹句柄：拿到了就当「关联文件夹」，以后能刷新
  const handleP = items.length === 1 && 'getAsFileSystemHandle' in items[0]
    ? (items[0] as DataTransferItem & { getAsFileSystemHandle(): Promise<FileSystemHandle | null> }).getAsFileSystemHandle().catch(() => null)
    : Promise.resolve(null);
  return run('正在读取文件…', async () => {
    const raws: Raw[] = [];
    const dirs = entries.filter((e) => e.isDirectory);
    let name = '拖入的文件';
    if (dirs.length === 1 && entries.length === 1) {
      name = dirs[0].name;
      const reader = (dirs[0] as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((ok, bad) => reader.readEntries(ok, bad));
        if (!batch.length) break;
        for (const e of batch) await walkEntry(e, '', raws);
      }
    } else for (const e of entries) await walkEntry(e, '', raws);
    const h = await handleP;
    return finish(name, await readAll(raws), h?.kind === 'directory' ? h as FileSystemDirectoryHandle : undefined);
  });
}

/** 刷新关联的文件夹：silent 时只在已授权下静默比对，没授权不弹窗，文件没变就不动 */
export function refreshVault(id: string, opts?: { silent?: boolean }): Promise<string | null> {
  const silent = !!opts?.silent;
  const doRefresh = async (): Promise<string | null> => {
    const info = state.vaults.find((v) => v.id === id);
    const h = info?.handle;
    if (!info || !h) {
      if (silent) return null;
      throw new Error('该资料夹为一次性导入，如需更新请重新导入');
    }
    const ph = h as FileSystemDirectoryHandle & { queryPermission?(o: object): Promise<string>; requestPermission?(o: object): Promise<string> };
    const granted = (await ph.queryPermission?.({ mode: 'read' })) === 'granted';
    if (!granted) {
      if (silent) return null;
      if ((await ph.requestPermission?.({ mode: 'read' })) !== 'granted') throw new Error('未获得该文件夹的读取权限');
    }
    const old = state.current === id ? state.vault?.files : new Map(((await idb<NoteFile[] | undefined>('files', 'readonly', (s) => s.get(id))) ?? []).map((f) => [f.path, f]));
    const read = await readAll(await walkHandle(h), old);
    if (silent && old && read.files.length === old.size && read.files.every((f) => f === old.get(f.path))) return null;
    return finish(info.name, read, h, info);
  };
  if (silent) {
    if (state.busy) return Promise.resolve(null);
    return doRefresh().catch(() => null);
  }
  return run('正在刷新…', doRefresh);
}

// ---------------- 标签页 ----------------

const tabId = () => 't-' + Math.random().toString(36).slice(2, 9);
const sameLoc = (a: Loc, b: Loc) => a.path === b.path && a.heading === b.heading && !!a.focus === !!b.focus;
export const locOf = (t: Tab): Loc => t.stack[t.pos];
export const activeTab = (): Tab | undefined => state.view.tabs.find((t) => t.id === state.view.active);

function pushRecent(v: View, path: string): string[] { return [path, ...v.recent.filter((p) => p !== path)].slice(0, 12); }

/** 打开：默认在当前标签里跳（当前标签置顶了就新开）；newTab = 新开一个 */
export function openLoc(loc: Loc, newTab = false): void {
  const v = state.view;
  const cur = activeTab();
  // 已经有标签停在这个文件上：切过去（只是换节就在那个标签里跳）
  const existing = v.tabs.find((t) => locOf(t).path === loc.path);
  if (!newTab && existing && existing !== cur && !loc.heading) { set({ view: { ...v, active: existing.id, recent: pushRecent(v, loc.path) } }); return; }
  if (newTab || !cur || cur.pinned) {
    const t: Tab = { id: tabId(), stack: [loc], pos: 0 };
    const at = cur ? v.tabs.indexOf(cur) + 1 : v.tabs.length;
    set({ view: { ...v, tabs: [...v.tabs.slice(0, at), t, ...v.tabs.slice(at)], active: t.id, recent: pushRecent(v, loc.path) } });
    return;
  }
  if (sameLoc(locOf(cur), loc)) { set({ view: { ...v } }); return; }
  const stack = [...cur.stack.slice(0, cur.pos + 1), loc].slice(-50);
  set({ view: { ...v, tabs: v.tabs.map((t) => (t === cur ? { ...t, stack, pos: stack.length - 1 } : t)), recent: pushRecent(v, loc.path) } });
}

/** 在当前位置上改（切换「只看这一节」、翻到同级下一节），不进历史 */
export function replaceLoc(loc: Loc): void {
  const cur = activeTab();
  if (!cur) return openLoc(loc);
  const stack = cur.stack.map((l, i) => (i === cur.pos ? loc : l));
  set({ view: { ...state.view, tabs: state.view.tabs.map((t) => (t === cur ? { ...t, stack } : t)) } });
}

export function goHistory(d: -1 | 1): void {
  const cur = activeTab();
  if (!cur) return;
  const pos = Math.max(0, Math.min(cur.stack.length - 1, cur.pos + d));
  if (pos === cur.pos) return;
  set({ view: { ...state.view, tabs: state.view.tabs.map((t) => (t === cur ? { ...t, pos } : t)) } });
}

export function selectTab(id: string): void { set({ view: { ...state.view, active: id } }); }

export function closeTab(id: string): void {
  const v = state.view;
  const i = v.tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const tabs = v.tabs.filter((t) => t.id !== id);
  const active = v.active === id ? (tabs[i] ?? tabs[i - 1])?.id ?? null : v.active;
  set({ view: { ...v, tabs, active } });
}

export function togglePin(id: string): void {
  const v = state.view;
  const tabs = v.tabs.map((t) => (t.id === id ? { ...t, pinned: !t.pinned } : t));
  // 置顶的排在前面
  tabs.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  set({ view: { ...v, tabs } });
}

export function toggleStar(path: string): void {
  const v = state.view;
  set({ view: { ...v, starred: v.starred.includes(path) ? v.starred.filter((p) => p !== path) : [...v.starred, path] } });
}
