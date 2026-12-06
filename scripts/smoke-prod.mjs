// 上线验收（零依赖，Node 22+）：对着一个正在运行的服务端走一遍真实流程，只用公开的 HTTP 接口。
//
//   TARGET_URL=http://botc:3000 ADMIN_PASSWORD=... node scripts/smoke-prod.mjs
//
// 环境变量：
//   TARGET_URL      目标地址，默认 http://127.0.0.1:3000
//   ADMIN_PASSWORD  管理口令（也认 ADMIN_TOKEN）。提供时才检查"短局不写入对局记录"和"口令锁定按真实 IP 计"
//   SIMULATE_IP     模拟玩家所在的公网出口 IP，用 CF-Connecting-IP 头发送（目标需 TRUST_PROXY=1）。
//                   TARGET_URL 是 http://（内网直连）时默认 203.0.113.10；是 https://（经 Cloudflare）时默认不发送，
//                   因为 Cloudflare 会覆盖这个头，所有请求天然来自你本机的同一个出口。设为 off 可强制不发送
//   PLAYERS         同一出口的玩家数，默认 15（5–15）
//
// 检查项：15 人同出口并发建房 / 入座 / SSE / 夜间行动 / 投票没有 429；URL 参数传令牌被拒绝；
// SSE 断线重连后第一帧快照补齐断线期间的变化、令牌身份不丢；注释心跳；短局终局后不写入对局记录。
// 会在目标上留下几个测试房间（24 小时无活动后服务端自动清理）；输出里不打印令牌和口令。

import crypto from 'node:crypto';

