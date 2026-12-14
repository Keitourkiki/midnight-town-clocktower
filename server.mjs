// 午夜镇联机服务端：REST + SSE、房间持久化、对局记录、玩家档案、大模型顾问、可选的跨网云桥。
// 直接运行：node server.mjs（配置见 .env.example）；测试中通过 createAppServer() 启动。

import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  randomCode, secureCode, createRoomState, applyAction, sanitizeRoomForViewer, buildGameRecord, applyAdvisorResult, applyLlmTaskResult, llmTasksOf, ensureRoomFields, nextTimerAt, runTimers, addLog
} from './engine.mjs';
import { clockNow } from './core.mjs';
import { analyzeRoom } from './storyteller.mjs';
import { createSnapshotPublisher, createCloudCommandFilter, MqttRoomBus, ensureCloudKeys, openCommand, cloudTopics, signCloudPayload, keyFingerprint } from './cloud.mjs';
import { LlmClient, LLM_PRESETS, llmConfigFromEnv, publicLlmInfo, buildDecisionMessages, parseDecision, buildNarrationMessages, buildSummaryMessages, buildLlmTaskMessages, parseLlmTask } from './llm.mjs';
import { readRecordLines, joinRecords, summarizeGames } from './records.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// 浏览器（服务端模式）直接按 ES 模块加载的共享代码：根目录的几个门面模块，以及 core/ rules/ ai/ editions/ 下的 .mjs。
// server.mjs、llm.mjs、records.mjs、scripts/、test/、.data/ 都不对外。
const SHARED_FACADES = ['/core.mjs', '/knowledge.mjs', '/storyteller.mjs', '/engine.mjs', '/cloud.mjs'];
const SHARED_DIR_RE = /^\/(core|rules|ai|editions)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.mjs$/;
export function sharedModuleFile(urlPath) {
  if (!SHARED_FACADES.includes(urlPath) && !SHARED_DIR_RE.test(urlPath)) return null;
  const file = path.resolve(ROOT, '.' + urlPath);
  return file.startsWith(ROOT + path.sep) ? file : null;
}
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.mjs': 'application/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self' wss://broker-cn.emqx.io:8084 wss://broker.emqx.io:8084",
  "frame-ancestors 'self'",
  "base-uri 'self'"
].join('; ');
// 无真人说书人、由大模型代为裁定时，夜晚至少持续这么久：否则"天亮得慢"就说明夜里出现了分歧裁定（例如有醉酒/中毒的信息位）。
const DEFAULT_DECIDE_NIGHT_MS = 8000;
// SSE 注释心跳间隔：低于 Cloudflare（100 秒）和常见 NAT/反代的空闲超时，客户端也靠它判断连接是否已经半断。
const SSE_HEARTBEAT_MS = 25000;
// /api/ 下带这类 URL 参数的请求一律拒绝：令牌和口令只走请求头，URL 会落进 Cloudflare / Caddy 访问日志与浏览器历史。
const SECRET_QUERY = /token|key|auth|pass|secret/i;

const normIp = v => {
  const s = String(v ?? '').trim().replace(/^\[(.*)\]$/, '$1').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '').toLowerCase();
  return net.isIP(s) ? s : '';
};

/**
 * 客户端 IP。TRUST_PROXY 开启时依次取 CF-Connecting-IP（Cloudflare）→ X-Real-IP（反代设置）→ X-Forwarded-For 第一段，
 * 不是合法 IP 的值跳过；都没有时用 TCP 对端地址。未开启时只认 TCP 对端（直接暴露在公网时这些头可以被任意伪造）。
 */
export function clientIpOf(req, trustProxy) {
  if (trustProxy) {
    const h = req.headers;
    const ip = normIp(h['cf-connecting-ip']) || normIp(h['x-real-ip']) || normIp(String(h['x-forwarded-for'] || '').split(',')[0]);
    if (ip) return ip;
  }
  const peer = req.socket?.remoteAddress;
  return normIp(peer) || peer || '?';
}

export function configFromEnv(env = process.env) {
  const flag = (v, d) => (v == null || v === '' ? d : !['0', 'false', 'off', 'no'].includes(String(v).toLowerCase()));
  const int = (v, d) => (v == null || v === '' || !Number.isFinite(Number(v)) ? d : Math.max(0, Number(v)));
  return {
    port: Number(env.PORT || 3000),
    host: env.HOST || '0.0.0.0',
    dataDir: env.DATA_DIR || path.join(ROOT, '.data'),
    distDir: path.join(ROOT, 'dist'),
    // 公共 MQTT 云桥默认关闭；开启时必须设置自己的命名空间，否则不同部署会在同一批公共主题上互相覆盖。
    cloudBridge: flag(env.CLOUD_BRIDGE, false),
    cloudNamespace: String(env.CLOUD_NAMESPACE || ''),
    // ADMIN_PASSWORD 与旧名 ADMIN_TOKEN 等价，前者优先。
    adminToken: env.ADMIN_PASSWORD || env.ADMIN_TOKEN || '',
    trustProxy: flag(env.TRUST_PROXY, false),
    corsOrigin: env.CORS_ORIGIN || '*',
    maxRooms: int(env.MAX_ROOMS, 2000),
    recordGames: flag(env.RECORD_GAMES, true),
    recordMinHumans: int(env.RECORD_MIN_HUMANS, 3),
    recordMinMinutes: int(env.RECORD_MIN_MINUTES, 5),
    enablePresets: flag(env.ENABLE_PRESETS, false),
    nightMinMs: int(env.NIGHT_MIN_MS, null),
    llm: llmConfigFromEnv(env)
  };
}

// README、部署文档与旧版 .env.example 中的示例口令不能用于管理接口。
const ADMIN_PLACEHOLDERS = ['请换成一串足够长的随机字符', '换成长随机串', '换成32位以上随机串'];
const validCloudNamespace = ns => typeof ns === 'string' && /^[A-Za-z0-9_-]{4,32}$/.test(ns);
const CLOUD_NAMESPACE_WARNING = 'CLOUD_BRIDGE=1 但 CLOUD_NAMESPACE 不合法（4–32 位英文字母、数字、_ 或 -），云桥不会启动';
const CLOUD_RUNTIME_ERROR = '跨网云桥需要内置 WebSocket，请使用 Node.js 22+ 或设置 CLOUD_BRIDGE=0';
const LLM_MODES = ['advise', 'decide'];

