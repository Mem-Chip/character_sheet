/**
 * 检查图标外包的答案：每条都有、图标名真的存在、同一环里别太多法术撞图标。
 *
 *   npx tsx tools/icons/check.ts            # 查全部
 *   npx tsx tools/icons/check.ts spells-3   # 只查一份
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';

const DIR = 'datafy/icons';
const names = new Set(readFileSync(`${DIR}/names.txt`, 'utf8').split('\n').filter(Boolean));
const only = process.argv[2];
let bad = 0;
for (const f of readdirSync(`${DIR}/parts`).filter((x) => x.endsWith('.tsv'))) {
  const part = f.replace(/\.tsv$/, '');
  if (only && part !== only) continue;
  const ids = readFileSync(`${DIR}/parts/${f}`, 'utf8').split('\n').slice(1).filter(Boolean).map((l) => l.split('\t')[0]);
  const ans = `${DIR}/answers/${part}.json`;
  if (!existsSync(ans)) { console.log(`· ${part}：还没有答案`); continue; }
  let a: Record<string, unknown>;
  try { a = JSON.parse(readFileSync(ans, 'utf8')); } catch (e) { console.log(`✗ ${part}：JSON 写坏了 ${(e as Error).message}`); bad++; continue; }
  const errs: string[] = [];
  const use = new Map<string, string[]>();
  let draw = 0;
  for (const id of ids) {
    const v = a[id];
    if (v == null) { errs.push(`缺 ${id}`); continue; }
    if (typeof v === 'object' && typeof (v as { draw?: unknown }).draw === 'string') { draw++; continue; }
    if (typeof v !== 'string') { errs.push(`${id}：值要是图标名字符串，或 {"draw": "要手画什么"}`); continue; }
    if (!names.has(v)) { errs.push(`${id}：没有叫 ${v} 的图标`); continue; }
    use.set(v, [...(use.get(v) ?? []), id]);
  }
  for (const id of Object.keys(a)) if (!ids.includes(id)) errs.push(`多出来的 ${id}（任务里没有）`);
  // 法术是一个人会带一大把的，同一份里尽量别撞图标
  if (part.startsWith('spells-')) for (const [ic, xs] of use) if (xs.length > 2) errs.push(`${ic} 用在了 ${xs.length} 个法术上：${xs.join('、')}（同一份里最多 2 个）`);
  if (errs.length) { bad++; console.log(`✗ ${part}\n  ` + errs.join('\n  ')); }
  else console.log(`✓ ${part}：${ids.length} 条${draw ? `，其中 ${draw} 条要手画` : ''}`);
}
process.exit(bad ? 1 : 0);
