import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  buildTree, buildVault, findHeading, parseDoc, parseFrontmatter, previewTokens, resolveCode, resolveHref, resolveLink,
  search, sectionTokens, siblings, type NoteFile,
} from '../../src/notes';

const f = (path: string, text: string): NoteFile => ({ path, text, size: text.length, mtime: 0 });

const vault = () => buildVault([
  f('设定/NPC/阿尔卡.md', '---\ntype: 人物\naliases: [阿尔卡主席]\n---\n\n# 阿尔卡\n\n档位：甲\n\n## 速览\n\n- 一句话：直爽\n\n## 外观\n\n- 高\n'),
  f('设定/地点/卡诺萨尔学院.md', '---\ntype: 地点\n---\n# 卡诺萨尔学院\n\n## 三、各个地点\n\n### 6. 大讲堂\n\n讲堂\n\n### 7. 后花园\n\n花\n\n## 四、学院之下\n\n地下室\n'),
  f('运行/包06.md', '# 包06\n\n### 卡片 K6b：走廊\n\n- 地点：见 [[卡诺萨尔学院#四、学院之下]]\n\n### 卡片 K7：决斗社\n\n阿尔卡来了 [建议]\n\n### 卡片 K8：自由\n\nx\n'),
  f('记录/存档/包05.md', '# 包05\n\n见 `运行/包06.md`，人物见 [卡](../../设定/NPC/阿尔卡.md#外观)\n'),
  f('图/地图.png', ''),
]);

