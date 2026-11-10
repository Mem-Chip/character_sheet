/**
 * 「AI 数据化」对话框：拼任务 → 调你自己的模型 → 检查（结构、审计、试算）→ 没过自动让它改 →
 * 你看结果，不满意写一句修改意见再来一轮，满意就存。结果可以直接手改，改完点「重新检查」。
 *
 * 默认走「按需查资料」（AI-LOOKUP.md）：只给速览版说明书，模型回 `{ "lookup": [...] }` 就现查给它。
 * 关掉那个开关（或这个流程自己给了说明书）就是老办法：一次把说明书和全部例子给全。
 */
import { useEffect, useRef, useState } from 'react';
import { datafy, datafyMessages, isSkip, type ChatMsg, type TraceRound } from '../../src/factory/ai';
import { AI_PRESETS, aiBy, aiRunInput, makeChat, setAiSettings, useAiSettings, type AiJob, type AiSettings, type AiStep } from '../lib/ai';
import { AiTrace } from './AiTrace';
import { Dialog, Field } from './ui';

interface StepRun {
  key: string;
  label: string;
  status: 'pending' | 'running' | 'done' | 'warn' | 'error';
  rounds: TraceRound[];
  sent: ChatMsg[] | null;
  task: string;
  problems: string[];
  totalRounds?: number;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

function partsListOf(val: unknown): Array<Record<string, unknown>> {
  return isObj(val) && Array.isArray(val.parts) ? val.parts.filter(isObj) : [];
}

/** 把单步的答卷并入整份 parts 数组，保持和 steps 同样的顺序 */
function mergeStepParts(
  cur: Array<Record<string, unknown>>,
  stepKey: string,
  answer: unknown,
  steps: AiStep[],
): Array<Record<string, unknown>> {
  const incoming = isSkip(answer) ? [] : partsListOf(answer);
  const dropKeys = new Set([stepKey, ...incoming.map((p) => String(p.key ?? '').trim()).filter(Boolean)]);
  const rest = cur.filter((p) => !dropKeys.has(String(p.key ?? '').trim()));
  const merged = [...rest, ...incoming];
  const order = new Map(steps.map((s, i) => [s.key, i]));
  return merged.sort((a, b) => (order.get(String(a.key ?? '').trim()) ?? 999) - (order.get(String(b.key ?? '').trim()) ?? 999));
}

const STATUS_ICON: Record<StepRun['status'], string> = { pending: '○', running: '⏳', done: '✓', warn: '⚠', error: '✕' };

export function AiDatafy(p: {
  title: string;
  prepare: () => Promise<AiJob>;
  /** 已有的结果（再改一版用） */
  initial?: unknown;
  saveLabel?: string;
  /** 说明书和例子从哪来：`combat` 缺省（怪物那种按名字回答的流程）、`both` 卡面 + 战斗（资料库的双写流程） */
  mode?: 'combat' | 'both';
  /** 自己给说明书（整理自制书那种流程）；给了就不走按需查资料 */
  spec?: string;
  /** 自己给例子 */
  examples?: string;
  onSave: (answer: unknown, by: string) => Promise<string[] | void>;
  onClose: () => void;
}) {
  const settings = useAiSettings();
  const [editSettings, setEditSettings] = useState(!settings);
  const [job, setJob] = useState<AiJob | null>(null);
  const [prepErr, setPrepErr] = useState('');
  const [text, setText] = useState(p.initial === undefined ? '' : JSON.stringify(p.initial, null, 1));
  const [problems, setProblems] = useState<string[]>([]);
  const [checked, setChecked] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [step, setStep] = useState('');
  const [err, setErr] = useState('');
  const [showTask, setShowTask] = useState(false);
  const [showTrace, setShowTrace] = useState(false);
  const [rounds, setRounds] = useState<TraceRound[]>([]);
  /** 上一次开跑时的第一段对话（改了说明书 / 例子之后，「看请求」要显示真的是发出去的那份） */
  const [sent, setSent] = useState<ChatMsg[] | null>(null);
  /** 分步跑时每一步的运行状态（子职拆成每级特性一步） */
  const [stepRuns, setStepRuns] = useState<StepRun[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const abort = useRef<AbortController | null>(null);
  const running = !!step;
  const mode = p.mode ?? 'combat';
  /** 这次会用的说明书和例子（还没跑也能先看要发什么） */
  const planned = job ? aiRunInput({ mode, spec: p.spec, examples: p.examples, lookup: settings?.lookup }) : null;
  const steps = job?.steps;

  useEffect(() => {
    p.prepare().then((j) => {
      setJob(j);
      if (j.steps?.length) {
        const initKeys = new Set(partsListOf(p.initial).map((x) => String(x.key ?? '').trim()));
        setStepRuns(j.steps.map((s) => ({
          key: s.key, label: s.label, status: initKeys.has(s.key) ? 'done' : 'pending',
          rounds: [], sent: null, task: '', problems: [],
        })));
      }
    }, (e: Error) => setPrepErr(e.message));
    return () => abort.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const parsed = (): unknown => { try { return text.trim() ? JSON.parse(text) : undefined; } catch { return undefined; } };

  const patchStepRun = (idx: number, fn: (cur: StepRun) => StepRun) => {
    setStepRuns((list) => list.map((item, j) => (j === idx ? fn(item) : item)));
  };

  /** 分步跑（子职等大块拆成每条特性一次请求） */
  const runSteps = async (indices: number[], opts: { resetAll?: boolean; revise?: { idx: number; feedback: string } } = {}) => {
    if (!job || !settings || !steps?.length) return;
    setErr('');
    abort.current = new AbortController();
    const signal = abort.current.signal;
    const input = aiRunInput({ mode, spec: p.spec, examples: p.examples, lookup: settings.lookup });
    let curParts = opts.resetAll ? [] : partsListOf(parsed());
    const localProblems = new Map<number, string[]>();
    stepRuns.forEach((sr, i) => { if (!indices.includes(i) && sr.problems.length) localProblems.set(i, sr.problems); });
    if (opts.resetAll) {
      setStepRuns(steps.map((s) => ({ key: s.key, label: s.label, status: 'pending', rounds: [], sent: null, task: '', problems: [] })));
    }
    try {
      for (let pos = 0; pos < indices.length; pos++) {
        if (signal.aborted) break;
        const idx = indices[pos];
        const st = steps[idx];
        setActiveIdx(idx);
        patchStepRun(idx, (c) => ({ ...c, status: 'running', rounds: [], sent: null, problems: [] }));
        const prevParts = curParts.filter((x) => String(x.key ?? '').trim() !== st.key);
        const subJob = await st.prepare(prevParts);
        const prevOne = opts.revise?.idx === idx ? curParts.find((x) => String(x.key ?? '').trim() === st.key) : undefined;
        const reviseArgs = opts.revise?.idx === idx
          ? { previous: { parts: prevOne ? [prevOne] : [] }, feedback: opts.revise.feedback }
          : {};
        const stepSent = datafyMessages({ spec: input.spec, examples: input.examples, task: subJob.task, ...reviseArgs });
        patchStepRun(idx, (c) => ({ ...c, task: subJob.task, sent: stepSent }));
        try {
          const r = await datafy({
            chat: makeChat(settings),
            spec: input.spec, examples: input.examples,
            task: subJob.task, check: subJob.check,
            ...(input.lookup ? { lookup: input.lookup } : {}),
            ...reviseArgs,
            onStep: (m) => setStep(`[${pos + 1}/${indices.length}] ${st.label}：${m}`),
            onTrace: (t) => patchStepRun(idx, (c) => ({ ...c, rounds: [...c.rounds, t] })),
            signal,
          });
          if (r.answer !== null) {
            curParts = mergeStepParts(curParts, st.key, r.answer, steps);
            setText(JSON.stringify({ parts: curParts }, null, 1));
          }
          localProblems.set(idx, r.problems);
          patchStepRun(idx, (c) => ({
            ...c,
            status: r.problems.length ? 'warn' : 'done',
            problems: r.problems,
            totalRounds: r.rounds,
          }));
        } catch (e) {
          if ((e as Error).name === 'AbortError') throw e;
          const msg = (e as Error).message;
          localProblems.set(idx, [msg]);
          patchStepRun(idx, (c) => ({ ...c, status: 'error', problems: [msg] }));
          setErr(`${st.label}：${msg}`);
          setShowTrace(true);
          break;
        }
      }
      const stepProbs = [...localProblems.entries()]
        .sort((a, b) => a[0] - b[0])
        .flatMap(([idx, ps]) => ps.map((m) => `【${steps[idx].label}】${m}`));
      const combinedProbs = curParts.length ? await job.check({ parts: curParts }) : [];
      const finalProbs = stepProbs.length ? stepProbs : combinedProbs;
      setProblems(finalProbs);
      setChecked(true);
      const firstWarn = [...localProblems.entries()].find(([, ps]) => ps.length > 0)?.[0];
      if (firstWarn !== undefined) setActiveIdx(firstWarn);
      if (opts.revise) setFeedback('');
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        setErr((e as Error).message);
        setShowTrace(true);
      }
    } finally {
      setStep('');
      abort.current = null;
    }
  };

  const run = async (revise: boolean) => {
    if (!job || !settings) return;
    if (steps?.length) {
      if (revise) await runSteps([activeIdx], { revise: { idx: activeIdx, feedback } });
      else await runSteps(steps.map((_, i) => i), { resetAll: true });
      return;
    }
    setErr('');
    setRounds([]);
    abort.current = new AbortController();
    try {
      const input = aiRunInput({ mode, spec: p.spec, examples: p.examples, lookup: settings.lookup });
      setSent(datafyMessages({
        spec: input.spec, examples: input.examples, task: job.task,
        ...(revise ? { previous: parsed(), feedback } : {}),
      }));
      const r = await datafy({
        chat: makeChat(settings),
        spec: input.spec, examples: input.examples,
        task: job.task, check: job.check,
        ...(input.lookup ? { lookup: input.lookup } : {}),
        ...(revise ? { previous: parsed(), feedback } : {}),
        onStep: setStep, onTrace: (t) => setRounds((list) => [...list, t]), signal: abort.current.signal,
      });
      setText(r.answer === null ? r.raw : JSON.stringify(r.answer, null, 1));
      setProblems(r.problems);
      setChecked(true);
      if (revise) setFeedback('');
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        setErr((e as Error).message);
        // 出错时自动摊开请求 / 返回：多半是接口地址、密钥、或者返回的形状不对
        setShowTrace(true);
      }
    } finally {
      setStep('');
      abort.current = null;
    }
  };

  const recheck = async () => {
    if (!job) return;
    const a = parsed();
    setProblems(a === undefined ? ['不是合法的 JSON'] : await job.check(a));
    setChecked(true);
  };

  const save = async () => {
    const a = parsed();
    if (a === undefined) { setProblems(['不是合法的 JSON']); return; }
    if (problems.length && !confirm('检查还有问题，仍然存？（服务器只查结构，写错的地方战斗里可能不生效）')) return;
    try {
      const r = await p.onSave(a, aiBy(settings));
      if (r && r.length) setProblems(r); else p.onClose();
    } catch (e) { setErr((e as Error).message); }
  };

  if (editSettings) return <AiSettingsDialog onClose={() => (settings ? setEditSettings(false) : p.onClose())} onSaved={() => setEditSettings(false)} />;

  const activeRun = steps?.length ? stepRuns[activeIdx] : null;
  const activeTask = activeRun?.task || job?.task || '';
  const traceInitial = steps?.length
    ? (activeRun?.sent ?? (planned && activeTask ? datafyMessages({ spec: planned.spec, examples: planned.examples, task: activeTask }) : []))
    : (sent ?? (planned && job ? datafyMessages({ spec: planned.spec, examples: planned.examples, task: job.task }) : []));
  const traceRounds = steps?.length ? (activeRun?.rounds ?? []) : rounds;
  const retryIndices = stepRuns.map((sr, i) => (sr.status !== 'done' ? i : -1)).filter((i) => i >= 0);

  return (
    <Dialog title={p.title} onClose={p.onClose} footer={<>
      <span className="small muted" style={{ flex: 1 }}>
        {settings?.model} · {p.spec || settings?.lookup === false ? '一次给全' : '按需查资料'} · <button className="btn ghost sm" onClick={() => setEditSettings(true)}>接口设置</button>
      </span>
      {running && <button className="btn" onClick={() => abort.current?.abort()}>停止</button>}
      <button className="btn" onClick={p.onClose}>取消</button>
      <button className="btn primary" disabled={running || !text.trim()} onClick={() => void save()}>{p.saveLabel ?? '存'}</button>
    </>}>
      <div className="stack" style={{ gap: 8 }}>
        {prepErr && <div className="dangerline small">拼任务出错：{prepErr}</div>}
        {!job && !prepErr && <div className="small muted">正在准备任务…</div>}
        {job && (
          <div className="row small" style={{ gap: 6, flexWrap: 'wrap' }}>
            {!text.trim()
              ? <button className="btn primary sm" disabled={running} onClick={() => void run(false)}>{steps?.length ? `开始（拆成 ${steps.length} 条逐条写）` : '开始'}</button>
              : <button className="btn sm" disabled={running} onClick={() => { if (confirm('从头重写？现在的结果会被替换')) void run(false); }}>从头重写</button>}
            {steps?.length && retryIndices.length > 0 && retryIndices.length < steps.length && (
              <button className="btn sm" disabled={running} onClick={() => void runSteps(retryIndices)}>只重跑未通过的（{retryIndices.length} 条）</button>
            )}
            <button className="btn ghost sm" onClick={() => setShowTask(!showTask)}>{showTask ? '收起任务' : '看给模型的任务'}</button>
            <button className="btn ghost sm" onClick={() => setShowTrace(!showTrace)}>{showTrace ? '收起请求 / 返回' : `看请求 / 返回${traceRounds.length ? `（${traceRounds.length} 轮）` : ''}`}</button>
            <span className="tiny faint">
              {planned ? `每次发：说明书 ${planned.spec.length} 字 + 例子 ${planned.examples.length} 字${steps?.length ? '' : ` + 任务 ${job.task.length} 字`}` : ''}
            </span>
            <span className="muted">{step}</span>
          </div>
        )}
        {steps?.length && stepRuns.length > 0 && (
          <div className="stack" style={{ gap: 4 }}>
            <div className="row small" style={{ gap: 4, flexWrap: 'wrap' }}>
              {stepRuns.map((sr, i) => (
                <button
                  key={sr.key}
                  type="button"
                  className={`btn sm ${i === activeIdx ? 'primary' : 'ghost'}`}
                  disabled={running}
                  onClick={() => setActiveIdx(i)}
                  title={sr.problems.length ? sr.problems.join('\n') : sr.label}
                >
                  {STATUS_ICON[sr.status]} {sr.label}{sr.totalRounds ? ` (${sr.totalRounds}轮)` : ''}
                </button>
              ))}
            </div>
            {!running && activeRun && (
              <div className="row small muted" style={{ gap: 6 }}>
                <span>当前看：{activeRun.label}</span>
                <button className="btn ghost sm" onClick={() => void runSteps([activeIdx])}>重跑这一条</button>
              </div>
            )}
          </div>
        )}
        {showTask && job && <pre className="json" style={{ maxHeight: 240, overflow: 'auto', whiteSpace: 'pre-wrap' }}>{activeTask}</pre>}
        {showTrace && job && <AiTrace initial={traceInitial} rounds={traceRounds} />}
        {err && <div className="dangerline small">{err}</div>}
        {text.trim() !== '' && <>
          <Field label="结果（可以直接改，改完点「重新检查」）">
            <textarea className="mono" rows={14} value={text} onChange={(e) => { setText(e.target.value); setChecked(false); }} spellCheck={false} />
          </Field>
          <div className="row small" style={{ gap: 6 }}>
            <button className="btn ghost sm" disabled={running} onClick={() => void recheck()}>重新检查</button>
            {checked && !problems.length && <span className="ok">检查通过（结构、审计、试算）</span>}
          </div>
          {problems.length > 0 && <div className="dangerline small">{problems.map((x, i) => <div key={i}>{x}</div>)}</div>}
          <Field label={steps?.length ? `修改意见（针对上面选中的「${steps[activeIdx]?.label}」）` : '修改意见（写给模型，比如「豁免失败才倒地」「这是附赠动作」）'}>
            <textarea rows={2} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
          </Field>
          <div className="row" style={{ gap: 6 }}>
            {steps?.length ? (
              <select value={activeIdx} disabled={running} onChange={(e) => setActiveIdx(Number(e.target.value))}>
                {steps.map((s, i) => <option key={s.key} value={i}>{s.label}</option>)}
              </select>
            ) : null}
            <button className="btn sm" disabled={running || !feedback.trim()} onClick={() => void run(true)}>
              {steps?.length ? `按意见改「${steps[activeIdx]?.label}」` : '按意见再改'}
            </button>
          </div>
        </>}
        <div className="tiny faint">AI 写的会标「AI · 未审」。检查只保证写法合法、跑起来不出错，意思对不对要人看。</div>
      </div>
    </Dialog>
  );
}

/** AI 接口设置（自带密钥）的对话框：设置面板里内嵌用的是下面那个表单 */
export function AiSettingsDialog(p: { onClose: () => void; onSaved: () => void }) {
  return (
    <Dialog title="AI 接口（自带密钥）" size="wide" onClose={p.onClose}>
      <AiSettingsForm onSaved={p.onSaved} />
    </Dialog>
  );
}

/**
 * AI 接口的表单主体：接口地址 / 模型 / 密钥，只存浏览器。
 * 单独一个组件是为了上栏的「设置」面板能内嵌它（不再套一层对话框）。
 */
export function AiSettingsForm(p: { onSaved?: () => void } = {}) {
  const cur = useAiSettings();
  const [s, setS] = useState<AiSettings>(cur ?? { baseUrl: AI_PRESETS[0].baseUrl, model: AI_PRESETS[0].model, key: '' });
  const [msg, setMsg] = useState('');
  const [saved, setSaved] = useState(false);
  const test = async () => {
    setMsg('试一下…');
    try {
      const out = await makeChat(s, { json: false })([{ role: 'user', content: '回答两个字：可以' }]);
      setMsg(`通了：${out.slice(0, 40)}`);
    } catch (e) { setMsg((e as Error).message); }
  };
  const save = () => {
    setAiSettings({ baseUrl: s.baseUrl.trim(), model: s.model.trim(), key: s.key.trim(), lookup: s.lookup !== false });
    setSaved(true);
    setMsg('存好了（只在这个浏览器里）');
    p.onSaved?.();
  };
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="small muted">OpenAI 兼容的接口。密钥只存在这个浏览器里，浏览器直接调用，不经过我们的服务器。</div>
      <div className="row small" style={{ gap: 4, flexWrap: 'wrap' }}>
        {AI_PRESETS.map((x) => <button key={x.label} className="btn ghost sm" onClick={() => { setS({ ...s, baseUrl: x.baseUrl, model: x.model }); setSaved(false); }}>{x.label}</button>)}
      </div>
      <Field label="接口地址（到 /v1 为止）"><input value={s.baseUrl} onChange={(e) => { setS({ ...s, baseUrl: e.target.value }); setSaved(false); }} placeholder="https://api.deepseek.com/v1" /></Field>
      <Field label="模型"><input value={s.model} onChange={(e) => { setS({ ...s, model: e.target.value }); setSaved(false); }} /></Field>
      <Field label="密钥"><input type="password" value={s.key} onChange={(e) => { setS({ ...s, key: e.target.value }); setSaved(false); }} autoComplete="off" /></Field>
      <label className="row small" style={{ gap: 6, alignItems: 'flex-start' }}>
        <input type="checkbox" checked={s.lookup !== false} onChange={(e) => { setS({ ...s, lookup: e.target.checked }); setSaved(false); }} />
        <span>让 AI 按需查资料（推荐）——先给它一份几千字的速览，它要细节时自己来查（节点定义、时机、现成条目），省上下文。
          关掉就是老办法：一次把整份说明书和全部例子发过去，小模型不会用查询协议时才关。</span>
      </label>
      <div className="tiny faint">开着时第一次请求只有一万字左右；关掉时一次要约 3 万 token 的说明书和例子。</div>
      <div className="row" style={{ gap: 6 }}>
        {cur && <button className="btn ghost sm danger" onClick={() => { setAiSettings(null); setS({ baseUrl: AI_PRESETS[0].baseUrl, model: AI_PRESETS[0].model, key: '' }); setMsg('清掉了'); setSaved(false); }}>清除</button>}
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={() => void test()}>试一下</button>
        <button className="btn primary" disabled={!s.baseUrl.trim() || !s.model.trim()} onClick={save}>{saved ? '已保存' : '保存'}</button>
      </div>
      {msg && <div className="small">{msg}</div>}
    </div>
  );
}
