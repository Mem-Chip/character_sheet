/** 战役遭遇顶栏的音乐条：DM 共享 / 再加一个标签页（混音，每路调音量）/ 停止；玩家调音量、静音、（浏览器挡住时）点一下开始听；断了显示「正在重新连接」，自动连不上给一个手动重连的按钮 */
import { Tag } from '../../components/ui';
import { music, useMusic } from '../../lib/music';

export function MusicBar(p: { dm: boolean }) {
  const m = useMusic();
  return (
    <span className="music-bar">
      {p.dm && !m.hosting && (
        <button className="btn sm" onClick={() => void music.start()} title="选择一个标签页并勾选「同时共享标签页音频」，向所有成员播放该标签页的声音">
          ♪ 共享音乐
        </button>
      )}
      {m.hosting && (
        <>
          <Tag tone="accent">♪ 共享中 · {m.listeners} 人在听</Tag>
          {m.sources.map((s) => (
            <span key={s.id} className="music-src">
              <span>{s.label}</span>
              <input
                type="range" min={0} max={1.5} step={0.05} value={s.volume} aria-label={`${s.label} 音量`}
                title={`${s.label}：${Math.round(s.volume * 100)}%（仅调整发送给玩家的音量，不影响本地播放）`}
                onChange={(e) => music.setSourceVolume(s.id, Number(e.target.value))}
              />
              {m.sources.length > 1 && (
                <button className="btn ghost sm" onClick={() => music.removeSource(s.id)} title={`停止共享「${s.label}」`} aria-label={`移除「${s.label}」`}>✕</button>
              )}
            </span>
          ))}
          <button className="btn sm" onClick={() => void music.start()} title="添加另一个标签页进行混音播放（例如背景音乐与环境音效）">
            + 添加标签页
          </button>
          <button className="btn sm" onClick={() => music.stop()}>停止共享</button>
        </>
      )}
      {!m.hosting && m.from && (
        m.blocked
          ? <button className="btn sm" onClick={() => music.resume()}>♪ 点击收听 {m.from} 共享的音频</button>
          : (
            <>
              <button className="btn ghost sm" onClick={() => music.setMuted(!m.muted)} title={m.muted ? '取消静音' : '静音'}>
                ♪ {m.muted ? '已静音' : m.from}
              </button>
              <input
                type="range" min={0} max={1} step={0.05} value={m.volume} aria-label="音乐音量"
                onChange={(e) => music.setVolume(Number(e.target.value))}
              />
            </>
          )
      )}
      {!m.hosting && m.reconnecting && <Tag tone="warn">♪ 音频连接已断开，正在重连…</Tag>}
      {m.error && <Tag tone="warn" onRemove={() => music.clearError()}>{m.error}</Tag>}
      {!m.hosting && m.lost && !m.reconnecting && <button className="btn sm" onClick={() => music.reconnect()} title="重新连接 DM 的共享音频">♪ 重新连接</button>}
    </span>
  );
}
