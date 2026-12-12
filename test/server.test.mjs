import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createAppServer, configFromEnv, sharedModuleFile } from '../server.mjs';
import { setClock } from '../core.mjs';
import { readRecordLines } from '../records.mjs';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const sleep = ms => new Promise(r => setTimeout(r, ms));

// 假的 OpenAI 兼容接口：裁定请求返回第一个候选的 key；其他请求返回一段文字。
async function fakeLlm() {
  const calls = [];
  const state = { fail: false };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      const b = JSON.parse(body || '{}');
      calls.push({ auth: req.headers.authorization, body: b });
      if (state.fail) {
        res.writeHead(500);
        return res.end('boom');
      }
      const user = b.messages?.find(m => m.role === 'user')?.content || '';
      const m = user.match(/key=("(?:[^"\\]|\\.)*")/);
      const content = m ? JSON.stringify({ key: JSON.parse(m[1]), reason: '测试理由' }) : '钟声在雾中回荡。';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, calls, state, close: () => new Promise(r => server.close(r)) };
}

async function startApp(llmUrl, mode, extra = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-test-'));
  const { llm: llmExtra, ...rest } = extra;
  const app = await createAppServer({
    port: 0, host: '127.0.0.1', dataDir, cloudBridge: false, adminToken: 'admin-secret', quiet: true,
    enablePresets: true, recordMinHumans: 0, recordMinMinutes: 0, nightMinMs: 0,
    llm: {
      enabled: true, baseUrl: llmUrl, apiKey: 'sk-test', model: 'fake-model', mode, timeoutMs: 3000, nightBudgetMs: 25000, maxConcurrent: 2,
      narration: true, summary: true, minHumans: 0, dailyLimit: 0, roomCode: '', ...llmExtra
    },
    ...rest
  });
  const base = `http://127.0.0.1:${app.port}`;
  const call = async (p, body, token, headers = {}) => {
    const res = await fetch(base + p, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Player-Token': token } : {}), ...headers },
      body: body ? JSON.stringify({ ...body, playerToken: token }) : undefined
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data };
  };
  const act = async (code, action, payload, token) => {
    const r = await call(`/api/rooms/${code}`, { ...payload, action }, token);
    if (r.status !== 200) throw new Error(`${action}: ${r.data.error}`);
    return r.data.room;
  };
  const get = async (code, token) => (await call(`/api/rooms/${code}`, null, token)).data.room;
  const waitFor = async (fn, ms = 8000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const v = await fn();
      if (v) return v;
      await sleep(80);
    }
    throw new Error('等待超时');
  };
  const cleanup = async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  };
  return { app, dataDir, call, act, get, waitFor, cleanup };
}

const HOST = 'p_server_host_token1';
const STT = 'p_server_st_token_01';

async function playHostNight(t, code) {
  const view = await t.get(code, HOST);
  const me = view.seats[view.viewer.seat];
  const need = view.viewer.nightNeed || 0;
  if (!me.alive || me.nightDone) return;
  await t.act(code, 'night_action', { targets: [1, 2, 3].slice(0, need) }, HOST);
}

