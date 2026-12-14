import { ROLES, ROLE_GROUPS, SETUP_TABLE, clampSeatCount, getBaseSetup, roleAlign } from './core.mjs';
import {
  BOT_NAMES, SEAT_SYMBOLS, randomCode, secureCode, createRoomState, applyAction, sanitizeRoomForViewer, cueFromText, nextTimerAt, runTimers,
  editionById, allEditions, roleDef, DEFAULT_EDITION
} from './engine.mjs';
import {
  createSnapshotPublisher, createCloudCommandFilter, decodeCloudSnapshotForViewer, cloudCryptoAvailable, MqttRoomBus,
  ensureCloudKeys, sealCommand, openCommand, keyFingerprint, cloudTopics, verifyPinnedSnapshot, verifyServerKeys, sealCommandForSnapshot
} from './cloud.mjs';
import { ST_MODES, ST_INTENSITIES } from './storyteller.mjs';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const txt = (id, v) => { const e = $(id); if (e) e.textContent = v; };
const show = (id, on, d = 'block') => { const e = $(id); if (e) e.style.display = on ? d : 'none'; };
const myName = () => ($('playerName').value || '旅人').trim() || '旅人';
const distText = n => { const d = getBaseSetup(n); return `${d.townsfolk}镇民 · ${d.outsider}外来 · ${d.minion}爪牙 · ${d.demon}恶魔`; };

// 房间所用的剧本。视图里只有非暗流涌动的房间才带 edition 字段；暗流涌动的界面沿用 ROLES / ROLE_GROUPS，与 v1 逐字相同。
const roomEdition = () => editionById(room?.edition?.id || DEFAULT_EDITION);
const nonTbRoom = () => Boolean(room?.edition);
/** 角色数据 [名称, 类别名, 能力, 图标, 默认阵营]：暗流涌动的角色直接取 ROLES，其他剧本的角色按登记表查；未知为 null。 */
const roleRow = k => ROLES[k] || (d => (d ? [d.name, d.teamName, d.ability, d.icon, d.align] : null))(k ? roleDef(k) : null);
const roleGroupsOf = () => (nonTbRoom() ? roomEdition().groups : ROLE_GROUPS);
const EDITION_EN = { tb: 'TROUBLE BREWING', snv: 'SECTS & VIOLETS', bmr: 'BAD MOON RISING' };
// 角色图鉴里的配比修正说明。
const EDITION_MODS = { tb: '男爵在场 +2 外来 / -2 镇民', bmr: '教父在场时外来者加一或减一，镇民反向调整', snv: '方古在场 +1 外来 / -1 镇民；亡骨魔在场 -1 外来 / +1 镇民' };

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
const acceptCloudCommand = (() => {
  try { return createCloudCommandFilter({ storage: sessionStorage }); }
  catch { return createCloudCommandFilter(); }
})();
let serverOn = false, apiBase = './api', currentCode = null, room = null, selected = [], tab = 'all', hidden = false, streamOk = false;
// 非暗流涌动剧本：夜里选的角色（洗脑师、哲学家……）。
let selectedChars = [];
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
const csQueue = [];
let seenLog = null, reviewPending = false, scrollTimer = null; // seenLog：已见过的日志编号集合