const TARGET = String(process.env.TARGET_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const ADMIN = process.env.ADMIN_PASSWORD || process.env.ADMIN_TOKEN || '';
const SIM_IP_RAW = process.env.SIMULATE_IP ?? (TARGET.startsWith('http://') ? '203.0.113.10' : '');
const SIM_IP = SIM_IP_RAW === 'off' ? '' : SIM_IP_RAW;
const N = Math.max(5, Math.min(15, Number(process.env.PLAYERS) || 15));
const HEARTBEAT_WAIT_MS = 35000; // 服务端每 25 秒一次心跳

const rnd = () => crypto.randomBytes(6).toString('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const seen429 = [];
let requests = 0;

function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok === null ? '－ 跳过' : ok ? '✔ 通过' : '✘ 失败'}  ${name}${detail ? `：${detail}` : ''}`);
  return ok;
}

async function call(method, p, { token, body, headers = {}, ip = SIM_IP } = {}) {
  const h = { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { 'X-Player-Token': token } : {}), ...(ip ? { 'CF-Connecting-IP': ip } : {}), ...headers };
  const res = await fetch(TARGET + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  requests++;
  if (res.status === 429) seen429.push(`${method} ${p.replace(/\?.*$/, '?…')}`);
  return { status: res.status, data, headers: res.headers };
}
const get = (p, o) => call('GET', p, o);
const post = (p, body, o = {}) => call('POST', p, { ...o, body });
const act = (code, token, action, payload = {}) => post(`/api/rooms/${code}`, { action, ...payload }, { token });

/** 一条 SSE 连接：保留最近的数据帧，统计注释心跳。 */
function openSse(code, token, ip = SIM_IP) {
  const ctrl = new AbortController();
  const s = { status: 0, headers: null, frames: [], last: null, pings: 0, openedAt: Date.now(), close: () => ctrl.abort() };
  s.ready = (async () => {
    const res = await fetch(`${TARGET}/api/rooms/${code}/events`, {
      headers: { 'X-Player-Token': token, Accept: 'text/event-stream', ...(ip ? { 'CF-Connecting-IP': ip } : {}) },
      signal: ctrl.signal
    });
    requests++;
    s.status = res.status;
    s.headers = res.headers;
    if (res.status === 429) seen429.push('GET /api/rooms/:code/events');
    if (!res.ok) return void (await res.body?.cancel());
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
            if (chunk.startsWith(':')) s.pings++;
            const data = chunk.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
            if (!data) continue;
            const frame = JSON.parse(data);
            s.last = frame;
            s.frames.push(frame);
            if (s.frames.length > 40) s.frames.shift();
          }
        }
      } catch {}
    })();
  })();
  return s;
}

async function waitUntil(fn, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await sleep(100);
  }
  return Boolean(fn());
}

async function adminSnapshot() {
  const auth = { Authorization: `Bearer ${ADMIN}` };
  const stats = await get('/api/admin/stats', { headers: auth });
  const recs = await get('/api/admin/records', { headers: auth });
  if (stats.status !== 200 || recs.status !== 200) return { error: `stats ${stats.status} / records ${recs.status}` };
  const lines = String(typeof recs.data === 'string' ? recs.data : JSON.stringify(recs.data)).split('\n').filter(Boolean).length;
  return { games: stats.data.stats?.games ?? 0, lines };
}

async function main() {
  console.log(`目标 ${TARGET} · 同出口玩家 ${N} 人 · 模拟出口 IP ${SIM_IP || '（不发送，使用本机真实出口）'} · 管理口令 ${ADMIN ? '已提供' : '未提供'}\n`);
  const streams = [];
  try {
    // ── 健康检查 ──
    const h1 = await get('/health', { ip: '' });
    const h2 = await get('/api/health', { ip: '' });
    if (!check('GET /health 与 /api/health', h1.status === 200 && h1.data?.ok === true && h2.status === 200, `${h1.status} / ${h2.status}`)) return;

    const before = ADMIN ? await adminSnapshot() : null;
    if (before?.error) check('管理接口可用（用于核对对局记录）', false, before.error);

    // ── 同出口并发建房 ──
    const tokens = Array.from({ length: N }, () => `p_smoke_${rnd()}`);
    const created = await Promise.all(tokens.map((t, i) => post('/api/rooms', { name: `验收${i + 1}`, seatCount: 5, fillBots: true }, { token: t })));
    check(`${N} 人同出口并发建房`, created.every(r => r.status === 200), created.map(r => r.status).join(','));

    // ── 主房间：N 人入座 ──
    const host = tokens[0];
    const main = await post('/api/rooms', { name: '验收房主', seatCount: N, fillBots: false }, { token: host });
    if (!check('创建主房间', main.status === 200, `${main.status}`)) return;
    const code = main.data.room.code;
    console.log(`  主房间 ${code}`);

    // ── N 条 SSE 同时在线 ──
    for (const t of tokens) streams.push(openSse(code, t));
    await Promise.all(streams.map(s => s.ready));
    const hdr = streams[0].headers;
    check(`${N} 条 SSE 同出口同时在线`, streams.every(s => s.status === 200), streams.map(s => s.status).join(','));
    // Cloudflare 边缘会去掉 X-Accel-Buffering（这是给 Nginx 类反代的提示头，源站和 Caddy 都会原样带上）。
    // 经 Cloudflare 时不据此判定，改为要求 no-transform 生效（没有被压缩）；流是否真的不缓冲由后面的实时推送和心跳检查验证。
    const viaCf = Boolean(hdr?.get('cf-ray'));
    const accel = hdr?.get('x-accel-buffering');
    check('SSE 响应头',
      /^text\/event-stream/.test(hdr?.get('content-type') || '') && hdr?.get('cache-control') === 'no-cache, no-transform' && !hdr?.get('content-encoding') && (viaCf || accel === 'no'),
      `Content-Type=${hdr?.get('content-type')} · Cache-Control=${hdr?.get('cache-control')} · Content-Encoding=${hdr?.get('content-encoding') || '无'} · X-Accel-Buffering=${accel ?? (viaCf ? '（经 Cloudflare，CF 边缘去掉此头，不据此判定）' : '缺失')}`);
    check('SSE 第一帧是该令牌视角的快照', await waitUntil(() => streams.every(s => s.frames.length >= 1), 5000) && streams[0].frames[0].viewer?.isHost === true);

    const joined = await Promise.all(tokens.slice(1).map((t, i) => act(code, t, 'join', { name: `验收${i + 2}` })));
    const seatsOk = joined.every(r => r.status === 200 && r.data.room.viewer.seat >= 1);
    check(`${N - 1} 人并发入座`, seatsOk, joined.map(r => r.status).join(','));
    check('入座变化实时推送到全部 SSE', await waitUntil(() => streams.every(s => s.last?.seats?.filter(x => x.occupantType === 'human').length === N), 8000));

    // ── 开局与首夜 ──
    const start = await act(code, host, 'start');
    if (!check('开局', start.status === 200 && start.data.room.phase === 'night', `${start.status} ${start.data.room?.phase || start.data.error}`)) return;
    const views = (await Promise.all(tokens.map(t => get(`/api/rooms/${code}`, { token: t })))).map(r => r.data.room);
    const nightActs = await Promise.all(tokens.map((t, i) => {
      const v = views[i];
      const me = v.viewer.seat;
      const targets = v.seats.map(x => x.index).filter(x => x !== me).slice(0, v.viewer.nightNeed || 0);
      return act(code, t, 'night_action', { targets });
    }));
    check(`${N} 人并发提交夜间行动`, nightActs.every(r => r.status === 200), nightActs.map(r => r.status).join(','));
    const dawn = await waitUntil(() => streams.every(s => s.last?.phase === 'day'), 30000);
    if (!check('天亮推送到全部 SSE（夜晚最短时长 + 随机）', dawn)) return;

    // ── SSE 断线重连：断线期间发生的变化由重连后的第一帧补齐 ──
    const rc = 3;
    const rcSeat = streams[rc].last.viewer.seat;
    streams[rc].close();
    await sleep(300);
    const marker = `断线验收-${rnd()}`;
    const chat = await act(code, tokens[4], 'chat', { text: marker });
    const re = openSse(code, tokens[rc]);
    await re.ready;
    await waitUntil(() => re.frames.length >= 1, 5000);
    const first = re.frames[0];
    streams[rc] = re;
    check('SSE 断线重连恢复',
      chat.status === 200 && re.status === 200 && first?.logs?.some(l => l.text.includes(marker)) && first.viewer.seat === rcSeat && Boolean(first.seats[rcSeat]?.role),
      `重连状态 ${re.status}，第一帧${first?.logs?.some(l => l.text.includes(marker)) ? '含' : '不含'}断线期间的消息，座位 ${first?.viewer?.seat}（原 ${rcSeat}），本人身份${first?.seats?.[rcSeat]?.role ? '可见' : '不可见'}`);

    // ── 提名与 N 人并发投票 ──
    const dayViews = (await Promise.all(tokens.map(t => get(`/api/rooms/${code}`, { token: t })))).map(r => r.data.room);
    const seatOf = dayViews.map(v => v.viewer.seat);
    const roleOf = dayViews.map(v => v.seats[v.viewer.seat].role); // 各人看到的自己的身份（酒鬼看到的是以为的身份）
    const nominator = 1;
    const target = dayViews.findIndex((v, i) => i !== nominator && v.seats[v.viewer.seat].alive && roleOf[i] !== 'virgin');
    const nom = await act(code, tokens[nominator], 'nominate', { targetSeat: seatOf[target] });
    if (!check('提名', nom.status === 200 && nom.data.room.phase === 'vote', `${nom.status} ${nom.data.room?.phase || nom.data.error}`)) return;
    // 管家只能跟着主人举手，并发表决时让管家投反对，其余人赞成。
    const votes = await Promise.all(tokens.map((t, i) => act(code, t, 'vote', { yes: roleOf[i] !== 'butler' })));
    check(`${N} 人并发投票`, votes.every(r => r.status === 200), votes.map(r => r.status).join(','));
    check('投票结果推送到全部 SSE', await waitUntil(() => streams.every(s => s.last?.phase === 'day' && s.last.logs.some(l => l.text.includes('投票结束'))), 8000));

    // ── 短局终局：不写入对局记录 ──
    const st = await act(code, host, 'claim_storyteller', { name: '验收说书人' });
    const end = await act(code, host, 'st_tool', { tool: 'end', align: 'good' });
    const fb = await act(code, tokens[1], 'feedback', { fun: 4, balance: 0 });
    check('短局终局（房主入座说书人后裁定结束）', st.status === 200 && end.status === 200 && end.data.room.phase === 'end' && fb.status === 200,
      `${st.status}/${end.status}/${fb.status} ${end.data.room?.winner || end.data.error || ''}`);
    check('终局推送到全部 SSE', await waitUntil(() => streams.every(s => s.last?.phase === 'end'), 8000));
    if (ADMIN && !before?.error) {
      await sleep(800);
      const after = await adminSnapshot();
      check('短局不写入对局记录', !after.error && after.games === before.games && after.lines === before.lines,
        after.error || `对局数 ${before.games} → ${after.games}，记录行数 ${before.lines} → ${after.lines}`);
    } else {
      check('短局不写入对局记录', null, '未提供 ADMIN_PASSWORD');
    }

    // ── URL 参数传令牌一律拒绝 ──
    const q1 = await get(`/api/rooms/${code}?token=${encodeURIComponent(host)}`);
    const q2 = await get(`/api/rooms/${code}?playerToken=${encodeURIComponent(host)}`);
    const q3 = await post(`/api/rooms/${code}?token=${encodeURIComponent(host)}`, { action: 'chat', text: 'x' });
    const q4 = await fetch(`${TARGET}/api/rooms/${code}/events?token=${encodeURIComponent(host)}`, { headers: SIM_IP ? { 'CF-Connecting-IP': SIM_IP } : {}, signal: AbortSignal.timeout(5000) });
    await q4.body?.cancel();
    const viaHeader = await get(`/api/rooms/${code}`, { token: host });
    check('URL query 传令牌被拒',
      [q1, q2, q3].every(r => r.status === 400 && !r.data?.room) && q4.status === 400 && viaHeader.status === 200 && viaHeader.data.room.viewer.isHost === true,
      `GET ${q1.status} · GET(playerToken) ${q2.status} · POST ${q3.status} · SSE ${q4.status} · 请求头方式 ${viaHeader.status}`);

    // ── 注释心跳 ──
    const hbStream = streams[0];
    const gotPing = await waitUntil(() => hbStream.pings >= 1, Math.max(0, HEARTBEAT_WAIT_MS - (Date.now() - hbStream.openedAt)));
    check('SSE 注释心跳 ": ping"', gotPing, `连接 ${Math.round((Date.now() - hbStream.openedAt) / 1000)} 秒内收到 ${hbStream.pings} 次`);

    // ── 管理口令锁定按真实 IP 计（只在能模拟出口 IP 时做，避免锁住你自己的 IP）──
    if (ADMIN && SIM_IP) {
      const ipA = `198.51.100.${1 + crypto.randomInt(250)}`;
      const ipB = `198.51.100.${ipA.endsWith('.251') ? 1 : Number(ipA.split('.')[3]) + 1}`;
      const bad = [];
      for (let i = 0; i < 5; i++) bad.push((await get('/api/admin/stats', { ip: ipA, headers: { Authorization: 'Bearer smoke-wrong-password' } })).status);
      const locked = (await get('/api/admin/stats', { ip: ipA, headers: { Authorization: `Bearer ${ADMIN}` } })).status;
      const other = (await get('/api/admin/stats', { ip: ipB, headers: { Authorization: `Bearer ${ADMIN}` } })).status;
      const lockHits = seen429.filter(x => x.startsWith('GET /api/admin/stats')).length;
      seen429.splice(seen429.length - lockHits, lockHits); // 这一步的 429 是预期的锁定，不算误杀
      check('管理口令 5 次失败锁定按真实 IP 计', bad.every(s => s === 401) && locked === 429 && other === 200, `错 5 次 ${bad.join(',')} → 同 IP ${locked}，另一 IP ${other}`);
    } else {
      check('管理口令 5 次失败锁定按真实 IP 计', null, ADMIN ? '未模拟出口 IP（经 Cloudflare 时不做，免得锁住本机 IP）' : '未提供 ADMIN_PASSWORD');
    }
  } finally {
    for (const s of streams) s.close();
    check(`全程没有 429 误杀（共 ${requests} 个请求）`, seen429.length === 0, seen429.length ? seen429.join('；') : '');
  }
}

try {
  await main();
} catch (e) {
  check('运行', false, e.message);
}
const failed = results.filter(r => r.ok === false).length;
const skipped = results.filter(r => r.ok === null).length;
console.log(`\n${failed ? `✘ ${failed} 项失败` : '✔ 全部通过'}（${results.length - failed - skipped} 通过 · ${failed} 失败 · ${skipped} 跳过）`);
process.exit(failed ? 1 : 0);
