/**
 * 后端 P0 缺陷修复与性能优化单测：
 * - gate.ts：密码 / 会话 / 封禁热路径内存缓存与失效
 * - encounters.ts：refreshRules 传 campaignId、rejected 不写库/不广播/不污染 actingAs、
 *   SSE 写防护、vision.explore 延迟合并刷盘、live 空闲淘汰、evictCampaign 清理挂账与连接
 */
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeCombatant, makeView, type HouseRule } from '../src/combat';
import { createEncounters } from '../server/encounters';
import { BAN_HOURS, MAX_FAILS, createGate } from '../server/gate';

type Row = Record<string, unknown>;

/* ───────────── Gate 缓存测试 ───────────── */

function setupGate() {
  const db = new DatabaseSync(':memory:');
  let t = 1_000_000;
  let reads = 0;
  const gate = createGate({
    one: (sql, ...a) => { reads++; return db.prepare(sql).get(...a) as Row | undefined; },
    all: (sql, ...a) => { reads++; return db.prepare(sql).all(...a) as Row[]; },
    run: (sql, ...a) => db.prepare(sql).run(...a),
    exec: (sql) => db.exec(sql),
    now: () => t,
  });
  const req = (ip: string, token?: string) =>
    ({ headers: { 'cf-connecting-ip': ip, ...(token ? { cookie: `dnd2_gate=${token}` } : {}) }, socket: {} }) as unknown as IncomingMessage;
  return { gate, db, req, reads: () => reads, resetReads: () => { reads = 0; }, tick: (ms: number) => { t += ms; } };
}

