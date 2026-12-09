/**
 * 指令里的状态名：认缩写（/cond 毒、/cond zd、/cond poisoned）。
 */
/** 2024 的 15 个状态：中文名、拼音首字母、英文 */
const CONDITIONS: Array<[string, string, string]> = [
  ['目盲', 'mm', 'blinded'], ['魅惑', 'mh', 'charmed'], ['耳聋', 'el', 'deafened'], ['力竭', 'lj', 'exhaustion'], ['恐慌', 'kh', 'frightened'],
  ['受擒', 'sq', 'grappled'], ['失能', 'sn', 'incapacitated'], ['隐形', 'yx', 'invisible'], ['麻痹', 'mb', 'paralyzed'], ['石化', 'sh', 'petrified'],
  ['中毒', 'zd', 'poisoned'], ['倒地', 'dd', 'prone'], ['束缚', 'sf', 'restrained'], ['震慑', 'zs', 'stunned'], ['昏迷', 'hm', 'unconscious'],
];
/** 把 /cond 里写的状态名认出来：全名、名字里的一个字（毒 → 中毒）、拼音首字母（zd）、英文或英文开头（poi）；认不出 / 有歧义就说清楚 */
export function condName(input: string): string | { error: string } {
  const q = input.trim().toLowerCase();
  if (!q) return { error: '请输入状态名，例如：/cond 中毒（支持简称、拼音首字母或英文，如 毒、zd、poisoned）。' };
  const exact = CONDITIONS.find(([cn, py, en]) => cn === q || py === q || en === q);
  if (exact) return exact[0];
  const hits = CONDITIONS.filter(([cn, , en]) => cn.includes(q) || en.startsWith(q));
  if (hits.length === 1) return hits[0][0];
  if (hits.length > 1) return { error: `「${input}」匹配到多个状态：${hits.map((h) => h[0]).join('、')}，请输入更完整的名称。` };
  return { error: `未知状态「${input}」。可选状态：${CONDITIONS.map((c) => c[0]).join('、')}。` };
}