describe('备团资料夹', () => {
  it('文件头：键值、方括号列表、换行列表、注释', () => {
    const { meta, body } = parseFrontmatter('---\ntype: 人物   # 类型\naliases: [甲, "乙"]\ntags:\n  - a\n  - b\n---\n# 正文');
    expect(meta).toEqual({ type: '人物', aliases: ['甲', '乙'], tags: ['a', 'b'] });
    expect(body).toBe('# 正文');
    // 开头的分隔线后面没有闭合：不当文件头
    expect(parseFrontmatter('---\n\n## 标题').meta).toEqual({});
  });

  it('标题、别名、类型', () => {
    const d = vault().docs.get('设定/NPC/阿尔卡.md')!;
    expect(d.title).toBe('阿尔卡');
    expect(d.type).toBe('人物');
    expect(d.aliases).toEqual(['阿尔卡主席']);
    expect(d.headings.map((h) => h.text)).toEqual(['阿尔卡', '速览', '外观']);
    const dup = parseDoc('x.md', '## 流程\n\n## 流程\n');
    expect(dup.headings.map((h) => h.id)).toEqual(['流程', '流程-2']);
  });

  it('[[双链]]：只写文件名就找得到，标题按原文、宽松、前缀依次找', () => {
    const v = vault();
    expect(resolveLink(v, '卡诺萨尔学院', '四、学院之下')?.heading?.text).toBe('四、学院之下');
    expect(resolveLink(v, '卡诺萨尔学院', '6.大讲堂')?.heading?.text).toBe('6. 大讲堂');
    expect(resolveLink(v, '卡诺萨尔学院', '四、学院')?.heading?.text).toBe('四、学院之下');
    expect(resolveLink(v, '卡诺萨尔学院', '五、不存在')).toEqual({ path: '设定/地点/卡诺萨尔学院.md', missingHeading: '五、不存在' });
    expect(resolveLink(v, '没有这个', undefined)).toBeNull();
  });

  it('Markdown 链接按相对路径，行内代码的路径也认', () => {
    const v = vault();
    const t = resolveHref(v, '../../设定/NPC/阿尔卡.md#%E5%A4%96%E8%A7%82', '记录/存档/包05.md');
    expect(t?.path).toBe('设定/NPC/阿尔卡.md');
    expect(t?.heading?.text).toBe('外观');
    expect(resolveHref(v, 'https://example.com', '记录/存档/包05.md')).toBeNull();
    // 运行包挪进存档以后，旧路径找不到，按文件名照样找得到
    expect(resolveCode(v, '记录/包06.md', '设定/NPC/阿尔卡.md')?.path).toBe('运行/包06.md');
    expect(resolveCode(v, '这不是路径', 'x.md')).toBeNull();
  });

  it('自动链接只收人物、地点的名字和别名', () => {
    const v = vault();
    expect([...v.names.keys()].sort()).toEqual(['卡诺萨尔学院', '阿尔卡', '阿尔卡主席'].sort());
    expect('阿尔卡主席来了'.match(v.nameRe!)?.[0]).toBe('阿尔卡主席');
    expect(buildVault([...v.files.values()], { autoTypes: [] }).nameRe).toBeNull();
  });

  it('自动链接扫名词表和合集表：支持标题定位、同上继承、单卡优先、忽略普通表', () => {
    const v = buildVault([
      f('设定/NPC/阿尔卡.md', '---\ntype: 人物\n---\n# 阿尔卡\n'),
      f('设定/总纲.md', '# 总纲\n\n## 五、马库斯\n\n抄写员法师\n\n## 地点\n\n内容\n'),
      f('设定/_群像.md', '---\ntype: 人物合集\n---\n# 群像\n\n## 决斗社\n\n| 名字 | 身份 |\n|---|---|\n| 维奥拉 | 社长 |\n| 达里安 [建议] | 社员 |\n'),
      f('设定/术语.md', '---\ntype: 设定\n---\n# 名词表\n\n| 名字 | 一句话 | 去哪里查 |\n|---|---|---|\n| 阿尔卡 | 单卡优先 | [[总纲]] |\n| 马库斯·德特罗特 | PC | [[总纲#五、马库斯]] |\n| 伦登 | 魔宠 | 同上 |\n| 莱维、缇娜 | 新生 | [[_群像#决斗社]] |\n| 其余 10 名新生（待定） | 忽略 | 同上 |\n'),
      f('方法/规范.md', '---\ntype: 方法\n---\n# 规范\n\n| 名字 | 含义 |\n|---|---|\n| 随意举例 | 不是名录表不应该收 |\n'),
    ]);
    // 单独人物卡优先于名词表
    expect(v.names.get('阿尔卡')).toEqual({ path: '设定/NPC/阿尔卡.md' });
    // 名词表带标题、同上继承、· 首段简称、逗号顿号拆分
    expect(v.names.get('马库斯·德特罗特')?.path).toBe('设定/总纲.md');
    expect(v.names.get('马库斯·德特罗特')?.heading?.text).toBe('五、马库斯');
    expect(v.names.get('马库斯')?.heading?.text).toBe('五、马库斯');
    expect(v.names.get('伦登')?.heading?.text).toBe('五、马库斯');
    expect(v.names.get('莱维')?.heading?.text).toBe('决斗社');
    expect(v.names.get('缇娜')?.heading?.text).toBe('决斗社');
    // 合集表链接到对应小节
    expect(v.names.get('维奥拉')).toMatchObject({ path: '设定/_群像.md', term: '维奥拉' });
    expect(v.names.get('维奥拉')?.heading?.text).toBe('决斗社');
    expect(v.names.get('达里安')?.heading?.text).toBe('决斗社');
    // 占位短语与普通非名录表不被收录
    expect(v.names.has('其余 10 名新生')).toBe(false);
    expect(v.names.has('随意举例')).toBe(false);
  });

  it('只指向文件的名词会自动反查对应小节，且预览聚焦到大表格/长列表的命中条目', () => {
    const v = buildVault([
      f('设定/_群像.md', '---\ntype: 人物合集\n---\n# 群像\n\n## 前言\n\n这里提到了维奥拉和戈德的名字\n\n## 决斗社\n\n| 名字 | 身份 |\n|---|---|\n| 维奥拉 | 社长 |\n| 达里安 | 社员 |\n| 伊戈 | 社员 |\n| 诺拉 | 新人 |\n'),
      f('设定/风物.md', '---\ntype: 设定\n---\n# 风物\n\n## 地理\n\n- **阿尔诺**：中央谷地城市\n- **托尔卡拉**：萨尔法首府\n- **银脉阴蕨**：后山阴坡草药\n- **石溪村**：山脚村落\n\n## 势力\n\n### 罗盘会\n\n半精灵商会\n'),
      f('设定/名词.md', '---\ntype: 设定\n---\n# 名词\n\n| 名字 | 去哪里查 |\n|---|---|\n| 维奥拉 | [[_群像]] |\n| 银脉阴蕨 | [[风物]] |\n| 罗盘会 | [[风物]] |\n'),
    ]);
    // 即使名词表只写了 [[_群像]] 没写 #标题，也应精准匹配到「决斗社」而不是「前言」
    const viola = v.names.get('维奥拉')!;
    expect(viola.heading?.text).toBe('决斗社');
    const violaPreview = previewTokens(v.docs.get(viola.path)!, viola.heading, viola.term);
    const tbl = violaPreview.find((t) => t.type === 'table') as { rows: unknown[][] } | undefined;
    expect(tbl?.rows).toHaveLength(1);

    // 列表条目精准定位与聚焦
    const fern = v.names.get('银脉阴蕨')!;
    expect(fern.heading?.text).toBe('地理');
    const fernPreview = previewTokens(v.docs.get(fern.path)!, fern.heading, fern.term);
    const lst = fernPreview.find((t) => t.type === 'list') as { items: unknown[] } | undefined;
    expect(lst?.items).toHaveLength(1);

    // 子标题直接命中
    expect(v.names.get('罗盘会')?.heading?.text).toBe('罗盘会');
  });

  it('节、同级翻页、预览', () => {
    const d = vault().docs.get('运行/包06.md')!;
    const k7 = findHeading(d, '卡片 K7：决斗社')!;
    expect(sectionTokens(d, k7).filter((t) => t.type === 'heading')).toHaveLength(1);
    const s = siblings(d, k7);
    expect(s.prev?.text).toBe('卡片 K6b：走廊');
    expect(s.next?.text).toBe('卡片 K8：自由');
    const npc = vault().docs.get('设定/NPC/阿尔卡.md')!;
    const pv = previewTokens(npc);
    expect(pv.some((t) => t.type === 'heading' && t.raw.includes('外观'))).toBe(false);
    expect(pv.some((t) => t.type === 'heading' && t.raw.includes('速览'))).toBe(true);
  });

  it('搜索：文件名 > 标题 > 正文，空格分开的词都要有', () => {
    const v = vault();
    const r = search(v, '阿尔卡');
    expect(r[0]).toMatchObject({ kind: 'file', path: '设定/NPC/阿尔卡.md' });
    expect(r.some((h) => h.kind === 'text' && h.path === '运行/包06.md')).toBe(true);
    expect(search(v, 'K7 决斗')[0]).toMatchObject({ kind: 'heading', path: '运行/包06.md' });
    expect(search(v, '   ')).toEqual([]);
  });

  it('目录树：目录在前，数字按大小排', () => {
    const t = buildTree(['b.md', '记录/第10次.md', '记录/第2次.md', 'a/x.md']);
    expect(t.children.map((c) => c.dir)).toEqual([true, true, false]);
    expect(t.children.find((c) => c.name === '记录')!.children.map((c) => c.name)).toEqual(['第2次.md', '第10次.md']);
  });
});

