# 备团页（DM 面板）交接说明

> 2026-11-14。第一步已做完、已上线（顶栏「备团」，提交 `32700d1`）。这份给接手的人：做了什么、代码在哪、怎么测、第二步做什么。
> 动手前先读 [CLAUDE.md](CLAUDE.md)（中文、提交说明、怎么验证）。

## 一、这是什么

DM 在自己电脑上用一个 Markdown 文件夹备团（设定、NPC 卡、运行包、团后记录）。备团页把这个文件夹导进浏览器，跑团时快速看：
目录、标签页、搜索、大纲、链接跳转和悬停预览、「只看这一节」。

- **通用**：不认任何目录名或文件名，只看目录树、文件名、标题、链接、文件头（YAML）。别的 DM 的文件夹、Obsidian 库也要能用。
- **只读**：不往文件夹里写任何东西。
- **不上传**：资料存在浏览器的 IndexedDB 里，没有后端接口。
- **范本**：`C:\Users\70278\Desktop\ProjectAI\claude_campaign_gemini`（一个真实的备团文件夹，git 管理）。
  它的写法约定在那个文件夹的 `方法/格式约定.md`：`[[文件名#标题]]` 引用、文件头 `type` / `aliases`、`> [!note]` 说明框、卡片字段写成列表。
  **范本只是例子**：不要写只对它有效的逻辑。

## 二、代码在哪

| 文件 | 管什么 |
|---|---|
| `src/notes/index.ts` | 纯逻辑，浏览器和测试共用：文件头解析、Markdown 词法（marked + `[[双链]]` 扩展）、建索引 `buildVault`、链接解析、搜索、切节、目录树 |
| `tests/notes/notes.test.ts` | 上面的测试；范本文件夹在本机时，会把它整个读一遍，检查所有双链都指得到 |
| `app/lib/notes.ts` | 状态和存储：IndexedDB、三种导入、刷新、标签页 / 历史 / 收藏 / 最近（存 localStorage） |
| `app/components/Markdown.tsx` | 把 marked 的 token 画成 React（不插 HTML）：链接、自动链接名字、`[建议]` 小标签、说明框 / 念白 |
| `app/pages/Notes.tsx` | 页面：左栏（资料夹、导入、收藏、最近、目录树）、标签页、正文、右栏大纲、资料夹设置弹窗、快捷键 |
| `app/pages/notes/Search.tsx` | Ctrl+K 搜索框 |
| `app/pages/notes/Preview.tsx` | 链接悬停预览窗 |
| `app/styles.css` 末尾 | `.notes`、`.nt-*` 样式，只用已有的颜色变量（深浅色、四套配色都跟着走） |
| `app/App.tsx`、`app/lib/store.ts` | 加了页面 `notes`；备团页不等规则数据装载 |

依赖：`marked` 18.1.2（固定版本）。

## 三、几个要先懂的

**数据形状**

- IndexedDB 库 `dnd2024-notes`（版本 1）：
  - 表 `vaults`：`VaultInfo`（名字、导入时间、文件夹句柄 `handle`、文件数、`autoLink`、首页 `home`）。
  - 表 `files`：键是资料夹 id，值是整个 `NoteFile[]`（文本存 `text`，图片 / PDF 存 `blob`）。
- 改这两张表的形状要把 `indexedDB.open` 的版本号加一，并在 `onupgradeneeded` 里处理旧数据。
- 标签页：`Tab = { stack: Loc[], pos }`，每个标签有自己的前进后退；`Loc = { path, heading?, focus? }`，`focus` 就是「只看这一节」。
  存在 localStorage 的 `dnd2024-notes:view:<资料夹 id>`，坏了就从空的开始。

**链接怎么找**（`resolvePath` / `findHeading`）

- 文件：完整路径 → 相对当前文件 → 路径结尾匹配 → 只按文件名（重名时挑目录离当前文件近的）。所以运行包从 `运行/` 挪进 `记录/存档/` 也不会断。
- 标题：原文 → 去掉标点空格后比 → 前缀（至少两个字）。都找不到就打开整个文件，链接画波浪线。
- 写成行内代码的 `` `设定/世界.md` `` 也当链接（老写法兼容）。

**自动链接名字**（`buildVault` 的 `names`）

- 只收文件头 `type` 是 人物 / 地点 / npc / character / location / place 的文件，取文件名、一级标题、`aliases`。
- 一个字的名字和 `_` 开头的文件不收。在正文的纯文字里找，长的名字优先。

**渲染**

- `breaks: true`：单个换行就换行（Obsidian 默认，中文文档常这样写）。
- HTML 一律当文字显示，只有 `<br>` 换行。
- 标题的 DOM id 是 `h:<标题文字>`，同一个文件里重名的加 `-2`、`-3`；预览窗里用 `pv:` 前缀，防止和正文重复。

**坑**

