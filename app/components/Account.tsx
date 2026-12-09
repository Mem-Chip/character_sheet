/** 顶栏的账户入口：没登录 = 登录 / 注册；登录了 = 同步状态、改密码、退出 */
import { useState } from 'react';
import { changePassword, login, logout, unsyncedLocalCards, uploadLocal, useSync } from '../lib/sync';
import { Dialog, Field } from './ui';

export function AccountButton() {
  const sync = useSync();
  // 打开时是哪个对话框就一直是哪个：登录成功后还要在同一个对话框里问「本机的卡要不要传」
  const [open, setOpen] = useState<null | 'login' | 'account'>(null);
  if (sync.checking) return null;
  const dot = sync.status === 'error' ? '同步失败' : sync.status === 'syncing' ? '同步中…' : '';
  return (
    <>
      <button className={'btn sm' + (sync.user ? '' : ' primary')} onClick={() => setOpen(sync.user ? 'account' : 'login')} title={sync.message || undefined}>
        {sync.user ? sync.user.name : '登录'}
        {dot && <span className={sync.status === 'error' ? 'dangerline' : 'faint'} style={{ marginLeft: 6 }}>{dot}</span>}
      </button>
      {open === 'account' && sync.user && <AccountDialog onClose={() => setOpen(null)} />}
      {open === 'login' && <LoginDialog onClose={() => setOpen(null)} />}
    </>
  );
}

function LoginDialog({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<string[] | null>(null);

  const submit = async () => {
    if (mode === 'register' && pw !== pw2) { setErr('两次输入的密码不一致'); return; }
    setBusy(true); setErr('');
    try {
      await login(name.trim(), pw, mode === 'register');
      const local = unsyncedLocalCards();
      if (local.length) setAsk(local.map((c) => c.id));
      else onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally { setBusy(false); }
  };

  if (ask) {
    return (
      <Dialog title="上传本地角色" onClose={() => { uploadLocal(ask, false); onClose(); }} footer={<>
        <button className="btn" onClick={() => { uploadLocal(ask, false); onClose(); }}>暂不上传</button>
        <button className="btn primary" onClick={() => { uploadLocal(ask, true); onClose(); }}>上传到账户</button>
      </>}>
        <p style={{ marginTop: 0 }}>当前设备上有 {ask.length} 张本地角色卡尚未同步至账户。上传后可跨设备访问并加入战役。</p>
        <p className="small muted" style={{ marginBottom: 0 }}>选择「暂不上传」的角色将保留在本地，后续仍可在卡片库中单独上传。</p>
      </Dialog>
    );
  }

  return (
    <Dialog title={mode === 'login' ? '登录' : '注册'} onClose={onClose} footer={<>
      <button className="btn ghost" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setErr(''); }}>
        {mode === 'login' ? '没有账户？注册' : '已有账户？登录'}
      </button>
      <span style={{ flex: 1 }} />
      <button className="btn primary" disabled={busy || !name.trim() || !pw} onClick={() => void submit()}>{mode === 'login' ? '登录' : '注册并登录'}</button>
    </>}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="用户名"><input autoFocus value={name} onChange={(e) => setName(e.target.value)} autoComplete="username" /></Field>
        <Field label="密码"><input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></Field>
        {mode === 'register' && <Field label="确认密码"><input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" /></Field>}
        {mode === 'register' && <div className="small muted">无需邮箱，用户名即为登录账号。如需重置密码请联系管理员。</div>}
        {err && <div className="dangerline small">{err}</div>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

function AccountDialog({ onClose }: { onClose: () => void }) {
  const sync = useSync();
  const [old, setOld] = useState('');
  const [pw, setPw] = useState('');
  const [msg, setMsg] = useState('');
  return (
    <Dialog title={sync.user!.name} onClose={onClose} footer={<>
      <button className="btn danger" onClick={() => {
        if (confirm('确认退出登录？云端角色将从本机移除，仅本地创建的未同步角色会保留。')) void logout().then(onClose);
      }}>退出登录</button>
    </>}>
      <div className="stack">
        <div className="small">
          同步状态：{sync.status === 'syncing' ? '同步中…' : sync.status === 'error' ? <span className="dangerline">同步失败（{sync.message}），稍后将自动重试</span> : '已同步'}
        </div>
        {sync.message && sync.status !== 'error' && <div className="small muted">{sync.message}</div>}
        <details>
          <summary className="small">修改密码</summary>
          <div className="stack" style={{ marginTop: 8 }}>
            <Field label="当前密码"><input type="password" value={old} onChange={(e) => setOld(e.target.value)} autoComplete="current-password" /></Field>
            <Field label="新密码"><input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" /></Field>
            <div className="row">
              <button className="btn sm" disabled={!old || pw.length < 4} onClick={() => {
                changePassword(old, pw).then(() => { setMsg('密码已更新'); setOld(''); setPw(''); }, (e: Error) => setMsg(e.message));
              }}>修改密码</button>
              {msg && <span className="small muted">{msg}</span>}
            </div>
          </div>
        </details>
      </div>
    </Dialog>
  );
}
