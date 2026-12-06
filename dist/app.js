import { ROLES, ROLE_GROUPS, SETUP_TABLE, clampSeatCount, getBaseSetup, roleAlign } from './core.mjs';
import { BOT_NAMES, SEAT_SYMBOLS, randomCode, secureCode, createRoomState, applyAction, sanitizeRoomForViewer } from './engine.mjs';
import {
  createCloudSnapshot, decodeCloudSnapshotForViewer, cloudCryptoAvailable, MqttRoomBus,
  ensureCloudKeys, sealCommand, openCommand, keyFingerprint, cloudTopics
} from './cloud.mjs';
import { ST_MODES, ST_INTENSITIES } from './storyteller.mjs';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const txt = (id, v) => { const e = $(id); if (e) e.textContent = v; };
const show = (id, on, d = 'block') => { const e = $(id); if (e) e.style.display = on ? d : 'none'; };
const myName = () => ($('playerName').value || '旅人').trim() || '旅人';
const distText = n => { const d = getBaseSetup(n); return `${d.townsfolk}镇民 · ${d.outsider}外来 · ${d.minion}爪牙 · ${d.demon}恶魔`; };

const TOKEN = (() => {
  try { return sessionStorage.getItem('mt-token') || (sessionStorage.setItem('mt-token', 'p_' + secureCode(14)), sessionStorage.getItem('mt-token')); }
  catch { return 'p_' + secureCode(14); }
})();
// 长期匿名档案号：跨场次统计玩家水平（只用于发身份参考与对局记录，不含任何个人信息）。
const PROFILE_ID = (() => {
  try { return localStorage.getItem('mt-profile-id') || (localStorage.setItem('mt-profile-id', 'u' + secureCode(15)), localStorage.getItem('mt-profile-id')); }
  catch { return null; }
})();
const LS = 'midnight-town-room-';
const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('midnight-town-room-sync') : null;
const seenCmds = new Set();
let serverOn = false, apiBase = './api', currentCode = null, room = null, selected = [], tab = 'all', hidden = false, streamOk = false;
// 开发/演示用：URL 带 ?dev=1 时，本地房间允许用 IMP001 这类房间号锁定身份（服务端由 ENABLE_PRESETS 控制）。
const QS = new URLSearchParams(location.search);
const DEV_MODE = QS.get('dev') === '1';
// 跨网云同步的命名空间（?ns=，对应服务端的 CLOUD_NAMESPACE）。为空时用默认主题（浏览器房主模式）。
const TOPICS = cloudTopics(QS.get('ns') || '');
// 换房间时保留 ?ns= 与 ?dev=1。
const pageQuery = code => {
  const q = new URLSearchParams();
  if (code) q.set('room', code);
  if (TOPICS.ns) q.set('ns', TOPICS.ns);
  if (DEV_MODE) q.set('dev', '1');
  const s = q.toString();
  return s ? `?${s}` : '';
};
let sse = null, poll = null, unsubs = [];

function toast(t) {
  const e = $('toast');
  e.textContent = t;
  e.style.display = 'block';
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (e.style.display = 'none'), 3000);
}

function modal(title, html) {
  txt('modalTitle', title);
  $('modalBody').innerHTML = html;
  $('modal').showModal();
}

const theme = localStorage.getItem('mt-theme') || 'gold';
document.documentElement.dataset.theme = theme;
$('themeSelect').value = theme;
$('themeSelect').onchange = e => { document.documentElement.dataset.theme = e.target.value; localStorage.setItem('mt-theme', e.target.value); };

const CROW_SVG = '<svg viewBox="0 0 100 100" width="116" height="116" style="overflow:visible"><path fill="#09090d" stroke="#8a75ff" stroke-width="2.4" stroke-linejoin="round" d="M88 26c-7 1-13 5-16 11-9-4-20-2-28 5L14 22l12 21L8 52l22 5c-2 9 2 18 10 23l-6 14h8l5-11 7 11h8l-6-13c11-4 19-14 21-27 5-6 9-12 19-16l-8-12z"/><circle cx="75" cy="33" r="2.8" fill="#ff3b3b"/></svg>';

const CS = {
  washerwoman:  ['❀', '洗衣妇 · 碎布寻踪', 'fx-ring',   '#7fd0ff'],
  librarian:    ['📖', '图书管理员 · 禁书低语', 'fx-ring', '#82b7ff'],
  investigator: ['🔍', '调查员 · 血迹追凶', 'fx-ring',   '#6ad4c8'],
  chef:         ['♨', '厨师 · 暗流晚宴',   'fx-flame',  '#ff9f5a'],
  empath:      ['♡', '共情者 · 心跳共鸣', 'fx-pulse',  '#ff7eb3'],
  fortune:      ['✧', '占卜师 · 星象占卜', 'fx-star',   '#b993ff'],
  undertaker:   ['⚰', '送葬者 · 掘墓验尸', 'fx-mist',   '#9db4c0'],
  monk:         ['☸', '僧侣 · 圣光庇护',   'fx-shield', '#ffd966'],
  ravenkeeper:  [CROW_SVG, '守鸦人 · 寒鸦泣血', 'fx-wing', '#9b82ff'],
  virgin:       ['⚜', '贞洁者 · 纯洁神迹', 'fx-holy',   '#ffe89e'],
  slayer:       ['🏹', '猎手 · 破魔银箭',   'fx-slash',  '#ffb347'],
  soldier:      ['♜', '士兵 · 坚盾不摧',   'fx-shield', '#7ec8a0'],
  mayor:        ['♛', '镇长 · 钟楼威仪',   'fx-holy',   '#f0c46c'],
  butler:       ['🛎', '管家 · 执事契约',   'fx-ring',   '#9ec5d6'],
  drunk:        ['🍺', '酒鬼 · 迷醉幻梦',   'fx-dizzy',  '#e0a958'],
  recluse:      ['🕯', '陌客 · 雾隐孤灯',   'fx-mist',   '#8aa399'],
  saint:        ['✟', '圣徒 · 殉道圣咏',   'fx-holy',   '#f5d996'],
  poisoner:     ['⚗', '投毒者 · 致命鸩酒', 'fx-poison', '#6be07b'],
  spy:          ['👁', '间谍 · 窃视魔典',   'fx-ring',   '#c58af9'],
  scarlet:      ['💋', '红唇女郎 · 猩红继位', 'fx-flame', '#ff477e'],
  baron:        ['🎩', '男爵 · 异乡诡局',   'fx-mist',   '#b86bff'],
  imp:          ['♆', '小恶魔 · 暗夜索命', 'fx-slash',  '#e0453a'],
  kill:         ['♆', '小恶魔 · 暗夜索命', 'fx-slash',  '#e0453a'],
  killed:       ['☠', '暗夜遇袭 · 你被刀了', 'fx-blood', '#ff2e2e'],
  check:        ['👁', '秘术查验 · 暗夜线索', 'fx-ring',  '#7fd0ff'],
  execute:      ['⚖', '钟楼审判 · 公开处决', 'fx-swing', '#d9a760'],
  slay:         ['🏹', '猎手 · 破魔银箭',   'fx-slash',  '#ffb347'],
  review:       ['📜', '终局揭幕 · 开启复盘', 'fx-holy',  '#f0c46c']
};
const ROLE_BY_NAME = Object.fromEntries(Object.entries(ROLES).map(([k, v]) => [v[0], k]));
const csQueue = [];
let seenLog = null, reviewPending = false, scrollTimer = null; // seenLog：已见过的日志编号集合

function cutscene(type, sub) {
  const last = csQueue[csQueue.length - 1];
  if (last && last[0] === type) last[1] = sub || last[1];
  else csQueue.push([type, sub]);
  if (!nextCs.busy) nextCs();
}

function nextCs() {
  const el = $('cutscene'), item = csQueue.shift();
  clearTimeout(nextCs.t);
  el.className = '';
  nextCs.busy = !!item;
  if (!item) {
    if (reviewPending && room?.phase === 'end') { reviewPending = false; showReviewModal(room); }
    return;
  }
  const c = CS[item[0]] || CS.check;
  void el.offsetWidth;
  el.style.setProperty('--cs', c[3]);
  el.className = `show ${item[0]} ${c[2]}`;
  const iconEl = el.querySelector('.cs-icon');
  if (String(c[0]).startsWith('<svg')) iconEl.innerHTML = c[0];
  else iconEl.textContent = c[0];
  el.querySelector('.cs-title').textContent = c[1];
  el.querySelector('.cs-sub').textContent = item[1] || '';
  nextCs.t = setTimeout(nextCs, 3000);
}
$('cutscene').onclick = nextCs;

function detectCutscenes(prev, next) {
  const logs = next.logs || [];
  if (!prev || prev.code !== next.code || seenLog == null) {
    seenLog = new Set(logs.map(l => l.id));
    return;
  }
  const st = next.viewer?.isStoryteller, s = next.viewer?.seat, ps = prev.viewer?.seat;
  for (const l of logs) {
    if (seenLog.has(l.id)) continue;
    const t = l.text || '', clean = t.replace(/^(\S+\s*|第 \d+ 夜：)/u, '');
    if (l.kind === 'private' && !st) {
      const mRole = t.match(/^你的秘密身份是【([^】]+)】/);
      if (mRole && ROLE_BY_NAME[mRole[1]]) cutscene(ROLE_BY_NAME[mRole[1]], t);
      else if (t.includes('【恶魔首夜信息】') || t.includes('不在场的三个善良身份伪装')) continue;
      else if (t.includes('【男爵】能力')) cutscene('baron', '你的【男爵】能力已使场上额外增加了 2 名外来者！');
      else if (t.includes('悄然下毒')) cutscene('poisoner', clean);
      else if (t.includes('祈祷庇护') || t.includes('【僧侣】')) cutscene('monk', clean);
      else if (/袭击 \d+ 号|【恶魔传位】/.test(t)) cutscene('imp', clean);
      else if (t.includes('作为明天白天的主人')) cutscene('butler', clean);
      else if (t.includes('临终查验')) cutscene('ravenkeeper', clean);
      else if (t.includes('【占卜师') || t.includes('提交占卜目标')) cutscene('fortune', clean);
      else if (t.includes('【洗衣妇')) cutscene('washerwoman', clean);
      else if (t.includes('【图书管理员')) cutscene('librarian', clean);
      else if (t.includes('【调查员')) cutscene('investigator', clean);
      else if (t.includes('【厨师')) cutscene('chef', clean);
      else if (t.includes('【共情者')) cutscene('empath', clean);
      else if (t.includes('【送葬者')) cutscene('undertaker', clean);
      else if (t.includes('【间谍')) cutscene('spy', clean);
      else if (t.includes('【红唇女郎')) cutscene('scarlet', clean);
      else if (t.includes('【士兵】')) cutscene('soldier', clean);
      else if (t.includes('【镇长】')) cutscene('mayor', clean);
      else if (t.includes('【说书人信息】') || t.startsWith('📖 说书人告知')) cutscene('check', clean);
    } else if (l.kind === 'system') {
      if (t.startsWith('🏹')) cutscene('slayer', clean);
      else if (t.startsWith('⚜ 【贞洁者】') || t.includes('贞洁者神迹')) cutscene('virgin', clean);
      else if (t.includes('镇长和平胜利')) cutscene('mayor', clean);
      else if (t.includes('圣徒殉道')) cutscene('saint', clean);
      else if (t.startsWith('⚔')) cutscene('execute', clean);
      else if (t.startsWith('🏆')) {
        if (s >= 0 && next.seats[s]?.role === 'drunk') {
          cutscene('drunk', `终局揭晓：你整局的真实身份其实是【${next.seats[s].roleName || '酒鬼'}】！`);
        }
        reviewPending = true;
        cutscene('review', `【${next.winner || '终局揭晓'}】即将开启自动滚动复盘与本局 MVP 评选…`);
      }
    }
  }
  for (const l of logs) seenLog.add(l.id);
  if (seenLog.size > 2000) seenLog = new Set(logs.map(l => l.id));
  if (s >= 0 && s === ps && prev.phase === 'night' && prev.seats[s]?.alive && !next.seats[s]?.alive) {
    cutscene('killed', '你在暗夜中被恶魔夺去了生命……化为亡灵后仍可发言，并保留一次投票机会。');
  }
}

