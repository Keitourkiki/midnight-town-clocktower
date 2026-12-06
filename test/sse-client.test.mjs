// 前端 SSE 读取逻辑的回归测试：直接取 dist/app.js 里的 openStream 源码，在 Node 里对着真实服务端运行。
// 验证：断线后指数退避重连、每次重连都带同一个 X-Player-Token、重连后第一帧快照补齐断线期间的变化、半断连接由看门狗断开。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../server.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const HOST = 'p_sse_client_host01';
const GUEST = 'p_sse_client_guest1';

const SRC = fs.readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const from = SRC.indexOf('const SSE_STALL_MS');
const to = SRC.indexOf('\nfunction connect(');
assert.ok(from > 0 && to > from, 'dist/app.js 里找不到 openStream，请同步更新本测试');
const STREAM_SRC = SRC.slice(from, to);
assert.match(STREAM_SRC, /^const SSE_STALL_MS = \d+;/);

/** 在隔离作用域里实例化 openStream：fetch 经过 hooks.fetch，setRoom 把帧记进 frames。 */
function loadOpenStream({ apiBase, token, code, stallMs, hooks }) {
  const body = STREAM_SRC.replace(/^const SSE_STALL_MS = \d+;/, `const SSE_STALL_MS = ${stallMs};`);
  const make = new Function('apiBase', 'TOKEN', 'currentCode', 'hooks', `
    let streamOk = false;
    const fetch = (...a) => hooks.fetch(...a);
    const setRoom = r => hooks.frames.push(r);
    ${body}
    return { openStream, get streamOk() { return streamOk; } };
  `);
  return make(apiBase, token, code, hooks);
}

async function waitFor(fn, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await sleep(25);
  }
  throw new Error('等待超时');
}

async function startServer(extra = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-sse-'));
  const app = await createAppServer({ port: 0, host: '127.0.0.1', dataDir, cloudBridge: false, quiet: true, nightMinMs: 0, llm: { enabled: false }, ...extra });
  const base = `http://127.0.0.1:${app.port}`;
  const post = async (p, body, token) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player-Token': token }, body: JSON.stringify(body) });
    const data = await r.json();
    assert.equal(r.status, 200, data.error);
    return data;
  };
  const code = (await post('/api/rooms', { name: '房主', seatCount: 7, fillBots: true }, HOST)).room.code;
  await post(`/api/rooms/${code}`, { action: 'join', name: '客人' }, GUEST);
  return { app, base, code, post, close: async () => { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

test('前端 openStream：断线后指数退避重连，令牌不丢，重连第一帧补齐断线期间的变化', async () => {
  const s = await startServer({ sseHeartbeatMs: 100 });
  const hooks = { frames: [], attempts: [], failNext: 3 };
  hooks.fetch = (url, opts) => {
    hooks.attempts.push({ at: Date.now(), token: opts.headers['X-Player-Token'], url });
    if (hooks.failNext > 0) {
      hooks.failNext--;
      return Promise.reject(new TypeError('fetch failed'));
    }
    return fetch(url, opts);
  };
  const { openStream } = loadOpenStream({ apiBase: `${s.base}/api`, token: HOST, code: s.code, stallMs: 2000, hooks });
  const stream = openStream(s.code);
  try {
    // 前 3 次连接失败：间隔约 1s、2s、4s（±20% 抖动），第 4 次连上并收到快照。
    await waitFor(() => hooks.frames.length >= 1, 12000);
    assert.equal(hooks.attempts.length, 4);
    const gaps = hooks.attempts.slice(1).map((a, i) => a.at - hooks.attempts[i].at);
    [1000, 2000, 4000].forEach((d, i) => assert.ok(gaps[i] >= d * 0.8 - 30 && gaps[i] <= d * 1.2 + 250, `第 ${i + 1} 次退避 ${gaps[i]}ms，应约 ${d}ms`));
    assert.ok(hooks.attempts.every(a => a.token === HOST), '每次重连都带同一个 X-Player-Token');
    assert.ok(hooks.attempts.every(a => !a.url.includes('?')), '令牌不进 URL');
    assert.equal(hooks.frames[0].viewer.isHost, true);

    // 服务端断开所有连接（相当于重启/反代重载），断线期间房间发生变化。
    const tClose = Date.now();
    s.app.server.closeAllConnections();
    await sleep(100);
    await s.post(`/api/rooms/${s.code}`, { action: 'chat', text: '断线期间的消息' }, GUEST);
    await waitFor(() => hooks.frames.some(f => f.logs.some(l => l.text.includes('断线期间的消息'))), 4000);
    assert.equal(hooks.attempts.length, 5);
    const gap = hooks.attempts[4].at - tClose;
    assert.ok(gap >= 800 - 30 && gap <= 1200 + 250, `连上过之后退避重置为约 1s，实际 ${gap}ms`);
    assert.equal(hooks.attempts[4].token, HOST);
    assert.equal(hooks.frames.at(-1).viewer.isHost, true);
  } finally {
    stream.abort();
    await s.close();
  }
});

test('前端 openStream：心跳间隔内连接保持；收不到任何字节（半断连接）时看门狗主动重连', async () => {
  const s = await startServer({ sseHeartbeatMs: 60 });
  const mk = (stallMs, hooks) => loadOpenStream({ apiBase: `${s.base}/api`, token: GUEST, code: s.code, stallMs, hooks }).openStream(s.code);
  const ok = { frames: [], attempts: 0, fetch: (u, o) => (ok.attempts++, fetch(u, o)) };
  const a = mk(400, ok);
  try {
    await sleep(1500);
    assert.equal(ok.attempts, 1, '心跳（60ms）比看门狗（400ms）勤，连接不会被误断');
  } finally {
    a.abort();
  }

  // 模拟半断连接：响应头到了之后再也没有字节（真实场景是手机切网、NAT 表项过期）。
  const stuck = { frames: [], attempts: 0 };
  stuck.fetch = async (u, o) => {
    stuck.attempts++;
    const res = await fetch(u, o);
    const reader = res.body.getReader();
    await reader.read(); // 拿到第一帧快照后不再往下读，之后的心跳都"丢"在路上
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(': first\n\n'));
        o.signal.addEventListener('abort', () => { reader.cancel().catch(() => {}); c.error(new DOMException('aborted', 'AbortError')); });
      }
    });
    return new Response(body, { status: 200 });
  };
  const b = mk(300, stuck);
  try {
    await waitFor(() => stuck.attempts >= 2, 3000);
  } finally {
    b.abort();
    await s.close();
  }
});