- 代码块里的 `# 标题` 不是标题。上一轮迁移就因为这个错指过一次链接，测试现在能查出来。
- React 钩子不能写在 JSX 的条件里（`useMemo` 曾经写错过）。

## 四、怎么测

```bash
npx vitest run tests/notes
npm run typecheck
npm test
```

界面：`npm run dev`，进「备团」。

自动化浏览器没法操作「选文件夹」对话框。我测导入的办法如下：

1. 起一个本机只读的小文件服务，把范本文件夹给浏览器。脚本不在仓库里，自己存一份，比如叫 `fixture-server.cjs`：

   ```js
   // 用法：node fixture-server.cjs <文件夹> 8098；/__list 列出全部文件
   const http = require('http'), fs = require('fs'), path = require('path');
   const root = process.argv[2], port = Number(process.argv[3] || 8098);
   const walk = (d, o = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p, o); else o.push(path.relative(root, p).replace(/\\/g, '/')); } return o; };
   http.createServer((req, res) => {
     res.setHeader('access-control-allow-origin', '*');
     const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
     if (u === '/__list') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify(walk(root).map((p) => ({ p, m: fs.statSync(path.join(root, p)).mtimeMs })))); }
     const f = path.join(root, u);
     if (!f.startsWith(path.resolve(root)) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; return res.end(); }
     res.end(fs.readFileSync(f));
   }).listen(port, '127.0.0.1');
   ```

2. 在页面的控制台里，把文件直接喂给导入函数（Vite 开发模式下能 `import` 源码，拿到的是同一个模块）：

   ```js
   const notes = await import('/app/lib/notes.ts');
   const list = await fetch('http://127.0.0.1:8098/__list').then((r) => r.json());
   const files = [];
   for (const { p, m } of list) {
     const b = await fetch('http://127.0.0.1:8098/' + p.split('/').map(encodeURIComponent).join('/')).then((r) => r.blob());
     const f = new File([b], p.split('/').pop(), { lastModified: m });
     Object.defineProperty(f, 'webkitRelativePath', { value: '范本/' + p });
     files.push(f);
   }
   await notes.importFileList(files); // 应该返回「导入了 51 个文件…」
   ```

用 Claude 的浏览器面板测时要注意两点：
- 截图有时比页面状态慢一拍，判断结果以 `read_page` 或 JS 查 DOM 为准。
- 它的 `hover` 动作触发不了预览，要手动派发 `mouseover` 事件。

**一直没实际点过的**（用真人测一遍）：
- 「关联文件夹」和「刷新」（Chrome / Edge）。
- 把文件夹拖进页面。
- PDF 显示。
- 浅色主题。

## 五、第二步要做的（按建议顺序）

每做完一条，就把 [BACKLOG.md](BACKLOG.md) 里对应的那条删掉。

1. **战斗页的备团抽屉**
   - 战斗页顶栏（`app/pages/Combat.tsx`）加「备团」按钮，右侧滑出同一个面板，宽度可拖。
   - 做法：把 `NotesPage` 里左栏以外的部分拆成 `<NotesPanel compact />`，抽屉里只放标签页、正文、搜索；目录树收进一个下拉框。
   - 快捷键只在抽屉打开、焦点在抽屉里时生效，**不能抢战斗页的快捷键**（方向键在战斗页是走棋子）。
   - 验收：开着遭遇也能翻运行包、Ctrl+K 搜；关掉抽屉后，地图的方向键照常走棋子。
2. **弹出成单独窗口**（双屏用）
   - 用 `window.open('/?notes=1')`；`App.tsx` 看到这个参数就只渲染备团面板，不要顶栏。
   - 两个窗口共用 IndexedDB，标签页状态各管各的就行。
3. **资料夹绑到战役**
   - 资料夹设置里选一个战役（战役列表用 `api('GET', 'campaigns')`），存在 `VaultInfo.campaignId`（**要改 IndexedDB 版本号**）。
   - 进这个战役的遭遇时，抽屉默认打开它。纯本地，不进服务器。
4. **自动刷新**
   - 关联了文件夹的，页面重新可见（`visibilitychange`）时，如果 `queryPermission` 已经是 `granted`，就静默调一次 `refreshVault`。
   - 没授权就不弹窗：`requestPermission` 必须由用户点击触发。
5. **预览窗固定**
   - 预览开着时按 Ctrl，固定成可拖动的浮窗，可以同时开几个。照 `app/components/Term.tsx` 的做法写（那是术语浮窗，交互一样）。

以后再说的：同步到服务器（换设备也能看）、把某一节或某张图推给玩家看、正文里的法术和怪物名接到站点已有的术语悬浮窗（`Term.tsx`）、导入 zip。

## 六、做完怎么交

- `npm run typecheck && npm test` 全过，界面改动实际点一遍。
- 新逻辑尽量放进 `src/notes/` 并配测试。
- 提交说明用中文；**不要从 worktree 部署**，合并回 `main` 后由仓库主人部署。