test('advise 模式：真人说书人裁定时附上大模型建议；终局写入记录、讲述与管理统计', async () => {
  const llm = await fakeLlm();
  const t = await startApp(llm.url, 'advise');
  try {
    const created = await t.call('/api/rooms', { name: '房主', fillBots: true, seatCount: 7, customCode: 'ADVISE', profileId: 'uprofileabc123' }, HOST);
    assert.equal(created.status, 200);
    const code = created.data.room.code;
    await t.act(code, 'claim_storyteller', { name: '说书人' }, STT);
    await t.act(code, 'start', {}, HOST);
    // 保证场上有洗衣妇：首夜一定有多个合法选项、一定会停下来等说书人（不用测试预设房间号，预设局不进入记录）。
    const d = (await t.get(code, STT)).storytellerView.setupDraft;
    const roles = [...d.roles];
    const tf = ['chef', 'empath', 'librarian', 'investigator', 'monk', 'soldier', 'mayor', 'virgin', 'slayer', 'ravenkeeper', 'undertaker', 'fortune'];
    if (!roles.includes('washerwoman')) roles[roles.findIndex(r => tf.includes(r))] = 'washerwoman';
    await t.act(code, 'st_setup', { op: 'update', roles, drunkAs: d.drunkAs, redHerring: d.redHerring, bluffKeys: d.bluffKeys.filter(b => b !== 'washerwoman') }, STT);
    await t.act(code, 'st_setup', { op: 'confirm' }, STT);
    await playHostNight(t, code);

    const pending = await t.waitFor(async () => {
      const v = (await t.get(code, STT)).storytellerView;
      return v.pending?.advice?.key ? v.pending : null;
    });
    assert.equal(pending.advice.model, 'fake-model');
    assert.equal(pending.advice.reason, '测试理由');
    assert.ok(pending.candidates.some(c => c.key === pending.advice.key));
    assert.equal(llm.calls[0].auth, 'Bearer sk-test');
    assert.equal((await t.get(code, HOST)).storytellerView, null, '玩家看不到说书人视图');

    await t.act(code, 'st_decide', { pendingId: pending.id, key: pending.advice.key }, STT);
    await t.act(code, 'st_auto', {}, STT);
    await t.waitFor(async () => (await t.get(code, HOST)).phase === 'day');
    await t.waitFor(async () => (await t.get(code, HOST)).logs.some(l => l.text.startsWith('🕯 ')), 5000);

    await t.act(code, 'st_tool', { tool: 'end', align: 'good' }, STT);
    const story = await t.waitFor(async () => (await t.get(code, HOST)).review?.story, 5000);
    assert.ok(story.length > 0);
    await t.act(code, 'feedback', { balance: 0, fun: 5 }, HOST);

    const files = fs.readdirSync(path.join(t.dataDir, 'records'));
    const lines = files.flatMap(f => fs.readFileSync(path.join(t.dataDir, 'records', f), 'utf8').trim().split('\n')).map(JSON.parse);
    const game = lines.find(l => l.type === 'game');
    assert.ok(game && lines.some(l => l.type === 'feedback' && l.recordId === game.id && l.fun === 5));
    assert.ok(game.decisions.some(d => d.advice), '记录里保留了大模型建议是否被采纳');
    const host = game.seats.find(s => s.human);
    assert.ok(host.profileId && host.profileId !== 'uprofileabc123', '档案号已匿名化');
    assert.ok(!JSON.stringify(lines).includes(HOST), '记录里不含令牌');

    assert.equal((await t.call('/api/admin/stats')).status, 401);
    const stats = await t.call('/api/admin/stats', null, null, { Authorization: 'Bearer admin-secret' });
    assert.equal(stats.data.stats.games, 1);
    assert.equal(stats.data.stats.feedback.count, 1);
    await sleep(700); // 持久化有 500ms 合并写入
    const saved = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'profiles.json'), 'utf8'));
    assert.equal(saved.pf_uprofileabc123?.games, 1, '玩家档案累积了场次');
    assert.ok(saved.pf_uprofileabc123.updatedAt > 0, '档案写入时记录最近更新时间');
  } finally {
    await t.cleanup();
    await llm.close();
  }
});

test('decide 模式：无真人说书人时由大模型在统计前几名里代为裁定；接口失败时退回统计推荐；夜晚有最短时长', async () => {
  const llm = await fakeLlm();
  const t = await startApp(llm.url, 'decide', { nightMinMs: 400 });
  try {
    const run = async customCode => {
      const created = await t.call('/api/rooms', { name: '房主', fillBots: true, seatCount: 7, customCode }, HOST);
      const code = created.data.room.code;
      await t.act(code, 'start', {}, HOST);
      await playHostNight(t, code);
      await t.waitFor(async () => (await t.get(code, HOST)).phase !== 'night');
      return t.app.rooms.get(code);
    };
    const t0 = Date.now();
    const room = await run('WASH01');
    assert.ok(Date.now() - t0 >= 400, '天亮不早于夜晚最短时长');
    const byLlm = room.stLog.filter(d => d.by === 'AI（大模型）');
    const prompt = llm.calls.find(c => c.body.response_format || /key=/.test(JSON.stringify(c.body)));
    assert.ok(!JSON.stringify(prompt.body).includes('善良胜率'), '代为裁定时不给大模型胜率数字');
    assert.ok(!JSON.stringify(prompt.body).includes('房主'), '提示词里没有玩家昵称');
    assert.ok(byLlm.length >= 1, '至少一次由大模型裁定');
    assert.ok(byLlm.every(d => d.note.includes('fake-model')));

    llm.state.fail = true;
    const room2 = await run('INVEST');
    const fallback = room2.stLog.filter(d => d.note && d.note.includes('采用统计推荐'));
    assert.ok(fallback.length >= 1, '大模型失败时退回统计推荐');
    assert.ok(room2.stLog.every(d => d.by !== 'AI（大模型）'));
  } finally {
    await t.cleanup();
    await llm.close();
  }
});