// 范本文件夹在本机时，整个导一遍：所有 [[双链]] 都要指得到（格式约定里点名的举例除外）
const SAMPLE = 'C:/Users/70278/Desktop/ProjectAI/claude_campaign_gemini';
const META = new Set(['CLAUDE', 'AGENTS']);
describe.skipIf(!existsSync(SAMPLE))('范本备团文件夹', () => {
  it('导入、双链', () => {
    const list: NoteFile[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        if (n.startsWith('.')) continue;
        const p = join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (n.endsWith('.md')) list.push(f(relative(SAMPLE, p).replace(/\\/g, '/'), readFileSync(p, 'utf8')));
      }
    };
    walk(SAMPLE);
    const v = buildVault(list);
    expect(v.docs.size).toBeGreaterThan(50);
    const bad: string[] = [];
    for (const d of v.docs.values()) {
      // 给 AI 的说明文件（CLAUDE.md，后来改名 AGENTS.md）和格式约定里全是举例，不查；正文里提到它们的链接也不算（文件会改名）
      if (META.has(d.name) || d.name === '格式约定') continue;
      const visit = (ts: unknown[]) => {
        for (const t of ts as Array<Record<string, unknown>>) {
          if (t.type === 'wikilink' && !META.has(String(t.target))) {
            const r = resolveLink(v, t.target as string, t.heading as string | undefined, d.path);
            if (!r || r.missingHeading) bad.push(`${d.path}: ${t.raw}`);
          }
          for (const k of ['tokens', 'items', 'header']) if (Array.isArray(t[k])) visit(t[k] as unknown[]);
          if (Array.isArray(t.rows)) for (const row of t.rows as unknown[][]) visit(row);
        }
      };
      visit(d.tokens);
    }
    expect(bad).toEqual([]);
    expect(v.names.has('阿尔卡')).toBe(true);
    expect(v.names.has('莉希亚·拉斯帕特拉')).toBe(true);
    expect(v.names.get('马库斯·德特罗特')?.heading?.text).toContain('马库斯');
    expect(v.names.get('马库斯')?.heading?.text).toContain('马库斯');
    expect(v.names.get('维奥拉')?.path).toBe('设定/NPC/_群像.md');
    expect(v.names.get('维奥拉')?.heading?.text).toContain('决斗社');
    expect(v.names.get('温特')?.path).toBe('设定/NPC/_群像.md');
    expect(v.names.get('温特')?.heading?.text).toContain('职员与助教');
    expect(v.names.get('戈德')?.path).toBe('设定/地点/石溪村.md');
    expect(v.names.get('戈德')?.heading?.text).toContain('村民');
    expect(v.names.get('罗盘会')?.heading?.text).toBe('罗盘会');
    expect(v.names.get('银脉阴蕨')?.heading?.text).toContain('地理');
    expect(v.names.get('决斗社')?.heading?.text).toContain('制度与日常');
    expect(v.names.get('柯尔坦')?.heading?.text).toContain('第一届其他新生');
  });
});
