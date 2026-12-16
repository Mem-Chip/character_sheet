/** 掷骰播放时顶上的提示条：在掷什么（对应的那行日志）；轻量 2D 模式同时展示骰面徽章。和动画一起消失，也可以点击跳过或手动关 */
import { useSyncExternalStore } from 'react';
import { closeCaption, diceCaption, skipDiceFx, subscribeCaption } from '../../lib/dicefx';

export function DiceCaption() {
  const c = useSyncExternalStore(subscribeCaption, diceCaption);
  if (!c) return null;
  return (
    <div className={`dice-cap${c.lite ? ' lite' : ''}`} data-dice-noskip onClick={c.lite ? skipDiceFx : undefined} title={c.lite ? '点击立即跳过' : undefined}>
      <div className="t">{c.title}{c.settled && c.result && <b> → {c.result}</b>}{!c.settled && c.lite && <span className="dice-cap-spin"> 掷骰中…</span>}</div>
      {c.lite && c.dice && c.dice.length > 0 && (
        <div className="dice-cap-chips">
          {c.dice.map((d, i) => (
            <span
              key={i}
              className={`dice-chip${d.dropped ? ' dropped' : ''}${!c.settled ? ' rolling' : ''}`}
              style={d.color ? { borderColor: d.color } : undefined}
            >
              <span className="f">d{d.faces}</span>
              <b>{d.blank ? '?' : c.settled ? (d.value ?? '?') : '…'}</b>
            </span>
          ))}
        </div>
      )}
      {c.settled && c.detail && <div className="d">{c.detail}</div>}
      <button className="tag-x" onClick={(e) => { e.stopPropagation(); closeCaption(); }} title="关闭提示">✕</button>
    </div>
  );
}