// 跨网云同步只在连不上服务端时才建立（部署到网站后不会连接公共 MQTT）。
let bus = null;
function getBus() {
  if (!bus && cloudCryptoAvailable()) bus = new MqttRoomBus(() => badge());
  return bus;
}

function badge() {
  const cloud = !!bus?.connected;
  $('connStatus').classList.toggle('offline', !(serverOn || cloud));
  txt('connText', serverOn ? '联机服务端在线' : cloud ? '跨校园网/公网云联机在线' : bus ? '正在连接跨网云大厅…' : '单机模式（未连接服务端）');
}

// 房主公钥指纹：首次见到某房间时记下（或从邀请链接 #h= 预先得知），之后指纹不符的快照一律拒收。
const PIN_KEY = code => `mt-pin-${code}`;
const getPin = code => { try { return localStorage.getItem(PIN_KEY(code)) || ''; } catch { return ''; } };
const setPin = (code, fp) => { try { if (fp) localStorage.setItem(PIN_KEY(code), fp); } catch {} };
(() => {
  const m = location.hash.match(/[#&]h=([A-Za-z0-9_-]{8,40})/);
  const code = new URLSearchParams(location.search).get('room');
  if (m && code) setPin(code.toUpperCase(), m[1]);
})();

async function decodeSnap(snap) {
  const v = await decodeCloudSnapshotForViewer(snap, TOKEN, getPin(snap.code));
  setPin(snap.code, v.hostKeyFp);
  return v;
}

const publish = r => {
  const b = getBus();
  if (b && r.cloudKeys) createCloudSnapshot(r).then(s => b.publish(TOPICS.state(r.code), s, true)).catch(() => {});
};
const loadLocal = code => { try { return JSON.parse(localStorage.getItem(LS + code)); } catch { return null; } };
function saveLocal(r) {
  try { localStorage.setItem(LS + r.code, JSON.stringify(r)); bc?.postMessage({ code: r.code }); } catch {}
  publish(r);
}

function localAction(code, action, payload, token = TOKEN) {
  const r = loadLocal(code);
  if (!r) throw new Error('未找到本地房间 ' + code);
  applyAction(r, action, payload, token);
  saveLocal(r);
  return sanitizeRoomForViewer(r, TOKEN);
}

function waitTopic(topic, ok, ms) {
  const b = getBus();
  if (!b) return Promise.resolve(null);
  return new Promise(resolve => {
    if (ok(b.retainedCache.get(topic))) return resolve(b.retainedCache.get(topic));
    const done = v => { unsub(); clearTimeout(t); resolve(v); };
    const unsub = b.subscribe(topic, s => ok(s) && done(s));
    const t = setTimeout(() => done(ok(b.retainedCache.get(topic)) ? b.retainedCache.get(topic) : null), ms);
  });
}

const waitSnap = (code, ms = 3200, minTs = 0) =>
  waitTopic(TOPICS.state(code), s => s && s.code === code && (s.updatedAt || 0) >= minTs, ms);

// 命令用房主（或服务端）公布的公钥加密后再发到公共主题：令牌不会以明文出现在网络上。
async function cloudCmd(code, action, payload = {}) {
  const b = getBus();
  if (!b) throw new Error('当前环境无法使用跨网云同步（需 HTTPS 或本地文件）');
  const cmd = { ...payload, code, action, playerToken: TOKEN, profileId: PROFILE_ID, name: myName() };
  if (action === 'create') {
    // 服务端每分钟重发一次公钥；5 分钟没更新说明服务端已下线，直接改为本机开房。
    // 只有带了 ?ns= 的页面才会去找服务端云桥（服务端必须设置同一个 CLOUD_NAMESPACE）。
    if (!TOPICS.ns) return false;
    const keys = await waitTopic(TOPICS.serverKeys, k => k?.ecdh?.x && Date.now() - (k.at || 0) < 300000, 1500);
    if (!keys) return false;
    b.publish(TOPICS.lobby, await sealCommand(keys.ecdh, cmd));
    return true;
  }
  const snap = await waitSnap(code, 2500);
  if (!snap?.hostKeys?.ecdh) throw new Error(`未找到房间 ${code}，请确认房间号正确`);
  b.publish(TOPICS.cmd(code), await sealCommand(snap.hostKeys.ecdh, cmd));
  return true;
}

async function checkServer() {
  for (const base of ['./api', 'http://localhost:3000/api']) {
    try {
      const res = await fetch(`${base}/health`, { cache: 'no-store', signal: AbortSignal.timeout(1500) });
      if (res.ok && (await res.json()).ok) { apiBase = base; serverOn = true; return badge(); }
    } catch {}
  }
  serverOn = false;
  getBus();
  badge();
}

async function api(path, body) {
  const res = await fetch(`${apiBase}${path}`, {
    method: body ? 'POST' : 'GET', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Player-Token': TOKEN },
    body: body && JSON.stringify({ ...body, name: myName(), playerToken: TOKEN, profileId: PROFILE_ID })
  });
  return { res, data: await res.json() };
}

async function createRoom(fillBots) {
  const seatCount = clampSeatCount($('createSeatCountSelect').value), name = myName();
  const customCode = ($('customCodeInput')?.value || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 10);
  if (serverOn) {
    try {
      const { res, data } = await api('/rooms', { fillBots, seatCount, customCode });
      if (res.ok && data.ok) return data.room;
      if (res.status !== 404) throw new Error(data.error || '创建房间失败');
    } catch (e) { if (!/fetch|JSON/i.test(e.message)) throw e; }
  }
  const code = customCode.length >= 2 ? customCode : randomCode(6);
  if (getBus()?.connected && (await cloudCmd(code, 'create', { fillBots, seatCount }).catch(() => false))) {
    const snap = await waitSnap(code, 2500);
    if (snap) return decodeSnap(snap);
  }
  const r = createRoomState({ code, hostName: name, hostToken: TOKEN, fillBots, seatCount, allowPresets: DEV_MODE });
  if (PROFILE_ID) r.seats[0].profileId = PROFILE_ID;
  if (cloudCryptoAvailable()) await ensureCloudKeys(r).catch(() => {});
  saveLocal(r);
  return sanitizeRoomForViewer(r, TOKEN);
}

async function act(code, action, payload = {}) {
  if (serverOn) {
    try {
      const { res, data } = await api(`/rooms/${encodeURIComponent(code)}`, { ...payload, action });
      if (res.ok && data.ok) return data.room;
      if (res.status !== 404) throw new Error(data.error || '请求失败');
    } catch (e) { if (!/fetch|JSON/i.test(e.message)) throw e; }
  }
  if (loadLocal(code)) return localAction(code, action, { ...payload, name: myName(), profileId: PROFILE_ID });
  const b = getBus();
  if (!b) throw new Error(`未找到房间 ${code}`);
  const prev = b.retainedCache.get(TOPICS.state(code));
  await cloudCmd(code, action, payload);
  const snap = await waitSnap(code, 5500, prev?.updatedAt ? prev.updatedAt + 1 : 0);
  if (snap) return decodeSnap(snap);
  throw new Error(`未找到房间 ${code}，请确认房间号正确`);
}

async function fetchRoom(code) {
  if (serverOn) try { const { res, data } = await api(`/rooms/${encodeURIComponent(code)}`); if (res.ok && data.ok) return data.room; } catch {}
  const r = loadLocal(code);
  if (r) return sanitizeRoomForViewer(r, TOKEN);
  const snap = await waitSnap(code, 2200);
  if (snap) return decodeSnap(snap);
  throw new Error(`未找到房间 ${code}`);
}

function disconnect() {
  try { sse?.abort(); } catch {}
  unsubs.forEach(u => u());
  clearInterval(poll);
  sse = null; unsubs = [];
}

// 服务端推送：用 fetch 读取 SSE 流，令牌放在请求头里（EventSource 只能把令牌写进 URL，会落进代理日志）。
// 服务端每 25 秒发一次 ": ping" 心跳；超过 SSE_STALL_MS 没收到任何字节，说明连接已经半断（手机切网、NAT 超时、
// 页面冻结后恢复），reader.read() 不会自己结束，所以主动断开重连。每次重连后服务端的第一帧就是当前完整快照。
const SSE_STALL_MS = 60000;
function openStream(code) {
  const ctrl = new AbortController();
  let alive = true;
  (async () => {
    let delay = 1000;
    while (alive) {
      const attempt = new AbortController();
      const stop = () => attempt.abort();
      ctrl.signal.addEventListener('abort', stop);
      let idle = null;
      const kick = () => { clearTimeout(idle); idle = setTimeout(stop, SSE_STALL_MS); };
      try {
        kick();
        const res = await fetch(`${apiBase}/rooms/${encodeURIComponent(code)}/events`, { headers: { 'X-Player-Token': TOKEN, Accept: 'text/event-stream' }, cache: 'no-store', signal: attempt.signal });
        if (!res.ok || !res.body) throw new Error(String(res.status));
        streamOk = true;
        delay = 1000;
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          kick();
          buf += dec.decode(value, { stream: true });
          let k;
          while ((k = buf.indexOf('\n\n')) !== -1) {
            const chunk = buf.slice(0, k);
            buf = buf.slice(k + 2);
            const data = chunk.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
            if (data) try { const r = JSON.parse(data); if (r.code === currentCode) setRoom(r); } catch {}
          }
        }
      } catch {}
      clearTimeout(idle);
      ctrl.signal.removeEventListener('abort', stop);
      streamOk = false;
      if (!alive) break;
      // 指数退避 1s → 15s，加 ±20% 抖动：Caddy 重载或服务端重启时，同一房间的人不会在同一时刻一起重连。
      await new Promise(r => setTimeout(r, delay * (0.8 + Math.random() * 0.4)));
      delay = Math.min(15000, delay * 2);
    }
  })();
  return { abort() { alive = false; ctrl.abort(); } };
}

function connect(code) {
  disconnect();
  currentCode = code;
  history.replaceState({}, '', `${pageQuery(code)}${location.hash}`);
  if (serverOn) sse = openStream(code);
  const local = loadLocal(code);
  const b = serverOn ? null : getBus();
  if (local?.hostToken === TOKEN && b) {
    (async () => {
      if (!local.cloudKeys) { await ensureCloudKeys(local); saveLocal(local); }
      publish(local);
    })().catch(() => {});
    unsubs.push(b.subscribe(TOPICS.cmd(code), async pkt => {
      const r = loadLocal(code);
      const cmd = r?.cloudKeys ? await openCommand(r.cloudKeys.ecdh.priv, pkt) : null;
      if (!cmd?.action || !cmd.playerToken || !cmd.cid || seenCmds.has(cmd.cid)) return;
      seenCmds.add(cmd.cid);
      while (seenCmds.size > 5000) seenCmds.delete(seenCmds.values().next().value);
      try { setRoom(localAction(code, cmd.action, cmd, String(cmd.playerToken))); } catch {}
    }));
  } else if (b) {
    let rejoined = false;
    unsubs.push(b.subscribe(TOPICS.state(code), async snap => {
      if (snap?.code !== currentCode) return;
      let v;
      try { v = await decodeSnap(snap); } catch (e) { return toast(e.message); }
      setRoom(v);
      if (!rejoined && v.viewer.seat === -1 && !v.viewer.isStoryteller && v.seats.some(s => s.occupantType !== 'human')) {
        rejoined = true;
        cloudCmd(code, 'join', {}).catch(() => {});
      }
    }));
  }
  // 有服务端推送时只做低频兜底轮询。
  poll = setInterval(async () => {
    if (serverOn && streamOk) return;
    try { const r = await fetchRoom(currentCode); if (!room || r.updatedAt !== room.updatedAt) setRoom(r); } catch {}
  }, serverOn ? 15000 : 3000);
}

bc?.addEventListener('message', e => {
  if (!serverOn && e.data?.code === currentCode) { const r = loadLocal(currentCode); if (r) setRoom(sanitizeRoomForViewer(r, TOKEN)); }
});

function setRoom(next) {
  const prev = room;
  if (prev && next.updatedAt && prev.code === next.code && next.updatedAt < prev.updatedAt) return;
  room = next;
  if (next.myHistory) try { localStorage.setItem('mt-player-history', JSON.stringify(next.myHistory)); } catch {}
  if (prev?.phase !== next.phase || prev?.day !== next.day) selected = [];
  detectCutscenes(prev, next);
  render();
}

async function run(action, payload = {}, msg) {
  if (!room) return toast('请先创建或加入房间');
  if (action === 'start') {
    try {
      const h = JSON.parse(localStorage.getItem('mt-player-history') || 'null');
      if (h) payload = { ...payload, clientHistory: { [TOKEN]: h } };
    } catch {}
  }
  try {
    setRoom(await act(room.code, action, payload));
    if (msg) toast(msg);
  } catch (e) { toast(e.message); render(); }
}

function stopAutoScroll() {
  clearInterval(scrollTimer);
  scrollTimer = null;
  const b = $('toggleScrollBtn');
  if (b) b.textContent = '▶ 继续自动滚动';
}

function startAutoScroll() {
  stopAutoScroll();
  const dlg = $('modal'), b = $('toggleScrollBtn');
  if (b) b.textContent = '⏸ 暂停自动滚动';
  scrollTimer = setInterval(() => {
    if (!dlg.open) return stopAutoScroll();
    if (dlg.scrollTop + dlg.clientHeight >= dlg.scrollHeight - 2) return stopAutoScroll();
    dlg.scrollTop += 1.2;
  }, 32);
}

// 终局问卷：AI 说书人最重要的真实数据之一。全部点选、匿名记录。
// 玩家在亮身份后判断"哪方占优"会被胜负影响，所以玩家主要答体验题，平衡题主要请说书人答（玩家可选）。
const FEEDBACK_QUESTIONS = [
  ['suspense', '悬念持续到了什么时候？', [[0, '很早就看穿了'], [1, '中盘分出胜负'], [2, '胶着到最后']]],
  ['agency', '你的选择影响了结局吗？', [[0, '没有'], [1, '有一点'], [2, '明显影响了']]],
  ['natural', '你收到的信息自然吗？', [[2, '自然'], [1, '有点怪'], [0, '一眼看出不对劲']]],
  ['shared', '你在线下说出过自己的信息吗？', [[2, '前两天就说了'], [1, '后期或死后才说'], [0, '没说过']]],
  ['balance', '这局哪方更占优？', [[-2, '邪恶明显'], [-1, '邪恶略优'], [0, '势均力敌'], [1, '善良略优'], [2, '善良明显']]],
  ['fun', '好玩程度', [1, 2, 3, 4, 5].map(n => [n, '★'.repeat(n)])]
];
function feedbackHtml(r) {
  const v = r.viewer || {};
  if (!(v.seat >= 0 || v.isStoryteller)) return '';
  const fb = r.myFeedback || {};
  const qs = v.isStoryteller
    ? FEEDBACK_QUESTIONS.filter(q => ['balance', 'suspense', 'fun'].includes(q[0]))
    : FEEDBACK_QUESTIONS.filter(q => !(v.receivedInfo === false && ['natural', 'shared'].includes(q[0])));
  const rows = qs.map(([key, label, opts]) => `<div class="st-actions"><small>${label}</small>${opts.map(([val, text]) =>
    `<button type="button" class="mini-btn ${fb[key] === val ? 'picked' : ''}" data-feedback="${key}" data-value="${val}">${text}</button>`).join('')}</div>`).join('');
  return `<div class="rolecard review-feedback"><b>花 10 秒帮 AI 说书人变得更好</b><small class="muted">（匿名记录，每题点一下即可，可随时修改）</small>
    ${rows}${Object.keys(fb).length ? '<small class="gold">已收到，谢谢！</small>' : ''}</div>`;
}

function showReviewModal(r) {
  if (!r) return;
  const rv = r.review || { winner: r.winner, roster: [], timeline: [] };
  const mvp = rv.mvp;
  const mvpHtml = mvp ? `<div class="rolecard" style="border-color:var(--gold);margin-bottom:14px;background:color-mix(in srgb,var(--gold) 9%,var(--bg))">
    <div style="display:flex;justify-content:space-between;align-items:center">
      <b>🏆 本局 MVP：${mvp.seat + 1}号「${esc(mvp.name)}」· ${mvp.roleSymbol} ${esc(mvp.roleName)}</b>
      <span class="badge">${esc(mvp.title)} · ${mvp.score}分</span>
    </div>
    <p style="color:var(--text);margin-top:6px">高光表现：${mvp.highlights.map(esc).join(' ｜ ')}</p>
  </div>` : '';
  const rosterHtml = `<h4 class="role-section-title">🎭 全员真实身份与战绩榜</h4><div class="rolegrid">${(rv.roster || []).map(p =>
    `<div class="rolecard" data-cs-role="${p.role}">
      <b>${p.seat + 1}号 ${esc(p.name)} · ${p.roleSymbol} ${esc(p.roleName)}</b>
      <small> · ${p.align === 'evil' ? '邪恶' : '善良'} · ${p.alive ? '存活' : '阵亡'} · <span class="gold">${p.score}分</span></small>
      <p>${p.highlights.map(esc).join('；')}</p>
    </div>`).join('')}</div>`;
  const timeHtml = `<h4 class="role-section-title">⏳ 全局真相时间轴复盘</h4><div>${(rv.timeline || []).map(l =>
    `<div class="log"><small>${l.day > 0 ? `第 ${l.day} 天` : '开局'} · ${esc(l.time || '')}</small>${esc(l.text)}</div>`).join('')}</div>`;
  const decHtml = rv.decisions?.length ? `<h4 class="role-section-title">📖 说书人裁定记录</h4>${rv.setup ? `<p class="muted">开局配板评估：善良胜率约 ${pct(rv.setup.pGood)}（${esc(rv.setup.by)}）</p>` : ''}<div>${rv.decisions.map(d =>
    `<div class="log"><small>${d.day ? `第 ${d.day} 天` : '开局'} · ${esc(d.by || '')}</small>${esc(d.title)}：${esc(d.chosen)}${d.pAfter != null ? `（裁定后善良约 ${pct(d.pAfter)}）` : ''}</div>`).join('')}</div>` : '';
  const storyHtml = rv.story ? `<h4 class="role-section-title">🕯 说书人讲述</h4><p class="review-story">${esc(rv.story).replace(/\n/g, '<br>')}</p>` : '';
  modal(`📜 终局复盘 · ${r.winner || ''}`, `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
    <span class="gold">正在自动向下滚动复盘全局真相与 MVP 评选（滚轮可手动浏览）</span>
    <button class="mini-btn" id="toggleScrollBtn" type="button">⏸ 暂停自动滚动</button>
  </div>${feedbackHtml(r)}${mvpHtml}${storyHtml}${rosterHtml}${decHtml}${timeHtml}`);
  $('modal').scrollTop = 0;
  startAutoScroll();
}

function showSkillModal() {
  if (!room || room.phase !== 'day') return;
  const v = room.viewer || {}, me = room.seats[v.seat];
  if (!me?.alive) return toast('只有存活玩家可以发动公开技能');
  if (me.slayerUsed) return toast('你本局已使用过公开猎手开枪机会');
  const isReal = me.role === 'slayer';
  const btns = room.seats.map((s, i) => s.alive ? `<button class="outline" data-shoot-seat="${i}" style="margin:4px">🏹 向 ${i + 1}号「${esc(s.name)}」开枪</button>` : '').join('');
  modal('⚡ 发动公开技能 · 猎手开枪', `<p>${isReal ? '你是真正的【猎手】！若射中恶魔，恶魔将当场死亡（每局仅限一次）。' : '你当前并非猎手，但可公开<b>伪装成【猎手】开枪</b>（公屏将广播你开枪且无事发生，可用于混淆视听或替真猎手挡刀，每局仅限一次）。'}</p><div style="margin-top:12px">${btns}</div>`);
}

const TAG = (t, cls = '') => `<span class="seattag ${cls}">${t}</span>`;

function seatTag(p, i, phase, st) {
  if (phase === 'lobby') return p.isHostSeat ? TAG('房主', 'ready') : p.occupantType === 'human' ? TAG(p.ready ? '已准备' : '未准备', p.ready ? 'ready' : '') : TAG(p.occupantType === 'bot' ? 'AI 补位' : '点击入座');
  if (!p.alive) return TAG(`亡灵·${p.ghostVote ? '1票' : '无票'}`, 'dead');
  if (room.onTheBlock?.seat === i && !room.onTheBlock.tied) return TAG(`处决台·${room.onTheBlock.votes}票`, 'dead');
  // 别人的"行动中/已闭眼"不下发（会暴露谁有夜间目标），只显示自己的；说书人能看到全部。
  if (phase === 'night' && p.occupantType === 'human' && typeof p.nightDone === 'boolean') return TAG(p.nightDone ? '已闭眼' : '行动中', p.nightDone ? 'ready' : '');
  if (phase === 'vote' && room.voteState) { const v = room.voteState.votes?.[i]; return TAG(v === true ? '举手赞成' : v === false ? '弃票' : '思考中…', v ? 'ready' : ''); }
  if (st && p.roleName) {
    const g = room.grimoire || {}, f = [g.poisoned === i && '毒', g.stPoison === i && '毒(手动)', g.monkProtected === i && '盾', g.redHerring === i && '天敌'].filter(Boolean);
    return TAG(p.roleName + (f.length ? '·' + f.join('/') : ''));
  }
  return '';
}

function render() {
  const N = room?.seats.length || clampSeatCount($('createSeatCountSelect').value);
  const seats = room?.seats || Array.from({ length: N }, (_, i) => ({ index: i, name: BOT_NAMES[i], occupantType: 'empty', alive: true }));
  const v = room?.viewer || {}, mySeat = v.seat ?? -1, me = seats[mySeat], st = !!v.isStoryteller, mgr = !!(v.isHost || st);
  const phase = room?.phase || 'idle', dist = distText(N);

  txt('scriptArtSub', `${N}人圆桌 · 完整22角色`);
  txt('scriptMetaDist', dist);
  show('lobbyControls', !room, 'flex');
  show('inRoomControls', !!room, 'flex');
  show('copyInviteBtn', !!room, 'inline-block');
  show('tableStBtn', !!room, 'inline-block');
  show('whisperStBtn', room && !st, 'inline-block');
  $('storytellerSeatBar').classList.toggle('active-st', !!room?.storyteller);
  txt('stBarName', room?.storyteller ? `📖 当前说书人：「${room.storyteller.name}」${room.storyteller.isMe ? '（你 · 执掌魔典）' : ''}` : `自动说书人主持（入座说书人不占用 ${N} 个玩家席位）`);
  txt('tableStBtn', st ? '↩ 离开说书人席' : '📖 入座说书人席');

  const sel = $('chatTargetSelect'), prevVal = sel.value || 'public';
  const opts = `<option value="public">📢 全体公屏</option>${st ? '' : `<option value="storyteller">🤫 私聊：📖 ${esc(room?.storyteller?.name || '自动说书人')}</option>`}` +
    seats.map((s, i) => i === mySeat ? '' : `<option value="${i}">🤫 私聊：${i + 1}号「${esc(s.name)}」${s.occupantType === 'human' ? '(真人)' : '(AI)'}</option>`).join('');
  if (sel.dataset.opts !== opts) {
    sel.dataset.opts = opts;
    sel.innerHTML = opts;
    sel.value = [...sel.options].some(o => o.value === prevVal) ? prevVal : 'public';
  }
  updatePlaceholder();

  if (room) {
    txt('roomCodeDisplay', room.code);
    txt('roomSubHeader', `· 房间 ${room.code}（${N}人局）`);
    const rs = $('roomSeatCountSelect');
    rs.value = String(N);
    rs.disabled = !(phase === 'lobby' && mgr);
    txt('mySeatDisplay', st ? '📖 独立说书人席' : me ? `${mySeat + 1} 号玩家位` : '旁观（点击座位入座）');
    txt('storytellerDisplay', room.storyteller ? `📖 ${room.storyteller.name}` : '自动说书人');
    txt('humanCountDisplay', `${seats.filter(s => s.occupantType === 'human').length} 真人 / ${N} 座`);
    txt('botFillDisplay', room.fillBots ? '空位由 AI 补齐' : '等待真人入座');
    show('readyBtn', phase === 'lobby' && me);
    txt('readyBtn', me?.ready ? '✓ 已准备（点击取消）' : '准备就绪');
    txt('storytellerBtn', st ? '↩ 离开说书人席' : '📖 入座独立说书人席（不占玩家位）');
    const hostHere = seats.some(s => s.isHostSeat) || !!room.storyteller?.isHost;
    show('claimHostBtn', !v.isHost && !hostHere && (me || st));
    show('fillBotsBtn', phase === 'lobby' && mgr);
    txt('fillBotsBtn', room.fillBots ? '切换：仅等待真人入座' : '切换：空位由 AI 自动补齐');
    const cfg = room.stConfig, cfgOn = !!cfg && (phase === 'lobby' || phase === 'end');
    show('stModeRow', cfgOn, 'flex');
    show('stIntensityRow', cfgOn, 'flex');
    show('stSeatingRow', cfgOn, 'flex');
    show('stRotationRow', cfgOn, 'flex');
    if (cfgOn) {
      $('stModeSelect').value = cfg.mode;
      $('stIntensitySelect').value = String(cfg.intensity);
      $('stSeatingSelect').value = cfg.seating || 'ai';
      $('stRotationInput').checked = cfg.rotation !== false;
    }
    show('start', (phase === 'lobby' || phase === 'end') && mgr, 'flex');
    $('start').innerHTML = phase === 'end' ? '同房再来一局 <span>↻</span>' : '开启故事 <span>→</span>';
  } else txt('roomSubHeader', '');

  const box = $('seats');
  box.classList.toggle('crowded', N >= 9 && N <= 11);
  box.classList.toggle('very-crowded', N >= 12);
  const rx = N >= 12 ? 42 : N >= 9 ? 40.5 : 39, ry = rx - 1;
  box.innerHTML = seats.map((p, i) => {
    const a = (-90 + i * 360 / N) * Math.PI / 180;
    const onBlock = room?.onTheBlock?.seat === i && !room.onTheBlock.tied;
    const reveal = (phase === 'end' || st) && p.roleName;
    const status = !room ? '等待开局' : reveal ? `${p.roleName} · ${p.occupantType === 'human' ? '真人' : 'AI'}` : p.occupantType === 'human' ? (p.isMe ? '你的座位' : '真人玩家') : p.occupantType === 'bot' ? 'AI 补位' : '空座位';
    const icon = (reveal || p.isMe) && p.roleSymbol ? p.roleSymbol : SEAT_SYMBOLS[i % SEAT_SYMBOLS.length];
    const cls = [p.isMe && 'me', !p.alive && 'dead', selected.includes(i) && 'selected', phase === 'lobby' && p.ready && p.occupantType === 'human' && 'ready', onBlock && 'onblock'].filter(Boolean).join(' ');
    return `<button class="seat ${cls}" data-seat="${i}" style="left:${50 + rx * Math.cos(a)}%;top:${50 + ry * Math.sin(a)}%">
      <span class="token">${icon}${room ? seatTag(p, i, phase, st) : ''}<span class="seatnum">${i + 1}</span></span>
      <span class="seatname">${esc(p.name)}${p.isMe ? ' · 你' : ''}</span><span class="seatstatus">${esc(status)}</span></button>`;
  }).join('');

  const alive = seats.filter(p => p.alive).length, need = Math.ceil(alive / 2);
  txt('aliveCount', alive);
  txt('deadCount', N - alive);
  txt('realCount', seats.filter(p => p.occupantType === 'human').length);
  txt('thresholdCount', need);
  const ob = room?.onTheBlock;
  txt('blockBanner', ob?.seat != null && !ob.tied ? `⚖ 处决台：${ob.seat + 1}号 ${seats[ob.seat]?.name}（${ob.votes}票）` : ob?.tied ? `⚖ 平票（${ob.votes}票）· 暂不处决` : '── ◇ ──');
  $('blockBanner').classList.toggle('active-block', ob?.seat != null && !ob.tied);

  renderAction({ N, seats, v, mySeat, me, st, mgr, phase, dist, need });
  renderNotice();
  renderStConsole();
  renderLogs();
}

// 桌面下方的提示区：测试预设局、中途接管申请（房主审批）、大模型解锁。
function renderNotice() {
  const el = $('roomNotice');
  if (!el) return;
  const v = room?.viewer || {}, parts = [];
  if (room && room.presetLocks > 0 && room.phase !== 'lobby') {
    parts.push(`<div class="st-block notice-warn">🧪 测试预设局：本局有 ${room.presetLocks} 个身份由房间号锁定，不是 AI 说书人按局势分配的，也不会计入对局数据。</div>`);
  }
  if (v.joinPending) parts.push('<div class="st-block">⏳ 对局进行中，已向房主申请接管一个 AI 托管座位，批准后会自动入座。</div>');
  if (v.watchOnly) parts.push('<div class="st-block">📖 你本局看过魔典，终局前只能旁观。</div>');
  const reqs = v.isHost ? room?.joinRequests || [] : [];
  if (reqs.length) {
    const bots = room.seats.filter(s => s.occupantType === 'bot');
    const opts = `<option value="">选择 AI 托管座位…</option>${bots.map(s => `<option value="${s.index}">${s.index + 1}号 ${esc(s.name)}${s.alive ? '' : '（亡）'}</option>`).join('')}`;
    parts.push(`<div class="st-block"><b>👥 中途接管申请</b>${reqs.map(r => `<div class="st-actions">
      <span>「${esc(r.name)}」</span>
      <select class="mini-select" data-join-seat="${esc(r.id)}" data-keep="join-${esc(r.id)}">${opts}</select>
      <button type="button" class="mini-btn" data-join-approve="${esc(r.id)}" ${bots.length ? '' : 'disabled'}>批准接管</button>
      <button type="button" class="mini-btn" data-join-reject="${esc(r.id)}">拒绝</button></div>`).join('')}
      <small class="muted">接管后对方能看到该座位的身份和此前收到的私密信息。${bots.length ? '' : '当前没有 AI 托管的座位可交出。'}</small></div>`);
  }
  const llm = room?.llm;
  if (llm?.locked && !llm.unlocked && v.isHost) {
    parts.push(`<div class="st-block"><b>🤖 本站的大模型说书人需要解锁码</b><div class="st-actions">
      <input id="llmCodeInput" data-keep="llm-code" maxlength="64" type="password" autocomplete="off" placeholder="向站长索取的解锁码">
      <button type="button" class="mini-btn" data-llm-unlock="1">解锁</button></div>
      <small class="muted">不解锁也能正常游戏，裁定由统计模型完成。</small></div>`);
  }
  const html = parts.join('');
  show('roomNotice', !!html);
  if (el.dataset.sig === html) return;
  if (el.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
  const keep = {};
  el.querySelectorAll('[data-keep]').forEach(x => { keep[x.dataset.keep] = x.value; });
  el.dataset.sig = html;
  el.innerHTML = html;
  el.querySelectorAll('[data-keep]').forEach(x => { if (x.dataset.keep in keep) x.value = keep[x.dataset.keep]; });
}

function setStage(badge, round, icon, title, sub, aTitle, aText, btn, disabled) {
  txt('phaseBadge', badge); txt('round', round); txt('centerIcon', icon); txt('centerTitle', title); txt('centerSub', sub);
  txt('actionTitle', aTitle); txt('actionText', aText); txt('advance', btn); $('advance').disabled = disabled;
}

function renderAction({ N, seats, v, mySeat, me, st, mgr, phase, dist, need }) {
  const id = $('identityBody'), ch = $('choices');
  ch.innerHTML = '';
  if (!room) {
    setStage('等待创建或加入房间', 'TROUBLE BREWING · 5-15 PLAYERS', '☾', '静候钟声', `预览 ${N} 人圆桌（${dist}）`,
      '欢迎来到午夜镇 · 暗流涌动', '支持 5–15 人与全部 22 个官方角色。右上角可切换色调。', '请先进入房间', true);
    id.innerHTML = '<div class="seal">?</div><h3>尚未揭晓</h3><p>进入对局后，你将抽取专属的秘密身份。</p>';
    return;
  }
  if (phase === 'lobby') {
    setStage(`等待大厅 · ${room.code}（${N}人）`, `ROOM ${room.code} · ${N} PLAYERS`, st ? '📖' : '♜', st ? '说书人就位' : '旅人集结中', `${N} 人局：${dist}`,
      mgr ? (st ? '你是本局说书人' : '你是房主') : '等待房主或说书人开启故事',
      mgr ? '可在左侧调整 5–15 人规模，点击「开启故事」按官方规则随机发牌。' : `你在 ${mySeat + 1} 号位，可点击其他座位换座或私聊。`,
      mgr ? '开启故事 →' : me?.ready ? '已准备就绪' : '点击准备', false);
    id.innerHTML = st ? '<div class="seal">📖</div><h3>说书人魔典</h3><p>开局后在此查看全员真实身份与暗夜行动。</p>' : '<div class="seal">♜</div><h3>等待发牌</h3><p>开启故事后将为每个座位加密分配身份。</p>';
    return;
  }
  if (phase === 'setup') {
    setStage(`发身份中 · ${room.code}（${N}人）`, `ROOM ${room.code} · SETUP`, '📖', st ? '请分配身份' : '说书人发身份中',
      st ? '在下方控制台确认 AI 方案或手动调整' : '说书人正在按人数与角色强度分配身份…',
      st ? '你是本局说书人' : '请稍候', st ? 'AI 已按人数、角色强度、真人/AI 分布与玩家历史生成方案，可直接确认，也可逐个座位调整。' : '确认后每位玩家会收到自己的秘密身份。',
      st ? '请在下方确认 ↓' : '等待发身份…', true);
    id.innerHTML = st ? '<div class="seal">📖</div><h3>说书人魔典</h3><p>身份确认后在此查看全员真实身份。</p>' : '<div class="seal">?</div><h3>等待发牌</h3><p>说书人确认后你将收到秘密身份。</p>';
    return;
  }
  const names = { night: '暗夜行动', day: '白天讨论', vote: '全员表决', end: '故事终章' };
  const title = phase === 'end' ? room.winner : { night: '长夜将至', vote: '钟声表决', day: '天光初现' }[phase];
  const base = [`第 ${room.day} 天 · ${names[phase]}`, `CHAPTER ${String(room.day).padStart(2, '0')} · ${N} PLAYERS`, phase === 'night' ? '☾' : phase === 'end' ? '♛' : '☼', title,
    phase === 'end' ? '全员真实身份已揭晓' : phase === 'night' ? '请根据角色能力完成夜间操作' : '交流线索，点击座位提名、开枪或私聊'];

  if (phase === 'night') {
    const n = v.nightNeed || 0, waiting = st || !me?.alive || me.nightDone;
    const pendingText = !room.storytellerView?.resolving && v.nightPending ? `（还有 ${v.nightPending} 名玩家未完成）` : '';
    const stPending = st && room.storytellerView?.pending;
    setStage(...base, st ? (stPending ? '暗夜结算 · 待你裁定' : '暗夜进行中（魔典视角）') : me?.nightDone ? `等待其他旅人闭眼…${pendingText}` : '暗夜降临', v.nightPrompt || '等待夜间行动完成…',
      stPending ? '请在下方裁定 ↓' : waiting ? '等待天亮…' : n ? `提交行动 (${selected.length}/${n})` : '确认闭眼 →', waiting || (n > 0 && selected.length !== n));
  } else if (phase === 'day') {
    setStage(...base, '自由讨论 · 提名 · 技能', '点击玩家可【⚖ 提名】【⚡ 发动技能/伪装开枪】【🤫 私聊】；讨论完毕点击「结束白天」。',
      me?.dayEndReady && !mgr ? '已确认入夜' : '结束白天 / 入夜 →', !!(me?.dayEndReady && !mgr));
    if (selected.length === 1) {
      const t = selected[0], ts = seats[t], canNom = (me?.alive || st);
      const iNom = !st && room.nominators?.includes(mySeat), tNom = room.nominated?.includes(t);
      const label = !ts.alive ? `${t + 1} 号已死亡` : iNom ? '你今日已提名过' : tNom ? `${t + 1} 号今日已被提名` : `⚖ 提名 ${t + 1} 号「${esc(ts.name)}」`;
      ch.innerHTML = (canNom ? `<button id="nominateBtn" class="primary-choice" ${ts.alive && !iNom && !tNom ? '' : 'disabled'}>${label}</button>` : '') +
        (me?.alive && !me.slayerUsed && ts.alive ? `<button id="slayerShotBtn" class="primary-choice">⚡ 发动技能：猎手向 ${t + 1} 号开枪${me.role === 'slayer' ? '' : '（伪装）'}</button>` : '') +
        (t !== mySeat ? `<button data-whisper="${t}">🤫 私聊 ${t + 1} 号</button>` : '');
    } else if (me?.alive && !me.slayerUsed) {
      ch.innerHTML = `<button id="skillModalBtn">⚡ 发动公开技能（猎手开枪 / 伪装开枪）</button>`;
    }
  } else if (phase === 'vote' && room.voteState) {
    const { target, from, votes = {} } = room.voteState, mine = votes[mySeat];
    const butlerBlock = me?.alive && me.role === 'butler' && me.masterSeat != null && votes[me.masterSeat] !== true;
    setStage(...base, `表决：${from === -1 ? '说书人' : from + 1 + ' 号'}提名 ${target + 1} 号「${seats[target]?.name}」`,
      `需 ${need} 票上处决台；亡灵仅一次赞成机会。${butlerBlock ? `（管家：主人 ${me.masterSeat + 1} 号尚未举手）` : ''}`,
      mgr ? '立即结算投票' : typeof mine === 'boolean' ? '等待其他人表决…' : '请在下方表决', !mgr);
    if (me && typeof mine !== 'boolean') {
      ch.innerHTML = `<button id="voteYesBtn" class="primary-choice" ${(me.alive || me.ghostVote) && !butlerBlock ? '' : 'disabled'}>✋ 举手赞成${me.alive ? '' : '（亡灵票）'}</button><button id="voteNoBtn">弃票</button>`;
    }
  } else if (phase === 'end') {
    setStage(...base, `故事落幕 · ${room.winner}`, '点击下方可查看全局自动滚动复盘与 MVP 评选，或点击座位查看身份。', mgr ? '同房再来一局 ↻' : '等待开启新局', !mgr);
    ch.innerHTML = `<button id="openReviewBtn" class="primary-choice">📜 终局自动滚动复盘 &amp; 本局 MVP</button>`;
  }

  if (st) {
    const g = room.grimoire || {}, sn = i => i != null ? `${i + 1}号 ${seats[i]?.name || ''}` : '无';
    id.innerHTML = hidden ? '<div class="seal">📖</div><h3>魔典已折叠</h3>' : `<h3>📖 说书人全知魔典</h3><div class="grimoire-box">${seats.map((s, i) =>
      `<div class="grimoire-item"><span>${i + 1}号 ${esc(s.name)} ${s.alive ? '' : '💀'}</span><b class="gold">${s.roleSymbol || ''} ${esc(s.roleName || '未知')}${s.nightTargets?.length ? ` → ${s.nightTargets.map(x => x + 1 + '号').join(',')}` : ''}</b></div>`).join('')}
      ${[['🎯 红鲱鱼', sn(g.redHerring)], ['⚗ 中毒', sn(g.poisoned)], ['☸ 僧侣保护', sn(g.monkProtected)], ['🎭 恶魔伪装', (g.bluffs || []).join('、') || '无']]
        .map(([k, x]) => `<div class="grimoire-item"><span>${k}</span><b>${esc(x)}</b></div>`).join('')}</div>`;
  } else if (me?.role && ROLES[me.role]) {
    const r = ROLES[me.role];
    id.innerHTML = hidden ? '<div class="seal">?</div><h3>身份已隐藏</h3>' : `<div class="seal" data-cs-role="${me.role}" title="点击播放角色过场动画" style="cursor:pointer">${r[3]}</div><h3>${esc(me.roleName || r[0])}</h3><p><span class="gold">${r[4] === 'evil' ? '邪恶' : '善良'}阵营 · ${r[1]}</span><br>${r[2]}</p>`;
  } else id.innerHTML = '<div class="seal">?</div><h3>旁观视角</h3><p>可入座说书人席或等待终局揭晓。</p>';
}

// ── 说书人控制台 ──
const TEAM_LABEL = { townsfolk: '镇民', outsider: '外来者', minion: '爪牙', demon: '恶魔' };
const pct = p => (p == null ? '—' : `${Math.round(p * 100)}%`);
const roleOptions = sel => Object.entries(ROLE_GROUPS).map(([t, keys]) =>
  `<optgroup label="${TEAM_LABEL[t]}">${keys.map(k => `<option value="${k}" ${k === sel ? 'selected' : ''}>${ROLES[k][3]} ${ROLES[k][0]}</option>`).join('')}</optgroup>`).join('');
const keyOptions = (keys, sel) => keys.map(k => `<option value="${k}" ${k === sel ? 'selected' : ''}>${ROLES[k][0]}</option>`).join('');
let stSig = '', stDirty = false, stToolsOpen = false, stLogOpen = false, stMoreOpen = false;

function stMeter(p, target, label) {
  return `<div class="st-meter"><div class="st-meter-head"><span>${label}</span><b>善良胜率约 ${pct(p)}${target != null ? ` · 目标 ${pct(target)}` : ''}</b></div>
    <div class="st-bar"><i style="width:${Math.round((p ?? 0) * 100)}%"></i>${target != null ? `<em style="left:${Math.round(target * 100)}%"></em>` : ''}</div></div>`;
}

function stHeaderHtml(c = {}, llm = null) {
  const modes = Object.entries(ST_MODES).map(([k, m]) => `<option value="${k}" ${k === c.mode ? 'selected' : ''}>${m.label}</option>`).join('');
  const ints = ST_INTENSITIES.map(x => `<option value="${x.value}" ${x.value === c.intensity ? 'selected' : ''}>${x.label}</option>`).join('');
  const llmTag = llm?.enabled ? `<span class="st-tag ok" title="服务端已接入大模型，裁定时会给出第二意见">🤖 ${esc(llm.model)}</span>` : '';
  const opt = (k, list) => list.map(([val, l]) => `<option value="${val}" ${c[k] === val ? 'selected' : ''}>${l}</option>`).join('');
  const pause = `<select class="mini-select" data-st-cfg="pause" title="夜里哪些步骤停下来等你裁定">${opt('pause', [['branch', '有多个合法选项时才暂停'], ['all', '每条信息都暂停（可改写）']])}</select>`;
  const setupCtl = room.phase === 'setup'
    ? `<select class="mini-select" data-st-cfg="seating" title="重新生成方案时生效">${opt('seating', [['ai', 'AI 安排谁拿哪个身份'], ['random', '随机落座（官方流程）']])}</select>
       <label class="tiny" title="参考玩家历史，避免同一人连续拿同阵营"><input type="checkbox" data-st-cfg="rotation" ${c.rotation !== false ? 'checked' : ''}> 历史轮换</label>`
    : '';
  return `<div class="st-head"><h3>📖 说书人控制台 ${llmTag}</h3><div class="st-head-ctl"><select class="mini-select" data-st-cfg="mode" title="AI 建议追求的目标">${modes}</select><select class="mini-select" data-st-cfg="intensity" title="越强越贴近目标">${ints}</select>${pause}${setupCtl}</div></div>`;
}

function stSetupHtml(d) {
  const roles = d.roles, seats = room.seats;
  const outTf = ROLE_GROUPS.townsfolk.filter(r => !roles.includes(r));
  const goodSeats = seats.filter(s => roleAlign(roles[s.index]) === 'good');
  const pool = [...ROLE_GROUPS.townsfolk, ...ROLE_GROUPS.outsider].filter(r => r !== 'drunk' && r !== d.drunkAs && !roles.includes(r));
  const rows = seats.map(s => `<label class="st-seat"><span>${s.index + 1}号 ${esc(s.name)} <small>${s.occupantType === 'human' ? '真人' : 'AI'}</small></span>
    <select class="mini-select" data-st-setup-role="${s.index}">${roleOptions(roles[s.index])}</select></label>`).join('');
  const bluffs = [0, 1, 2].map(k => {
    const cur = d.bluffKeys[k];
    const opts = [cur, ...pool.filter(r => !d.bluffKeys.includes(r))].filter(Boolean);
    return `<select class="mini-select" data-st-setup-bluff="${k}">${keyOptions(opts, cur)}</select>`;
  }).join('');
  return `<div class="st-block">
    ${stMeter(d.pGood, d.target, '配板强度评估（相对同人数随机配板）')}
    ${d.edited && d.ai ? `<span class="st-tag">已手动调整 · AI 原方案 ${pct(d.ai.pGood)}</span>` : '<span class="st-tag ok">AI 方案</span>'}
    <ul class="st-notes">${(d.notes || []).map(n => `<li>${esc(n)}</li>`).join('')}</ul>
    <div class="st-seat-grid">${rows}</div>
    <div class="st-extras">
      ${roles.includes('drunk') ? `<label>🍺 酒鬼以为自己是 <select class="mini-select" data-st-setup="drunkAs">${keyOptions(outTf, d.drunkAs)}</select></label>` : ''}
      ${roles.includes('fortune') ? `<label>🎯 红鲱鱼 <select class="mini-select" data-st-setup="redHerring">${goodSeats.map(s => `<option value="${s.index}" ${s.index === d.redHerring ? 'selected' : ''}>${s.index + 1}号 ${esc(s.name)}</option>`).join('')}</select></label>` : ''}
      ${seats.length >= 7 ? `<label>🎭 恶魔伪装 ${bluffs}</label>` : ''}
    </div>
    <div class="st-actions">
      <button type="button" class="mini-btn" data-st-setup-op="regen">🎲 重新生成 AI 方案</button>
      ${d.edited && d.ai ? '<button type="button" class="mini-btn" data-st-setup-op="restore">↺ 恢复 AI 方案的身份分配</button>' : ''}
      <button type="button" class="primary" data-st-setup-op="confirm">✓ 确认发牌，开始首夜</button>
    </div></div>`;
}

function stAnalysisHtml(a) {
  const sus = a.suspects.map(x => `<span class="st-sus ${x.seat === a.demonSeat ? 'demon' : ''}" title="被视为邪恶的概率 ${pct(x.evil)}">${x.seat + 1}号 ${pct(x.p)}${x.seat === a.demonSeat ? ' ♆' : ''}</span>`).join('');
  return `<div class="st-block">${stMeter(a.pGood, a.target, '实时局势估算')}
    <div class="st-sus-row"><small>按公开信息推断的恶魔嫌疑：</small>${sus}</div>
    <ul class="st-notes">${a.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul></div>`;
}

function stPendingHtml(p, llm) {
  const adv = p.advice;
  const cand = c => {
    const rec = c.key === p.recommended, byLlm = adv?.key === c.key;
    const prob = c.prob != null && c.prob >= 0.005 ? `<small class="muted" title="AI 不总是选效用最高的一项，而是按这个概率抽取，避免被老玩家摸清套路">抽中 ${pct(c.prob)}</small>` : '';
    return `<label class="st-cand ${rec ? 'rec' : ''}" data-cand-text="${esc(`${c.label} ${c.tag || ''}`.toLowerCase())}"><input type="radio" name="stc" value="${esc(c.key)}" ${rec ? 'checked' : ''}>
      <span>${esc(c.label)}</span>${c.tag ? `<em class="st-tag ${c.truthful ? 'ok' : ''}">${esc(c.tag)}</em>` : ''}${c.cover ? '<em class="st-tag ok" title="与虚构的掩护世界一致，多晚假信息前后自洽">掩护一致</em>' : ''}
      <b>${pct(c.pGood)}</b>${prob}${rec ? '<i>⭐ AI 推荐</i>' : ''}${byLlm ? '<i>🤖 大模型</i>' : ''}</label>`;
  };
  const cands = p.candidates.map(cand).join('');
  const more = p.more?.length
    ? `<details class="st-more" data-st-details="more" ${stMoreOpen ? 'open' : ''}><summary>更多合法选项（${p.more.length}）</summary>
        <input class="mini-input" data-st-filter="1" data-keep="more-filter-${esc(p.id)}" maxlength="20" placeholder="筛选，例如 3号 或 厨师">
        <div class="st-cands">${p.more.map(cand).join('')}</div></details>`
    : '';
  const advHtml = !llm?.enabled ? '' : adv?.key
    ? `<div class="st-advice">🤖 大模型（${esc(adv.model || llm.model)}）建议：<b>${esc(p.candidates.find(c => c.key === adv.key)?.label || adv.key)}</b> —— ${esc(adv.reason || '')}</div>`
    : adv?.error ? `<div class="st-advice muted">🤖 大模型暂不可用：${esc(adv.error)}</div>` : '<div class="st-advice muted">🤖 大模型思考中…</div>';
  return `<div class="st-block st-pending">
    <div class="st-pending-head"><b>⏳ 待裁定：${esc(p.title)}</b><small>当前善良约 ${pct(p.pBefore)}${p.target != null ? ` · 目标 ${pct(p.target)}` : ''} · 每项右侧为选择后的估算</small></div>
    ${p.desc ? `<p>${esc(p.desc)}</p>` : ''}
    ${advHtml}
    <div class="st-cands">${cands}</div>
    ${more}
    ${p.allowCustom ? `<textarea id="stCustom" data-keep="custom-${esc(p.id)}" maxlength="200" rows="2" placeholder="自定义信息（填写后替代所选项发送，自动加上「${esc(p.prefix)}」前缀）"></textarea>` : ''}
    <div class="st-actions">
      <button type="button" class="primary" data-st-decide="pick">✓ 按所选裁定</button>
      <button type="button" class="mini-btn" data-st-decide="ai">⭐ 采纳 AI 建议</button>
      ${adv?.key ? '<button type="button" class="mini-btn" data-st-decide="llm">🤖 采纳大模型建议</button>' : ''}
      <button type="button" class="mini-btn" data-st-decide="auto">⏩ 本夜剩余全部采纳 AI</button>
    </div></div>`;
}

function stToolsHtml(c = {}) {
  const r = c.rulings || {};
  const ruling = (k, yes, no) => `<select class="mini-select" data-st-ruling="${k}">${[['ai', 'AI 按局势决定'], ['yes', yes], ['no', no]]
    .map(([val, l]) => `<option value="${val}" ${r[k] === val ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const seatOpts = room.seats.map(s => `<option value="${s.index}">${s.index + 1}号 ${esc(s.name)}${s.alive ? '' : '（亡）'}</option>`).join('');
  return `<details class="st-block" data-st-details="tools" ${stToolsOpen ? 'open' : ''}><summary>🧰 魔典工具 · 白天即时裁定预设</summary>
    <div class="st-rulings">
      <label>猎手射击陌客时 ${ruling('recluseSlayer', '登记为恶魔（陌客死亡）', '不登记（无事发生）')}</label>
      <label>间谍提名贞洁者时 ${ruling('spyVirgin', '登记为镇民（间谍被处决）', '不登记（正常投票）')}</label>
      <small class="muted">白天的这两种情况会当场结算，不暂停等待说书人，以免停顿暴露身份。</small>
    </div>
    <div class="st-tools">
      <select class="mini-select" id="stToolSeat" data-keep="tool-seat"><option value="">选择玩家…</option>${seatOpts}</select>
      <input id="stToolText" data-keep="tool-text" maxlength="200" placeholder="私下告知该玩家的信息">
      <button type="button" class="mini-btn" data-st-tool="info">📨 发送信息</button>
      <button type="button" class="mini-btn" data-st-tool="kill">☠ 宣布死亡</button>
      <button type="button" class="mini-btn" data-st-tool="revive">✨ 复活</button>
      <button type="button" class="mini-btn" data-st-tool="poison">⚗ 设为中毒</button>
      <button type="button" class="mini-btn" data-st-tool="unpoison">清除中毒</button>
    </div>
    <div class="st-tools">
      <select class="mini-select" id="stToolRole" data-keep="tool-role">${roleOptions(null)}</select>
      <label class="tiny"><input type="checkbox" id="stToolNotify" data-keep="tool-notify" checked> 告知该玩家</label>
      <button type="button" class="mini-btn" data-st-tool="role">🎭 改为该身份</button>
      <button type="button" class="mini-btn" data-st-tool="end-good">🏆 裁定善良胜</button>
      <button type="button" class="mini-btn danger" data-st-tool="end-evil">🏆 裁定邪恶胜</button>
    </div></details>`;
}

function stLogHtml(log = []) {
  if (!log.length) return '';
  const rows = [...log].reverse().map(d => `<div class="st-log-item"><small>${d.day ? `第 ${d.day} 天` : '开局'} · ${esc(d.by || '')}${d.followed === false && d.recommended ? ' · 未采纳 AI' : ''}</small>
    <b>${esc(d.title)}</b>：${esc(d.chosen)}${d.pAfter != null ? ` <em>→ 善良约 ${pct(d.pAfter)}</em>` : ''}${d.followed === false && d.recommended ? `<br><small>AI 建议：${esc(d.recommended)}</small>` : ''}</div>`).join('');
  return `<details class="st-block" data-st-details="log" ${stLogOpen ? 'open' : ''}><summary>📜 裁定记录（${log.length}）</summary>${rows}</details>`;
}

function renderStConsole() {
  const el = $('stConsole'), v = room?.storytellerView;
  const on = !!(room?.viewer?.isStoryteller && v && room.phase !== 'lobby');
  show('stConsole', on);
  if (!on) { stSig = ''; return; }
  const sig = JSON.stringify([room.phase, room.day, v, room.seats.map(s => [s.alive, s.name, s.nightDone])]);
  if (sig === stSig) return;
  const active = document.activeElement;
  if (el.contains(active) && /^(INPUT|TEXTAREA)$/.test(active.tagName)) { stDirty = true; return; }
  stSig = sig;
  stDirty = false;

  const keep = {};
  el.querySelectorAll('[data-keep]').forEach(x => { keep[x.dataset.keep] = x.type === 'checkbox' ? x.checked : x.value; });
  const radio = el.querySelector('input[name="stc"]:checked')?.value, prevPid = el.dataset.pid;

  const parts = [stHeaderHtml(v.config, v.llm)];
  if (room.phase === 'setup' && v.setupDraft) parts.push(stSetupHtml(v.setupDraft));
  else {
    if (v.analysis) parts.push(stAnalysisHtml(v.analysis));
    if (v.pending) parts.push(stPendingHtml(v.pending, v.llm));
    else if (room.phase === 'night' && v.waiting.length) {
      parts.push(`<div class="st-block"><b>等待玩家夜间行动：</b>${v.waiting.map(i => `${i + 1}号`).join('、')} <button type="button" class="mini-btn" data-st-tool="skip_night">跳过等待</button></div>`);
    }
    if (room.phase !== 'end') parts.push(stToolsHtml(v.config));
  }
  parts.push(stLogHtml(v.log));
  el.innerHTML = parts.join('');

  el.querySelectorAll('[data-keep]').forEach(x => {
    if (!(x.dataset.keep in keep)) return;
    if (x.type === 'checkbox') x.checked = keep[x.dataset.keep];
    else x.value = keep[x.dataset.keep];
  });
  if (v.pending && prevPid === v.pending.id && radio) {
    const r = [...el.querySelectorAll('input[name="stc"]')].find(x => x.value === radio);
    if (r) r.checked = true;
  }
  if (v.pending?.id !== prevPid) stMoreOpen = false;
  applyCandFilter();
  el.dataset.pid = v.pending?.id || '';
}

$('stConsole').addEventListener('focusout', () => setTimeout(() => stDirty && renderStConsole(), 0));
$('stConsole').addEventListener('toggle', e => {
  if (e.target.dataset.stDetails === 'tools') stToolsOpen = e.target.open;
  if (e.target.dataset.stDetails === 'log') stLogOpen = e.target.open;
  if (e.target.dataset.stDetails === 'more') stMoreOpen = e.target.open;
}, true);
function applyCandFilter() {
  const f = $('stConsole').querySelector('[data-st-filter]');
  const q = (f?.value || '').trim().toLowerCase();
  $('stConsole').querySelectorAll('.st-more .st-cand').forEach(x => { x.style.display = !q || x.dataset.candText.includes(q) ? '' : 'none'; });
}
$('stConsole').addEventListener('input', e => { if (e.target.dataset.stFilter) applyCandFilter(); });

function sendSetupDraft(d, msg) {
  return run('st_setup', { op: 'update', roles: d.roles, drunkAs: d.drunkAs, redHerring: d.redHerring, bluffKeys: d.bluffKeys }, msg);
}

$('stConsole').addEventListener('change', e => {
  const t = e.target, d = room?.storytellerView?.setupDraft;
  if (t.dataset.stFilter) return;
  if (t.dataset.stCfg) return run('st_config', { [t.dataset.stCfg]: t.dataset.stCfg === 'intensity' ? +t.value : t.type === 'checkbox' ? t.checked : t.value }, '说书人设置已更新');
  if (t.dataset.stRuling) return run('st_config', { rulings: { [t.dataset.stRuling]: t.value } }, '白天裁定预设已更新');
  if (!d) return;
  if (t.dataset.stSetupRole != null) {
    const i = +t.dataset.stSetupRole, roles = [...d.roles], j = roles.indexOf(t.value);
    if (j !== -1 && j !== i) roles[j] = roles[i]; // 选中已被分配的角色时与对方互换
    roles[i] = t.value;
    return sendSetupDraft({ ...d, roles });
  }
  if (t.dataset.stSetup) return sendSetupDraft({ ...d, [t.dataset.stSetup]: t.dataset.stSetup === 'redHerring' ? +t.value : t.value });
  if (t.dataset.stSetupBluff != null) {
    const b = [...d.bluffKeys];
    b[+t.dataset.stSetupBluff] = t.value;
    return sendSetupDraft({ ...d, bluffKeys: b });
  }
});

function onStorytellerButton(b) {
  const v = room?.storytellerView;
  if (!v) return;
  if (b.dataset.stSetupOp) {
    const op = b.dataset.stSetupOp, d = v.setupDraft;
    if (op === 'restore') return sendSetupDraft({ ...d, roles: d.ai.roles }, '已恢复 AI 方案的身份分配');
    return run('st_setup', { op }, op === 'confirm' ? '身份已发放，首夜开始' : '已重新生成 AI 方案');
  }
  if (b.dataset.stDecide) {
    const p = v.pending;
    if (!p) return;
    const kind = b.dataset.stDecide;
    if (kind === 'auto') return run('st_auto', {}, '本夜剩余裁定已全部采纳 AI 建议');
    if (kind === 'ai') return run('st_decide', { pendingId: p.id, key: p.recommended }, '已采纳 AI 建议');
    if (kind === 'llm' && p.advice?.key) return run('st_decide', { pendingId: p.id, key: p.advice.key }, '已采纳大模型建议');
    const text = ($('stCustom')?.value || '').trim();
    const key = $('stConsole').querySelector('input[name="stc"]:checked')?.value;
    if (!text && key == null) return toast('请先选择一个选项');
    return run('st_decide', { pendingId: p.id, key, text }, text ? '已发送自定义信息' : '已裁定');
  }
  const tool = b.dataset.stTool, sv = $('stToolSeat')?.value, seat = sv ? +sv : null;
  if (tool === 'skip_night') return run('st_tool', { tool }, '已跳过等待中的玩家');
  if (tool === 'unpoison') return run('st_tool', { tool: 'poison', seat: null }, '已清除中毒状态');
  if (tool === 'end-good' || tool === 'end-evil') {
    const good = tool === 'end-good';
    if (!confirm(`确定直接裁定${good ? '善良' : '邪恶'}阵营获胜并结束本局？`)) return;
    return run('st_tool', { tool: 'end', align: good ? 'good' : 'evil' });
  }
  if (seat == null) return toast('请先在魔典工具里选择一名玩家');
  if (tool === 'kill' && !confirm(`确定宣布 ${seat + 1} 号死亡？`)) return;
  const payload = { tool, seat };
  if (tool === 'info') {
    payload.text = $('stToolText').value.trim();
    if (!payload.text) return toast('请输入要告知的信息');
  }
  if (tool === 'role') Object.assign(payload, { role: $('stToolRole').value, notify: $('stToolNotify').checked });
  return run('st_tool', payload, '魔典已更新').then(() => {
    if (tool === 'info' && $('stToolText')) $('stToolText').value = '';
  });
}

function renderLogs() {
  const all = room?.logs || [], el = $('logs');
  const list = all.filter(l => tab === 'all' || l.kind === tab);
  txt('privateBadge', all.filter(l => l.kind === 'private').length || '·');
  txt('whisperBadge', all.filter(l => l.kind === 'whisper').length);
  const label = l => ({ private: '🔒 私密线索', whisper: `🤫 ${esc(l.senderName || '私聊')}`, chat: `💬 ${esc(l.senderName || '旅人')}` }[l.kind] || ({ lobby: '大厅', night: '夜晚', day: '白天', vote: '表决', end: '终局' }[l.phase] || '纪事'));
  el.innerHTML = list.length ? list.map(l => `<div class="log ${l.kind || 'system'}"><small>${l.day > 0 ? `第 ${l.day} 天 · ` : ''}${label(l)} · ${esc(l.time || '')}</small>${esc(l.text)}</div>`).join('')
    : '<div class="log empty">暂无对应记录。</div>';
  el.scrollTop = el.scrollHeight;
}

function updatePlaceholder() {
  const v = $('chatTargetSelect').value;
  $('chatInput').placeholder = v === 'public' ? '公屏发言（所有人可见，回车发送）…' : v === 'storyteller' ? '🤫 私聊说书人…' : `🤫 私聊 ${+v + 1} 号「${room?.seats?.[v]?.name || ''}」…`;
}

function whisperTo(t) {
  $('chatTargetSelect').value = String(t);
  updatePlaceholder();
  $('chatInput').focus();
  toast(`已切换私聊对象：${t === 'storyteller' ? '说书人' : `${+t + 1}号`}`);
}

async function enterRoom(promise, msg) {
  try {
    const r = await promise;
    seenLog = null;
    setRoom(r);
    connect(r.code);
    if (msg) toast(msg(r));
    return r;
  } catch (e) { toast(e.message || '操作失败'); }
}

const joinRoom = code => {
  code = String(code || $('roomCodeInput').value).trim().toUpperCase();
  return code ? enterRoom(act(code, 'join'), r => `已加入房间 ${r.code}`) : toast('请输入 6 位房间号');
};

if ($('genCodeBtn')) $('genCodeBtn').onclick = () => { $('customCodeInput').value = randomCode(6); };
$('createRoomBtn').onclick = () => enterRoom(createRoom(true), r => `房间 ${r.code}（${r.seats.length}人局）创建成功！`);
$('soloStartBtn').onclick = async () => { if (await enterRoom(createRoom(true))) run('start', {}, '单人演练开始！'); };
$('joinRoomBtn').onclick = () => joinRoom();
$('roomCodeInput').onkeydown = e => e.key === 'Enter' && joinRoom();
$('createSeatCountSelect').onchange = () => !room && render();
$('roomSeatCountSelect').onchange = e => run('set_seat_count', { seatCount: +e.target.value }, `已调整为 ${e.target.value} 人局`);
$('stModeSelect').innerHTML = Object.entries(ST_MODES).map(([k, m]) => `<option value="${k}">${m.label}</option>`).join('');
$('stIntensitySelect').innerHTML = ST_INTENSITIES.map(x => `<option value="${x.value}">${x.label}</option>`).join('');
$('stModeSelect').onchange = e => run('st_config', { mode: e.target.value }, `说书人风格：${ST_MODES[e.target.value].label}`);
$('stIntensitySelect').onchange = e => run('st_config', { intensity: +e.target.value }, '干预强度已更新');
$('stSeatingSelect').onchange = e => run('st_config', { seating: e.target.value }, e.target.value === 'random' ? '开局改为随机落座' : '开局由 AI 安排谁拿哪个身份');
$('stRotationInput').onchange = e => run('st_config', { rotation: e.target.checked }, e.target.checked ? '已开启身份轮换' : '已关闭身份轮换');
$('readyBtn').onclick = () => run('ready');
$('fillBotsBtn').onclick = () => run('toggle_bots');
$('claimHostBtn').onclick = () => run('claim_host', {}, '👑 你已成为房主');
$('start').onclick = () => { hidden = false; run('start', {}, '钟声敲响，新的一局开始了！'); };
$('storytellerBtn').onclick = $('tableStBtn').onclick = () => run('claim_storyteller', { leave: !!room?.viewer?.isStoryteller });
$('whisperStBtn').onclick = () => whisperTo('storyteller');
$('chatTargetSelect').onchange = updatePlaceholder;
$('reveal').onclick = () => { hidden = !hidden; render(); };
$('closeModal').onclick = () => { stopAutoScroll(); $('modal').close(); };
$('modal').addEventListener('wheel', stopAutoScroll, { passive: true });
$('gameNav').onclick = () => scrollTo({ top: 0, behavior: 'smooth' });

$('copyCodeBtn').onclick = () => navigator.clipboard?.writeText(room.code).then(() => toast(`已复制：${room.code}`), () => toast(room.code));
$('copyInviteBtn').onclick = async () => {
  // 跨网云同步时，邀请链接附带房主公钥指纹（#h= 不会发给任何服务器），朋友打开后只信任这把密钥签名的快照。
  let fp = room.hostKeyFp || getPin(room.code);
  const local = loadLocal(room.code);
  if (!fp && local?.cloudKeys) fp = await keyFingerprint(local.cloudKeys.sign.pub).catch(() => '');
  const u = `${location.origin}${location.pathname}${pageQuery(room.code)}${!serverOn && fp ? `#h=${fp}` : ''}`;
  navigator.clipboard?.writeText(`来「午夜镇 · 血染钟楼」同桌开局！房间号 ${room.code}：${u}`).then(() => toast('已复制邀请链接'), () => toast(u));
};
$('leaveRoomBtn').onclick = async () => {
  const code = room.code;
  if (serverOn) try { await act(code, 'leave'); } catch {}
  disconnect();
  currentCode = room = null;
  selected = [];
  history.replaceState({}, '', `${location.pathname}${pageQuery('')}`);
  render();
  toast(`已离开房间 ${code}`);
};

$('advance').onclick = () => {
  if (!room) return;
  const mgr = room.viewer?.isHost || room.viewer?.isStoryteller;
  if (room.phase === 'lobby') return run(mgr ? 'start' : 'ready');
  if (room.phase === 'night') return run('night_action', { targets: selected });
  run('advance');
};

async function say(text) {
  const target = $('chatTargetSelect').value;
  run(target === 'public' ? 'chat' : 'whisper', { text, target });
}
$('chatForm').onsubmit = e => {
  e.preventDefault();
  const t = $('chatInput').value.trim();
  if (!t) return;
  $('chatInput').value = '';
  say(t);
};
$('quickChat').onclick = e => { const b = e.target.closest('[data-msg]'); if (b) say(b.dataset.msg); };

document.addEventListener('click', e => {
  const stBtn = e.target.closest('[data-st-tool],[data-st-decide],[data-st-setup-op]');
  if (stBtn) return onStorytellerButton(stBtn);
  const fbBtn = e.target.closest('[data-feedback]');
  if (fbBtn) {
    return run('feedback', { [fbBtn.dataset.feedback]: +fbBtn.dataset.value }).then(() => {
      const el = document.querySelector('.review-feedback');
      if (el && room?.phase === 'end') el.outerHTML = feedbackHtml(room);
    });
  }
  if (e.target.closest('[data-llm-unlock]')) {
    const code = ($('llmCodeInput')?.value || '').trim();
    if (!code) return toast('请输入解锁码');
    return run('llm_unlock', { code }, '🤖 已为本房间解锁大模型');
  }
  const jr = e.target.closest('[data-join-approve],[data-join-reject]');
  if (jr) {
    const id = jr.dataset.joinApprove || jr.dataset.joinReject;
    if (jr.dataset.joinReject) return run('join_request', { requestId: id, approve: false }, '已拒绝');
    const sel = document.querySelector(`[data-join-seat="${id}"]`);
    if (!sel?.value) return toast('请选择要交给 TA 的 AI 托管座位');
    return run('join_request', { requestId: id, seat: +sel.value }, '已批准接管');
  }
  const shootBtn = e.target.closest('[data-shoot-seat]');
  if (shootBtn) {
    $('modal').close();
    return run('slayer_shot', { targetSeat: +shootBtn.dataset.shootSeat });
  }
  const csBtn = e.target.closest('[data-cs-role]');
  if (csBtn) {
    const k = csBtn.dataset.csRole, r = ROLES[k];
    if (r) { stopAutoScroll(); $('modal').open && $('modal').close(); cutscene(k, `【${r[0]} · ${r[1]}】${r[2]}`); }
    return;
  }
  const w = e.target.closest('[data-whisper]');
  if (w) return whisperTo(w.dataset.whisper);
  const tb = e.target.closest('[data-tab]');
  if (tb) {
    tab = tb.dataset.tab;
    document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('selected', b === tb));
    return renderLogs();
  }
  const id = e.target.id, s0 = selected[0];
  if (id === 'toggleScrollBtn') return scrollTimer ? stopAutoScroll() : startAutoScroll();
  if (id === 'openReviewBtn') return showReviewModal(room);
  if (id === 'skillModalBtn') return showSkillModal();
  if (id === 'nominateBtn') return run('nominate', { targetSeat: s0 });
  if (id === 'slayerShotBtn') return run('slayer_shot', { targetSeat: s0 });
  if (id === 'voteYesBtn' || id === 'voteNoBtn') return run('vote', { yes: id === 'voteYesBtn' });
  if (id === 'confirmResetBtn') { $('modal').close(); return room?.viewer?.isHost || room?.viewer?.isStoryteller ? run('start') : $('createRoomBtn').onclick(); }

  const sb = e.target.closest('[data-seat]');
  if (!sb) return;
  if (!room) return toast('请先创建或加入房间');
  const i = +sb.dataset.seat, v = room.viewer, p = room.seats[i], me = room.seats[v.seat];
  if (room.phase === 'lobby') {
    if (v.isStoryteller || p.occupantType === 'human') return i !== v.seat && whisperTo(i);
    return run('claim_seat', { targetSeat: i });
  }
  if (room.phase === 'end') {
    const r = ROLES[p.role];
    return modal(`${i + 1} 号 · ${p.name}`, r ? `<h3>${r[3]} ${esc(p.roleName || r[0])} <small class="gold">（${r[1]}）</small></h3><p>${r[2]}</p><button class="outline" data-cs-role="${p.role}" style="margin-top:10px">▶ 播放角色过场动画</button>` : '<p>未知身份</p>');
  }
  if (room.phase === 'night') {
    const n = v.nightNeed || 0;
    if (!me?.alive || me.nightDone || !n) return i !== v.seat && whisperTo(i);
    selected = selected.includes(i) ? selected.filter(x => x !== i) : [...selected, i].slice(-n);
  } else if (room.phase === 'day') selected = selected[0] === i ? [] : [i];
  render();
});

$('newGame').onclick = () => {
  if (!room) return $('createRoomBtn').onclick();
  const mgr = room.viewer?.isHost || room.viewer?.isStoryteller;
  modal('开启新的故事', `<p>${mgr ? '在当前房间重新洗牌开局？' : '确定创建新房间？'}</p><button class="primary" id="confirmResetBtn">${mgr ? '同房重开一局' : '创建新房间'}</button>`);
};

$('rolesNav').onclick = () => {
  const group = keys => `<div class="rolegrid">${keys.map(k => { const r = ROLES[k]; return `<div class="rolecard" data-cs-role="${k}"><b>${r[3]} ${r[0]}</b><small> · ${r[1]} · <span class="gold">▶ 动画</span></small><p>${r[2]}</p></div>`; }).join('')}</div>`;
  modal('角色图鉴 · 暗流涌动 22 角色（点击卡片可预览动画）', `<h4 class="role-section-title">👥 5–15 人配比（男爵在场 +2 外来 / -2 镇民）</h4>
    <div class="setup-grid">${Object.keys(SETUP_TABLE).map(n => `<div class="setup-chip"><b>${n}人</b>：${distText(n)}</div>`).join('')}</div>` +
    [['⚜ 镇民', 'townsfolk'], ['🍺 外来者', 'outsider'], ['⚗ 爪牙', 'minion'], ['♆ 恶魔', 'demon']].map(([t, k]) => `<h4 class="role-section-title">${t}</h4>${group(ROLE_GROUPS[k])}`).join(''));
};

$('rulesNav').onclick = () => modal('暗流涌动 · 规则速览', `
  <p>① <b>人数</b>：5–15 人自由选择；5–6 人弦月局邪恶互不相识且无伪装，7 人起首夜邪恶互认、恶魔获得 3 个伪装。</p>
  <p>② <b>流程</b>：夜晚按角色行动 → 白天讨论、提名、投票（过半且超过当前最高票者上处决台）→ 黄昏处决。</p>
  <p>③ <b>胜负</b>：恶魔死亡善良胜（红唇女郎可继任）；仅剩 2 人存活邪恶胜；圣徒被处决邪恶胜；镇长 3 人存活且无处决善良胜。</p>
  <p>④ <b>其它</b>：独立说书人席不占玩家位；右下角可公屏或一对一私聊；右上角可切换色调；刀人、被刀、查验、处决均有过场动画（点击可跳过）。</p>`);

$('about').onclick = () => modal('关于午夜镇', `<p>非官方中文《血染钟楼 · 暗流涌动》多人网页版，规则参照 <a href="https://clocktower-wiki.gstonegames.com/index.php?title=%E9%A6%96%E9%A1%B5" target="_blank" rel="noopener">钟楼百科</a>。无境外依赖，国内直连。</p>`);

$('export').onclick = () => {
  if (!room?.logs?.length) return toast('尚无记录可导出');
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob([room.logs.map(l => `[第${l.day}天 ${l.senderName || l.kind}] ${l.text}`).join('\n')], { type: 'text/plain;charset=utf-8' })),
    download: `午夜镇-房间${room.code}-记录.txt`
  });
  a.click();
};

render();
checkServer().then(() => {
  const code = new URLSearchParams(location.search).get('room');
  if (code) { $('roomCodeInput').value = code.toUpperCase(); joinRoom(code); }
});