/**
 * 启动前检查配置。errors 会让 `node server.mjs` 拒绝启动；warnings 只打印。
 * 直接运行时检查全部配置。程序化启动也会校验云桥的运行条件和示例口令。
 */
export function validateConfig(cfg, env = process.env) {
  const errors = [];
  const warnings = [];
  if (!Number.isInteger(cfg.port) || cfg.port < 0 || cfg.port > 65535) errors.push(`PORT 不是合法端口：${env.PORT}`);
  if (ADMIN_PLACEHOLDERS.includes(cfg.adminToken)) errors.push('ADMIN_PASSWORD 仍是示例里的占位文字，请换成随机串或留空（留空则关闭管理接口）');
  else if (cfg.adminToken && cfg.adminToken.length < 16) warnings.push('ADMIN_PASSWORD 少于 16 个字符，建议换成 32 位以上的随机串');
  if (env.LLM_MODE && !LLM_MODES.includes(env.LLM_MODE)) warnings.push(`LLM_MODE=${env.LLM_MODE} 无法识别，按 advise 处理（可选 ${LLM_MODES.join(' / ')}）`);
  if (env.LLM_PROVIDER && !env.LLM_BASE_URL && !LLM_PRESETS[String(env.LLM_PROVIDER).toLowerCase()]) {
    warnings.push(`LLM_PROVIDER=${env.LLM_PROVIDER} 不是内置预设（${Object.keys(LLM_PRESETS).join(' / ')}），请同时设置 LLM_BASE_URL 与 LLM_MODEL`);
  }
  if (env.LLM_API_KEY && !cfg.llm.enabled) warnings.push('设置了 LLM_API_KEY，但缺少接口地址或模型名，大模型未启用');
  if (cfg.llm.roomCode && [...cfg.llm.roomCode].length < 16) warnings.push('LLM_ROOM_CODE 少于 16 个字符，建议使用至少 16 个字符的随机串');
  if (cfg.cloudBridge) {
    if (typeof WebSocket !== 'function') errors.push(CLOUD_RUNTIME_ERROR);
    if (!validCloudNamespace(cfg.cloudNamespace)) warnings.push(CLOUD_NAMESPACE_WARNING);
  }
  if (cfg.enablePresets) warnings.push('ENABLE_PRESETS=1：测试预设房间号会锁定身份，只应在开发演示时开启');
  return { errors, warnings };
}

// 限流表的键数上限：令牌可以随意编造，不设上限时换着令牌刷请求能把内存撑大。超出时淘汰最早出现的键。
const RATE_KEYS_MAX = 50000;
const PROFILE_LIMIT = 20000;
const SSE_BUFFER_LIMIT = 512 * 1024;
const ROOM_TTL_MS = 24 * 60 * 60 * 1000;

function rememberAttempt(map, key, value) {
  map.delete(key);
  if (map.size >= RATE_KEYS_MAX) map.delete(map.keys().next().value);
  map.set(key, value);
}

function rateLimiter(limit, windowMs) {
  const hits = new Map();
  let nextSweep = Date.now() + windowMs;
  return key => {
    const now = Date.now();
    if (now >= nextSweep) {
      for (const [k, times] of hits) if (!times.length || now - times.at(-1) > windowMs) hits.delete(k);
      nextSweep = now + windowMs;
    }
    if (!hits.has(key) && hits.size >= RATE_KEYS_MAX) hits.delete(hits.keys().next().value);
    const arr = (hits.get(key) || []).filter(t => now - t < windowMs);
    const ok = arr.length < limit;
    if (ok) arr.push(now);
    hits.set(key, arr);
    return ok;
  };
}

const safeEqual = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y) && String(a).length === String(b).length;
};

// 先写临时文件再改名：进程在写入中途被杀也不会留下半截 JSON。
function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

async function writeAtomicAsync(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.promises.writeFile(tmp, data, { mode: 0o600 });
  await fs.promises.rename(tmp, file);
}

async function* recordChunks(dir) {
  const files = await fs.promises.readdir(dir);
  for (const name of files.filter(f => f.endsWith('.jsonl')).sort()) {
    yield* fs.createReadStream(path.join(dir, name));
  }
}

const pubOnly = jwk => ({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y });

