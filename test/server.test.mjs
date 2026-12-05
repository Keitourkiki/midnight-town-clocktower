import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../server.mjs';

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
    assert.equal((await t.call('/api/admin/stats?key=admin-secret')).status, 429, '不接受 URL 里的口令');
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