describe('gate 内存缓存热路径', () => {
  it('登录后的 gate.passed 热路径执行 0 次 SQLite 查询', () => {
    const { gate, req, reads, resetReads } = setupGate();
    gate.setPassword('secret-1');
    const login = gate.login('1.2.3.4', 'secret-1');
    expect(login.ok).toBe(true);
    const token = login.ok ? login.token : '';

    resetReads();
    for (let i = 0; i < 20; i++) {
      expect(gate.passed(req('1.2.3.4', token))).toBe(true);
    }
    expect(reads()).toBe(0);
  });

  it('冷启动已有会话首次命中库后进入缓存，后续 0 查询；setPassword 立即清空缓存', () => {
    const { gate, db, req, reads, resetReads } = setupGate();
    gate.setPassword('secret-1');
    const login = gate.login('1.2.3.4', 'secret-1');
    const token = login.ok ? login.token : '';

    // 模拟进程重启：用同一份 SQLite 创建新的 gate 实例
    let reads2 = 0;
    let t2 = 1_000_000;
    const gate2 = createGate({
      one: (sql, ...a) => { reads2++; return db.prepare(sql).get(...a) as Row | undefined; },
      all: (sql, ...a) => { reads2++; return db.prepare(sql).all(...a) as Row[]; },
      run: (sql, ...a) => db.prepare(sql).run(...a),
      exec: (sql) => db.exec(sql),
      now: () => t2,
    });
    expect(gate2.passed(req('1.2.3.4', token))).toBe(true);
    expect(reads2).toBeGreaterThan(0);

    reads2 = 0;
    expect(gate2.passed(req('1.2.3.4', token))).toBe(true);
    expect(gate2.passed(req('1.2.3.4', token))).toBe(true);
    expect(reads2).toBe(0);

    // 改密码后旧缓存立即失效
    gate2.setPassword('secret-2');
    expect(gate2.passed(req('1.2.3.4', token))).toBe(false);

    // 关闭门禁后也直接走缓存 0 查询放行
    gate2.setPassword(null);
    reads2 = 0;
    expect(gate2.passed(req('9.9.9.9'))).toBe(true);
    expect(reads2).toBe(0);
    // 消除 unused 警告
    resetReads();
    expect(reads()).toBe(0);
    t2 += 1;
  });

  it('会话缓存遵守 90 天过期与封禁状态同步', () => {
    const { gate, req, reads, resetReads, tick } = setupGate();
    gate.setPassword('secret-1');
    const login = gate.login('2.2.2.2', 'secret-1');
    const token = login.ok ? login.token : '';

    // 封禁后热路径同样 0 查询拦下
    for (let i = 0; i < MAX_FAILS; i++) gate.login('2.2.2.2', 'wrong');
    resetReads();
    expect(gate.passed(req('2.2.2.2', token))).toBe(false);
    expect(reads()).toBe(0);

    // 解封后恢复
    gate.unban('2.2.2.2');
    resetReads();
    expect(gate.passed(req('2.2.2.2', token))).toBe(true);
    expect(reads()).toBe(0);

    // 超过 90 天后缓存自动判定过期
    tick(90 * 86400_000 + 1);
    expect(gate.passed(req('2.2.2.2', token))).toBe(false);

    // 封禁自然到期
    const login2 = gate.login('3.3.3.3', 'secret-1');
    const token2 = login2.ok ? login2.token : '';
    for (let i = 0; i < MAX_FAILS; i++) gate.login('3.3.3.3', 'wrong');
    expect(gate.passed(req('3.3.3.3', token2))).toBe(false);
    tick(BAN_HOURS * 3600_000 + 1);
    expect(gate.passed(req('3.3.3.3', token2))).toBe(true);
  });

  it('跨进程 CLI 改密码、关闭门禁与解封 IP 在 TTL 到期后自动生效', () => {
    const { gate: serverGate, db, req, reads, resetReads, tick } = setupGate();
    // 第二个 gate 实例模拟独立 CLI 进程写同一份 SQLite
    let cliNow = 1_000_000;
    const cliGate = createGate({
      one: (sql, ...a) => db.prepare(sql).get(...a) as Row | undefined,
      all: (sql, ...a) => db.prepare(sql).all(...a) as Row[],
      run: (sql, ...a) => db.prepare(sql).run(...a),
      exec: (sql) => db.exec(sql),
      now: () => cliNow,
    });

    serverGate.setPassword('secret-1');
    const login = serverGate.login('4.4.4.4', 'secret-1');
    const token = login.ok ? login.token : '';
    expect(serverGate.passed(req('4.4.4.4', token))).toBe(true);

    // 1. CLI 进程解封被服务端封禁的 IP：TTL（10s）后服务端感知到已解封
    for (let i = 0; i < MAX_FAILS; i++) serverGate.login('5.5.5.5', 'wrong');
    expect(serverGate.passed(req('5.5.5.5', token))).toBe(false);
    cliGate.unban('5.5.5.5');
    tick(10_000);
    cliNow += 10_000;
    expect(serverGate.passed(req('5.5.5.5', token))).toBe(true);
    // 刷新完成后，下一个 TTL 窗口内依然 0 次 SQLite 查询
    resetReads();
    expect(serverGate.passed(req('5.5.5.5', token))).toBe(true);
    expect(reads()).toBe(0);

    // 2. CLI 进程改密码：TTL 后服务端感知到密码变更并自动清空旧会话缓存
    cliGate.setPassword('secret-2');
    tick(10_000);
    cliNow += 10_000;
    expect(serverGate.passed(req('4.4.4.4', token))).toBe(false);

    // 3. CLI 进程关闭门禁（--off）：TTL 后服务端放行无 cookie 请求
    cliGate.setPassword(null);
    tick(10_000);
    expect(serverGate.enabled()).toBe(false);
    expect(serverGate.passed(req('8.8.8.8'))).toBe(true);
  });
});

/* ───────────── Encounters 测试辅助 ───────────── */

class MockRes {
  status = 0;
  headers: Record<string, string> = {};
  chunks: string[] = [];
  writableEnded = false;
  destroyed = false;
  ended = false;
  throwOnWrite = false;
  writeCount = 0;
  writeHead(status: number, headers: Record<string, string> = {}) {
    this.status = status;
    this.headers = headers;
  }
  write(chunk: string) {
    this.writeCount++;
    if (this.throwOnWrite) throw new Error('EPIPE');
    this.chunks.push(chunk);
    return true;
  }
  end(chunk?: string) {
    if (chunk) this.chunks.push(chunk);
    this.ended = true;
    this.writableEnded = true;
  }
}