// 其他剧本的角色没有专门的过场动画：按角色的图标、名称与类别播放通用动画。
const CS_TEAM_COLOR = { townsfolk: '#7fd0ff', outsider: '#9ec5d6', minion: '#c58af9', demon: '#e0453a' };
function roleCs(k) {
  const d = k ? roleDef(k) : null;
  return d ? [d.icon, `${d.name} · ${d.teamName}`, d.team === 'demon' ? 'fx-slash' : 'fx-ring', CS_TEAM_COLOR[d.team] || '#c9a676'] : null;
}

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
  const c = CS[item[0]] || roleCs(item[0]) || CS.check;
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
    // 过场动画按服务端给的 cue 播放；没有 cue 字段的旧日志按文字推出（规则相同）。
    const cue = l.cue !== undefined ? l.cue : cueFromText(t, l.kind);
    if (l.kind === 'private' && !st) {
      if (cue?.startsWith('reveal:')) cutscene(cue.slice(7), t);
      else if (cue === 'baron') cutscene('baron', '你的【男爵】能力已使场上额外增加了 2 名外来者！');
      else if (cue) cutscene(cue, clean);
    } else if (l.kind === 'system') {
      if (cue === 'end') {
        if (s >= 0 && next.seats[s]?.role === 'drunk') {
          cutscene('drunk', `终局揭晓：你整局的真实身份其实是【${next.seats[s].roleName || '酒鬼'}】！`);
        }
        reviewPending = true;
        cutscene('review', `【${next.winner || '终局揭晓'}】即将开启自动滚动复盘与本局 MVP 评选…`);
      } else if (cue) cutscene(cue, clean);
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
// 服务端云桥的签名公钥指纹：链接带 #s=（服务端启动时打印）时记下，之后只用这台服务端公布的公钥加密建房命令。
const SERVER_PIN_KEY = `mt-server-pin-${TOPICS.ns}`;
const getServerPin = () => { try { return localStorage.getItem(SERVER_PIN_KEY) || ''; } catch { return ''; } };
(() => {
  const m = location.hash.match(/[#&]s=([A-Za-z0-9_-]{8,40})/);
  if (m && TOPICS.ns) try { localStorage.setItem(SERVER_PIN_KEY, m[1]); } catch {}
})();

// 已通过签名与指纹校验的最新快照。公共主题上谁都能发包，bus.retainedCache 里的最后一帧未必可信，
// 发令、等待新快照都只看这里（或现场验签）。
const trustedSnaps = new Map();
function rememberSnap(snap) {
  const cur = trustedSnaps.get(snap.code);
  if (!cur || (snap.updatedAt || 0) >= (cur.updatedAt || 0)) trustedSnaps.set(snap.code, snap);
}
async function trustSnap(snap, code) {
  if (!snap || snap.code !== code) return false;
  const fp = await verifyPinnedSnapshot(snap, getPin(code));
  if (!fp) return false;
  setPin(code, fp);
  rememberSnap(snap);
  return true;
}

async function decodeSnap(snap) {
  const v = await decodeCloudSnapshotForViewer(snap, TOKEN, getPin(snap.code));
  setPin(snap.code, v.hostKeyFp);
  rememberSnap(snap);
  return v;
}

const snapshotPublisher = createSnapshotPublisher(getBus, TOPICS.state);
const loadLocal = code => { try { return JSON.parse(localStorage.getItem(LS + code)); } catch { return null; } };
function saveLocal(r) {
  try { localStorage.setItem(LS + r.code, JSON.stringify(r)); bc?.postMessage({ code: r.code }); } catch {}
  snapshotPublisher.publish(r);
  scheduleRoomTimers(r);
}

// 浏览器房主模式没有服务端，夜晚最短时长与守鸦人选人超时由房主页面的定时器推进（与 server.mjs 的做法相同）。
const roomTimers = new Map();
function scheduleRoomTimers(r) {
  clearTimeout(roomTimers.get(r.code));
  roomTimers.delete(r.code);
  const at = nextTimerAt(r);
  if (at == null) return;
  const code = r.code;
  roomTimers.set(code, setTimeout(() => {
    roomTimers.delete(code);
    const x = loadLocal(code);
    if (!x) return;
    if (runTimers(x)) {
      saveLocal(x);
      if (code === currentCode) setRoom(sanitizeRoomForViewer(x, TOKEN));
    } else scheduleRoomTimers(x);
  }, Math.max(0, at - Date.now()) + 20));
}

function localAction(code, action, payload, token = TOKEN) {
  const r = loadLocal(code);
  if (!r) throw new Error('未找到本地房间 ' + code);
  applyAction(r, action, payload, token);
  saveLocal(r);
  return sanitizeRoomForViewer(r, TOKEN);
}

// ok 可以是异步的（验签）：只有 ok 为真的包才会结束等待，伪造包抢先到达也不会让等待提前返回。
function waitTopic(topic, ok, ms) {
  const b = getBus();
  if (!b) return Promise.resolve(null);
  return new Promise(resolve => {
    let settled = false, unsub = null, t = null;
    const done = v => { if (settled) return; settled = true; unsub?.(); clearTimeout(t); resolve(v); };
    const check = async s => { try { if (s && !settled && (await ok(s))) done(s); } catch {} };
    unsub = b.subscribe(topic, check);
    t = setTimeout(() => done(null), ms);
    check(b.retainedCache.get(topic));
  });
}

// 只返回验签通过、且与已信任指纹一致的快照。
function waitSnap(code, ms = 3200, minTs = 0) {
  const known = trustedSnaps.get(code);
  if (known && (known.updatedAt || 0) >= minTs) return Promise.resolve(known);
  return waitTopic(TOPICS.state(code), async s => (s.updatedAt || 0) >= minTs && trustSnap(s, code), ms);
}

// 命令用房主（或服务端）公布的公钥加密后再发到公共主题：令牌不会以明文出现在网络上。
// 公钥必须来自验签通过的快照 / 公钥公告，否则拒绝发送（防止有人发一份带自己公钥的假快照骗取令牌）。
async function cloudCmd(code, action, payload = {}) {
  const b = getBus();
  if (!b) throw new Error('当前环境无法使用跨网云同步（需 HTTPS 或本地文件）');
  const fields = action === 'llm_unlock' ? { unlockCode: payload.code } : payload;
  const cmd = { ...fields, code, action, playerToken: TOKEN, profileId: PROFILE_ID, name: myName() };
  if (action === 'create') {
    // 服务端每分钟重发一次公钥；5 分钟没更新说明服务端已下线，直接改为本机开房。
    // 只有带了 ?ns= 的页面才会去找服务端云桥（服务端必须设置同一个 CLOUD_NAMESPACE）。
    if (!TOPICS.ns) return false;
    const keys = await waitTopic(TOPICS.serverKeys, async k => Boolean(await verifyServerKeys(k, getServerPin())), 1500);
    if (!keys) return false;
    b.publish(TOPICS.lobby, await sealCommand(keys.ecdh, cmd));
    return true;
  }
  const snap = await waitSnap(code, 2500);
  if (!snap?.hostKeys?.ecdh) throw new Error(`未找到房间 ${code}，请确认房间号正确`);
  const { fp, packet } = await sealCommandForSnapshot(snap, getPin(code), cmd);
  setPin(code, fp);
  b.publish(TOPICS.cmd(code), packet);
  return true;
}

// 只探测同源的 ./api（直接打开本地文件时探测本机 3000 端口）：静态托管的页面不去扫访问者本机的端口。
// 带 ?ns= 的页面明确要走服务端云桥，不探测服务端，直接连跨网云。
async function checkServer() {
  const bases = TOPICS.ns ? [] : location.protocol === 'file:' ? ['http://localhost:3000/api'] : ['./api'];
  for (const base of bases) {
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
      if (action === 'llm_unlock' || res.status !== 404) throw new Error(data.error || '请求失败');
    } catch (e) {
      // 解锁码只交给当前服务端，请求失败时不能转发到同号云房间。
      if (action === 'llm_unlock' || !/fetch|JSON/i.test(e.message)) throw e;
    }
  }
  if (loadLocal(code)) return localAction(code, action, { ...payload, name: myName(), profileId: PROFILE_ID });
  const b = getBus();
  if (!b) throw new Error(`未找到房间 ${code}`);
  const prev = trustedSnaps.get(code);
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
  for (const timer of roomTimers.values()) clearTimeout(timer);
  roomTimers.clear();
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
  // 退房或切房后，已在解密、轮询中的旧回调也不能再恢复房间或触发自动入座。
  const subscriptions = unsubs;
  const active = () => subscriptions === unsubs;
  currentCode = code;
  history.replaceState({}, '', `${pageQuery(code)}${location.hash}`);
  if (serverOn) sse = openStream(code);
  const local = loadLocal(code);
  if (local && !serverOn) scheduleRoomTimers(local); // 刷新页面后接着推进夜晚计时
  const b = serverOn ? null : getBus();
  if (local?.hostToken === TOKEN && b) {
    (async () => {
      if (!local.cloudKeys) {
        await ensureCloudKeys(local);
        if (active()) saveLocal(local);
      } else snapshotPublisher.publish(local);
    })().catch(() => {});
    unsubs.push(b.subscribe(TOPICS.cmd(code), async pkt => {
      const r = loadLocal(code);
      const cmd = r?.cloudKeys ? await openCommand(r.cloudKeys.ecdh.priv, pkt) : null;
      if (!active() || !cmd?.action || !cmd.playerToken || !acceptCloudCommand(cmd)) return;
      try { setRoom(localAction(code, cmd.action, cmd, String(cmd.playerToken))); } catch {}
    }));
  } else if (b) {
    let rejoined = false;
    unsubs.push(b.subscribe(TOPICS.state(code), async snap => {
      if (snap?.code !== currentCode) return;
      let v;
      try { v = await decodeSnap(snap); } catch (e) { return toast(e.message); }
      if (!active()) return;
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
    try { const r = await fetchRoom(code); if (active() && (!room || r.updatedAt !== room.updatedAt)) setRoom(r); } catch {}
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
  if (prev?.phase !== next.phase || prev?.day !== next.day) { selected = []; selectedChars = []; }
  // 非暗流涌动剧本：夜里被单独唤醒（或唤醒结束）时清空之前的点选，避免把行动阶段选的人带进唤醒选择。
  else if (next.edition && Boolean(prev?.viewer?.wake) !== Boolean(next.viewer?.wake)) selected = [];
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
    const subscriptions = unsubs;
    const next = await act(room.code, action, payload);
    if (subscriptions !== unsubs) return;
    setRoom(next);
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
      <b>🏆 本局 MVP：${Number(mvp.seat) + 1}号「${esc(mvp.name)}」· ${esc(mvp.roleSymbol)} ${esc(mvp.roleName)}</b>
      <span class="badge">${esc(mvp.title)} · ${Number(mvp.score) || 0}分</span>
    </div>
    <p style="color:var(--text);margin-top:6px">高光表现：${mvp.highlights.map(esc).join(' ｜ ')}</p>
  </div>` : '';
  const rosterHtml = `<h4 class="role-section-title">🎭 全员真实身份与战绩榜</h4><div class="rolegrid">${(rv.roster || []).map(p =>
    `<div class="rolecard" data-cs-role="${esc(p.role)}">
      <b>${Number(p.seat) + 1}号 ${esc(p.name)} · ${esc(p.roleSymbol)} ${esc(p.roleName)}</b>
      <small> · ${p.align === 'evil' ? '邪恶' : '善良'} · ${p.alive ? '存活' : '阵亡'} · <span class="gold">${Number(p.score) || 0}分</span></small>
      <p>${p.highlights.map(esc).join('；')}</p>
    </div>`).join('')}</div>`;
  const timeHtml = `<h4 class="role-section-title">⏳ 全局真相时间轴复盘</h4><div>${(rv.timeline || []).map(l =>
    `<div class="log"><small>${Number(l.day) > 0 ? `第 ${Number(l.day)} 天` : '开局'} · ${esc(l.time || '')}</small>${esc(l.text)}</div>`).join('')}</div>`;
  const decHtml = rv.decisions?.length ? `<h4 class="role-section-title">📖 说书人裁定记录</h4>${rv.setup ? `<p class="muted">开局配板评估：善良胜率约 ${pct(rv.setup.pGood)}（${esc(rv.setup.by)}）</p>` : ''}<div>${rv.decisions.map(d =>
    `<div class="log"><small>${Number(d.day) ? `第 ${Number(d.day)} 天` : '开局'} · ${esc(d.by || '')}</small>${esc(d.title)}：${esc(d.chosen)}${d.pAfter != null ? `（裁定后善良约 ${pct(d.pAfter)}）` : ''}</div>`).join('')}</div>` : '';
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

const TAG = (t, cls = '') => `<span class="seattag ${cls}">${esc(t)}</span>`;

function seatTag(p, i, phase, st) {
  if (phase === 'lobby') return p.isHostSeat ? TAG('房主', 'ready') : p.occupantType === 'human' ? TAG(p.ready ? '已准备' : '未准备', p.ready ? 'ready' : '') : TAG(p.occupantType === 'bot' ? 'AI 补位' : '点击入座');
  if (!p.alive) return TAG(`亡灵·${p.ghostVote ? '1票' : '无票'}`, 'dead');
  if (room.onTheBlock?.seat === i && !room.onTheBlock.tied) return TAG(`处决台·${Number(room.onTheBlock.votes) || 0}票`, 'dead');
  // 别人的"行动中/已闭眼"不下发（会暴露谁有夜间目标），只显示自己的；说书人能看到全部。
  if (phase === 'night' && p.occupantType === 'human' && typeof p.nightDone === 'boolean') return TAG(p.nightDone ? '已闭眼' : '行动中', p.nightDone ? 'ready' : '');
  if (phase === 'vote' && room.voteState) { const v = room.voteState.votes?.[i]; return TAG(v === true ? '举手赞成' : v === false ? '弃票' : '思考中…', v ? 'ready' : ''); }
  if (st && p.roleName) {
    const g = room.grimoire || {};
    // 非暗流涌动剧本：按魔典上生效中的提醒标记显示（暗流涌动沿用红鲱鱼/中毒/僧侣保护）。
    const f = room.edition
      ? [...new Set((g.reminders || []).filter(r => r.seat === i && r.active && SNV_FLAGS[r.key]).map(r => SNV_FLAGS[r.key]))]
      : [g.poisoned === i && '毒', g.stPoison === i && '毒(手动)', g.monkProtected === i && '盾', g.redHerring === i && '天敌'].filter(Boolean);
    return TAG(p.roleName + (f.length ? '·' + f.join('/') : ''));
  }
  return '';
}
const SNV_FLAGS = { poisoned: '毒', drunk: '醉', protected: '盾', red_herring: '天敌', master: '主人', cursed: '咒', mad: '疯', twin: '双子' };

/** 非暗流涌动剧本：夜里点选座位的限制（不能选自己、只能选存活、不能选的座位）；可以选时返回空串。 */
function pickBlock(v, i) {
  const r = v.wake || v.nightChoice || {};
  if (r.notSelf && i === v.seat) return '不能选择你自己';
  if (r.aliveOnly && !room.seats[i]?.alive) return '只能选择存活的玩家';
  if (r.deadOnly && room.seats[i]?.alive) return '只能选择死亡的玩家';
  if (r.excludeLast && r.exclude?.includes(i)) return '不能连续两晚选择同一名玩家';
  if (v.wake?.exclude?.includes(i)) return '不能选择这名玩家';
  return '';
}

function render() {
  document.body.classList.toggle('in-room', !!room);
  document.body.classList.toggle('in-game', !!room && room.phase !== 'lobby');
  const N = room?.seats.length || clampSeatCount($('createSeatCountSelect').value);
  const seats = room?.seats || Array.from({ length: N }, (_, i) => ({ index: i, name: BOT_NAMES[i], occupantType: 'empty', alive: true }));
  const v = room?.viewer || {}, mySeat = v.seat ?? -1, me = seats[mySeat], st = !!v.isStoryteller, mgr = !!(v.isHost || st);
  const phase = room?.phase || 'idle', dist = distText(N);

  const ed = room?.edition ? roomEdition() : null;
  txt('scriptArtSub', ed ? `${N}人圆桌 · ${ed.name} ${Object.values(ed.groups).flat().length}角色` : `${N}人圆桌 · 完整22角色`);
  txt('scriptArtName', ed ? ed.name : '暗流涌动');
  txt('scriptArtEn', ed ? EDITION_EN[ed.id] || ed.id.toUpperCase() : EDITION_EN.tb);
  show('editionNote', !!ed);
  if (ed) txt('editionNote', ed.id === 'bmr' ? '黯月初升为实验性剧本，AI 说书人已用模拟对局校准，真人桌的胜率可能不同。'
    : '梦殒春宵为实验性剧本：规则与局势平衡已接入 AI 说书人，但系数主要来自自对局，仍需真实对局校准。');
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
    show('hostChecklist', phase === 'lobby', 'grid');
    if (phase === 'lobby') {
      const humans = seats.filter(s => s.occupantType === 'human');
      const ready = humans.filter(s => s.ready).length;
      const checklist = {
        invite: [humans.length > 1 || room.fillBots, humans.length > 1 ? `${humans.length} 名真人已入座` : room.fillBots ? '空位会由 AI 补齐' : '复制邀请码，或打开 AI 补位'],
        script: [true, `${roomEdition().name} · ${ST_MODES[room.stConfig?.mode]?.label || '平衡局'}`],
        start: [mgr && humans.every(s => s.ready), mgr ? (humans.every(s => s.ready) ? '可以开启故事' : `真人准备 ${ready}/${humans.length}`) : '等待房主或说书人开局']
      };
      $('hostChecklist')?.querySelectorAll('li').forEach(li => {
        const [done, text] = checklist[li.dataset.step] || [false, ''];
        li.classList.toggle('done', !!done);
        const span = li.querySelector('span');
        if (span) span.textContent = text;
      });
    }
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
    show('editionRow', true, 'flex');
    const es = $('editionSelect');
    es.value = room.edition?.id || DEFAULT_EDITION;
    es.disabled = !(mgr && (phase === 'lobby' || phase === 'end'));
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
  // 非暗流涌动剧本：夜里正在点选时，把不能选的座位标暗。
  const picking = !!room?.edition && phase === 'night' && !st && (v.wake || (v.nightChoice?.players && !me?.nightDone));
  box.innerHTML = seats.map((p, i) => {
    const a = (-90 + i * 360 / N) * Math.PI / 180;
    const onBlock = room?.onTheBlock?.seat === i && !room.onTheBlock.tied;
    const reveal = (phase === 'end' || st) && p.roleName;
    const status = !room ? '等待开局' : reveal ? `${p.roleName} · ${p.occupantType === 'human' ? '真人' : 'AI'}` : p.occupantType === 'human' ? (p.isMe ? '你的座位' : '真人玩家') : p.occupantType === 'bot' ? 'AI 补位' : '空座位';
    const icon = (reveal || p.isMe) && p.roleSymbol ? p.roleSymbol : SEAT_SYMBOLS[i % SEAT_SYMBOLS.length];
    const cls = [p.isMe && 'me', !p.alive && 'dead', selected.includes(i) && 'selected', phase === 'lobby' && p.ready && p.occupantType === 'human' && 'ready', onBlock && 'onblock', picking && pickBlock(v, i) && 'nopick'].filter(Boolean).join(' ');
    return `<button class="seat ${cls}" data-seat="${i}" style="left:${50 + rx * Math.cos(a)}%;top:${50 + ry * Math.sin(a)}%">
      <span class="token">${esc(icon)}${room ? seatTag(p, i, phase, st) : ''}<span class="seatnum">${i + 1}</span></span>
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
  renderSnvPanel();
  renderNotice();
  renderStConsole();
  renderLogs();
  tickDeadlines();
}

// 桌面下方的提示区：测试预设局、中途接管申请（房主审批）、大模型解锁。
function renderNotice() {
  const el = $('roomNotice');
  if (!el) return;
  const v = room?.viewer || {}, parts = [];
  if (room && room.presetLocks > 0 && room.phase !== 'lobby') {
    parts.push(`<div class="st-block notice-warn">🧪 测试预设局：本局有 ${Number(room.presetLocks) || 0} 个身份由房间号锁定，不是 AI 说书人按局势分配的，也不会计入对局数据。</div>`);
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

// ── 非暗流涌动剧本（梦殒春宵）的桌面下方面板：呆瓜选人、疯狂要求、白天能力、公开声明身份、举报疯狂 ──
// 暗流涌动的房间里这个面板始终隐藏且为空。面板只在内容变化时重画，并保留已填的选项（与说书人控制台相同的做法）。

// 艺术家的结构化提问：种类 → [选择框里的说明, 需要填写的字段]。字段与 rules/statements.mjs 的陈述相同。
const ASK_KINDS = {
  role_is: ['某名玩家是某个角色吗', ['seat', 'role']],
  align_is: ['某名玩家是某个阵营吗', ['seat', 'align']],
  team_is: ['某名玩家是某个类别吗', ['seat', 'team']],
  same_align: ['两名玩家是同一阵营吗', ['a', 'b']],
  role_in_play: ['某个角色在场吗', ['role']],
  demon_is_role: ['恶魔是某个角色吗', ['demonRole']],
  demon_among: ['恶魔在这几名玩家之中吗', ['seats']],
  evil_count_among: ['这几名玩家中有 n 名邪恶玩家吗', ['seats', 'n']],
  outsider_count: ['场上有 n 名外来者吗', ['n']],
  evil_neighbors: ['某名玩家的存活邻座里有 n 名邪恶玩家吗', ['seat', 'n']],
  dead_evil_count: ['死亡的玩家里有 n 名邪恶玩家吗', ['n']],
  minion_next_to_demon: ['有爪牙与恶魔相邻而坐吗', []]
};
const ALIGN_CN = { good: '善良', evil: '邪恶' };
let artistKind = 'role_is', snvDirty = false;

/** 结构化提问的中文（与 rules/statements.mjs 的 statementText 相同的说法）。 */
function askText(q) {
  if (!q) return '';
  const sn = i => `${i + 1}号`, ss = xs => xs.map(sn).join('、'), rn = k => roleNameOf(k);
  return {
    role_is: () => `${sn(q.seat)}的角色是【${rn(q.role)}】`,
    align_is: () => `${sn(q.seat)}是${ALIGN_CN[q.align]}阵营`,
    team_is: () => `${sn(q.seat)}是${TEAM_LABEL[q.team]}`,
    same_align: () => `${sn(q.a)}与${sn(q.b)}是同一阵营`,
    role_in_play: () => `【${rn(q.role)}】在场`,
    demon_is_role: () => `恶魔是【${rn(q.role)}】`,
    demon_among: () => `恶魔在 ${ss(q.seats)} 之中`,
    evil_count_among: () => `${ss(q.seats)} 之中有 ${q.n} 名邪恶玩家`,
    outsider_count: () => `场上有 ${q.n} 名外来者`,
    evil_neighbors: () => `${sn(q.seat)}的存活邻座里有 ${q.n} 名邪恶玩家`,
    dead_evil_count: () => `死亡的玩家里有 ${q.n} 名邪恶玩家`,
    minion_next_to_demon: () => '有爪牙与恶魔相邻而坐'
  }[q.k]?.() || '';
}

/** 从面板读出当前填写的结构化提问；没填完整时为 null。 */
function readAsk() {
  const el = $('snvPanel'), k = artistKind, need = ASK_KINDS[k]?.[1];
  if (!need) return null;
  const val = f => el.querySelector(`[data-ask="${f}"]`)?.value ?? '';
  const q = { k };
  for (const f of need) {
    if (f === 'seats') {
      q.seats = [...el.querySelectorAll('[data-ask-seat]:checked')].map(x => +x.value).sort((a, b) => a - b);
      if (!q.seats.length) return null;
    } else if (f === 'demonRole') {
      q.role = val(f);
      if (!q.role) return null;
    } else if (['seat', 'a', 'b', 'n'].includes(f)) {
      const x = val(f);
      if (x === '' || !Number.isInteger(+x) || +x < 0) return null;
      q[f] = +x;
    } else {
      q[f] = val(f);
      if (!q[f]) return null;
    }
  }
  if (k === 'same_align' && q.a === q.b) return null;
  return q;
}

function updateAskPreview() {
  const el = $('snvPanel')?.querySelector('[data-ask-preview]');
  if (el && room?.edition?.id === 'bmr') { el.textContent = readAsk() ? askText(readAsk()) + '。' : '请填完整声明'; return; }
  if (el) el.textContent = readAsk() ? `「${askText(readAsk())}？」` : '（请把问题填完整）';
}

function askFieldHtml(f, seatOpts) {
  const sel = (key, ph, opts) => `<select class="mini-select" data-ask="${key}" data-keep="ask-${key}"><option value="">${ph}</option>${opts}</select>`;
  if (f === 'seat' || f === 'a') return sel(f, '选择玩家…', seatOpts);
  if (f === 'b') return sel(f, '另一名玩家…', seatOpts);
  if (f === 'role') return sel(f, '选择角色…', roleOptions(null));
  if (f === 'demonRole') return sel(f, '选择恶魔角色…', keyOptions(roleGroupsOf().demon, null));
  if (f === 'align') return sel(f, '选择阵营…', Object.entries(ALIGN_CN).map(([k, x]) => `<option value="${k}">${x}阵营</option>`).join(''));
  if (f === 'team') return sel(f, '选择类别…', Object.entries(TEAM_LABEL).map(([k, x]) => `<option value="${k}">${x}</option>`).join(''));
  if (f === 'n') return `<label class="tiny">n = <input type="number" min="0" max="15" step="1" data-ask="n" data-keep="ask-n" placeholder="0"></label>`;
  if (f === 'seats') return `<span>${room.seats.map((s, i) => `<label class="tiny"><input type="checkbox" data-ask-seat="1" value="${i}" data-keep="ask-s${i}">${i + 1}号</label>`).join(' ')}</span>`;
  return '';
}

function bmrDayPanel(v, me, seatOpt, allSeats) {
  const parts = [];
  if (v.moonchild) {
    const opts = room.seats.map((s, i) => s.alive && i !== v.seat ? seatOpt(s, i) : '').join('');
    parts.push(`<div class="st-block snv-urgent"><b>🌙 月之子 · 公开选择一名存活玩家</b>
      <p class="muted">若对方是善良玩家，今晚将会死亡。剩余 <b data-deadline="${Number(v.moonchild.deadline)}"></b> 秒，超时由 AI 代选。</p>
      <div class="st-actions"><select class="mini-select" id="moonSeat" data-keep="moon-seat"><option value="">选择其他玩家…</option>${opts}</select>
      <button type="button" class="primary" data-snv="moonchild">公开选择</button></div></div>`);
  }
  if (room.phase !== 'day' || !me.alive) return parts.join('');
  if (v.declaredToday || v.declarationPending) {
    parts.push(`<div class="st-block">📣 ${v.declarationPending ? '声明正在等待判断' : '今天已发表公开声明'}</div>`);
  } else {
    const kinds = Object.keys(ASK_KINDS);
    if (!kinds.includes(artistKind)) artistKind = kinds[0];
    const fields = ASK_KINDS[artistKind][1].map(f => askFieldHtml(f, allSeats)).join('');
    parts.push(`<div class="st-block"><b>📣 公开声明</b>
      <small class="muted">每名存活玩家每天都可声明一次。全镇能看到内容，无需公开身份。</small>
      <div class="st-actions"><select class="mini-select" data-ask-kind="1">${kinds.map(k => `<option value="${esc(k)}" ${k === artistKind ? 'selected' : ''}>${esc(ASK_KINDS[k][0])}</option>`).join('')}</select>${fields}</div>
      <div class="st-actions"><b class="snv-preview" data-ask-preview="1"></b><button type="button" class="primary" data-snv="gossip">发表声明</button></div>
      ${v.freeDeclaration ? '<textarea id="gossipFree" data-keep="gossip-free" maxlength="200" rows="2" placeholder="也可直接写一句能判断真假的话"></textarea><div class="st-actions"><button type="button" class="mini-btn" data-snv="gossip-free">发表自由声明</button></div>' : ''}
      </div>`);
  }
  return parts.join('');
}

function snvPanelHtml() {
  const v = room?.viewer || {}, me = room?.seats?.[v.seat], phase = room?.phase;
  if (!room?.edition || !me || v.isStoryteller) return '';
  const ed = roomEdition(), parts = [], daytime = phase === 'day' || phase === 'vote';
  const seatOpt = (s, i) => `<option value="${i}">${i + 1}号 ${esc(s.name)}${s.alive ? '' : '（亡）'}</option>`;
  const allSeats = room.seats.map(seatOpt).join('');
  if (ed.id === 'bmr') return bmrDayPanel(v, me, seatOpt, allSeats);
  if (v.klutz) {
    const opts = room.seats.map((s, i) => (s.alive && i !== v.seat ? seatOpt(s, i) : '')).join('');
    parts.push(`<div class="st-block snv-urgent"><b>🤡 你是呆瓜，你已得知自己死亡：请公开选择一名存活的玩家</b>
      <p class="muted">如果他是邪恶的，你的阵营落败。${v.klutz.deadline ? `剩余 <b data-deadline="${Number(v.klutz.deadline)}"></b> 秒，超时由 AI 代选。` : '白天结束前还没选，会由 AI 代选。'}</p>
      <div class="st-actions"><select class="mini-select" id="klutzSeat" data-keep="klutz-seat"><option value="">选择一名存活的玩家…</option>${opts}</select>
      <button type="button" class="primary" data-snv="klutz">🤡 公开选择</button></div></div>`);
  }
  if (v.mad && daytime) {
    parts.push(`<div class="st-block snv-mad"><b>🌀 今天你要疯狂地证明自己是【${esc(roleNameOf(v.mad.role))}】</b>
      <small class="muted">请用下方的「📣 公开声明身份」声明为该角色。最后一次声明是别的角色，或者没有声明又被人举报，都算违反疯狂，说书人可能处决你。</small></div>`);
  }
  if (phase === 'day') {
    for (const a of v.dayAbilities || []) {
      if (a.key === 'savant') {
        parts.push(`<div class="st-block"><b>${esc(a.label)}</b><div class="st-actions"><button type="button" class="primary" data-snv="savant">📜 拜访说书人</button></div>
          <small class="muted">说书人会私下告诉你两条信息：一条为真、一条为假。每天一次。</small></div>`);
      } else if (a.key === 'artist') {
        const kinds = (a.kinds || Object.keys(ASK_KINDS)).filter(k => ASK_KINDS[k]);
        if (!kinds.includes(artistKind)) artistKind = kinds[0];
        const fields = (ASK_KINDS[artistKind]?.[1] || []).map(f => askFieldHtml(f, allSeats)).join('');
        parts.push(`<div class="st-block"><b>${esc(a.label)}</b>
          <div class="st-actions"><select class="mini-select" data-ask-kind="1">${kinds.map(k => `<option value="${k}" ${k === artistKind ? 'selected' : ''}>${ASK_KINDS[k][0]}</option>`).join('')}</select>${fields}</div>
          <div class="st-actions"><span>问题：<b class="snv-preview" data-ask-preview="1"></b></span><button type="button" class="primary" data-snv="artist">🎨 提交提问</button></div>
          ${a.free ? `<textarea id="artistFree" data-keep="artist-free" maxlength="200" rows="2" placeholder="或者自由提一个是非问题（由说书人判断是/否）"></textarea>
          <div class="st-actions"><button type="button" class="mini-btn" data-snv="artist-free">🎨 提交自由提问</button></div>` : ''}
          <small class="muted">每局只能问一次，说书人会私下回答"是"或"否"。</small></div>`);
      } else if (a.key === 'juggler') {
        const rows = Array.from({ length: a.max || 5 }, (_, k) => `<div class="st-actions">
          <select class="mini-select" data-jg-seat="${k}" data-keep="jg-seat-${k}"><option value="">第 ${k + 1} 个猜测：选择玩家…</option>${allSeats}</select>
          <select class="mini-select" data-jg-role="${k}" data-keep="jg-role-${k}"><option value="">选择角色…</option>${roleOptions(null)}</select></div>`).join('');
        parts.push(`<div class="st-block"><b>${esc(a.label)}</b>${rows}
          <div class="st-actions"><button type="button" class="primary" data-snv="juggler">🤹 公开提交猜测</button></div>
          <small class="muted">只填想猜的行即可。猜测会公开到公屏，当晚你会得知猜对了几个。</small></div>`);
      }
    }
  }
  if (ed.madness && daytime) {
    const others = room.seats.map((s, i) => (i !== v.seat ? seatOpt(s, i) : '')).join('');
    parts.push(`<div class="st-block"><b>📣 公开声明 · 📮 举报疯狂</b>
      <div class="st-actions"><select class="mini-select" id="declareRole" data-keep="declare-role"><option value="">选择要声明的角色…</option>${roleOptions(v.mad?.role || null)}</select>
      <button type="button" class="mini-btn" data-snv="declare">📣 公开声明身份</button></div>
      <div class="st-actions"><select class="mini-select" id="reportSeat" data-keep="report-seat"><option value="">选择要举报的玩家…</option>${others}</select>
      <button type="button" class="mini-btn" data-snv="report">📮 举报疯狂</button></div>
      <small class="muted">声明会出现在公屏，任何人都可以用，用了不代表你被要求"疯狂"。举报只有说书人能看到，你只会收到一条中性的回执。</small></div>`);
  }
  return parts.join('');
}

function renderSnvPanel(force = false) {
  const el = $('snvPanel');
  if (!el) return;
  const html = snvPanelHtml();
  show('snvPanel', !!html);
  if (!force && el.dataset.sig === html) return;
  const a = document.activeElement;
  if (!force && html && el.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) { snvDirty = true; return; }
  snvDirty = false;
  const keep = {};
  el.querySelectorAll('[data-keep]').forEach(x => { keep[x.dataset.keep] = x.type === 'checkbox' ? x.checked : x.value; });
  el.dataset.sig = html;
  el.innerHTML = html;
  el.querySelectorAll('[data-keep]').forEach(x => {
    if (!(x.dataset.keep in keep)) return;
    if (x.type === 'checkbox') x.checked = keep[x.dataset.keep];
    else if ([...(x.options || [])].some(o => o.value === keep[x.dataset.keep]) || !x.options) x.value = keep[x.dataset.keep];
  });
  updateAskPreview();
  tickDeadlines();
}

/** 倒计时（呆瓜选人、夜里被唤醒）：只更新带 data-deadline 的数字，不重画整个界面。 */
function tickDeadlines() {
  const els = document.querySelectorAll('[data-deadline]');
  els.forEach(x => { x.textContent = String(Math.max(0, Math.ceil((+x.dataset.deadline - Date.now()) / 1000))); });
  clearTimeout(tickDeadlines.t);
  if (els.length) tickDeadlines.t = setTimeout(tickDeadlines, 1000);
}

$('snvPanel').addEventListener('change', e => {
  if (e.target.dataset.askKind) {
    artistKind = e.target.value;
    return renderSnvPanel(true);
  }
  updateAskPreview();
});
$('snvPanel').addEventListener('input', updateAskPreview);
$('snvPanel').addEventListener('focusout', () => setTimeout(() => snvDirty && renderSnvPanel(), 0));

function onSnvButton(kind) {
  const el = $('snvPanel');
  if (kind === 'moonchild') {
    const t = $('moonSeat')?.value;
    if (!t) return toast('请先选择其他存活玩家');
    if (!confirm('确定公开选择 ' + (+t + 1) + ' 号？')) return;
    return run('day_ability', { ability: 'moonchild', targetSeat: +t }, '已公开选择');
  }
  if (kind === 'gossip' || kind === 'gossip-free') {
    const free = kind === 'gossip-free';
    const statement = free ? null : readAsk();
    const text = free ? $('gossipFree')?.value.trim() : askText(statement);
    if (!text) return toast('请先填完整声明');
    if (!confirm('确定公开声明「' + text + '」？今天只能声明一次。')) return;
    return run('declare_public', free ? { text } : { statement }, '已提交声明');
  }
  if (kind === 'klutz') {
    const t = $('klutzSeat')?.value;
    if (!t) return toast('请先选择一名存活的玩家');
    if (!confirm(`确定公开选择 ${+t + 1} 号？如果他是邪恶的，你的阵营落败。`)) return;
    return run('day_ability', { ability: 'klutz', targetSeat: +t }, `已公开选择 ${+t + 1} 号`);
  }
  if (kind === 'savant') return run('day_ability', { ability: 'savant' }, '已拜访说书人，请稍候私密回复');
  if (kind === 'artist') {
    const q = readAsk();
    if (!q) return toast('请先把问题填完整');
    if (!confirm(`确定向说书人提问「${askText(q)}？」艺术家每局只能问一次。`)) return;
    return run('day_ability', { ability: 'artist', question: q }, '已向说书人提问，请稍候私密回复');
  }
  if (kind === 'artist-free') {
    const text = ($('artistFree')?.value || '').trim();
    if (!text) return toast('请输入要问的是非问题');
    if (!confirm(`确定向说书人提问「${text}」？艺术家每局只能问一次。`)) return;
    return run('day_ability', { ability: 'artist', text }, '已向说书人提问，请稍候私密回复');
  }
  if (kind === 'juggler') {
    const guesses = [...el.querySelectorAll('[data-jg-seat]')].map(s => ({ seat: s.value, role: el.querySelector(`[data-jg-role="${s.dataset.jgSeat}"]`)?.value || '' }))
      .filter(g => g.seat !== '' && g.role).map(g => ({ seat: +g.seat, role: g.role }));
    if (!guesses.length) return toast('请至少填写一行：玩家与角色');
    return run('day_ability', { ability: 'juggler', guesses }, `已公开提交 ${guesses.length} 个猜测`);
  }
  if (kind === 'declare') {
    const role = $('declareRole')?.value;
    if (!role) return toast('请先选择要声明的角色');
    return run('declare', { role }, `已公开声明：我是【${roleNameOf(role)}】`);
  }
  if (kind === 'report') {
    const t = $('reportSeat')?.value;
    if (!t) return toast('请先选择要举报的玩家');
    return run('report', { targetSeat: +t }, '举报已送达说书人');
  }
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
      st ? '你是本局说书人' : '请稍候', st ? (room.edition ? 'AI 已按人数、开局强度、本局隐藏目标与恶魔多样性生成方案；点右侧按钮直接确认，或在下方逐个座位调整。' : 'AI 已按人数、角色强度、真人/AI 分布与玩家历史生成方案；点右侧按钮直接确认，或在下方逐个座位调整。') : '确认后每位玩家会收到自己的秘密身份。',
      st ? '✓ 确认发牌，开始首夜' : '等待发身份…', !st);
    id.innerHTML = st ? '<div class="seal">📖</div><h3>说书人魔典</h3><p>身份确认后在此查看全员真实身份。</p>' : '<div class="seal">?</div><h3>等待发牌</h3><p>说书人确认后你将收到秘密身份。</p>';
    return;
  }
  const names = { night: '暗夜行动', day: '白天讨论', vote: '全员表决', end: '故事终章' };
  const title = phase === 'end' ? room.winner : { night: '长夜将至', vote: '钟声表决', day: '天光初现' }[phase];
  const base = [`第 ${room.day} 天 · ${names[phase]}`, `CHAPTER ${String(room.day).padStart(2, '0')} · ${N} PLAYERS`, phase === 'night' ? '☾' : phase === 'end' ? '♛' : '☼', title,
    phase === 'end' ? '全员真实身份已揭晓' : phase === 'night' ? '请根据角色能力完成夜间操作' : room.edition ? '交流线索，点击座位提名或私聊' : '交流线索，点击座位提名、开枪或私聊'];

  if (phase === 'night') {
    const wake = v.wake;
    // 非暗流涌动剧本里死后保留能力的爪牙（亡骨魔）夜里照常行动；暗流涌动没有 keepsAbility，判断与 v1 相同。
    const n = wake ? wake.count : v.nightNeed || 0, waiting = st || (!wake && (!(me?.alive || v.keepsAbility) || me.nightDone));
    const pendingText = !room.storytellerView?.resolving && v.nightPending ? `（还有 ${v.nightPending} 名玩家未完成）` : '';
    const stPending = st && room.storytellerView?.pending;
    // 非暗流涌动剧本的夜间选择规格（选角色、可以不使用能力）；暗流涌动的视图里没有 nightChoice。
    const nc = room.edition && !wake && !waiting ? v.nightChoice : null, cc = nc?.characters?.count || 0;
    let btn = stPending ? '⭐ 采纳 AI 建议' : waiting ? '等待天亮…' : n ? `提交行动 (${selected.length}/${n})` : '确认闭眼 →';
    let off = stPending ? false : waiting || (n > 0 && selected.length !== n);
    if (cc) {
      btn = `提交行动 (${n ? `玩家 ${selected.length}/${n} · ` : ''}角色 ${selectedChars.length}/${cc})`;
      off = selected.length !== n || selectedChars.length !== cc;
    }
    setStage(...base, st ? (stPending ? '暗夜结算 · 待你裁定' : '暗夜进行中（魔典视角）') : me?.nightDone ? `等待其他旅人闭眼…${pendingText}` : '暗夜降临', v.nightPrompt || '等待夜间行动完成…',
      btn, off);
    if (wake) {
      const left = Math.max(0, Math.ceil((wake.deadline - Date.now()) / 1000));
      txt('actionTitle', `你被唤醒了 · 剩余 ${left} 秒`);
      clearTimeout(renderAction.tick);
      renderAction.tick = setTimeout(render, 1000);
    }
    if (nc) {
      const pool = nc.characters?.pool || [];
      ch.innerHTML = (cc ? `<div class="char-pick"><small>请选择${esc(nc.characters.label || '一个角色')}${nc.once ? '（每局限一次）' : ''}：</small>${pool.map(k => {
        const r = roleRow(k);
        return r ? `<button type="button" data-pick-char="${esc(k)}" class="${selectedChars.includes(k) ? 'primary-choice' : ''}">${r[3]} ${esc(r[0])}</button>` : '';
      }).join('')}</div>` : '') + (nc.optional ? '<button type="button" id="skipNightBtn">🌙 今晚不使用能力</button>' : '');
    } else if (room.edition && wake?.optional) {
      ch.innerHTML = '<button type="button" id="skipNightBtn">不选择，直接提交</button>';
    }
  } else if (phase === 'day') {
    const tbDay = !room.edition; // 猎手开枪是暗流涌动的公开技能，其他剧本不显示
    setStage(...base, '自由讨论 · 提名 · 技能', tbDay ? '点击玩家可【⚖ 提名】【⚡ 发动技能/伪装开枪】【🤫 私聊】；讨论完毕点击「结束白天」。' : room.edition?.id === 'bmr' ? '可提名存活或死亡的玩家。公开声明在桌面下方。' : '点击玩家可【⚖ 提名】【🤫 私聊】；白天能力、公开声明与举报在桌面下方；讨论完毕点击「结束白天」。',
      me?.dayEndReady && !mgr ? '已确认入夜' : '结束白天 / 入夜 →', !!(me?.dayEndReady && !mgr));
    if (selected.length === 1) {
      const t = selected[0], ts = seats[t], canNom = (me?.alive || st);
      const iNom = !st && room.nominators?.includes(mySeat), tNom = room.nominated?.includes(t);
      const eligible = ts.alive || room.edition?.id === 'bmr';
      const label = !eligible ? `${t + 1} 号已死亡` : iNom ? '你今日已提名过' : tNom ? `${t + 1} 号今日已被提名` : `⚖ 提名 ${t + 1} 号「${esc(ts.name)}」`;
      ch.innerHTML = (canNom ? `<button id="nominateBtn" class="primary-choice" ${eligible && !iNom && !tNom ? '' : 'disabled'}>${label}</button>` : '') +
        (tbDay && me?.alive && !me.slayerUsed && ts.alive ? `<button id="slayerShotBtn" class="primary-choice">⚡ 发动技能：猎手向 ${t + 1} 号开枪${me.role === 'slayer' ? '' : '（伪装）'}</button>` : '') +
        (t !== mySeat ? `<button data-whisper="${t}">🤫 私聊 ${t + 1} 号</button>` : '');
    } else if (tbDay && me?.alive && !me.slayerUsed) {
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
    const g = room.grimoire || {}, sn = i => i != null ? `${Number(i) + 1}号 ${seats[i]?.name || ''}` : '无';
    if (room.edition) id.innerHTML = hidden ? '<div class="seal">📖</div><h3>魔典已折叠</h3>' : editionGrimoireHtml(seats, g);
    else id.innerHTML = hidden ? '<div class="seal">📖</div><h3>魔典已折叠</h3>' : `<h3>📖 说书人全知魔典</h3><div class="grimoire-box">${seats.map((s, i) =>
      `<div class="grimoire-item"><span>${i + 1}号 ${esc(s.name)} ${s.alive ? '' : '💀'}</span><b class="gold">${esc(s.roleSymbol)} ${esc(s.roleName || '未知')}${s.nightTargets?.length ? ` → ${s.nightTargets.map(x => Number(x) + 1 + '号').join(',')}` : ''}</b></div>`).join('')}
      ${[['🎯 红鲱鱼', sn(g.redHerring)], ['⚗ 中毒', sn(g.poisoned)], ['☸ 僧侣保护', sn(g.monkProtected)], ['🎭 恶魔伪装', (g.bluffs || []).join('、') || '无']]
        .map(([k, x]) => `<div class="grimoire-item"><span>${k}</span><b>${esc(x)}</b></div>`).join('')}</div>`;
  } else if (me?.role && roleRow(me.role)) {
    const r = roleRow(me.role), al = v.align || r[4]; // 非暗流涌动剧本的阵营可能与角色默认阵营不同（舞蛇人、方古）
    const tip = roomEdition().guide?.tips?.[me.role];
    const coach = tip ? `<p class="tip coach-tip">💡 <b>新手建议</b>：${esc(tip)}</p>` : '';
    id.innerHTML = hidden ? '<div class="seal">?</div><h3>身份已隐藏</h3>' : `<div class="seal" data-cs-role="${esc(me.role)}" title="点击播放角色过场动画" style="cursor:pointer">${r[3]}</div><h3>${esc(me.roleName || r[0])}</h3><p><span class="gold">${al === 'evil' ? '邪恶' : '善良'}阵营 · ${r[1]}</span><br>${r[2]}</p>${coach}${room.edition ? identityExtraHtml(v) : ''}`;
  } else id.innerHTML = '<div class="seal">?</div><h3>旁观视角</h3><p>可入座说书人席或等待终局揭晓。</p>';
}

// ── 非暗流涌动剧本（梦殒春宵）的身份面板与魔典 ──

const roleNameOf = k => roleRow(k)?.[0] || k || '未知';

/** 本人身份面板的附加信息：获得的能力（哲学家）、死后保留能力、疯狂要求、呆瓜选人。 */
function identityExtraHtml(v) {
  const parts = [];
  const a = v.ability ? roleRow(v.ability) : null;
  if (a) parts.push(`<p class="tip">🦉 已获得【${esc(a[0])}】的能力：${esc(a[2])}</p>`);
  if (v.keepsAbility) parts.push('<p class="tip">💀 你已死亡，但仍保留能力：夜里照常行动。</p>');
  if (v.mad && (room.phase === 'day' || room.phase === 'vote')) parts.push(`<p class="tip gold">🌀 今天你要疯狂地证明自己是【${esc(roleNameOf(v.mad.role))}】：请用『公开声明身份』按钮声明</p>`);
  if (v.klutz) parts.push('<p class="tip gold">🤡 你需要公开选择一名存活的玩家（见桌面下方）。</p>');
  return parts.join('');
}

/** 说书人魔典：座位（含获得的能力、今夜选的角色、死后保留能力）与提醒标记。 */
function editionGrimoireHtml(seats, g) {
  const rows = seats.map((s, i) => {
    const extra = [room.storytellerView?.edition?.feigning?.includes(i) && '假死，实际存活', s.ability && `能力【${esc(roleNameOf(s.ability))}】`, s.nightChars?.length && `选【${s.nightChars.map(k => esc(roleNameOf(k))).join('、')}】`, s.keepsAbility && '死后保留能力']
      .filter(Boolean).join(' · ');
    return `<div class="grimoire-item"><span>${i + 1}号 ${esc(s.name)} ${s.alive ? '' : '💀'}</span><b class="gold">${esc(s.roleSymbol)} ${esc(s.roleName || '未知')}${s.nightTargets?.length ? ` → ${s.nightTargets.map(x => Number(x) + 1 + '号').join(',')}` : ''}${extra ? `<small> · ${extra}</small>` : ''}</b></div>`;
  }).join('');
  const rem = (g.reminders || []).map(r => `<div class="grimoire-item ${r.active ? '' : 'off'}"><span>🔖 ${r.seat != null ? `${Number(r.seat) + 1}号` : '—'}${r.by != null ? `（来自 ${Number(r.by) + 1}号）` : ''}</span><b>${esc(r.text)}${r.active ? '' : '（未生效）'}</b></div>`).join('');
  return `<h3>📖 说书人全知魔典</h3><div class="grimoire-box">${rows}
    ${rem || '<div class="grimoire-item"><span>🔖 提醒标记</span><b>无</b></div>'}
    <div class="grimoire-item"><span>🎭 恶魔伪装</span><b>${esc((g.bluffs || []).join('、') || '无')}</b></div></div>`;
}

// ── 说书人控制台 ──
const TEAM_LABEL = { townsfolk: '镇民', outsider: '外来者', minion: '爪牙', demon: '恶魔' };
const pct = p => (p == null ? '—' : `${Math.round(p * 100)}%`);
const roleOptions = sel => Object.entries(roleGroupsOf()).map(([t, keys]) =>
  `<optgroup label="${TEAM_LABEL[t]}">${keys.map(k => `<option value="${k}" ${k === sel ? 'selected' : ''}>${roleRow(k)[3]} ${roleRow(k)[0]}</option>`).join('')}</optgroup>`).join('');
const keyOptions = (keys, sel) => keys.map(k => `<option value="${esc(k)}" ${k === sel ? 'selected' : ''}>${esc(roleNameOf(k))}</option>`).join('');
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
  const roles = d.roles, seats = room.seats, G = roleGroupsOf();
  const outTf = G.townsfolk.filter(r => !roles.includes(r));
  const goodSeats = seats.filter(s => roleAlign(roles[s.index]) === 'good');
  const pool = [...G.townsfolk, ...G.outsider].filter(r => r !== 'drunk' && r !== d.drunkAs && !roles.includes(r));
  const rows = seats.map(s => `<label class="st-seat"><span>${Number(s.index) + 1}号 ${esc(s.name)} <small>${s.occupantType === 'human' ? '真人' : 'AI'}</small></span>
    <select class="mini-select" data-st-setup-role="${Number(s.index)}">${roleOptions(roles[s.index])}</select></label>`).join('');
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
      ${roles.includes('fortune') ? `<label>🎯 红鲱鱼 <select class="mini-select" data-st-setup="redHerring">${goodSeats.map(s => `<option value="${Number(s.index)}" ${s.index === d.redHerring ? 'selected' : ''}>${Number(s.index) + 1}号 ${esc(s.name)}</option>`).join('')}</select></label>` : ''}
      ${roles.includes('grandmother') ? `<label>祖母的孙子 <select class="mini-select" data-st-setup="grandchild">${goodSeats.filter(s => roles[s.index] !== 'grandmother').map(s => `<option value="${Number(s.index)}" ${s.index === d.grandchild ? 'selected' : ''}>${Number(s.index) + 1}号 ${esc(s.name)}</option>`).join('')}</select></label>` : ''}
      ${roles.includes('lunatic') ? `<label>疯子所见恶魔 <select class="mini-select" data-st-setup="lunaticDemon">${keyOptions(G.demon, d.lunaticDemon)}</select></label>` : ''}
      ${roles.includes('eviltwin') ? `<label>👥 镜像双子的对立双子 <select class="mini-select" data-st-setup="twin">${goodSeats.map(s => `<option value="${Number(s.index)}" ${s.index === d.twin ? 'selected' : ''}>${Number(s.index) + 1}号 ${esc(s.name)}（${esc(roleNameOf(roles[s.index]))}）</option>`).join('')}</select></label>` : ''}
      ${seats.length >= 7 ? `<label>🎭 恶魔伪装 ${bluffs}</label>` : ''}
    </div>
    <div class="st-actions">
      <button type="button" class="mini-btn" data-st-setup-op="regen">🎲 重新生成 AI 方案</button>
      ${d.edited && d.ai ? '<button type="button" class="mini-btn" data-st-setup-op="restore">↺ 恢复 AI 方案的身份分配</button>' : ''}
      <button type="button" class="primary" data-st-setup-op="confirm">✓ 确认发牌，开始首夜</button>
    </div></div>`;
}

function stAnalysisHtml(a) {
  const sus = a.suspects.map(x => `<span class="st-sus ${x.seat === a.demonSeat ? 'demon' : ''}" title="被视为邪恶的概率 ${pct(x.evil)}">${Number(x.seat) + 1}号 ${pct(x.p)}${x.seat === a.demonSeat ? ' ♆' : ''}</span>`).join('');
  return `<div class="st-block">${stMeter(a.pGood, a.target, '实时局势估算')}
    <div class="st-sus-row"><small>按公开信息推断的恶魔嫌疑：</small>${sus}</div>
    <ul class="st-notes">${a.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul></div>`;
}

function stPartBadges(c, all) {
  const bal = c.parts?.balance;
  const bestBal = Math.max(...all.map(x => x.parts?.balance ?? -Infinity));
  const out = [];
  const add = (key, good, text, title) => {
    const v = c.parts?.[key];
    if (v != null && (good ? v > 0.0004 : v < -0.0004)) out.push(`<em class="st-tag ${good ? 'ok' : ''}" title="${esc(title)}：${v > 0 ? '+' : ''}${Number(v)}">${text}</em>`);
  };
  if (bal != null && bestBal > -Infinity) {
    const worstBal = Math.min(...all.map(x => x.parts?.balance ?? Infinity));
    const spread = worstBal < Infinity ? bestBal - worstBal : 0;
    if (spread > 0.004 && bestBal - bal <= 0.004) out.push('<em class="st-tag ok" title="在所有合法选项里最贴近本局目标胜率">贴近目标</em>');
    else if (bestBal - bal >= 0.02) out.push('<em class="st-tag" title="这项会让局面明显偏离目标胜率">偏离目标</em>');
  }
  // 悬念与牵强度都是“0 = 不额外扣分”的相对项；零值会被服务端精简掉，所以这里与所有合法候选比较，而不是要求服务端给出正数。
  const relative = (key, goodText, goodTitle, badText, badTitle, goodOnly = false) => {
    const vals = all.map(x => x.parts?.[key] ?? 0);
    const best = Math.max(...vals);
    const worst = Math.min(...vals);
    const spread = best - worst;
    const v = c.parts?.[key] ?? 0;
    if (spread > 0.004 && best - v <= 0.004) out.push(`<em class="st-tag ok" title="${esc(goodTitle)}">${goodText}</em>`);
    else if (!goodOnly && spread > 0.004 && best - v >= 0.02) out.push(`<em class="st-tag" title="${esc(badTitle)}">${badText}</em>`);
  };
  relative('suspense', '保留悬念', '在合法选项里最不容易让领先方锁死局面', '容易锁死', '相比其他合法选项，这项会让领先方更接近锁定胜局');
  relative('plausibility', '说法可信', '在合法选项里与公开信息最相容', '略显牵强', '相比其他合法选项，与公开信息相容的世界较少，玩家可能察觉不对');
  add('natural', true, '说法自然', '顺着恶魔伪装或避开撞车身份');
  add('natural', false, '容易穿帮', '与别人自认的身份冲突');
  add('continuity', true, '前后一致', '静态局面下沿用同一条假答案，维持同一个虚构世界');
  add('fatigue', false, '连续被操纵', '这名玩家此前已经多次收到假信息，再发假信息会更像针对');
  add('mercy', true, '让TA喘口气', '这名玩家此前已经多次收到假信息，这次给真信息更像真人尺度');
  add('redundant', false, '醉毒重叠', '目标已经醉/毒，继续选他新增效果有限');
  add('spread', false, '操纵堆同人', '这名玩家此前已被假信息或醉毒反复影响');
  add('rule', true, '维护威慑', '违反疯狂若总是不受罚，机制会失去意义');
  return out.join('');
}

function stPendingHtml(p, llm) {
  const adv = p.advice;
  const allCands = [...(p.candidates || []), ...(p.more || [])];
  const cand = c => {
    const rec = c.key === p.recommended, byLlm = adv?.key === c.key;
    const prob = c.prob != null && c.prob >= 0.005 ? `<small class="muted" title="AI 不总是选效用最高的一项，而是按这个概率抽取，避免被老玩家摸清套路">抽中 ${pct(c.prob)}</small>` : '';
    return `<label class="st-cand ${rec ? 'rec' : ''}" data-cand-text="${esc(`${c.label} ${c.tag || ''}`.toLowerCase())}"><input type="radio" name="stc" value="${esc(c.key)}" ${rec ? 'checked' : ''}>
      <span>${esc(c.label)}</span>${c.tag ? `<em class="st-tag ${c.truthful ? 'ok' : ''}">${esc(c.tag)}</em>` : ''}${c.cover ? '<em class="st-tag ok" title="与虚构的掩护世界一致，多晚假信息前后自洽">掩护一致</em>' : ''}${stPartBadges(c, allCands)}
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
      <small class="muted">快捷键：Enter = 采纳 AI 建议</small>
    </div></div>`;
}

function stToolsHtml(c = {}) {
  const r = c.rulings || {};
  const ruling = (k, yes, no) => `<select class="mini-select" data-st-ruling="${k}">${[['ai', 'AI 按局势决定'], ['yes', yes], ['no', no]]
    .map(([val, l]) => `<option value="${val}" ${r[k] === val ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const seatOpts = room.seats.map(s => `<option value="${Number(s.index)}">${Number(s.index) + 1}号 ${esc(s.name)}${s.alive ? '' : '（亡）'}</option>`).join('');
  // 白天即时裁定预设（猎手射陌客、间谍提名贞洁者）只属于暗流涌动。
  const tbRulings = !room.edition;
  return `<details class="st-block" data-st-details="tools" ${stToolsOpen ? 'open' : ''}><summary>🧰 魔典工具${tbRulings ? ' · 白天即时裁定预设' : ''}</summary>
    ${tbRulings ? `<div class="st-rulings">
      <label>猎手射击陌客时 ${ruling('recluseSlayer', '登记为恶魔（陌客死亡）', '不登记（无事发生）')}</label>
      <label>间谍提名贞洁者时 ${ruling('spyVirgin', '登记为镇民（间谍被处决）', '不登记（正常投票）')}</label>
      <small class="muted">白天的这两种情况会当场结算，不暂停等待说书人，以免停顿暴露身份。</small>
    </div>` : ''}
    ${room.edition?.id === 'bmr' ? '<div class="st-rulings"><label>和平主义者 ' + ruling('pacifist', '保护善良玩家', '照常结算') + '</label></div>' : ''}
    <div class="st-tools">
      <select class="mini-select" id="stToolSeat" data-keep="tool-seat"><option value="">选择玩家…</option>${seatOpts}</select>
      <input id="stToolText" data-keep="tool-text" maxlength="200" placeholder="私下告知该玩家的信息">
      <button type="button" class="mini-btn" data-st-tool="info">📨 发送信息</button>
      ${room.edition?.id === 'bmr' ? '<button type="button" class="mini-btn" data-st-tool="tinker_kill">修补匠死亡</button>' : ''}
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
  const rows = [...log].reverse().map(d => `<div class="st-log-item"><small>${d.day ? `第 ${Number(d.day)} 天` : '开局'} · ${esc(d.by || '')}${d.followed === false && d.recommended ? ' · 未采纳 AI' : ''}</small>
    <b>${esc(d.title)}</b>：${esc(d.chosen)}${d.pAfter != null ? ` <em>→ 善良约 ${pct(d.pAfter)}</em>` : ''}${d.followed === false && d.recommended ? `<br><small>AI 建议：${esc(d.recommended)}</small>` : ''}</div>`).join('');
  return `<details class="st-block" data-st-details="log" ${stLogOpen ? 'open' : ''}><summary>📜 裁定记录（${log.length}）</summary>${rows}</details>`;
}

/** 非暗流涌动剧本的说书人控制台附加块：疯狂与举报（可按违反疯狂处决）、呆瓜选人、夜里的唤醒、排队中的白天请求。 */
function bmrStoryPanel(ev, who) {
  const line = (label, value) => `<div class="grimoire-item"><span>${label}</span><b>${value || '无'}</b></div>`;
  const player = i => i == null ? '' : who(i);
  const list = xs => xs?.join('、');
  const rows = [
    line('假死的僵怖', list(ev.feigning?.map(who))),
    line('祖母的孙子', player(ev.grandchild)),
    line('普卡中毒', player(ev.pukkaTarget)),
    line('魔鬼代言人选择', player(ev.devilsAdvocateSeat)),
    line('驱魔人选择', player(ev.exorcistTarget) + (ev.exorcisedSeat != null ? '（驱魔成功）' : '')),
    line('珀', ev.poCharge ? '已蓄力' : '未蓄力'),
    line('主谋', ev.mastermind ? `第 ${Number(ev.mastermind.day) + 1} 天为额外一天` : '未触发')
  ];
  for (const x of ev.protection || []) rows.push(line('保护 · ' + esc(roleNameOf(x.source)), who(x.seat)));
  for (const x of ev.drunkenness || []) {
    const until = x.untilDay != null ? '第 ' + Number(x.untilDay) + ' 夜前' : '第 ' + Number(x.expireAtDusk) + ' 天黄昏';
    rows.push(line('醉酒 · ' + esc(roleNameOf(x.source)), who(x.seat) + ' 至' + until + (x.active ? '' : '（暂停）')));
  }
  const statements = (ev.gossipToday || []).map(x => line(who(x.seat),
    esc(x.text) + '（' + (x.truth == null ? '未判断' : x.truth ? '真' : '假') + '）'));
  const p = ev.moonchildPending;
  return `<div class="st-block"><b>黯月初升 · 当前状态</b>${rows.join('')}
    <b>今日公开声明</b>${statements.join('') || '<p class="muted">尚无声明</p>'}</div>
    ${p ? `<div class="st-block snv-urgent">🌙 月之子 ${who(p.seat)} 正在选人，剩余 <b data-deadline="${Number(p.deadline)}"></b> 秒。</div>` : ''}`;
}

function editionStHtml(sv) {
  const ev = sv.edition || {}, parts = [];
  const who = i => `${Number(i) + 1}号 ${esc(room.seats[Number(i)]?.name || '')}`;
  if (room.edition?.id === 'bmr') parts.push(bmrStoryPanel(ev, who));
  if (ev.klutz) {
    parts.push(`<div class="st-block snv-urgent">🤡 呆瓜 ${who(ev.klutz.seat)} 已得知自己死亡，正在公开选择一名存活的玩家${ev.klutz.deadline ? `（剩余 <b data-deadline="${Number(ev.klutz.deadline)}"></b> 秒，超时由 AI 代选）` : '（白天结束前没选，由 AI 代选）'}。</div>`);
  }
  if (sv.wake) parts.push(`<div class="st-block">⏰ 正在等待 ${who(sv.wake.seat)} 被唤醒后做选择（【${esc(roleNameOf(sv.wake.role))}】，剩余 <b data-deadline="${Number(sv.wake.deadline)}"></b> 秒，超时由 AI 代选）。</div>`);
  const m = ev.madness;
  if (m && (room.phase === 'day' || room.phase === 'vote') && (m.mad.length || m.reports.length || m.executedToday)) {
    const canExec = room.phase === 'day' && !m.executedToday;
    const rows = m.mad.map(x => `<div class="st-actions snv-mad-row ${x.violation ? 'violated' : ''}">
      <span>🌀 ${who(x.seat)} · ${x.kind === 'mutant' ? '畸形秀演员（不能声称自己是外来者）' : `洗脑师要求：疯狂地证明自己是【${esc(roleNameOf(x.role))}】`}</span>
      ${x.violation ? `<em class="st-tag">⚠ 违反：${esc(x.violation)}</em>` : '<em class="st-tag ok">暂未违反</em>'}
      <button type="button" class="mini-btn ${x.violation ? 'danger' : ''}" data-st-mad="${Number(x.seat)}" ${canExec && room.seats[Number(x.seat)] ? '' : 'disabled'}>⚖ 按违反疯狂处决</button></div>`).join('');
    const reps = m.reports.length ? `<div><small>📮 今天收到的举报：</small>${m.reports.map(r => `${Number(r.by) + 1}号 → ${Number(r.x) + 1}号`).join('、')}</div>` : '';
    parts.push(`<div class="st-block"><b>🌀 疯狂与举报</b>${rows || '<p class="muted">今天没有被要求疯狂的玩家。</p>'}${reps}
      ${m.executedToday ? '<small class="gold">今天已按违反疯狂处决。</small>' : ''}
      <small class="muted">按违反疯狂处决算作今天的处决，处决后直接入夜（只能在白天自由讨论阶段使用；投票进行中请先结束投票）。</small></div>`);
  }
  if (sv.queue > 0) parts.push(`<div class="st-block">⏳ 还有 ${Number(sv.queue)} 项白天的私下请求在排队，处理完当前裁定后会依次出现。</div>`);
  return parts.join('');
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
      parts.push(`<div class="st-block"><b>等待玩家夜间行动：</b>${v.waiting.map(i => `${Number(i) + 1}号`).join('、')} <button type="button" class="mini-btn" data-st-tool="skip_night">跳过等待</button></div>`);
    }
    if (room.edition) parts.push(editionStHtml(v));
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
  // 非暗流涌动剧本没有酒鬼与红鲱鱼；镜像双子在场时带上对立双子的座位。
  if (room?.edition?.id === 'bmr') {
    const { roles, bluffKeys, grandchild, lunaticDemon, lunaticMinions, lunaticBluffs } = d;
    return run('st_setup', { op: 'update', roles, bluffKeys, grandchild, lunaticDemon, lunaticMinions, lunaticBluffs }, msg);
  }
  if (room?.edition) return run('st_setup', { op: 'update', roles: d.roles, bluffKeys: d.bluffKeys, twin: d.twin }, msg);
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
  if (t.dataset.stSetup) return sendSetupDraft({ ...d, [t.dataset.stSetup]: ['redHerring', 'twin', 'grandchild'].includes(t.dataset.stSetup) ? +t.value : t.value });
  if (t.dataset.stSetupBluff != null) {
    const b = [...d.bluffKeys];
    b[+t.dataset.stSetupBluff] = t.value;
    return sendSetupDraft({ ...d, bluffKeys: b });
  }
});

function onStorytellerButton(b) {
  const v = room?.storytellerView;
  if (!v) return;
  if (b.dataset.stMad != null) {
    const seat = +b.dataset.stMad;
    if (!confirm(`确定按违反疯狂处决 ${seat + 1} 号？这算作今天的处决，处决后直接入夜。`)) return;
    return run('st_tool', { tool: 'mad_execute', seat }, `已按违反疯狂处决 ${seat + 1} 号`);
  }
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
  if (tool === 'tinker_kill' && !confirm('确定发动 ' + (seat + 1) + ' 号修补匠的死亡能力？')) return;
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
  el.innerHTML = list.length ? list.map(l => `<div class="log ${esc(l.kind || 'system')}"><small>${Number(l.day) > 0 ? `第 ${Number(l.day)} 天 · ` : ''}${label(l)} · ${esc(l.time || '')}</small>${esc(l.text)}</div>`).join('')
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
$('quickMultiBtn').onclick = async () => {
  const r = await enterRoom(createRoom(true), x => `房间 ${x.code} 已创建，邀请链接已复制`);
  if (r) $('copyInviteBtn')?.click();
};
$('soloStartBtn').onclick = async () => { if (await enterRoom(createRoom(true))) run('start', {}, '单人演练开始！'); };
$('quickSoloBtn').onclick = () => $('soloStartBtn').click();
$('joinRoomBtn').onclick = () => joinRoom();
$('roomCodeInput').onkeydown = e => e.key === 'Enter' && joinRoom();
$('createSeatCountSelect').onchange = () => !room && render();
$('roomSeatCountSelect').onchange = e => run('set_seat_count', { seatCount: +e.target.value }, `已调整为 ${e.target.value} 人局`);
$('stModeSelect').innerHTML = Object.entries(ST_MODES).map(([k, m]) => `<option value="${k}">${m.label}</option>`).join('');
$('editionSelect').innerHTML = allEditions({ playableOnly: true }).map(ed => `<option value="${ed.id}">${esc(ed.name)}</option>`).join('');
$('editionSelect').onchange = e => run('set_edition', { edition: e.target.value }, `剧本已切换为《${editionById(e.target.value).name}》`);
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
  if (!room) return;
  const code = room.code;
  disconnect();
  currentCode = room = null;
  selected = [];
  history.replaceState({}, '', `${location.pathname}${pageQuery('')}`);
  render();
  toast(`已离开房间 ${code}`);
  // 先停掉旧订阅，避免收到自己的离房快照又自动入座。云客座只发命令，不等回包。
  if (serverOn) await act(code, 'leave').catch(() => {});
  else if (!loadLocal(code)) await cloudCmd(code, 'leave').catch(() => {});
};

$('advance').onclick = () => {
  if (!room) return;
  const mgr = room.viewer?.isHost || room.viewer?.isStoryteller;
  if (room.phase === 'lobby') return run(mgr ? 'start' : 'ready');
  if (room.phase === 'setup') {
    if (room.viewer?.isStoryteller) return run('st_setup', { op: 'confirm' }, '身份已发放，首夜开始');
    return;
  }
  if (room.phase === 'night') {
    const pending = room.viewer?.isStoryteller ? room.storytellerView?.pending : null;
    if (pending) return run('st_decide', { pendingId: pending.id, key: pending.recommended }, '已采纳 AI 建议');
    if (room.viewer?.wake) return run('night_wake', { targets: selected });
    // 非暗流涌动剧本可能还要选角色（洗脑师、麻脸巫婆、哲学家）。
    return run('night_action', room.edition ? { targets: selected, characters: selectedChars } : { targets: selected });
  }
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

document.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  const tag = document.activeElement?.tagName;
  if (/^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(tag || '') || document.activeElement?.isContentEditable) return;
  const btn = $('stConsole')?.querySelector('[data-st-decide="ai"]');
  if (btn && $('stConsole').offsetParent) {
    e.preventDefault();
    btn.click();
  }
});

document.addEventListener('click', e => {
  const stBtn = e.target.closest('[data-st-tool],[data-st-decide],[data-st-setup-op],[data-st-mad]');
  if (stBtn) return onStorytellerButton(stBtn);
  const snvBtn = e.target.closest('[data-snv]');
  if (snvBtn) return onSnvButton(snvBtn.dataset.snv);
  const pc = e.target.closest('[data-pick-char]');
  if (pc) {
    const k = pc.dataset.pickChar, cnt = room?.viewer?.nightChoice?.characters?.count || 1;
    selectedChars = selectedChars.includes(k) ? selectedChars.filter(x => x !== k) : [...selectedChars, k].slice(-cnt);
    return render();
  }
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
    const k = csBtn.dataset.csRole, r = roleRow(k);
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
  if (id === 'skipNightBtn') {
    return room?.viewer?.wake ? run('night_wake', { targets: [] }, '已提交：不选择') : run('night_action', { targets: [], characters: [] }, '今晚不使用能力');
  }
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
    const r = roleRow(p.role);
    return modal(`${i + 1} 号 · ${p.name}`, r ? `<h3>${r[3]} ${esc(p.roleName || r[0])} <small class="gold">（${r[1]}）</small></h3><p>${r[2]}</p><button class="outline" data-cs-role="${esc(p.role)}" style="margin-top:10px">▶ 播放角色过场动画</button>` : '<p>未知身份</p>');
  }
  if (room.phase === 'night') {
    const n = v.wake ? v.wake.count : v.nightNeed || 0;
    if (!v.wake && (!(me?.alive || v.keepsAbility) || me.nightDone || !n)) return i !== v.seat && whisperTo(i);
    // 非暗流涌动剧本：不能选的座位（自己、死者、另一个恶魔……）直接提示，不加入选择。
    const why = room.edition && !selected.includes(i) ? pickBlock(v, i) : '';
    if (why) return toast(why);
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
  const ed = roomEdition(), tb = ed.id === DEFAULT_EDITION;
  const tips = ed.guide?.tips || {}, groups = tb ? ROLE_GROUPS : ed.groups;
  const group = keys => `<div class="rolegrid">${keys.map(k => { const r = roleRow(k); return `<div class="rolecard" data-cs-role="${k}"><b>${r[3]} ${r[0]}</b><small> · ${r[1]} · <span class="gold">▶ 动画</span></small><p>${r[2]}</p>${tips[k] ? `<p class="tip">💡 ${esc(tips[k])}</p>` : ''}</div>`; }).join('')}</div>`;
  modal(`角色图鉴 · ${ed.name} ${Object.values(groups).flat().length} 角色（点击卡片可预览动画）`, `<h4 class="role-section-title">👥 5–15 人配比（${EDITION_MODS[ed.id] || EDITION_MODS.tb}）</h4>
    <div class="setup-grid">${Object.keys(SETUP_TABLE).map(n => `<div class="setup-chip"><b>${n}人</b>：${distText(n)}</div>`).join('')}</div>` +
    [['⚜ 镇民', 'townsfolk'], ['🍺 外来者', 'outsider'], ['⚗ 爪牙', 'minion'], ['♆ 恶魔', 'demon']].map(([t, k]) => `<h4 class="role-section-title">${t}</h4>${group(groups[k])}`).join(''));
};

// 玩法指南：内容来自剧本数据（editions/*/guide.mjs），与 docs/玩法指南.md 相同。
$('rulesNav').onclick = () => {
  const g = roomEdition().guide;
  modal(g.title, g.sections.map(s => `<h4 class="role-section-title">${esc(s.h)}</h4>${s.items.map(x => `<p>${esc(x)}</p>`).join('')}`).join('') +
    '<p class="tip">💡 每个角色的玩法提示见"角色图鉴"。独立说书人席不占玩家位；右下角可公屏或一对一私聊；刀人、被刀、查验、处决均有过场动画（点击可跳过）。</p>');
};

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