test('部署防护：创建房间限流、管理口令、未知接口与静态文件越权', async () => {
  const t = await startApp('http://127.0.0.1:9/v1', 'advise', { llm: { enabled: false } });
  try {
    let limited = false;
    for (let i = 0; i < 10; i++) {
      const r = await t.call('/api/rooms', { name: 'x', seatCount: 5 }, 'p_ratelimit_same');
      if (r.status === 429) limited = true;
    }
    assert.ok(limited, '同一玩家频繁创建房间被限流');
    assert.equal((await t.call('/api/rooms', { name: 'y', seatCount: 5 }, 'p_ratelimit_other')).status, 200, '同一 IP 下的其他玩家不受影响');
    assert.equal((await t.call('/api/admin/stats', null, null, { Authorization: 'Bearer admin-secret' })).status, 200);
    for (let i = 0; i < 5; i++) assert.equal((await t.call('/api/admin/records', null, null, { Authorization: 'Bearer wrong' })).status, 401);
    assert.equal((await t.call('/api/admin/stats', null, null, { Authorization: 'Bearer admin-secret' })).status, 429, '连续输错后锁定一段时间');
    assert.equal((await t.call('/api/admin/stats?key=admin-secret')).status, 400, '不接受 URL 里的口令');
    assert.equal((await t.call('/api/nope')).status, 404);
    const res = await fetch(`http://127.0.0.1:${t.app.port}/..%2fserver.mjs`);
    const text = await res.text();
    assert.ok(!text.includes('createAppServer'), '不能读到 dist 目录以外的源码');
    const page = await fetch(`http://127.0.0.1:${t.app.port}/`);
    assert.ok(page.headers.get('content-security-policy')?.includes("default-src 'self'"));
    const mod = await fetch(`http://127.0.0.1:${t.app.port}/knowledge.mjs`);
    assert.equal(mod.status, 200);
    const secret = await fetch(`http://127.0.0.1:${t.app.port}/llm.mjs`);
    assert.ok(!(await secret.text()).includes('LlmClient'), '服务端专用模块不对外提供');
    for (const ok of ['/core.mjs', '/rules/night.mjs', '/ai/belief/worlds.mjs', '/editions/tb/roles.mjs']) assert.ok(sharedModuleFile(ok), `共享模块可访问：${ok}`);
    for (const bad of ['/server.mjs', '/llm.mjs', '/records.mjs', '/scripts/build.mjs', '/test/x.mjs', '/rules/../server.mjs', '/rules/%2e%2e/server.mjs', '/core/x.js', '/core/.hidden.mjs', '/ai//x.mjs']) assert.equal(sharedModuleFile(bad), null, `不对外：${bad}`);
  } finally {
    await t.cleanup();
  }
});