function setupEncounters(opts: { ownerRules?: (ownerId: number, campaignId?: string) => HouseRule[] } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE campaigns (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE cards (id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL, data TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL, campaign_id TEXT, deleted INTEGER NOT NULL DEFAULT 0, pending TEXT);
    INSERT INTO users (id, name) VALUES (1, 'DM'), (2, 'Alice');
    INSERT INTO campaigns (id, name) VALUES ('camp-1', '测试战役');
    INSERT INTO cards (id, owner_id, data, rev, updated, campaign_id) VALUES ('card-alice', 2, '{"name":"爱丽丝"}', 1, 1000, 'camp-1');
  `);

  let t = 1_000_000;
  const sqlWrites: string[] = [];
  const roles: Record<string, 'dm' | 'player' | null> = { '1:camp-1': 'dm', '2:camp-1': 'player' };
  let lastReply: { status: number; data: unknown } = { status: 0, data: null };

  const encounters = createEncounters({
    one: (sql, ...a) => db.prepare(sql).get(...a) as Row | undefined,
    all: (sql, ...a) => db.prepare(sql).all(...a) as Row[],
    run: (sql, ...a) => {
      if (/^UPDATE\s+encounters/i.test(sql.trim())) sqlWrites.push(sql);
      return db.prepare(sql).run(...a);
    },
    exec: (sql) => db.exec(sql),
    bodyOf: async (req) => ((req as unknown as { __body?: Row }).__body ?? {}),
    send: (_res, status, data) => { lastReply = { status, data }; },
    roleIn: (u, cid) => roles[`${u.id}:${cid}`] ?? null,
    fail: (status, message) => Object.assign(new Error(message), { status }),
    ownerRules: opts.ownerRules,
    now: () => t,
  });

  const dm = { id: 1, name: 'DM' };
  const player = { id: 2, name: 'Alice' };

  async function call(user: { id: number; name: string }, method: string, path: string, body: Row = {}, url?: string) {
    const req = Object.assign(new EventEmitter(), { url: url ?? path, __body: body }) as unknown as IncomingMessage;
    const res = new MockRes() as unknown as ServerResponse;
    lastReply = { status: 0, data: null };
    await encounters(req, res, user, path, method);
    return { req: req as unknown as EventEmitter, res: res as unknown as MockRes, reply: lastReply };
  }

  async function createEnc(name = '遭遇1'): Promise<string> {
    const { reply } = await call(dm, 'POST', '/api/campaigns/camp-1/encounters', { name });
    return String((reply.data as Row).id);
  }

  return {
    db, encounters, dm, player, call, createEnc,
    sqlWrites,
    clearWrites: () => { sqlWrites.length = 0; },
    tick: (ms: number) => { t += ms; },
  };
}

function makePc(id: string) {
  return makeCombatant({ id, kind: 'pc', side: 'party', hp: 20, view: makeView({ name: '爱丽丝', ac: 15, hpMax: 20 }) });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('encounters P0 修复与性能优化', () => {
  it('refreshRules 必须传入 e.campaignId 给 ownerRules，防止规则越权', async () => {
    const calls: Array<{ ownerId: number; campaignId: string | undefined }> = [];
    const customRule: HouseRule = {
      id: 'hr-1',
      key: 'HR:camp_only',
      text: '战役限定房规',
      entry: { name: '战役限定房规' },
    };
    const ctx = setupEncounters({
      ownerRules: (ownerId, campaignId) => {
        calls.push({ ownerId, campaignId });
        return campaignId === 'camp-1' ? [customRule] : [];
      },
    });
    try {
      const encId = await ctx.createEnc();
      // 添加带卡角色，挂载 ownerRules 层
      await ctx.call(ctx.dm, 'POST', `/api/encounters/${encId}/act`, {
        op: 'dispatch',
        cmd: { type: 'addCombatant', combatant: makePc('pc-1') },
        owner: 2,
        cardId: 'card-alice',
      });
      calls.length = 0;

      // DM 触发 refreshRules
      const { reply } = await ctx.call(ctx.dm, 'POST', `/api/encounters/${encId}/act`, { op: 'refreshRules' });
      expect(reply.data).toEqual({ status: 'done' });
      expect(calls).toEqual([{ ownerId: 2, campaignId: 'camp-1' }]);
    } finally {
      ctx.encounters.dispose();
    }
  });

  it('命令被引擎 rejected 时不写库、不广播，且恢复 e.actingAs 原值', async () => {
    const ctx = setupEncounters();
    try {
      const encId = await ctx.createEnc();
      // 加入由玩家 2 控制的 PC
      await ctx.call(ctx.dm, 'POST', `/api/encounters/${encId}/act`, {
        op: 'dispatch',
        cmd: { type: 'addCombatant', combatant: makePc('pc-1') },
        owner: 2,
      });

      // 打开一个 SSE 订阅观察广播
      const stream = await ctx.call(ctx.player, 'GET', `/api/encounters/${encId}/stream`);
      stream.res.chunks.length = 0;
      ctx.clearWrites();

      // DM 针对 pc-1 发起必定被引擎拒绝的命令（重复添加同 id 参与者）
      const { reply } = await ctx.call(ctx.dm, 'POST', `/api/encounters/${encId}/act`, {
        op: 'dispatch',
        cmd: { type: 'addCombatant', combatant: makePc('pc-1') },
      });
      expect((reply.data as Row).status).toBe('rejected');
      expect(stream.res.chunks).toHaveLength(0);
      expect(ctx.sqlWrites).toHaveLength(0);

      // 确认 e.actingAs 未被污染为 'pc-1'
      const stateRes = await ctx.call(ctx.dm, 'GET', `/api/encounters/${encId}`);
      expect((stateRes.reply.data as Row).actingAs).toBeNull();

      // 也验证 override 被拒时不写库、不广播
      const ov = await ctx.call(ctx.dm, 'POST', `/api/encounters/${encId}/act`, {
        op: 'override',
        txIndex: 999,
        patch: { roll: 0, total: 20 },
      });
      expect((ov.reply.data as Row).status).toBe('rejected');
      expect(stream.res.chunks).toHaveLength(0);
      expect(ctx.sqlWrites).toHaveLength(0);
    } finally {
      ctx.encounters.dispose();
    }
  });

  it('SSE 广播与 RTC 转发遇断线客户端时隔离异常并移除失效连接', async () => {
    const ctx = setupEncounters();
    try {
      const encId = await ctx.createEnc();
      const sBroken = await ctx.call(ctx.dm, 'GET', `/api/encounters/${encId}/stream`, {}, `/api/encounters/${encId}/stream?peer=peer1`);
      const sHealthy = await ctx.call(ctx.player, 'GET', `/api/encounters/${encId}/stream`, {}, `/api/encounters/${encId}/stream?peer=peer2`);
      sBroken.res.chunks.length = 0;
      sHealthy.res.chunks.length = 0;

      // 模拟第一个客户端底层 socket 异常断线
      sBroken.res.throwOnWrite = true;
      const beforeBrokenWrites = sBroken.res.writeCount;

      // 触发广播（ping）：不应抛错，健康客户端正常收到
      await ctx.call(ctx.dm, 'POST', `/api/encounters/${encId}/act`, { op: 'ping', x: 1, y: 2 });
      expect(sHealthy.res.chunks.some((c) => c.includes('event: ping'))).toBe(true);
      expect(sBroken.res.writeCount).toBe(beforeBrokenWrites + 1);

      // 失效 watcher 已被移除：再次广播不会再尝试写入已断线连接
      sHealthy.res.chunks.length = 0;
      await ctx.call(ctx.dm, 'POST', `/api/encounters/${encId}/act`, { op: 'ping', x: 3, y: 4 });
      expect(sHealthy.res.chunks.some((c) => c.includes('event: ping'))).toBe(true);
      expect(sBroken.res.writeCount).toBe(beforeBrokenWrites + 1);

      // RTC 转发遇到失效 peer 时隔离异常，健康 peer 仍正常收到
      const sBrokenPeer = await ctx.call(ctx.player, 'GET', `/api/encounters/${encId}/stream`, {}, `/api/encounters/${encId}/stream?peer=peer3`);
      const sDmPeer = await ctx.call(ctx.dm, 'GET', `/api/encounters/${encId}/stream`, {}, `/api/encounters/${encId}/stream?peer=peer4`);
      sHealthy.res.chunks.length = 0;
      sBrokenPeer.res.destroyed = true;
      await ctx.call(ctx.dm, 'POST', `/api/encounters/${encId}/rtc`, { from: 'peer4', data: { t: 'hello' } });
      expect(sHealthy.res.chunks.some((c) => c.includes('event: rtc') && c.includes('"hello"'))).toBe(true);
      expect(sDmPeer.res.chunks.length).toBeGreaterThanOrEqual(1);
    } finally {
      ctx.encounters.dispose();
    }
  });

  it('SSE 心跳遇到断线客户端时清理定时器并移除连接', async () => {
    vi.useFakeTimers();
    const ctx = setupEncounters();
    try {
      const encId = await ctx.createEnc();
      const s = await ctx.call(ctx.player, 'GET', `/api/encounters/${encId}/stream`);
      const initialWrites = s.res.writeCount;
      s.res.throwOnWrite = true;

      // 第一次心跳触发失败并清理定时器
      vi.advanceTimersByTime(25_000);
      expect(s.res.writeCount).toBe(initialWrites + 1);

      // 后续周期不再触发写入
      vi.advanceTimersByTime(75_000);
      expect(s.res.writeCount).toBe(initialWrites + 1);
    } finally {
      ctx.encounters.dispose();
    }
  });

  it('vision.explore 高频上报延迟合并刷盘，并在 mapChanged 时取消重复落盘', async () => {
    vi.useFakeTimers();
    const ctx = setupEncounters();
    try {
      const encId = await ctx.createEnc();
      // 打开视线
      await ctx.call(ctx.dm, 'POST', `/api/encounters/${encId}/act`, { op: 'map', action: 'vision', on: true });
      ctx.clearWrites();

      // 连续 3 次探索上报：不应同步写库
      await ctx.call(ctx.player, 'POST', `/api/encounters/${encId}/act`, { op: 'map', action: 'vision', explore: ['0,0'] });
      await ctx.call(ctx.player, 'POST', `/api/encounters/${encId}/act`, { op: 'map', action: 'vision', explore: ['0,1'] });
      await ctx.call(ctx.player, 'POST', `/api/encounters/${encId}/act`, { op: 'map', action: 'vision', explore: ['0,2'] });
      expect(ctx.sqlWrites).toHaveLength(0);

      // 2 秒后合并成单次写库，全部格子完整落盘
      vi.advanceTimersByTime(2_000);
      expect(ctx.sqlWrites).toHaveLength(1);
      const row = ctx.db.prepare('SELECT meta FROM encounters WHERE id = ?').get(encId) as Row;
      const meta = JSON.parse(String(row.meta));
      expect(meta.map.vision.explored['2']).toEqual(['0,0', '0,1', '0,2']);

      // 再次探索后立刻触发 mapChanged：合并到该次写库，2 秒后不再多余写一次
      ctx.clearWrites();
      await ctx.call(ctx.player, 'POST', `/api/encounters/${encId}/act`, { op: 'map', action: 'vision', explore: ['1,0'] });
      expect(ctx.sqlWrites).toHaveLength(0);
      await ctx.call(ctx.dm, 'POST', `/api/encounters/${encId}/act`, { op: 'map', action: 'cover', on: true });
      expect(ctx.sqlWrites).toHaveLength(1);
      vi.advanceTimersByTime(3_000);
      expect(ctx.sqlWrites).toHaveLength(1);
    } finally {
      ctx.encounters.dispose();
    }
  });

  it('live 空闲超 20 分钟且无订阅者时先刷探索数据再淘汰，有订阅者时不淘汰', async () => {
    vi.useFakeTimers();
    const ctx = setupEncounters();
    try {
      const encId = await ctx.createEnc();
      await ctx.call(ctx.dm, 'POST', `/api/encounters/${encId}/act`, { op: 'map', action: 'vision', on: true });
      const stream = await ctx.call(ctx.player, 'GET', `/api/encounters/${encId}/stream`);
      ctx.clearWrites();

      // 有订阅者时即使空闲超 20 分钟也不淘汰
      ctx.tick(25 * 60_000);
      expect(ctx.encounters.sweepIdle()).toBe(0);

      // 断开订阅并产生待刷盘探索数据
      stream.req.emit('close');
      await ctx.call(ctx.player, 'POST', `/api/encounters/${encId}/act`, { op: 'map', action: 'vision', explore: ['5,5'] });
      expect(ctx.sqlWrites).toHaveLength(0);

      // 超过 20 分钟后淘汰：淘汰前先刷盘
      ctx.tick(21 * 60_000);
      expect(ctx.encounters.sweepIdle()).toBe(1);
      expect(ctx.sqlWrites).toHaveLength(1);
      const row = ctx.db.prepare('SELECT meta FROM encounters WHERE id = ?').get(encId) as Row;
      const meta = JSON.parse(String(row.meta));
      expect(meta.map.vision.explored['2']).toEqual(['5,5']);
    } finally {
      ctx.encounters.dispose();
    }
  });

  it('evictCampaign 关闭内存遭遇连接并清理 cards.pending 挂账', async () => {
    const ctx = setupEncounters();
    try {
      const encId = await ctx.createEnc();
      await ctx.call(ctx.dm, 'POST', `/api/encounters/${encId}/act`, {
        op: 'dispatch',
        cmd: { type: 'addCombatant', combatant: makePc('pc-1') },
        owner: 2,
        cardId: 'card-alice',
      });
      // 造成伤害使挂账写入 cards.pending
      await ctx.call(ctx.dm, 'POST', `/api/encounters/${encId}/act`, {
        op: 'dispatch',
        cmd: { type: 'adjustHp', id: 'pc-1', delta: -5 },
      });
      const before = ctx.db.prepare('SELECT pending FROM cards WHERE id = ?').get('card-alice') as Row;
      expect(before.pending).toBeTruthy();

      const stream = await ctx.call(ctx.player, 'GET', `/api/encounters/${encId}/stream`);
      expect(stream.res.ended).toBe(false);

      // 删除战役前调用 evictCampaign
      ctx.encounters.evictCampaign('camp-1');

      expect(stream.res.ended).toBe(true);
      const after = ctx.db.prepare('SELECT pending FROM cards WHERE id = ?').get('card-alice') as Row;
      expect(after.pending).toBeNull();
    } finally {
      ctx.encounters.dispose();
    }
  });

  it('evictCampaign 也能清理已被空闲淘汰出 live 的未归档遭遇挂账', async () => {
    const ctx = setupEncounters();
    try {
      const encId = await ctx.createEnc();
      await ctx.call(ctx.dm, 'POST', `/api/encounters/${encId}/act`, {
        op: 'dispatch',
        cmd: { type: 'addCombatant', combatant: makePc('pc-1') },
        owner: 2,
        cardId: 'card-alice',
      });
      await ctx.call(ctx.dm, 'POST', `/api/encounters/${encId}/act`, {
        op: 'dispatch',
        cmd: { type: 'adjustHp', id: 'pc-1', delta: -3 },
      });
      expect((ctx.db.prepare('SELECT pending FROM cards WHERE id = ?').get('card-alice') as Row).pending).toBeTruthy();

      // 先将遭遇淘汰出 live 内存
      ctx.tick(25 * 60_000);
      expect(ctx.encounters.sweepIdle()).toBe(1);

      // 删除战役时仍能清理挂账
      ctx.encounters.evictCampaign('camp-1');
      expect((ctx.db.prepare('SELECT pending FROM cards WHERE id = ?').get('card-alice') as Row).pending).toBeNull();
    } finally {
      ctx.encounters.dispose();
    }
  });
});