export async function createAppServer(options = {}) {
  const cfg = { ...configFromEnv(), ...options, llm: { ...llmConfigFromEnv(), ...(options.llm || {}) } };
  if (ADMIN_PLACEHOLDERS.includes(cfg.adminToken)) throw new Error('ADMIN_PASSWORD 不能使用示例口令');
  // cloudTopics 会清洗、截断命名空间，先校验原值，避免不同部署意外使用同一个主题。
  if (cfg.cloudBridge && !validCloudNamespace(cfg.cloudNamespace)) {
    if (!cfg.quiet) console.warn(`  ⚠ ${CLOUD_NAMESPACE_WARNING}`);
    cfg.cloudBridge = false;
  }
  if (cfg.cloudBridge && typeof WebSocket !== 'function') throw new Error(CLOUD_RUNTIME_ERROR);
  const DATA = cfg.dataDir;
  const ROOMS_FILE = path.join(DATA, 'rooms.json');
  const PROFILES_FILE = path.join(DATA, 'profiles.json');
  const USAGE_FILE = path.join(DATA, 'llm-usage.json');
  const KEYS_FILE = path.join(DATA, 'cloud-keys.json');
  const RECORD_DIR = path.join(DATA, 'records');
  // 房间、档案、记录、密钥全部写在 DATA_DIR 下；目录不可写时（例如宿主机挂载目录属主不对）启动即失败，并说明原因。
  try {
    fs.mkdirSync(RECORD_DIR, { recursive: true });
    for (const d of [DATA, RECORD_DIR]) fs.accessSync(d, fs.constants.R_OK | fs.constants.W_OK);
  } catch (e) {
    const uid = process.getuid?.();
    throw new Error(`DATA_DIR 不可写：${DATA}（${e.code || e.message}）。当前进程 uid=${uid ?? '?'}，请把该目录的属主设为这个用户`);
  }
  const readJson = (file, d) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) ?? d; } catch { return d; } };

  // 匿名化对局记录里的档案号：HMAC(服务器密钥, 档案号)，不可逆、同一玩家跨局一致。
  const secretFile = path.join(DATA, 'record-secret');
  const secret = process.env.RECORD_SECRET || (fs.existsSync(secretFile)
    ? fs.readFileSync(secretFile, 'utf8').trim()
    : (() => { const s = crypto.randomBytes(24).toString('base64url'); fs.writeFileSync(secretFile, s, { mode: 0o600 }); return s; })());
  const anonId = id => (id ? crypto.createHmac('sha256', secret).update(String(id)).digest('base64url').slice(0, 16) : null);

  const rooms = new Map();
  const creatingRooms = new Set();
  const sseClients = new Map();
  const sseByIp = new Map();
  const cmdSubs = new Map();
  const acceptCloudCommand = createCloudCommandFilter();
  const attemptedRecords = new WeakMap();
  const dawnTimers = new Map();
  const unlockTries = new Map();
  // 按最后写入时间排序，旧档案没有时间戳时沿用文件顺序。
  const profiles = new Map(Object.entries(readJson(PROFILES_FILE, {}))
    .sort(([, a], [, b]) => (a?.updatedAt || 0) - (b?.updatedAt || 0)));
  const usage = readJson(USAGE_FILE, { day: '', count: 0 });

  const llm = cfg.llm.enabled ? new LlmClient({ ...cfg.llm, fetchImpl: options.fetchImpl || globalThis.fetch }) : null;
  const llmInfo = publicLlmInfo(cfg.llm);
  const inflight = new WeakSet();
  const log = (...a) => options.quiet || console.log(...a);
  const nightMinMs = cfg.nightMinMs ?? (llm && cfg.llm.mode === 'decide' ? DEFAULT_DECIDE_NIGHT_MS : 0);

  // ── 持久化 ──
  const dirty = new Set();
  let saveTimer = null, flushing = null, closing = false, restoring = true;
  function serialize(file) {
    if (file === USAGE_FILE) return JSON.stringify(usage);
    return JSON.stringify(Object.fromEntries(file === ROOMS_FILE ? rooms : profiles));
  }

  function scheduleSave() {
    if (restoring || closing || saveTimer || flushing || !dirty.size) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      flushing = flushAsync().finally(() => { flushing = null; scheduleSave(); });
    }, 500);
  }
  function persist(file) {
    dirty.add(file);
    scheduleSave();
  }
  async function flushAsync() {
    expireRooms();
    for (const file of [...dirty]) {
      // 先取消标记再序列化。等待写盘期间的变化会重新标记，失败也留给下一轮重试。
      dirty.delete(file);
      try { await writeAtomicAsync(file, serialize(file)); }
      catch (e) { dirty.add(file); log('  ⚠ 保存失败：', e.message); }
    }
  }
  function flushSync() {
    expireRooms();
    for (const file of dirty) {
      try { writeAtomic(file, serialize(file)); }
      catch (e) { log('  ⚠ 保存失败：', e.message); }
    }
  }
  function evictRoom(code) {
    rooms.delete(code);
    snapshots.evict(code);
    cmdSubs.get(code)?.();
    cmdSubs.delete(code);
    bus?.forgetTopic(topics.cmd(code));
    bus?.forgetTopic(topics.state(code));
    clearTimeout(dawnTimers.get(code)?.t);
    dawnTimers.delete(code);
    unlockTries.delete(code);
    for (const client of sseClients.get(code) || []) client.close();
    dirty.add(ROOMS_FILE);
  }
  function expireRooms() {
    const cutoff = clockNow() - ROOM_TTL_MS;
    for (const [code, room] of rooms) if ((room.updatedAt || 0) < cutoff) evictRoom(code);
  }
  function trimProfiles() {
    while (profiles.size > PROFILE_LIMIT) profiles.delete(profiles.keys().next().value);
  }
  if (profiles.size > PROFILE_LIMIT) {
    trimProfiles();
    dirty.add(PROFILES_FILE);
  }
  // 返回是否真的写进了文件（关闭记录或写盘失败时为 false）。
  function appendRecord(obj) {
    if (!cfg.recordGames) return false;
    const file = path.join(RECORD_DIR, `${new Date().toISOString().slice(0, 7)}.jsonl`);
    try {
      fs.appendFileSync(file, JSON.stringify(obj) + '\n');
      return true;
    } catch (e) {
      log('  ⚠ 写入对局记录失败：', e.message);
      return false;
    }
  }

  // ── 云桥（公共 MQTT）──
  // 服务端自己有一对长期密钥：公钥公布在（命名空间下的）server_keys 主题，浏览器用它加密"创建房间"命令；
  // 每个房间另有一对密钥，用来解开发给该房间的命令、给快照签名。私钥只存在服务器的 .data 里。
  const serverKeys = readJson(KEYS_FILE, {});
  let keyTimer;
  const topics = cloudTopics(cfg.cloudNamespace);
  const bus = cfg.cloudBridge ? new MqttRoomBus((online, url) => {
    if (!online || closing) return;
    log(`  ☁ 跨网云同步已连接 (${url})`);
    announceKeys();
    rooms.forEach(snapshots.publish);
  }, { urls: options.mqttUrls }) : null;
  const snapshots = createSnapshotPublisher(() => bus, topics.state);
  if (bus) {
    const had = Boolean(serverKeys.cloudKeys);
    await ensureCloudKeys(serverKeys);
    if (!had) writeAtomic(KEYS_FILE, JSON.stringify(serverKeys));
    log(`  ☁ 服务端签名公钥指纹：${await keyFingerprint(serverKeys.cloudKeys.sign.pub)}（单文件版链接加 #s=<指纹> 可固定信任这台服务端）`);
    keyTimer = setInterval(announceKeys, 60e3);
    keyTimer.unref?.();
  }
  // 公布的公钥带签名与时间戳：客户端拒收未签名、被篡改或过期的公钥（见 cloud.mjs 的 verifyServerKeys）。
  function announceKeys() {
    if (!bus || !serverKeys.cloudKeys) return;
    const k = serverKeys.cloudKeys;
    const sign = pubOnly(k.sign.pub);
    signCloudPayload(k.sign.priv, { v: 7, ecdh: pubOnly(k.ecdh.pub), sign, hostKeys: { sign }, at: Date.now() })
      .then(body => { if (!closing) bus.publish(topics.serverKeys, body, true); })
      .catch(e => log('  ⚠ 公布服务端公钥失败：', e.message));
  }

  function attachSse(room, res, token, ip) {
    const { code } = room;
    const clients = sseClients.get(code) || new Set();
    sseClients.set(code, clients);
    sseByIp.set(ip, (sseByIp.get(ip) || 0) + 1);
    const client = { send, close };
    clients.add(client);
    let waiting = false;
    const hb = setInterval(() => send(true), heartbeatMs);
    res.once('close', close);
    res.once('error', destroy);

    function close() {
      if (!clients.delete(client)) return;
      clearInterval(hb);
      res.off('drain', drain);
      if (!clients.size) sseClients.delete(code);
      const left = sseByIp.get(ip) - 1;
      if (left) sseByIp.set(ip, left);
      else sseByIp.delete(ip);
      if (res.writableNeedDrain) res.destroy();
      else if (!res.writableEnded && !res.destroyed) res.end();
    }
    function destroy() {
      res.destroy();
      close();
    }
    function drain() {
      waiting = false;
      if (rooms.get(code) === room && clients.has(client)) send();
    }
    function send(ping = false) {
      if (res.writableEnded || res.destroyed) return close();
      if (res.writableLength > SSE_BUFFER_LIMIT) return destroy();
      if (waiting) return;
      if (res.writableNeedDrain) {
        // 心跳可丢弃。状态帧只标记一次，恢复可写时再生成该玩家的最新视图。
        if (!ping) {
          waiting = true;
          res.once('drain', drain);
        }
        return;
      }
      try {
        res.write(ping ? ': ping\n\n' : `data: ${JSON.stringify(sanitizeRoomForViewer(room, token))}\n\n`);
        if (res.writableLength > SSE_BUFFER_LIMIT) destroy();
      } catch { destroy(); }
    }
    send();
  }

  const isCurrent = room => !closing && rooms.get(room.code) === room;
  function broadcast(room) {
    if (!isCurrent(room)) return;
    persist(ROOMS_FILE);
    snapshots.publish(room);
    for (const client of sseClients.get(room.code) || []) client.send();
  }

  // ── 大模型的开关：每日调用上限、房间解锁码、最少真人数 ──
  function budgetOk() {
    const d = new Date().toISOString().slice(0, 10);
    if (usage.day !== d) {
      Object.assign(usage, { day: d, count: 0 });
      persist(USAGE_FILE);
    }
    return !cfg.llm.dailyLimit || usage.count < cfg.llm.dailyLimit;
  }
  function llmCall(room, messages, opts) {
    return llm.complete(messages, {
      ...opts,
      beforeSend() {
        if (!isCurrent(room)) throw new Error('房间已关闭');
        if (!budgetOk()) throw new Error('今日大模型调用次数已达上限（LLM_DAILY_LIMIT）');
        usage.count++;
        persist(USAGE_FILE);
      }
    });
  }
  const peopleIn = room => room.seats.filter(s => s.occupantType === 'human').length + (room.storyteller ? 1 : 0);
  function llmAllowed(room) {
    if (!llm || !budgetOk()) return false;
    if (room.llmUnlocked) return true;
    return !cfg.llm.roomCode && peopleIn(room) >= cfg.llm.minHumans;
  }
  function refreshLlm(room) {
    const ok = llmAllowed(room);
    room.llm = llmInfo ? { ...llmInfo, enabled: ok, locked: Boolean(cfg.llm.roomCode) } : null;
    room.llmPaused = !ok;
    room.advisor = ok && cfg.llm.mode === 'decide' ? 'llm' : null;
    // 大模型不可用时，挂起中的大模型裁定退回统计推荐。
    if (!room.advisor && room.stPending?.awaiting === 'advisor') {
      applyAdvisorResult(room, { pendingId: room.stPending.id, error: '大模型当前不可用' });
    }
  }

  function prepareRoom(room) {
    ensureRoomFields(room);
    room.nightMinMs = nightMinMs;
    refreshLlm(room);
  }

  // HTTP 与云桥共用同一份占位。生成密钥会让出执行权，期间房间号和名额都已占用。
  const codeTaken = code => rooms.has(code) || creatingRooms.has(code);
  async function createNewRoom(custom, params, token) {
    if (custom.length >= 2 && codeTaken(custom)) return { status: 409, error: `房间号 ${custom} 已被占用` };
    if (rooms.size + creatingRooms.size >= cfg.maxRooms) return { status: 503, error: '服务器房间已满，请稍后再试' };
    let code = custom;
    if (code.length < 2) {
      do { code = randomCode(6); } while (codeTaken(code));
    }
    creatingRooms.add(code);
    try {
      const room = createRoomState({ code, hostName: params.name, hostToken: token, fillBots: params.fillBots !== false, seatCount: params.seatCount, allowPresets: cfg.enablePresets });
      await addRoom(room);
      if (closing) return { status: 503, error: '服务端正在关闭' };
      return { room };
    } finally {
      creatingRooms.delete(code);
    }
  }

  async function addRoom(room) {
    prepareRoom(room);
    if (bus) await ensureCloudKeys(room);
    if (closing) return;
    rooms.set(room.code, room);
    if (bus && !cmdSubs.has(room.code)) {
      const code = room.code;
      cmdSubs.set(code, bus.subscribe(topics.cmd(code), pkt => onCloudPacket(pkt, code)));
    }
    broadcast(room);
    scheduleDawn(room);
    llmTick(room);
  }

  // 引擎里的定时事项（夜晚最短时长、守鸦人选人超时）：到点由这里推进。每次状态变化后按最新的到点时刻重排。
  function scheduleDawn(room) {
    const at = nextTimerAt(room);
    const cur = dawnTimers.get(room.code);
    if (cur && cur.at === at) return;
    if (cur) clearTimeout(cur.t);
    dawnTimers.delete(room.code);
    if (at == null) return;
    const t = setTimeout(() => {
      dawnTimers.delete(room.code);
      if (!isCurrent(room)) return;
      const before = { phase: room.phase, day: room.day };
      if (runTimers(room)) afterChange(room, before);
      else scheduleDawn(room);
    }, Math.max(0, at - clockNow()) + 20);
    t.unref?.();
    dawnTimers.set(room.code, { t, at });
  }

  // ── 玩家档案：开局前把服务端累积的历史注入房间，终局后写回 ──
  function injectProfiles(room) {
    room.playerHistory = room.playerHistory || {};
    for (const s of room.seats) {
      if (s.occupantType !== 'human' || !s.profileId) continue;
      const p = profiles.get(`pf_${s.profileId}`);
      if (p) {
        const { updatedAt, ...history } = p;
        room.playerHistory[`pf_${s.profileId}`] = structuredClone(history);
      }
    }
  }
  function saveProfiles(room) {
    for (const s of room.seats) {
      const k = `pf_${s.profileId}`;
      if (s.occupantType !== 'human' || !s.profileId || !room.playerHistory?.[k]) continue;
      profiles.delete(k);
      profiles.set(k, { ...structuredClone(room.playerHistory[k]), updatedAt: clockNow() });
      trimProfiles();
      persist(PROFILES_FILE);
    }
  }

  // 只有够格的对局才进入记录：真人太少（主要是 AI 在玩）、太短或用了测试预设的局会污染校准数据。
  function recordable(rec) {
    return rec.humans >= cfg.recordMinHumans && (rec.durationMin ?? 0) >= cfg.recordMinMinutes && !rec.presetLocks;
  }

  // 一局只记账一次。标记写在房间上（随 rooms.json 持久化），服务端重启后不会重复写记录、也不会漏收问卷；
  // 写盘失败的记录只在重启后重试，弱引用不延长房间寿命。
  function afterChange(room, before) {
    if (!isCurrent(room)) return;
    if (room.phase === 'end' && room.recordId && !room.recordWritten && attemptedRecords.get(room) !== room.recordId) {
      attemptedRecords.set(room, room.recordId);
      const rec = buildGameRecord(room);
      rec.seats.forEach(s => { s.profileId = anonId(s.profileId); });
      // 玩家档案（历史胜率、身份轮换）也只从够格的对局累积：测试预设局、单人带 AI 秒退的局不算。
      if (recordable(rec)) {
        // 写盘成功才算记过账：失败时重启后还会再试一次（结束时间取终局时刻，不受停机影响）。
        if (appendRecord(rec)) {
          room.recordWritten = true;
          room.recordKept = true;
        }
        saveProfiles(room);
      } else {
        room.recordWritten = true;
      }
      if (llm && cfg.llm.summary && before.phase !== 'end' && llmAllowed(room)) llmSummary(room);
    }
    if (llm && cfg.llm.narration && before.phase === 'night' && room.phase === 'day' && llmAllowed(room)) llmNarrate(room);
    refreshLlm(room);
    broadcast(room);
    scheduleDawn(room);
    llmTick(room);
  }

  // 房间计数跨通道共享。HTTP 另按 IP 累计，云桥没有 IP，另按房主令牌累计。
  function unlockLlm(room, body, token, ip) {
    if (room.hostToken !== token) throw new Error('只有房主可以解锁大模型');
    if (!cfg.llm.roomCode) throw new Error('本站未设置大模型解锁码');
    const now = Date.now();
    const keys = [room.code, ip == null ? `cloud:${token}` : `ip:${ip}`];
    const recent = k => (unlockTries.get(k) || []).filter(t => now - t < 10 * 60e3);
    if (keys.some(k => recent(k).length >= 5)) throw new Error('尝试次数过多，请 10 分钟后再试');
    // 云命令的 code 已用于房间号，不能把它当成解锁码。
    const entered = ip == null ? body.unlockCode : body.code;
    if (!safeEqual(String(entered || ''), cfg.llm.roomCode)) {
      for (const k of keys) rememberAttempt(unlockTries, k, [...recent(k), now]);
      throw new Error('解锁码错误');
    }
    room.llmUnlocked = true;
    room.updatedAt = clockNow();
  }

  function runAction(room, action, body, token, ip) {
    const before = { phase: room.phase, day: room.day, feedback: JSON.stringify(room.feedback || {}) };
    if (action === 'llm_unlock') unlockLlm(room, body, token, ip);
    else {
      if (action === 'start' || (action === 'advance' && room.phase === 'end')) injectProfiles(room);
      applyAction(room, action, body, token);
    }
    if (action === 'feedback' && room.recordKept && JSON.stringify(room.feedback) !== before.feedback) {
      const key = Object.entries(room.feedback).sort((a, b) => b[1].at - a[1].at)[0];
      if (key) appendRecord({ type: 'feedback', recordId: room.recordId, ...key[1] });
    }
    afterChange(room, before);
  }

  // ── 大模型 ──
  // 梦殒春宵白天私下请求的大模型任务（艺术家翻译、博学者提议）：时限是任务的 deadline，超时、出错、预算用尽都退回模板。
  function llmTaskTick(room) {
    for (const task of llmTasksOf(room)) {
      if (inflight.has(task)) continue;
      const left = task.deadline - Date.now();
      if (left <= 200) continue; // 引擎的定时器会在 deadline 退回模板
      if (room.advisor !== 'llm' || !llmAllowed(room)) {
        const before = { phase: room.phase, day: room.day };
        if (applyLlmTaskResult(room, { id: task.id, error: '大模型当前不可用' })) afterChange(room, before);
        continue;
      }
      inflight.add(task);
      Promise.resolve()
        .then(() => llmCall(room, buildLlmTaskMessages(room, task), { json: true, maxTokens: 400, temperature: 0.2, deadline: task.deadline }))
        .then(text => parseLlmTask(text, room, task))
        .then(r => r, e => ({ error: e.message }))
        .then(r => {
          inflight.delete(task);
          if (!isCurrent(room)) return;
          if (r.error) log(`  ⚠ 大模型任务失败（房间 ${room.code}，${task.kind}）：${r.error}`);
          const before = { phase: room.phase, day: room.day };
          if (applyLlmTaskResult(room, { id: task.id, result: r.result, error: r.error })) afterChange(room, before);
        });
    }
  }

  function llmTick(room) {
    if (llm) llmTaskTick(room);
    const p = room.stPending;
    if (!llm || !p || p.manualOnly || p.advice || inflight.has(p)) return;
    const decide = p.awaiting === 'advisor';
    if (!decide && p.awaiting !== 'storyteller') return;
    if (!llmAllowed(room)) {
      if (!decide) return;
      const before = { phase: room.phase, day: room.day };
      applyAdvisorResult(room, { pendingId: p.id, error: '大模型当前不可用' });
      return afterChange(room, before);
    }
    if (decide && room.night && (room.night.llmMs || 0) > cfg.llm.nightBudgetMs) {
      const before = { phase: room.phase, day: room.day };
      applyAdvisorResult(room, { pendingId: p.id, error: '本夜大模型用时超出预算' });
      return afterChange(room, before);
    }
    inflight.add(p);
    const t0 = Date.now();
    const messages = buildDecisionMessages(room, p, { decide, analysis: analyzeRoom(room) });
    // 白天的私下回复有固定的回复时刻（readyAt）：大模型的时限不超过它，迟到的建议由引擎按统计推荐处理。
    llmCall(room, messages, { json: true, maxTokens: 200, temperature: 0.3, deadline: decide ? p.readyAt : null })
      .then(text => parseDecision(text, p, { decide }))
      .then(r => r, e => ({ error: e.message }))
      .then(r => {
        inflight.delete(p);
        if (!isCurrent(room)) return;
        if (room.night) room.night.llmMs = (room.night.llmMs || 0) + (Date.now() - t0);
        if (r.error) log(`  ⚠ 大模型裁定失败（房间 ${room.code}）：${r.error}`);
        const before = { phase: room.phase, day: room.day };
        if (applyAdvisorResult(room, { pendingId: p.id, model: cfg.llm.model, ...r })) afterChange(room, before);
      });
  }

  // 旁白与终局讲述只发座位号，不发昵称。
  function llmNarrate(room) {
    const deaths = (room.ledger || []).filter(e => e.t === 'death' && e.cause === 'night' && e.day === room.day).map(e => `${e.seat + 1}号`);
    const ex = (room.ledger || []).find(e => e.t === 'death' && e.cause === 'exec' && e.day === room.day - 1);
    const facts = { day: room.day, deaths, executed: ex ? `${ex.seat + 1}号` : null, alive: room.seats.filter(s => s.alive).length };
    const day = room.day;
    llmCall(room, buildNarrationMessages(facts), { maxTokens: 150, temperature: 0.9 })
      .then(text => {
        if (!isCurrent(room) || !text || room.day !== day || room.phase === 'end') return;
        addLog(room, `🕯 ${text.slice(0, 120)}`);
        broadcast(room);
      })
      .catch(e => log(`  ⚠ 大模型旁白失败：${e.message}`));
  }

  function llmSummary(room) {
    const id = room.recordId;
    llmCall(room, buildSummaryMessages(room), { maxTokens: 700, temperature: 0.8, timeoutMs: Math.max(cfg.llm.timeoutMs, 20000) })
      .then(text => {
        if (!isCurrent(room) || !text || room.recordId !== id || !room.review) return;
        room.review.story = text.slice(0, 1200);
        room.updatedAt = clockNow();
        broadcast(room);
      })
      .catch(e => log(`  ⚠ 大模型终局讲述失败：${e.message}`));
  }

  // ── 云命令：只接受用服务端/房间公钥加密、两分钟内的命令；同一命令号只执行一次 ──
  const limitCloud = rateLimiter(240, 60e3);
  // 云桥建房的全站总上限：云命令没有 IP 可分，令牌又可以随意编造，只按令牌计挡不住批量建房。
  const limitCloudCreate = rateLimiter(30, 60e3);
  async function onCloudPacket(pkt, code = '') {
    const holder = code ? rooms.get(code) : serverKeys;
    const priv = holder?.cloudKeys?.ecdh?.priv;
    if (!priv) return;
    const cmd = await openCommand(priv, pkt);
    if (closing || (code && rooms.get(code) !== holder)) return;
    if (!cmd?.action || !cmd.playerToken || !acceptCloudCommand(cmd)) return;
    const token = String(cmd.playerToken);
    if (!limitCloud(token)) return;
    if (!code) {
      if (cmd.action !== 'create') return;
      if (!limitCloudCreate('global')) return;
      const c = String(cmd.code || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 10);
      if (c.length < 2) return;
      const { room } = await createNewRoom(c, cmd, token);
      if (!room) return;
      if (cmd.profileId) try { runAction(room, 'join', { name: cmd.name, profileId: cmd.profileId }, token); } catch {}
      return;
    }
    const room = rooms.get(code);
    if (!room || cmd.action === 'create' || String(cmd.code || code).toUpperCase() !== code) return;
    try { runAction(room, cmd.action, cmd, token); } catch {}
  }

  // 恢复已终局房间的记账状态。旧版存档没有 recordWritten / recordKept：房间是在终局记账之后才落盘的，
  // 所以一律当作已经处理过，再按记录目录里有没有这一局判断是否收问卷。
  let recordedIds = null;
  function restoreRecordFlags(r) {
    if (r.phase !== 'end' || !r.recordId) return;
    if (r.recordWritten === undefined) {
      recordedIds ||= new Set(readRecordLines(RECORD_DIR).filter(l => l.type === 'game' && l.id).map(l => l.id));
      r.recordWritten = true;
      r.recordKept = recordedIds.has(r.recordId);
    }
  }
  for (const r of Object.values(readJson(ROOMS_FILE, {}))) {
    if (!r?.code) continue;
    if ((r.updatedAt || 0) < clockNow() - ROOM_TTL_MS) {
      dirty.add(ROOMS_FILE);
      continue;
    }
    restoreRecordFlags(r);
    await addRoom(r).catch(e => log(`  ⚠ 恢复房间失败：${e.message}`));
  }
  recordedIds = null;
  // 恢复完成后才接收新建房请求，避免抢占尚未载入的房间号。
  if (bus) bus.subscribe(topics.lobby, pkt => onCloudPacket(pkt));

  // ── HTTP ──
  // 限流按"令牌 + IP"计：同一校园网/NAT 后面的多名玩家互不影响；再加一个宽松的单 IP 总上限。
  const limitCreate = rateLimiter(6, 60e3);
  const limitCreateIp = rateLimiter(30, 60e3);
  const limitAction = rateLimiter(240, 60e3);
  const limitRead = rateLimiter(600, 60e3);
  const limitIp = rateLimiter(cfg.ipLimitPerMin ?? 6000, 60e3);
  const heartbeatMs = cfg.sseHeartbeatMs ?? SSE_HEARTBEAT_MS;
  const adminFails = new Map();
  const cors = { 'Access-Control-Allow-Origin': cfg.corsOrigin, 'Access-Control-Allow-Headers': 'Content-Type, X-Player-Token, Authorization', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
  const json = (res, status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...cors });
    res.end(JSON.stringify(data));
  };
  const readBody = req => new Promise((ok, fail) => {
    // 客户端的错误带 HTTP 状态码（413 / 400），由外层按状态码返回，不算作服务器内部错误。
    const bad = (status, msg) => Object.assign(new Error(msg), { status });
    const chunks = [];
    let bytes = 0;
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };
    req.on('data', c => {
      if (settled) return;
      bytes += c.byteLength;
      if (bytes > 65536) { done(fail, bad(413, '请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      let v;
      try { v = bytes ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { return done(fail, bad(400, 'JSON 格式错误')); }
      // "null"、"[]"、"123" 都是合法 JSON，但后面按对象取字段会抛 TypeError 变成 500。
      if (!v || typeof v !== 'object' || Array.isArray(v)) return done(fail, bad(400, 'JSON 格式错误：请求体必须是对象'));
      done(ok, v);
    });
    req.on('error', err => done(fail, bad(400, err.message)));
    req.on('close', () => done(fail, bad(400, '请求中断')));
  });
  const clientIp = req => clientIpOf(req, cfg.trustProxy);
  // 管理口令只认 Authorization 头（不接受 URL 参数，避免落进访问日志）；同一 IP 连续输错 5 次锁 10 分钟。
  const adminCheck = (req, ip) => {
    const now = Date.now();
    const f = adminFails.get(ip) || { n: 0, until: 0 };
    if (f.until > now) return 429;
    const h = String(req.headers.authorization || '');
    if (h.startsWith('Bearer ') && safeEqual(h.slice(7), cfg.adminToken)) { adminFails.delete(ip); return 200; }
    f.n += 1;
    if (f.n >= 5) Object.assign(f, { n: 0, until: now + 10 * 60e3 });
    rememberAttempt(adminFails, ip, f);
    return 401;
  };

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
      const url = new URL(req.url || '/', 'http://x');
      const p = url.pathname;
      const ip = clientIp(req);
      // HTTP 请求的玩家令牌只认请求头；请求体里的 playerToken 只在没有请求头时作为兼容回退（见下方房间操作）。
      const token = String(req.headers['x-player-token'] || '').slice(0, 64);

      // 健康检查在限流之前：容器 HEALTHCHECK、反代探活和前端探测服务端都不占配额，也不会被 429。
      if (p === '/health' || p === '/api/health') return json(res, 200, {
        ok: true, rooms: rooms.size, llm: Boolean(llm), cloudBridge: Boolean(bus), cloudConnected: Boolean(bus?.connected)
      });

      if (p.startsWith('/api/') && [...url.searchParams.keys()].some(k => SECRET_QUERY.test(k))) {
        return json(res, 400, { ok: false, error: '令牌和口令只能放在请求头里（X-Player-Token / Authorization），不接受 URL 参数' });
      }

      if (p.startsWith('/api/admin/')) {
        if (!cfg.adminToken) return json(res, 404, { ok: false, error: '未启用管理接口（设置 ADMIN_PASSWORD 后开启）' });
        const st = adminCheck(req, ip);
        if (st === 429) return json(res, 429, { ok: false, error: '口令错误次数过多，请 10 分钟后再试' });
        if (st !== 200) return json(res, 401, { ok: false, error: '管理口令错误' });
        if (p === '/api/admin/records') {
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Content-Disposition': 'attachment; filename="midnight-town-records.jsonl"', 'Cache-Control': 'no-store' });
          await pipeline(recordChunks(RECORD_DIR), res);
          return;
        }
        if (p === '/api/admin/stats') return json(res, 200, { ok: true, stats: summarizeGames(joinRecords(readRecordLines(RECORD_DIR))), llmUsage: llm ? { ...usage, limit: cfg.llm.dailyLimit } : null });
        return json(res, 404, { ok: false, error: '未知管理接口' });
      }

      if (p.startsWith('/api/') && !limitIp(ip)) return json(res, 429, { ok: false, error: '请求过于频繁，请稍后再试' });

      if (p === '/api/rooms' && req.method === 'POST') {
        const b = await readBody(req);
        const pt = token || String(b.playerToken || '').slice(0, 64) || secureCode(16);
        if (!limitCreateIp(ip) || !limitCreate(`${ip}|${pt}`)) return json(res, 429, { ok: false, error: '创建房间过于频繁，请稍后再试' });
        const custom = String(b.customCode || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 10);
        const { room, status, error } = await createNewRoom(custom, b, pt);
        if (!room) return json(res, status, { ok: false, error });
        if (b.profileId) runAction(room, 'join', { name: b.name, profileId: b.profileId }, pt);
        return json(res, 200, { ok: true, room: sanitizeRoomForViewer(room, pt) });
      }

      const m = p.match(/^\/api\/rooms\/([A-Za-z0-9_-]{2,10})(\/events)?$/);
      if (m) {
        if (m[2] ? req.method !== 'GET' : req.method !== 'GET' && req.method !== 'POST') {
          res.setHeader('Allow', m[2] ? 'GET' : 'GET, POST');
          return json(res, 405, { ok: false, error: `不支持的请求方法：${req.method}` });
        }
        const code = m[1].toUpperCase();
        const room = rooms.get(code);
        if (req.method === 'POST') {
          // 限流键与实际执行操作的令牌一致：只换请求头、请求体里固定一个令牌，绕不过同一令牌的限流。
          const b = await readBody(req);
          const pt = token || String(b.playerToken || '').slice(0, 64);
          if (!limitAction(`${ip}|${pt}`)) return json(res, 429, { ok: false, error: '请求过于频繁，请稍后再试' });
          if (!room || !isCurrent(room)) return json(res, 404, { ok: false, error: `未找到房间 ${code}` });
          try {
            runAction(room, b.action, b, pt, ip);
            return json(res, 200, { ok: true, room: sanitizeRoomForViewer(room, pt) });
          } catch (e) {
            return json(res, 400, { ok: false, error: e.message || '操作失败' });
          }
        }
        if (!limitRead(`${ip}|${token}`)) return json(res, 429, { ok: false, error: '请求过于频繁，请稍后再试' });
        if (!room) return json(res, 404, { ok: false, error: `未找到房间 ${code}` });
        if (m[2]) {
          if ((sseByIp.get(ip) || 0) >= 60) return json(res, 429, { ok: false, error: '连接数过多' });
          // no-transform：Cloudflare 与 Caddy 的 encode 都不会压缩/缓冲这条流；X-Accel-Buffering 给 Nginx 类反代。
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', ...cors });
          return attachSse(room, res, token, ip);
        }
        return json(res, 200, { ok: true, room: sanitizeRoomForViewer(room, token) });
      }

      if (p.startsWith('/api/')) return json(res, 404, { ok: false, error: '未知接口' });

      const shared = sharedModuleFile(p);
      const file = shared || path.resolve(cfg.distDir, '.' + (p === '/' ? '/index.html' : p));
      const ok = (shared || file.startsWith(cfg.distDir + path.sep)) && fs.existsSync(file) && fs.statSync(file).isFile();
      const f = ok ? file : path.join(cfg.distDir, 'index.html');
      res.writeHead(200, {
        'Content-Type': `${MIME[path.extname(f)] || 'application/octet-stream'}; charset=utf-8`,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        ...(path.extname(f) === '.html' ? { 'Content-Security-Policy': CSP } : {})
      });
      fs.createReadStream(f).pipe(res);
    } catch (e) {
      if (res.headersSent) return res.end(); // 流式响应写到一半出错：只能结束连接
      if (e.status) return json(res, e.status, { ok: false, error: e.message });
      // 其余错误仍按原样返回提示文字（开房时的校验错误也走这里），同时在服务端日志里留下堆栈便于排查。
      log('  ⚠ 请求处理出错：', req.method, String(req.url || '').split('?')[0], e?.stack || e);
      json(res, 500, { ok: false, error: e.message });
    }
  });

  function stopRoomServices() {
    closing = true;
    clearInterval(keyTimer);
    for (const code of rooms.keys()) snapshots.evict(code);
    bus?.close();
    for (const x of dawnTimers.values()) clearTimeout(x.t);
    dawnTimers.clear();
    for (const set of sseClients.values()) for (const client of set) client.close();
  }

  // 监听失败也要释放恢复存档时已经启动的云桥与定时器。
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.port, cfg.host, () => { server.off('error', reject); resolve(); });
  }).catch(e => { stopRoomServices(); throw e; });
  const port = server.address().port;
  restoring = false;
  scheduleSave();
  // 即使整站没有新的写入，过期房间也要释放订阅、计时器和连接。
  const sweepTimer = setInterval(() => {
    expireRooms();
    const cutoff = Date.now() - 10 * 60e3;
    for (const [key, times] of unlockTries) if (times.at(-1) <= cutoff) unlockTries.delete(key);
    scheduleSave();
  }, 60e3);
  sweepTimer.unref();
  let shutdown;
  async function close() {
    clearTimeout(saveTimer);
    clearInterval(sweepTimer);
    const stopped = new Promise(resolve => server.close(resolve));
    stopRoomServices();
    server.closeAllConnections?.();
    // 等在途改名结束再同步保存，避免旧快照覆盖关服前的最后一次变更。
    await Promise.all([stopped, flushing]);
    flushSync();
  }
  return {
    server,
    port,
    rooms,
    config: cfg,
    close: () => shutdown ??= close()
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { errors, warnings } = validateConfig(configFromEnv());
  // 正常启动时 createAppServer 会在关闭云桥时打印命名空间警告。
  for (const w of warnings) if (errors.length || w !== CLOUD_NAMESPACE_WARNING) console.warn(`  ⚠ ${w}`);
  if (errors.length) {
    for (const e of errors) console.error(`  ✖ ${e}`);
    console.error('配置有误，服务端未启动（全部配置项见 .env.example）');
    process.exit(1);
  }
  let app;
  try {
    app = await createAppServer();
  } catch (e) {
    const hint = e.code === 'EADDRINUSE' ? `端口已被占用，请换一个 PORT 或先停掉占用它的进程（${e.message}）`
      : e.code === 'EACCES' ? `没有权限监听该端口（${e.message}）；1024 以下的端口需要管理员权限，建议用 3000 并由反向代理转发`
      : e.message;
    console.error(`  ✖ 启动失败：${hint}`);
    process.exit(1);
  }
  const c = app.config;
  console.log(`\n♜ 午夜镇 · 血染钟楼 联机服务端已启动\n  ➜ 本机: http://localhost:${app.port}`);
  if (c.host === '0.0.0.0') for (const n of Object.values(os.networkInterfaces()).flat()) if (n?.family === 'IPv4' && !n.internal) console.log(`  ➜ 内网: http://${n.address}:${app.port}`);
  const gate = c.llm.roomCode ? '需房间解锁码' : `至少 ${c.llm.minHumans} 名真人`;
  console.log(`  ➜ 大模型：${c.llm.enabled ? `${c.llm.model}（${c.llm.mode === 'decide' ? '无真人说书人时代为裁定' : '仅给真人说书人建议'}；${gate}；每日上限 ${c.llm.dailyLimit || '不限'} 次）` : '未配置'}`);
  console.log(`  ➜ 跨网云桥：${c.cloudBridge ? `开启（命名空间 ${c.cloudNamespace}）` : '关闭'} · 对局记录：${c.recordGames ? `${path.join(c.dataDir, 'records')}（≥${c.recordMinHumans} 名真人、≥${c.recordMinMinutes} 分钟）` : '关闭'} · 管理接口：${c.adminToken ? '开启' : '关闭'}`);
  console.log(`  ➜ 数据目录：${c.dataDir} · 反代真实 IP（TRUST_PROXY）：${c.trustProxy ? '开启（CF-Connecting-IP → X-Real-IP → X-Forwarded-For）' : '关闭'}`);
  if (c.enablePresets) console.log('  ➜ 测试预设房间号（IMP001 等）：开启');
  const stop = async () => { await app.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