test('限流按实际执行操作的令牌计：请求体固定一个令牌、每次换请求头令牌绕不过；解锁码错误次数按 IP 累计，换着自建房间爆破无效', async () => {
  const t = await startApp('http://127.0.0.1:9/v1', 'advise', { llm: { enabled: false, roomCode: 'open-sesame' } });
  const base = `http://127.0.0.1:${t.app.port}`;
  const post = (code, headerToken, body) => fetch(`${base}/api/rooms/${code}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(headerToken ? { 'X-Player-Token': headerToken } : {}) }, body: JSON.stringify(body)
  }).then(async r => ({ status: r.status, data: await r.json() }));
  try {
    const code = (await t.call('/api/rooms', { name: '房主', seatCount: 5, fillBots: true }, HOST)).data.room.code;
    // 旧实现：限流按请求头令牌计、操作却按请求体令牌执行，于是每次换请求头就能以房主身份无限刷。
    let asHost = 0;
    for (let i = 0; i < 245; i++) {
      const r = await post(code, `p_rotate_${String(i).padStart(4, '0')}`, { action: 'chat', text: `刷屏${i}`, playerToken: HOST });
      if (r.status === 200 && r.data.room.viewer.isHost) asHost++;
    }
    assert.equal(asHost, 0, '有请求头令牌时，请求体里的令牌不起作用');
    assert.equal(t.app.rooms.get(code).logs.filter(l => l.kind === 'chat' && l.seat === 0 && l.text.startsWith('刷屏')).length, 0, '没有一条以房主身份发出');
    const statuses = [];
    for (let i = 0; i < 242; i++) statuses.push((await post(code, HOST, { action: 'chat', text: `正常${i}` })).status);
    assert.equal(statuses.filter(s => s === 200).length, 240, '同一令牌 240 次/分钟以内正常');
    assert.ok(statuses.slice(240).every(s => s === 429), '超过后被限流');
    // 没有请求头时按请求体里的令牌执行与计数（兼容旧客户端）。
    const legacy = await post(code, '', { action: 'chat', text: '旧客户端', playerToken: 'p_legacy_client1' });
    assert.equal(legacy.status, 200);

    // 同一 IP 在 3 个自建房间里各输错 2 次：第 6 次即被拦下（每个房间单独只错了 2 次）。
    const results = [];
    for (let k = 0; k < 3; k++) {
      const host = `p_unlock_host_${k}0`;
      const c = (await t.call('/api/rooms', { name: `房主${k}`, seatCount: 5, fillBots: true }, host)).data.room.code;
      for (let j = 0; j < 2; j++) results.push((await post(c, host, { action: 'llm_unlock', code: 'wrong' })).data.error);
    }
    assert.deepEqual(results.slice(0, 5).map(e => /解锁码错误/.test(e)), [true, true, true, true, true]);
    assert.match(results[5], /尝试次数过多/);
  } finally {
    await t.cleanup();
  }
});


test('大模型费用护栏：最少真人数、房间解锁码、每日上限；对局记录门槛', async () => {
  const llm = await fakeLlm();
  const t = await startApp(llm.url, 'decide', { recordMinHumans: 2, llm: { minHumans: 2, roomCode: 'open-sesame', dailyLimit: 3 } });
  try {
    const created = await t.call('/api/rooms', { name: '房主', fillBots: true, seatCount: 7, customCode: 'WASH01' }, HOST);
    const code = created.data.room.code;
    assert.deepEqual(created.data.room.llm, { enabled: false, narration: true, locked: true, unlocked: false });
    const wrong = await t.call(`/api/rooms/${code}`, { action: 'llm_unlock', code: 'nope' }, HOST);
    assert.equal(wrong.status, 400);
    assert.match(wrong.data.error, /解锁码错误/);
    assert.equal((await t.call(`/api/rooms/${code}`, { action: 'llm_unlock', code: 'open-sesame' }, 'p_not_host_123')).status, 400, '只有房主能解锁');
    const ok = await t.act(code, 'llm_unlock', { code: 'open-sesame' }, HOST);
    assert.equal(ok.llm.enabled, true, '解锁后即使只有 1 名真人也启用');

    await t.act(code, 'start', {}, HOST);
    await playHostNight(t, code);
    await t.waitFor(async () => (await t.get(code, HOST)).phase !== 'night');
    assert.ok(llm.calls.length <= 3, `每日上限 3 次，实际 ${llm.calls.length}`);

    // 未解锁的房间：不调用大模型，统计模型照常裁定。
    const before = llm.calls.length;
    const r2 = (await t.call('/api/rooms', { name: '房主', fillBots: true, seatCount: 7, customCode: 'INVEST' }, HOST)).data.room.code;
    await t.act(r2, 'start', {}, HOST);
    await playHostNight(t, r2);
    await t.waitFor(async () => (await t.get(r2, HOST)).phase !== 'night');
    assert.equal(llm.calls.length, before);
    assert.ok(t.app.rooms.get(r2).stLog.every(d => d.by !== 'AI（大模型）'));

    // 只有 1 名真人的对局不写入记录（门槛 2）。
    await t.act(r2, 'claim_storyteller', { name: '房主' }, HOST);
    await t.act(r2, 'st_tool', { tool: 'end', align: 'good' }, HOST);
    assert.equal(t.app.rooms.get(r2).phase, 'end');
    const recDir = path.join(t.dataDir, 'records');
    const lines = fs.readdirSync(recDir).flatMap(f => fs.readFileSync(path.join(recDir, f), 'utf8').trim().split('\n').filter(Boolean));
    assert.equal(lines.length, 0, '真人太少的对局不进入记录');
  } finally {
    await t.cleanup();
    await llm.close();
  }
});

test('对局记录跨重启：终局后重启再交问卷，记录里恰好一局（时长不含停机时间）和一份问卷；不够格的短局重启后也不会混入', async () => {
  let now = Date.UTC(2027, 0, 1, 12, 0, 0);
  setClock(() => now);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-restart-'));
  const start = () => createAppServer({ port: 0, host: '127.0.0.1', dataDir, cloudBridge: false, quiet: true, recordMinHumans: 0, recordMinMinutes: 5, nightMinMs: 0, llm: { enabled: false } });
  const post = async (app, p, body) => {
    const res = await fetch(`http://127.0.0.1:${app.port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player-Token': HOST }, body: JSON.stringify(body) });
    const data = await res.json();
    if (res.status !== 200) throw new Error(`${body.action || 'create'}: ${data.error}`);
    return data.room;
  };
  // 房主坐说书人席，AI 补满座位；开局后过 minutes 分钟由说书人直接判定终局。
  const playToEnd = async (app, code, minutes) => {
    await post(app, '/api/rooms', { name: '房主', seatCount: 5, fillBots: true, customCode: code });
    await post(app, `/api/rooms/${code}`, { action: 'claim_storyteller', name: '说书人' });
    await post(app, `/api/rooms/${code}`, { action: 'start' });
    await post(app, `/api/rooms/${code}`, { action: 'st_setup', op: 'confirm' });
    now += minutes * 60e3;
    assert.equal((await post(app, `/api/rooms/${code}`, { action: 'st_tool', tool: 'end', align: 'good' })).phase, 'end');
  };
  const lines = type => readRecordLines(path.join(dataDir, 'records')).filter(l => l.type === type);
  let app = null;
  try {
    app = await start();
    await playToEnd(app, 'LONG01', 10);
    await playToEnd(app, 'SHORT1', 2);
    assert.equal(lines('game').length, 1, '只有够格的那局写入记录');
    await app.close();
    app = null;

    now += 25 * 60e3; // 停机 25 分钟
    app = await start();
    await post(app, '/api/rooms/LONG01', { action: 'feedback', fun: 4, balance: 0 });
    await post(app, '/api/rooms/SHORT1', { action: 'feedback', fun: 2 });
    const games = lines('game');
    assert.equal(games.length, 1, '重启后不会再写一条重复的对局记录');
    assert.equal(games[0].durationMin, 10, '时长按终局时刻计算，不含停机时间');
    const fb = lines('feedback');
    assert.equal(fb.length, 1, '重启后的第一份问卷照常写入，短局的问卷不写');
    assert.equal(fb[0].recordId, games[0].id);
  } finally {
    setClock(null);
    await app?.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
// ── 上线适配：反代真实 IP、SSE、URL 令牌、健康检查、DATA_DIR ──

/** 读取一条 SSE 流：记录每个 data 帧（解析后的房间视图）和注释心跳次数。 */
async function openSse(base, code, token, headers = {}) {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/api/rooms/${code}/events`, { headers: { 'X-Player-Token': token, ...headers }, signal: ctrl.signal });
  const s = { res, frames: [], pings: 0, close: () => ctrl.abort() };
  if (!res.ok) return s;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let k;
        while ((k = buf.indexOf('\n\n')) !== -1) {
          const chunk = buf.slice(0, k);
          buf = buf.slice(k + 2);
          if (chunk.startsWith(': ping')) s.pings++;
          const data = chunk.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
          if (data) s.frames.push(JSON.parse(data));
        }
      }
    } catch {}
  })();
  return s;
}

test('配置：ADMIN_PASSWORD（兼容 ADMIN_TOKEN）、TRUST_PROXY、DATA_DIR 从环境变量读取', () => {
  const c = configFromEnv({ ADMIN_PASSWORD: 'pw-new', ADMIN_TOKEN: 'pw-old', TRUST_PROXY: '1', DATA_DIR: '/app/data', NIGHT_MIN_MS: '6000' });
  assert.equal(c.adminToken, 'pw-new', 'ADMIN_PASSWORD 优先');
  assert.equal(configFromEnv({ ADMIN_TOKEN: 'pw-old' }).adminToken, 'pw-old');
  assert.equal(c.trustProxy, true);
  assert.equal(configFromEnv({ TRUST_PROXY: '0' }).trustProxy, false);
  assert.equal(configFromEnv({}).trustProxy, false, '默认不信任代理头');
  assert.equal(c.dataDir, '/app/data');
  assert.equal(c.nightMinMs, 6000);
});

test('反代真实 IP：TRUST_PROXY=1 时按 CF-Connecting-IP → X-Real-IP → X-Forwarded-For 首段计口令锁定与限流；关闭时忽略这些头', async () => {
  const A = '203.0.113.7';
  const B = '198.51.100.9';
  const t = await startApp('http://127.0.0.1:9/v1', 'advise', { llm: { enabled: false }, trustProxy: true });
  try {
    const admin = (headers, pw = 'wrong') => t.call('/api/admin/stats', null, null, { Authorization: `Bearer ${pw}`, ...headers }).then(r => r.status);
    for (let i = 0; i < 5; i++) assert.equal(await admin({ 'CF-Connecting-IP': A }), 401);
    assert.equal(await admin({ 'CF-Connecting-IP': A }, 'admin-secret'), 429, 'A 连错 5 次后被锁');
    assert.equal(await admin({ 'CF-Connecting-IP': B }, 'admin-secret'), 200, '同一反代后面的其他真实 IP 不受影响');
    assert.equal(await admin({ 'CF-Connecting-IP': B, 'X-Real-IP': A }, 'admin-secret'), 200, 'CF-Connecting-IP 优先于 X-Real-IP');
    assert.equal(await admin({ 'X-Real-IP': A }, 'admin-secret'), 429, '没有 CF 头时用 X-Real-IP');
    assert.equal(await admin({ 'X-Real-IP': B, 'X-Forwarded-For': A }, 'admin-secret'), 200, 'X-Real-IP 优先于 X-Forwarded-For');
    assert.equal(await admin({ 'X-Forwarded-For': `${A}, 172.18.0.2` }, 'admin-secret'), 429, 'X-Forwarded-For 取第一段');
    assert.equal(await admin({ 'X-Forwarded-For': `${B}, ${A}` }, 'admin-secret'), 200);
    assert.equal(await admin({ 'CF-Connecting-IP': 'not-an-ip', 'X-Real-IP': A }, 'admin-secret'), 429, '非法值跳过，落到下一个头');
    assert.equal(await admin({ 'CF-Connecting-IP': '[2001:DB8::1]' }), 401);
    assert.equal(await admin({}, 'admin-secret'), 200, '没有代理头时按 TCP 对端计');

    // 建房的单 IP 上限（30 次/分钟）按真实 IP 计：15 人同一出口不会被误杀；同一出口用满后，其他出口照常。
    const create = (ip, i) => t.call('/api/rooms', { name: `p${i}`, seatCount: 5 }, `p_ip_${ip.replace(/\W/g, '')}_${i}`, { 'CF-Connecting-IP': ip }).then(r => r.status);
    const first15 = await Promise.all(Array.from({ length: 15 }, (_, i) => create(A, i)));
    assert.deepEqual(first15, Array(15).fill(200), '15 人同出口并发建房全部成功');
    for (let i = 15; i < 30; i++) assert.equal(await create(A, i), 200);
    assert.equal(await create(A, 30), 429, '同一真实 IP 超过 30 次/分钟');
    assert.equal(await create(B, 0), 200, '其他真实 IP 不受影响');
  } finally {
    await t.cleanup();
  }

  const off = await startApp('http://127.0.0.1:9/v1', 'advise', { llm: { enabled: false }, trustProxy: false });
  try {
    for (let i = 0; i < 5; i++) await off.call('/api/admin/stats', null, null, { Authorization: 'Bearer wrong', 'CF-Connecting-IP': A });
    const st = await off.call('/api/admin/stats', null, null, { Authorization: 'Bearer admin-secret', 'CF-Connecting-IP': B });
    assert.equal(st.status, 429, '未开启 TRUST_PROXY 时伪造的代理头不起作用，锁定按 TCP 对端');
  } finally {
    await off.cleanup();
  }
});

test('持久化：聊天只更新房间，关闭时等待在途写入并保存最新状态', async ctx => {
  const t = await startApp('', 'advise', { llm: { enabled: false } });
  const file = path.join(t.dataDir, 'rooms.json');
  const write = fs.promises.writeFile;
  let resume, started = false, active = 0, peak = 0;
  const gate = new Promise(resolve => { resume = resolve; });
  ctx.mock.method(fs.promises, 'writeFile', async (dest, ...args) => {
    if (!String(dest).startsWith(file)) return write(dest, ...args);
    peak = Math.max(peak, ++active);
    started = true;
    try { await gate; return await write(dest, ...args); }
    finally { active--; }
  });
  let closing;
  try {
    const { code } = (await t.call('/api/rooms', { name: '房主' }, HOST)).data.room;
    await t.waitFor(() => started, 2500);
    await t.act(code, 'chat', { text: '写入期间的新消息' }, HOST);
    await sleep(600);
    closing = t.app.close();
    resume();
    await closing;
    assert.equal(peak, 1);
    assert.ok(JSON.parse(fs.readFileSync(file, 'utf8'))[code].logs.some(l => l.text === '写入期间的新消息'));
    assert.ok(!fs.existsSync(path.join(t.dataDir, 'profiles.json')));
    assert.ok(!fs.existsSync(path.join(t.dataDir, 'llm-usage.json')));
  } finally {
    resume();
    await (closing || t.app.close());
    fs.rmSync(t.dataDir, { recursive: true, force: true });
  }
});

test('持久化：单次写入失败自动重试，普通聊天不重写档案和额度', async ctx => {
  const t = await startApp('', 'advise');
  const file = path.join(t.dataDir, 'rooms.json');
  const rename = fs.promises.rename;
  let attempts = 0;
  ctx.mock.method(fs.promises, 'rename', async (from, to) => {
    if (to === file && ++attempts === 1) throw new Error('暂时不可写');
    return rename(from, to);
  });
  try {
    const { code } = (await t.call('/api/rooms', { name: '房主' }, HOST)).data.room;
    await t.waitFor(() => fs.existsSync(file), 4000);
    assert.equal(attempts, 2);
    const saved = ['profiles.json', 'llm-usage.json'].map(f => path.join(t.dataDir, f));
    const times = () => saved.map(f => fs.existsSync(f) ? fs.statSync(f).mtimeMs : null);
    const before = times();
    await t.act(code, 'chat', { text: '普通聊天' }, HOST);
    await t.waitFor(() => JSON.parse(fs.readFileSync(file, 'utf8'))[code].logs.some(l => l.text === '普通聊天'));
    assert.deepEqual(times(), before);
  } finally { await t.cleanup(); }
});

test('档案：启动时保留最近更新的两万份档案', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-profiles-'));
  const file = path.join(dataDir, 'profiles.json');
  try {
    const data = Object.fromEntries(Array.from({ length: 20001 }, (_, i) => ['pf_' + i, { updatedAt: 20001 - i }]));
    fs.writeFileSync(file, JSON.stringify(data));
    const app = await createAppServer({ port: 0, host: '127.0.0.1', dataDir, quiet: true, cloudBridge: false, llm: { enabled: false } });
    await app.close();
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(Object.keys(saved).length, 20000);
    assert.ok(saved.pf_0 && !saved.pf_20000);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('管理记录：按月份流式下载，跳过其他文件并保持原始内容', async ctx => {
  const t = await startApp('', 'advise', { llm: { enabled: false } });
  const dir = path.join(t.dataDir, 'records');
  const first = '{"text":"第一月"}\n'.repeat(9000);
  const last = '{"text":"第二月"}\n';
  const read = fs.readFileSync;
  ctx.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (String(file).endsWith('.jsonl')) throw new Error('不能整文件同步读取');
    return read(file, ...args);
  });
  try {
    fs.writeFileSync(path.join(dir, '2026-02.jsonl'), last);
    fs.writeFileSync(path.join(dir, '2026-01.jsonl'), first);
    fs.writeFileSync(path.join(dir, 'notes.txt'), '忽略');
    const res = await fetch(`http://127.0.0.1:${t.app.port}/api/admin/records`, { headers: { Authorization: 'Bearer admin-secret' } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /ndjson/);
    const text = await res.text();
    assert.ok(text === first + last);
  } finally { await t.cleanup(); }
});

test('SSE：慢连接只补发一次最新视图，积压超限断开，房间过期结束连接', async () => {
  const t = await startApp('', 'advise', { llm: { enabled: false } });
  const base = `http://127.0.0.1:${t.app.port}`;
  const clients = [];
  t.app.server.on('request', (req, res) => { if (req.url.endsWith('/events')) clients.push(res); });
  try {
    const { code } = (await t.call('/api/rooms', { name: '房主' }, HOST)).data.room;
    const slow = await openSse(base, code, HOST);
    const fast = await openSse(base, code, 'guest');
    const [res, other] = clients;
    let blocked = true;
    Object.defineProperty(res, 'writableNeedDrain', { get: () => blocked });
    const count = res.listenerCount('drain');
    for (const text of ['第一条', '第二条']) await t.act(code, 'chat', { text }, HOST);
    await t.waitFor(() => fast.frames.length === 3);
    assert.equal(slow.frames.length, 1);
    assert.equal(res.listenerCount('drain'), count + 1);
    blocked = false;
    res.emit('drain');
    await t.waitFor(() => slow.frames.length >= 2);
    assert.equal(slow.frames.length, 2);
    assert.ok(slow.frames[1].viewer.isHost && slow.frames[1].logs.some(l => l.text === '第二条'));
    Object.defineProperty(res, 'writableLength', { get: () => 512 * 1024 + 1 });
    await t.act(code, 'chat', { text: '断开慢连接' }, HOST);
    assert.ok(res.destroyed);
    const now = Date.now() + 25 * 3600e3;
    setClock(() => now);
    await t.call('/api/rooms', { name: '另一桌' }, HOST);
    await t.waitFor(() => !t.app.rooms.has(code), 3000);
    assert.ok(other.writableEnded || other.destroyed);
  } finally { setClock(null); await t.cleanup(); }
});

test('SSE：响应头禁止缓冲与改写、定时注释心跳；断线重连后第一帧就是最新快照；URL 里的令牌被拒绝', async () => {
  const t = await startApp('http://127.0.0.1:9/v1', 'advise', { llm: { enabled: false }, sseHeartbeatMs: 80 });
  const base = `http://127.0.0.1:${t.app.port}`;
  const GUEST = 'p_server_guest_tok1';
  try {
    const code = (await t.call('/api/rooms', { name: '房主', seatCount: 7, fillBots: true }, HOST)).data.room.code;
    await t.act(code, 'join', { name: '客人' }, GUEST);

    const s1 = await openSse(base, code, HOST);
    assert.equal(s1.res.status, 200);
    assert.match(s1.res.headers.get('content-type'), /^text\/event-stream/);
    assert.equal(s1.res.headers.get('cache-control'), 'no-cache, no-transform');
    assert.equal(s1.res.headers.get('x-accel-buffering'), 'no');
    await t.waitFor(async () => s1.frames.length >= 1 && s1.pings >= 2, 3000);
    assert.equal(s1.frames[0].viewer.isHost, true, '第一帧是该令牌视角的完整快照');

    // 断线期间房间发生变化，重连后第一帧就带上这些变化。
    s1.close();
    await sleep(50);
    await t.act(code, 'chat', { text: '断线期间的消息' }, GUEST);
    const s2 = await openSse(base, code, HOST);
    await t.waitFor(async () => s2.frames.length >= 1, 3000);
    assert.ok(s2.frames[0].logs.some(l => l.text.includes('断线期间的消息')));
    assert.equal(s2.frames[0].viewer.isHost, true, '重连沿用同一令牌，身份不丢');
    // 连接保持期间，其他人的操作实时推送。
    await t.act(code, 'chat', { text: '实时推送' }, GUEST);
    await t.waitFor(async () => s2.frames.some(f => f.logs.some(l => l.text.includes('实时推送'))), 3000);
    s2.close();

    // 令牌、口令放在 URL 参数里一律 400，不会被当成匿名请求放行。
    for (const q of [`?token=${HOST}`, `?playerToken=${HOST}`, `?x-player-token=${HOST}`, '?key=admin-secret']) {
      const r = await t.call(`/api/rooms/${code}${q}`);
      assert.equal(r.status, 400, q);
      assert.equal(r.data.room, undefined);
    }
    const ev = await fetch(`${base}/api/rooms/${code}/events?token=${HOST}`);
    assert.equal(ev.status, 400, 'SSE 同样不接受 URL 令牌');
    await ev.body?.cancel();
    const post = await fetch(`${base}/api/rooms/${code}?playerToken=${HOST}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'chat', text: 'x' }) });
    assert.equal(post.status, 400);
    const plain = await t.call(`/api/rooms/${code}?v=1`);
    assert.equal(plain.status, 200, '普通参数不受影响');
    assert.equal(plain.data.room.viewer.isHost, false);
  } finally {
    await t.cleanup();
  }
});

test('健康检查：GET /health 与 /api/health 返回 200，不计入限流', async () => {
  const t = await startApp('http://127.0.0.1:9/v1', 'advise', { llm: { enabled: false }, ipLimitPerMin: 3 });
  try {
    for (let i = 0; i < 3; i++) assert.equal((await t.call('/api/nope')).status, 404);
    assert.equal((await t.call('/api/nope')).status, 429, '单 IP 总上限已用完');
    for (let i = 0; i < 10; i++) {
      const r = await t.call('/health');
      assert.equal(r.status, 200);
      assert.equal(r.data.ok, true);
    }
    assert.equal((await t.call('/api/health')).status, 200);
  } finally {
    await t.cleanup();
  }
});

test('DATA_DIR：真实启动（只用环境变量）时房间、对局记录、玩家档案与密钥全部写在该目录；SIGTERM 时落盘', { skip: process.platform === 'win32' ? 'Windows 上 kill(SIGTERM) 等同强制结束，进程收不到信号' : false }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-env-'));
  const defaultDir = path.join(APP_ROOT, '.data');
  const hadDefault = fs.existsSync(defaultDir);
  const env = {
    PATH: process.env.PATH, DATA_DIR: dataDir, PORT: '0', HOST: '127.0.0.1', TRUST_PROXY: '1', ADMIN_PASSWORD: 'pw-env-test-123',
    CLOUD_BRIDGE: '0', ENABLE_PRESETS: '0', RECORD_MIN_HUMANS: '0', RECORD_MIN_MINUTES: '0', NIGHT_MIN_MS: '0'
  };
  const child = spawn(process.execPath, [path.join(APP_ROOT, 'server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', d => (out += d));
  child.stderr.on('data', d => (out += d));
  try {
    const port = await new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(new Error(`启动超时：${out}`)), 8000);
      child.stdout.on('data', () => { const m = out.match(/localhost:(\d+)/); if (m) { clearTimeout(timer); ok(Number(m[1])); } });
      child.on('exit', c => fail(new Error(`进程退出 ${c}：${out}`)));
    });
    const base = `http://127.0.0.1:${port}`;
    const call = (p, body, token, headers = {}) => fetch(base + p, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Player-Token': token } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined
    }).then(async r => ({ status: r.status, data: await r.json() }));
    assert.equal((await call('/health')).status, 200);
    const code = (await call('/api/rooms', { name: '房主', seatCount: 5, fillBots: true, profileId: 'uenvprofile0001' }, HOST)).data.room.code;
    for (const [action, b, tk] of [['claim_storyteller', { name: '说书人' }, STT], ['start', {}, HOST], ['st_setup', { op: 'confirm' }, STT], ['st_tool', { tool: 'end', align: 'good' }, STT]]) {
      const r = await call(`/api/rooms/${code}`, { action, ...b }, tk);
      assert.equal(r.status, 200, `${action}: ${r.data.error}`);
    }
    const stats = await call('/api/admin/stats', null, null, { Authorization: 'Bearer pw-env-test-123' });
    assert.equal(stats.status, 200, 'ADMIN_PASSWORD 开启了管理接口');
    assert.equal(stats.data.stats.games, 1);
    child.kill('SIGTERM');
    assert.equal(await new Promise(r => child.on('exit', r)), 0, 'SIGTERM 正常退出');

    assert.ok(JSON.parse(fs.readFileSync(path.join(dataDir, 'rooms.json'), 'utf8'))[code], 'rooms.json 在 DATA_DIR');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'profiles.json'), 'utf8')).pf_uenvprofile0001?.games, 1, '玩家档案在 DATA_DIR');
    const recs = fs.readdirSync(path.join(dataDir, 'records'));
    assert.equal(recs.length, 1, '对局记录在 DATA_DIR/records');
    assert.match(recs[0], /^\d{4}-\d{2}\.jsonl$/);
    assert.ok(fs.statSync(path.join(dataDir, 'record-secret')).isFile(), '匿名化密钥在 DATA_DIR');
    assert.equal(fs.existsSync(defaultDir), hadDefault, '没有写到默认的 .data 目录');
  } finally {
    if (child.exitCode == null) child.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('DATA_DIR 不可写时启动失败并给出原因（非 root 才能验证）', { skip: process.platform === 'win32' ? 'Windows 上 chmod 不能让目录只读' : process.getuid?.() === 0 ? 'root 不受文件权限限制' : false }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-ro-'));
  fs.chmodSync(dataDir, 0o500);
  try {
    await assert.rejects(createAppServer({ port: 0, host: '127.0.0.1', dataDir: path.join(dataDir, 'sub'), quiet: true, llm: { enabled: false } }), /DATA_DIR 不可写/);
    await assert.rejects(createAppServer({ port: 0, host: '127.0.0.1', dataDir, quiet: true, llm: { enabled: false } }), /DATA_DIR 不可写.*uid=/);
  } finally {
    fs.chmodSync(dataDir, 0o700);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
