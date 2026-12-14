// 跨网云同步：把房间状态经公共 MQTT 服务器中转，供没有服务端可达时联机使用。
//
// 安全模型（公共主题任何人都能订阅和发布）：
//   · 机密性：每名玩家的身份、私密信息、私聊与夜间是否完成都放在按该玩家令牌派生的 AES-GCM 密钥加密的包里，
//     所有座位的包补齐到相同长度；公开日志里没有任何私密日志的痕迹。说书人的魔典同理。令牌从不明文出现在公共主题上。
//   · 命令：客户端发给房主的命令用房主公布的 ECDH 公钥做一次性密钥协商后加密（含令牌与时间戳），
//     旁听者拿不到令牌，也无法篡改；房主按命令编号去重、拒绝过期命令以防重放。
//     发令前必须先验签快照并核对已信任的指纹（sealCommandForSnapshot），令牌绝不加密给未经确认的公钥。
//   · 完整性：快照由房主的 ECDSA 密钥签名。客户端首次见到某房间时记下房主公钥指纹（或从邀请链接
//     的 #h= 片段预先得知），之后指纹不符的快照一律拒收，防止有人伪造公开状态。
//     服务端公布的公钥（server_keys）同样带签名与时间戳，可用 #s= 片段固定服务端指纹。
// 需要 WebCrypto（HTTPS、localhost 或直接打开本地文件）。

import { poisonedSeat } from './core.mjs';
import {
  getApparentRole, getNightRequiredCount, buildNightPromptForRole, buildStorytellerView, publicLogFields, randomCode, isGamePrivateLog, wakePrompt,
  redHerringSeat, stPoisonSeat, protectedSeat, masterOf, editionViewerExtras, grimoireReminders, roleDef, editionOf, DEFAULT_EDITION, hasAbility, nightPendingCount, alignOf, frozenSelfOf
} from './engine.mjs';

// 角色的 [名称, 类别名, 能力, 图标, 默认阵营]（与 ROLES 的格式相同，包含所有剧本的角色）。
const roleMetaOf = k => {
  const d = k ? roleDef(k) : null;
  return d ? [d.name, d.teamName, d.ability, d.icon, d.align] : null;
};

// ── 解码时的类型收敛 ──
// 签名只证明快照出自房主，房主本人也可能不怀好意。数字、座位号、角色键这类字段在页面上会直接拼进 HTML，
// 解码时先收敛成引擎会产生的类型：不认识的角色键当作未知，不是合法下标的座位号当作没有，非数字当作 0。
const cloudNum = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const cloudOptNum = v => (v == null ? null : cloudNum(v));
const cloudSeatOf = (v, n) => (Number.isInteger(v) && v >= 0 && v < n ? v : null);
const cloudSeatList = (xs, n) => (Array.isArray(xs) ? xs.filter(x => cloudSeatOf(x, n) != null) : []);
const cloudRoleKey = k => (typeof k === 'string' && roleMetaOf(k) ? k : null);
const cloudItems = xs => (Array.isArray(xs) ? xs.filter(x => x && typeof x === 'object') : []);

function cloudRosterEntry(p, n) {
  if (!p || typeof p !== 'object') return null;
  const role = cloudRoleKey(p.role) || '';
  return {
    ...p,
    seat: cloudSeatOf(p.seat, n) ?? 0,
    name: String(p.name ?? ''),
    role,
    roleName: String(p.roleName ?? ''),
    // 图标按本地角色表取（与 rules/review.mjs 相同），不用快照里的字符串。
    roleSymbol: role ? roleMetaOf(role)[3] ?? '✧' : '✧',
    align: p.align === 'evil' ? 'evil' : 'good',
    alive: Boolean(p.alive),
    score: cloudNum(p.score),
    title: String(p.title ?? ''),
    highlights: Array.isArray(p.highlights) ? p.highlights.map(h => String(h)) : []
  };
}

function cloudReview(rv, n) {
  if (!rv || typeof rv !== 'object') return null;
  return {
    ...rv,
    mvp: cloudRosterEntry(rv.mvp, n),
    roster: cloudItems(rv.roster).map(p => cloudRosterEntry(p, n)),
    timeline: cloudItems(rv.timeline).map(l => ({ ...l, day: cloudNum(l.day) })),
    decisions: cloudItems(rv.decisions).map(d => ({ ...d, day: cloudNum(d.day), pAfter: cloudOptNum(d.pAfter) }))
  };
}

function cloudBlock(b, n) {
  if (!b || typeof b !== 'object') return null;
  return {
    seat: cloudSeatOf(b.seat, n),
    votes: cloudNum(b.votes),
    tied: Boolean(b.tied),
    ...(b.mad ? { mad: true, why: String(b.why ?? ''), replaced: cloudSeatOf(b.replaced, n) } : {})
  };
}

// 本人包里的额外字段：呆瓜的截止时刻会拼进 data-deadline 属性。
function cloudExtras(x) {
  if (!x || typeof x !== 'object') return null;
  return x.klutz && typeof x.klutz === 'object' ? { ...x, klutz: { ...x.klutz, deadline: cloudOptNum(x.klutz.deadline) } } : x;
}

const SNAPSHOT_VERSION = 7;
const COMMAND_MAX_AGE_MS = 120000;
const te = new TextEncoder();
const td = new TextDecoder();
const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' };

export function cloudCryptoAvailable() {
  return Boolean(globalThis.crypto?.subtle);
}

function subtle() {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error('当前页面不是安全上下文（需 HTTPS、localhost 或直接打开本地文件），无法使用跨网云同步');
  return s;
}

function toB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function fromB64(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const urlSafe = s => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const KEY_CACHE = new Map();
const FP_CACHE = new Map();
function remember(map, k, v) {
  map.set(k, v);
  if (map.size > 500) map.delete(map.keys().next().value);
  return v;
}

function keyFor(token) {
  return KEY_CACHE.get(token) || remember(KEY_CACHE, token,
    subtle().digest('SHA-256', te.encode(`mt_key_v5:${token}`))
      .then(raw => subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])));
}

/** 公开的玩家指纹：SHA-256 截断 96 位，URL 安全的 base64。 */
export function tokenFingerprint(token) {
  if (!token) return Promise.resolve('');
  return FP_CACHE.get(token) || remember(FP_CACHE, token,
    subtle().digest('SHA-256', te.encode(`mt_fp_v5:${token}`))
      .then(h => urlSafe(toB64(new Uint8Array(h).slice(0, 12)))));
}

async function aesSeal(key, plain) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, te.encode(String(plain))));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return toB64(out);
}

async function aesOpen(key, b64) {
  const raw = fromB64(b64);
  return td.decode(await subtle().decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, key, raw.slice(12)));
}

export async function sealText(plainText, token) {
  if (plainText == null || plainText === '' || !token) return '';
  return aesSeal(await keyFor(token), plainText);
}

export async function unsealText(cipherB64, token) {
  if (!cipherB64 || !token) return null;
  try {
    return await aesOpen(await keyFor(token), cipherB64);
  } catch {
    return null;
  }
}

const parseJson = s => {
  try {
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
};

// ───────────────────────── 房主密钥：命令加密（ECDH）与快照签名（ECDSA） ─────────────────────────

/** 为房间（或服务端自身）生成长期密钥对，结果写入 holder.cloudKeys（只保存在房主一侧，永不外发私钥）。 */
export async function ensureCloudKeys(holder) {
  if (holder.cloudKeys?.ecdh?.priv && holder.cloudKeys?.sign?.priv) return holder.cloudKeys;
  const s = subtle();
  const [dh, sg] = await Promise.all([
    s.generateKey(ECDH, true, ['deriveKey']),
    s.generateKey(ECDSA, true, ['sign', 'verify'])
  ]);
  const jwk = k => s.exportKey('jwk', k);
  holder.cloudKeys = {
    ecdh: { pub: await jwk(dh.publicKey), priv: await jwk(dh.privateKey) },
    sign: { pub: await jwk(sg.publicKey), priv: await jwk(sg.privateKey) }
  };
  return holder.cloudKeys;
}

const pubOnly = jwk => ({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y });

/** 公钥指纹（用于邀请链接 #h= 与首次信任固定）。 */
export async function keyFingerprint(jwk) {
  if (!jwk?.x || !jwk?.y) return '';
  const h = new Uint8Array(await subtle().digest('SHA-256', te.encode(`${jwk.crv}:${jwk.x}:${jwk.y}`)));
  return urlSafe(toB64(h.slice(0, 12)));
}

const IMPORT_CACHE = new Map();
function importKey(jwk, algo, usages) {
  const k = `${algo.name}:${usages.join(',')}:${jwk.x}:${jwk.y}:${jwk.d ? 'p' : ''}`;
  return IMPORT_CACHE.get(k) || remember(IMPORT_CACHE, k, subtle().importKey('jwk', jwk, algo, false, usages));
}

/** 客户端：把命令加密给房主（一次性 ECDH 密钥协商 + AES-GCM）。 */
export async function sealCommand(hostEcdhPub, cmd) {
  if (!hostEcdhPub?.x) throw new Error('尚未收到房主的公钥，请稍候重试');
  const s = subtle();
  const eph = await s.generateKey(ECDH, true, ['deriveKey']);
  const hostKey = await importKey(pubOnly(hostEcdhPub), ECDH, []);
  const aes = await s.deriveKey({ name: 'ECDH', public: hostKey }, eph.privateKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const cid = urlSafe(toB64(globalThis.crypto.getRandomValues(new Uint8Array(9))));
  return { v: SNAPSHOT_VERSION, cid, epk: pubOnly(await s.exportKey('jwk', eph.publicKey)), box: await aesSeal(aes, JSON.stringify({ ...cmd, cid, ts: Date.now() })) };
}

function cloudCommandInWindow(ts, now) {
  return Number.isSafeInteger(ts) && Math.abs(now - ts) <= COMMAND_MAX_AGE_MS;
}

// 解密成功后、执行前调用。保留到命令自身失效（发送方时钟可能稍快），满额时不挤掉有效编号。
export function createCloudCommandFilter({ storage, now = Date.now } = {}) {
  const seen = new Map();
  const prefix = 'mt-cloud-cmd:';
  const limit = 50000;
  let earliest = Infinity;
  function remember(cid, ts) {
    seen.set(cid, ts);
    earliest = Math.min(earliest, ts + COMMAND_MAX_AGE_MS);
  }
  // 浏览器房主刷新时恢复。每次只写一个编号，不重复序列化整张表。
  if (storage) {
    const at = now();
    try {
      for (let i = storage.length - 1; i >= 0; i--) {
        const key = storage.key(i);
        if (!key?.startsWith(prefix)) continue;
        const ts = Number(storage.getItem(key));
        if (cloudCommandInWindow(ts, at)) remember(key.slice(prefix.length), ts);
        else storage.removeItem(key);
      }
    } catch { /* 存储受限时仍在内存中去重 */ }
  }
  return ({ cid, ts }) => {
    const at = now();
    if (!cid || typeof cid !== 'string' || !cloudCommandInWindow(ts, at)) return false;
    if (at > earliest) {
      // 时间戳不一定按到达顺序递增，不能只检查队首。
      earliest = Infinity;
      for (const [id, sent] of seen) {
        const expires = sent + COMMAND_MAX_AGE_MS;
        if (at > expires) {
          seen.delete(id);
          try { storage?.removeItem(prefix + id); } catch {}
        } else earliest = Math.min(earliest, expires);
      }
    }
    if (seen.has(cid) || seen.size >= limit) return false;
    remember(cid, ts);
    try { storage?.setItem(prefix + cid, String(ts)); } catch {}
    return true;
  };
}

/** 房主：解开命令。返回 null 表示无法解密、格式错误或已过期。 */
export async function openCommand(hostEcdhPriv, packet) {
  try {
    if (!packet?.epk || !packet.box) return null;
    const s = subtle();
    const priv = await importKey(hostEcdhPriv, ECDH, ['deriveKey']);
    const epk = await s.importKey('jwk', pubOnly(packet.epk), ECDH, false, []);
    const aes = await s.deriveKey({ name: 'ECDH', public: epk }, priv, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const cmd = JSON.parse(await aesOpen(aes, packet.box));
    if (!cmd || cmd.cid !== packet.cid || !cloudCommandInWindow(cmd.ts, Date.now())) return null;
    return cmd;
  } catch {
    return null;
  }
}

async function signSnapshot(signPriv, body) {
  const key = await importKey(signPriv, ECDSA, ['sign']);
  const sig = await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(JSON.stringify(body)));
  return toB64(new Uint8Array(sig));
}

/** 校验快照签名，返回房主签名公钥指纹；签名无效返回空串。 */
export async function verifySnapshot(snap) {
  try {
    const { sig, ...body } = snap || {};
    const pub = body.hostKeys?.sign;
    if (!sig || !pub) return '';
    const key = await importKey(pubOnly(pub), ECDSA, ['verify']);
    const ok = await subtle().verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromB64(sig), te.encode(JSON.stringify(body)));
    return ok ? keyFingerprint(pub) : '';
  } catch {
    return '';
  }
}

/** 校验签名并核对已信任的指纹（pin 为空表示首次见到）。返回签名公钥指纹；签名无效或与 pin 不符时返回空串。 */
export async function verifyPinnedSnapshot(snap, pin = '') {
  const fp = await verifySnapshot(snap);
  return fp && (!pin || pin === fp) ? fp : '';
}

/** 给公开载荷签名（服务端公布 server_keys 时用）。body 须带 hostKeys.sign 公钥，接收方用 verifySnapshot 校验。 */
export async function signCloudPayload(signPriv, body) {
  return { ...body, sig: await signSnapshot(signPriv, body) };
}

// 服务端每分钟重发一次公钥：超过 5 分钟没更新说明服务端已下线；时间戳比本机快 1 分钟以上的也不可信。
const SERVER_KEYS_MAX_AGE_MS = 300000;
const SERVER_KEYS_MAX_SKEW_MS = 60000;

/** 客户端：校验服务端公布的公钥（签名、时间窗、可选的固定指纹）。返回服务端签名公钥指纹；不可信时返回空串。 */
export async function verifyServerKeys(keys, pin = '', now = Date.now()) {
  if (!keys?.ecdh?.x || !Number.isFinite(keys.at)) return '';
  if (keys.at > now + SERVER_KEYS_MAX_SKEW_MS || now - keys.at >= SERVER_KEYS_MAX_AGE_MS) return '';
  return verifyPinnedSnapshot(keys, pin);
}

/**
 * 客户端：把命令加密给快照里的房主公钥。先验签快照并核对已信任的指纹，任何一项不符都拒绝：
 * 公共主题上谁都能发一份自签名、带自己 ECDH 公钥的"快照"，不验签就加密会把令牌交给对方。
 * 返回 { fp, packet }，调用方据 fp 记下（或保持）对该房间的信任。
 */
export async function sealCommandForSnapshot(snap, pin, cmd) {
  const fp = await verifyPinnedSnapshot(snap, pin);
  if (!fp || !snap.hostKeys?.ecdh?.x) throw new Error('房主签名或密钥指纹校验失败，已拒绝发送凭证');
  return { fp, packet: await sealCommand(snap.hostKeys.ecdh, cmd) };
}

// ───────────────────────── 主题 ─────────────────────────

/**
 * 公共 MQTT 上的主题名。ns（命名空间）为空时沿用默认主题，供浏览器房主模式使用；
 * 服务端云桥必须设置自己的命名空间，避免全世界的部署在同一批主题上互相覆盖。
 */
export function cloudTopics(ns = '') {
  const clean = String(ns || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
  if (!clean) {
    return { ns: '', state: c => `mt_botc_state/${c}`, cmd: c => `mt_botc_cmd/${c}`, lobby: 'mt_botc_lobby_v3', serverKeys: 'mt_botc_server_keys' };
  }
  const p = `mt_botc_ns/${clean}/`;
  return { ns: clean, state: c => `${p}state/${c}`, cmd: c => `${p}cmd/${c}`, lobby: `${p}lobby`, serverKeys: `${p}server_keys` };
}

// ───────────────────────── 快照 ─────────────────────────
// 公开部分只含公开信息。每个座位的身份、私密信息、私聊、夜间是否完成都放进按该座位令牌加密的包里，
// 所有座位的包补齐到相同长度：否则"首夜谁多收了一条信息（恶魔与爪牙的互认）""谁的包特别大（间谍的魔典）"
// 这类元数据就能直接认出邪恶阵营。

const PAD_BLOCK = 512;
const byteLen = s => te.encode(s).length;
const padTo = (s, n) => s + ' '.repeat(Math.max(0, n - byteLen(s)));
const logEntry = l => ({ ...publicLogFields(l), at: l.at ?? null });
const isPublicLog = l => l.kind !== 'private' && l.kind !== 'whisper';

// 同一房间只加密一帧，积压时只保留最新的完整状态。不同房间互不等待。
export function createSnapshotPublisher(getBus, stateTopic) {
  const active = new Map();

  async function drain(code, slot) {
    while (slot.next && active.get(code) === slot) {
      const { bus, copy } = slot.next;
      slot.next = null;
      try {
        const snap = await createCloudSnapshot(copy);
        // 房间可能在加密期间被回收，甚至已用同一房间号重新建房。
        if (active.get(code) === slot) bus.publish(stateTopic(code), snap, true);
      } catch {
        // 单帧失败不阻塞下一帧，也不影响本地对局。
      }
    }
    if (active.get(code) === slot) active.delete(code);
  }

  function publish(room) {
    if (!room.cloudKeys) return;
    const bus = getBus();
    if (!bus) return;
    const { code } = room;
    // 在首次 await 之前固定整帧，避免逐座加密期间混入下一次广播的字段。
    const next = { bus, copy: structuredClone(room) };
    const current = active.get(code);
    if (current) {
      current.next = next;
      return current.done;
    }
    const slot = { next };
    active.set(code, slot);
    slot.done = drain(code, slot);
    return slot.done;
  }

  function evict(code) {
    active.delete(code);
  }
  return { publish, evict };
}

export async function createCloudSnapshot(room) {
  const keys = room.cloudKeys;
  if (!keys?.sign?.priv) throw new Error('房间缺少云同步密钥（请先调用 ensureCloudKeys 并保存房间）');
  const revealAll = room.phase === 'end';
  const stToken = room.storyteller?.playerToken || '';
  const [hostFp, stFp] = await Promise.all([tokenFingerprint(room.hostToken), tokenFingerprint(stToken)]);
  const frozen = room.night?.aliveAtStart;

  const night = room.phase === 'night';
  const tb = editionOf(room).id === DEFAULT_EDITION;
  const mineOf = (s, i) => {
    // 暗流涌动之外的剧本：黎明前本人看到的是入夜时的自己（与服务端视图相同，见 rules/view.mjs 的 frozenSelfOf）。
    const frozenMe = frozenSelfOf(room, i);
    const appRole = frozenMe ? frozenMe.role : editionOf(room).selfIdentity?.(room, i)?.role ?? getApparentRole(s);
    const tok = s.playerToken;
    // 暗流涌动之外的剧本：本人的额外字段（夜间选择规格、呆瓜选人、疯狂要求、白天能力……），与服务端视图的 viewer 相同。
    const x = editionViewerExtras(room, i);
    return JSON.stringify({
      ...(x ? { x } : {}),
      role: appRole || null,
      masterSeat: masterOf(room, i),
      nightTargets: frozenMe?.nightTargets ?? s.nightTargets ?? [],
      nightNeed: s.alive && appRole && !room.night ? getNightRequiredCount(appRole, room.day) : 0,
      wake: room.night?.wake?.seat === i ? { role: room.night.wake.role, count: room.night.wake.count, deadline: room.night.wake.deadline } : null,
      nightDone: frozenMe?.nightDone ?? Boolean(s.nightDone),
      receivedInfo: revealAll ? (room.ledger || []).some(e => e.t === 'info' && e.seat === i) : null,
      history: room.playerHistory?.[s.profileId && s.occupantType === 'human' ? `pf_${s.profileId}` : tok] || null,
      logs: [
        // 本局的私密信息整局都带上（v1 只带最近 40 条，大局后半程会丢掉身份消息）；旧局的私密信息最多 20 条。
        ...room.logs.filter(l => l.kind === 'private' && l.seat === i && !isGamePrivateLog(room, l)).slice(-20),
        ...room.logs.filter(l => l.seat === i && isGamePrivateLog(room, l)).slice(-200),
        // 私聊只按令牌（与服务端视图相同）：换了主人的座位不会带上前任的私聊。
        ...room.logs.filter(l => l.kind === 'whisper' && tok && (l.fromToken === tok || l.toToken === tok)).slice(-30)
      ].map(logEntry)
    });
  };
  const plain = room.seats.map((s, i) => (s.playerToken ? mineOf(s, i) : ''));
  const size = Math.ceil(Math.max(PAD_BLOCK, ...plain.map(byteLen)) / PAD_BLOCK) * PAD_BLOCK;
  const seats = await Promise.all(room.seats.map(async (s, i) => ({
    index: i,
    name: s.name,
    occupantType: s.occupantType,
    fp: await tokenFingerprint(s.playerToken),
    isHostSeat: Boolean(s.playerToken && s.playerToken === room.hostToken),
    ready: s.ready,
    alive: frozen ? frozen[i] : (editionOf(room).apparentAlive?.(room, i) ?? s.alive),
    ghostVote: room.night?.seatAtStart?.[i]?.ghostVote ?? s.ghostVote,
    nightDone: night || editionOf(room).privateNightDone ? null : s.nightDone,
    dayEndReady: s.dayEndReady,
    slayerUsed: Boolean(s.slayerUsed),
    publicRole: revealAll ? s.role : null,
    publicDrunkAs: revealAll ? s.drunkAs : null,
    ...(revealAll && editionOf(room).selfIdentity ? { publicMask: editionOf(room).selfIdentity(room, i)?.role ?? null } : {}),
    // 暗流涌动之外的剧本里阵营可能与角色默认阵营不同（理发师交换角色、舞蛇人、方古跳跃）：终局时公开实际阵营。
    ...(tb ? {} : { publicAlign: revealAll ? alignOf(room, i) : null }),
    sealed: plain[i] ? await sealText(padTo(plain[i], size), s.playerToken) : ''
  })));

  const logs = room.logs.filter(isPublicLog).slice(-90).map(logEntry);

  const body = {
    v: SNAPSHOT_VERSION,
    code: room.code,
    ...(tb ? {} : { edition: { id: editionOf(room).id, name: editionOf(room).name } }),
    seatCount: room.seats.length,
    hostFp,
    hostKeys: { ecdh: pubOnly(keys.ecdh.pub), sign: pubOnly(keys.sign.pub) },
    storyteller: room.storyteller ? { name: room.storyteller.name, fp: stFp, isHost: Boolean(stToken && stToken === room.hostToken) } : null,
    sealedGrimoire: stToken
      ? await sealText(JSON.stringify({
          redHerring: redHerringSeat(room),
          poisoned: poisonedSeat(room),
          stPoison: stPoisonSeat(room),
          monkProtected: protectedSeat(room),
          bluffs: room.bluffs || [],
          view: buildStorytellerView(room),
          seats: room.seats.map((s, i) => ({
            role: s.role, drunkAs: s.drunkAs || null, masterSeat: masterOf(room, s.index), nightTargets: s.nightTargets || [], alive: s.alive, nightDone: Boolean(s.nightDone),
            ...(editionOf(room).selfIdentity ? { mask: editionOf(room).selfIdentity(room, i)?.role ?? null, ghostVote: s.ghostVote } : {}),
            ...(tb ? {} : { align: s.align ?? null, ability: s.ability || null, nightChars: s.nightChars || [], keepsAbility: Boolean(s.keepsAbility) })
          })),
          ...(tb ? {} : { reminders: grimoireReminders(room) }),
          logs: room.logs.filter(l => !isPublicLog(l)).slice(-90).map(logEntry)
        }), stToken)
      : '',
    sealedHost: await sealText(JSON.stringify({ stConfig: room.stConfig || null, joinRequests: (room.joinRequests || []).map(r => ({ id: r.id, name: r.name })) }), room.hostToken),
    phase: room.phase,
    day: room.day,
    resolving: Boolean(room.night),
    nightPending: night && !room.night ? nightPendingCount(room) : 0,
    presetLocks: room.presetLocks || 0,
    // 只放令牌指纹：申请接管的人、看过魔典的人能在自己的界面上看到对应提示。
    pendingFps: await Promise.all((room.joinRequests || []).map(r => tokenFingerprint(r.token))),
    watchFps: room.phase === 'end' ? [] : await Promise.all((room.grimoireSeen || []).filter(t => t !== stToken).map(t => tokenFingerprint(t))),
    fillBots: room.fillBots,
    nominated: room.nominated,
    nominators: room.nominators,
    voteState: room.voteState,
    onTheBlock: room.onTheBlock,
    winner: room.winner,
    review: room.review || null,
    updatedAt: room.updatedAt,
    seats,
    logs
  };
  return { ...body, sig: await signSnapshot(keys.sign.priv, body) };
}

/**
 * 解码快照。pin 为该房间已信任的房主签名公钥指纹（空串表示首次见到，由调用方记下返回的 hostKeyFp）。
 * 签名无效或指纹不符时抛错。
 */
export async function decodeCloudSnapshotForViewer(snap, viewerToken, pin = '') {
  if (snap?.v !== SNAPSHOT_VERSION) throw new Error('对方使用的是旧版本页面，请双方刷新到最新版本');
  const hostKeyFp = await verifySnapshot(snap);
  if (!hostKeyFp) throw new Error('收到一份签名无效的房间快照，已忽略');
  if (pin && pin !== hostKeyFp) throw new Error('房主密钥与之前不一致，可能有人在伪造房间，已忽略');
  const myFp = await tokenFingerprint(viewerToken);
  const mySeat = snap.seats.findIndex(s => s.occupantType === 'human' && s.fp && s.fp === myFp);
  const isHost = Boolean(myFp && snap.hostFp === myFp);
  const isStoryteller = Boolean(myFp && snap.storyteller?.fp && snap.storyteller.fp === myFp);
  const revealAll = snap.phase === 'end';
  const grimoire = isStoryteller ? parseJson(await unsealText(snap.sealedGrimoire, viewerToken)) : null;
  const hostInfo = isHost ? parseJson(await unsealText(snap.sealedHost, viewerToken)) : null;
  const stConfig = isStoryteller ? grimoire?.view?.config || null : hostInfo?.stConfig || null;
  const mine = mySeat !== -1 ? parseJson(String(await unsealText(snap.seats[mySeat].sealed, viewerToken) || '').trim()) : null;
  const n = snap.seats.length;
  const mineX = cloudExtras(mine?.x);
  const mineWake = mine?.wake && typeof mine.wake === 'object'
    ? { role: typeof mine.wake.role === 'string' ? mine.wake.role : null, count: cloudNum(mine.wake.count), deadline: cloudOptNum(mine.wake.deadline) }
    : null;

  const seats = snap.seats.map((s, i) => {
    let roleKey = revealAll ? cloudRoleKey(s.publicRole) : null;
    let drunkAs = revealAll ? cloudRoleKey(s.publicDrunkAs) : null;
    let masterSeat = null;
    let nightTargets = [];
    let alive = s.alive;
    let nightDone = s.nightDone;
    let extra = {};
    if (isStoryteller && grimoire?.seats?.[i]) {
      const g = grimoire.seats[i];
      extra = { ...(g.ability ? { ability: g.ability } : {}), ...(g.nightChars?.length ? { nightChars: g.nightChars } : {}), ...(g.keepsAbility ? { keepsAbility: true } : {}) };
      roleKey = cloudRoleKey(grimoire.seats[i].role) || roleKey;
      drunkAs = cloudRoleKey(grimoire.seats[i].drunkAs) || drunkAs;
      masterSeat = cloudSeatOf(grimoire.seats[i].masterSeat, n);
      nightTargets = cloudSeatList(grimoire.seats[i].nightTargets, n);
      if (typeof grimoire.seats[i].alive === 'boolean') alive = grimoire.seats[i].alive;
      if (typeof grimoire.seats[i].nightDone === 'boolean') nightDone = grimoire.seats[i].nightDone;
    } else if (i === mySeat && mine) {
      // 终局时本人也按公开的真实身份显示（酒鬼本人终局看到的是"酒鬼"，不是他以为的身份）。
      if (!revealAll) roleKey = cloudRoleKey(mine.role) || roleKey;
      masterSeat = cloudSeatOf(mine.masterSeat, n);
      nightTargets = cloudSeatList(mine.nightTargets, n);
      if (typeof mine.nightDone === 'boolean' && nightDone == null) nightDone = mine.nightDone;
    }
    const roleMeta = roleMetaOf(roleKey);
    const mask = cloudRoleKey(isStoryteller ? grimoire?.seats?.[i]?.mask : revealAll ? s.publicMask : null);
    const roleName = (revealAll || isStoryteller) && roleKey === 'drunk' && drunkAs && roleMetaOf(drunkAs)
      ? `酒鬼(以为是${roleMetaOf(drunkAs)[0]})`
      : roleMeta && mask ? `${roleMeta[0]}(以为是${roleMetaOf(mask)[0]})` : roleMeta ? roleMeta[0] : null;
    // 梦殒春宵里阵营会变（舞蛇人、方古跳跃，理发师交换角色时阵营不变）：说书人按魔典、本人按自己的包、终局按公开的实际阵营，其余按角色的默认阵营。
    const publicAlign = revealAll && (s.publicAlign === 'good' || s.publicAlign === 'evil') ? s.publicAlign : null;
    const align = isStoryteller && grimoire?.seats?.[i]?.align ? grimoire.seats[i].align : i === mySeat && mineX?.align ? mineX.align : publicAlign || (roleMeta ? roleMeta[4] : null);
    return {
      index: i, name: s.name, occupantType: s.occupantType, isHostSeat: s.isHostSeat, isMe: i === mySeat,
      ready: s.ready, alive, ghostVote: grimoire?.seats?.[i]?.ghostVote ?? s.ghostVote, nightDone, dayEndReady: s.dayEndReady,
      slayerUsed: Boolean(s.slayerUsed), masterSeat, role: roleKey, roleName,
      roleTeam: roleMeta ? roleMeta[1] : null, roleDesc: roleMeta ? roleMeta[2] : null,
      roleSymbol: roleMeta ? roleMeta[3] : null, roleAlign: roleMeta ? align : null, nightTargets, ...extra
    };
  });

  // 公开日志 + 自己的私密日志（说书人：全部私密日志），按创建时间合并。
  const own = isStoryteller ? grimoire?.logs || [] : mine?.logs || [];
  const logs = [...(snap.logs || []).filter(l => l.text), ...own.filter(l => l?.text)]
    .map((l, k) => [l, k])
    .sort((a, b) => (a[0].at ?? 0) - (b[0].at ?? 0) || a[1] - b[1])
    .map(x => x[0]);

  let myNightPrompt = '';
  if (snap.phase === 'night') {
    if (isStoryteller) myNightPrompt = buildNightPromptForRole(null, snap.day, true, false, true, Boolean(snap.resolving));
    else if (mySeat !== -1) myNightPrompt = mineWake ? wakePrompt({ edition: snap.edition?.id }, mineWake) : buildNightPromptForRole(cloudRoleKey(mine?.role), snap.day, seats[mySeat].alive, seats[mySeat].nightDone, false, Boolean(snap.resolving));
  }

  return {
    code: snap.code,
    ...(snap.edition ? { edition: snap.edition } : {}),
    seatCount: snap.seatCount || seats.length,
    phase: snap.phase,
    day: snap.day,
    fillBots: snap.fillBots,
    hostKeyFp,
    storyteller: snap.storyteller ? { name: snap.storyteller.name, isMe: isStoryteller, isHost: Boolean(snap.storyteller.isHost) } : null,
    grimoire: isStoryteller && grimoire
      ? { redHerring: grimoire.redHerring, poisoned: grimoire.poisoned, stPoison: grimoire.stPoison ?? null, monkProtected: grimoire.monkProtected, bluffs: grimoire.bluffs || [], ...(grimoire.reminders ? { reminders: grimoire.reminders } : {}) }
      : null,
    seats,
    logs,
    nominated: snap.nominated || [],
    nominators: snap.nominators || [],
    voteState: snap.voteState || null,
    onTheBlock: cloudBlock(snap.onTheBlock, n),
    winner: snap.winner || null,
    review: cloudReview(snap.review, n),
    presetLocks: Math.max(0, Math.floor(cloudNum(snap.presetLocks))),
    joinRequests: hostInfo?.joinRequests || [],
    myHistory: mine?.history || null,
    myFeedback: null,
    stConfig,
    storytellerView: isStoryteller ? grimoire?.view || null : null,
    updatedAt: snap.updatedAt,
    viewer: {
      seat: mySeat, isHost, isStoryteller, nightNeed: mine?.nightNeed || 0, nightPrompt: myNightPrompt, wake: mineWake,
      joinPending: Boolean(myFp && mySeat === -1 && (snap.pendingFps || []).includes(myFp)),
      nightPending: grimoire?.view?.waiting?.length ?? (snap.nightPending || 0),
      receivedInfo: mine?.receivedInfo ?? null,
      watchOnly: Boolean(myFp && !isStoryteller && (snap.watchFps || []).includes(myFp)),
      ...(mineX || {})
    }
  };
}

// ───────────────────────── 极简 MQTT over WebSocket 客户端 ─────────────────────────


function mqttEncodeLen(len) {
  const out = [];
  do {
    let b = len % 128;
    len = Math.floor(len / 128);
    if (len > 0) b |= 128;
    out.push(b);
  } while (len > 0);
  return out;
}

function mqttEncodeStr(s) {
  const b = new TextEncoder().encode(s);
  return [b.length >> 8, b.length & 0xff, ...b];
}

function mqttConnectPacket(clientId) {
  const body = [0, 4, 77, 81, 84, 84, 4, 2, 0, 60, ...mqttEncodeStr(clientId)];
  return new Uint8Array([0x10, ...mqttEncodeLen(body.length), ...body]);
}

function mqttSubPacket(pktId, topic) {
  const body = [pktId >> 8, pktId & 0xff, ...mqttEncodeStr(topic), 0];
  return new Uint8Array([0x82, ...mqttEncodeLen(body.length), ...body]);
}

function mqttPubPacket(topic, payloadStr, retain = false) {
  const t = mqttEncodeStr(topic);
  const p = new TextEncoder().encode(payloadStr);
  const body = [...t, ...p];
  return new Uint8Array([0x30 | (retain ? 1 : 0), ...mqttEncodeLen(body.length), ...body]);
}

export class MqttRoomBus {
  // urls 只供服务端测试或自建 broker 使用；浏览器端始终连公共 broker（双方必须连同一个）。
  constructor(onStatusChange = null, { urls = null } = {}) {
    this.urls = urls?.length ? urls : [
      'wss://broker-cn.emqx.io:8084/mqtt',
      'wss://broker.emqx.io:8084/mqtt'
    ];
    this.conns = new Map();
    this.subs = new Map();
    this.retainedCache = new Map();
    this.retainedTopics = new Set();
    this.outbox = [];
    this.pktId = 1;
    this.onStatusChange = onStatusChange;
    for (const url of this.urls) {
      this.connectOne(url);
    }
  }

  get connected() {
    for (const c of this.conns.values()) {
      if (c.connected) return true;
    }
    return false;
  }

  /** 断开所有连接且不再重连（服务端关闭、测试结束时调用）。 */
  close() {
    this.closed = true;
    for (const c of this.conns.values()) {
      clearTimeout(c.reconnectTimer);
      clearInterval(c.pingTimer);
      try { c.ws?.close(); } catch {}
    }
  }

  connectOne(url) {
    if (typeof WebSocket === 'undefined' || this.closed) return;
    const prev = this.conns.get(url);
    if (prev) {
      clearTimeout(prev.reconnectTimer);
      clearInterval(prev.pingTimer);
      try { prev.ws?.close(); } catch {}
    }

    const state = { ws: null, connected: false, pingTimer: null, reconnectTimer: null };
    this.conns.set(url, state);

    try {
      const ws = new WebSocket(url, 'mqtt');
      ws.binaryType = 'arraybuffer';
      state.ws = ws;

      const connTimeout = setTimeout(() => {
        if (!state.connected) {
          try { ws.close(); } catch {}
        }
      }, 4500);

      ws.onopen = () => {
        if (state.ws !== ws) return;
        const cid = 'mt_' + randomCode(10) + '_' + Date.now().toString(36).slice(-4);
        ws.send(mqttConnectPacket(cid));
      };

      ws.onmessage = ev => {
        if (state.ws !== ws) return;
        const u = new Uint8Array(ev.data);
        let offset = 0;
        while (offset < u.length) {
          const header = u[offset];
          const type = header >> 4;
          const qos = (header >> 1) & 0x03;
          let pos = offset + 1;
          let mult = 1;
          let rem = 0;
          while (pos < u.length) {
            const b = u[pos++];
            rem += (b & 127) * mult;
            mult *= 128;
            if (!(b & 128)) break;
          }
          const pktEnd = pos + rem;
          if (type === 2) {
            clearTimeout(connTimeout);
            state.connected = true;
            this.onStatusChange?.(true, url);
            for (const topic of this.subs.keys()) {
              ws.send(mqttSubPacket((this.pktId++ & 0x7fff) || 1, topic));
            }
            for (const topic of this.retainedTopics) {
              const cached = this.retainedCache.get(topic);
              if (cached) {
                ws.send(mqttPubPacket(topic, JSON.stringify(cached), true));
              }
            }
            while (this.outbox.length > 0) {
              const item = this.outbox.shift();
              this.publishRaw(item.pkt);
            }
            clearInterval(state.pingTimer);
            state.pingTimer = setInterval(() => {
              if (state.connected && state.ws === ws && ws.readyState === 1) {
                try { ws.send(new Uint8Array([0xc0, 0x00])); } catch {}
              }
            }, 25000);
          } else if (type === 3) {
            const tLen = (u[pos] << 8) | u[pos + 1];
            pos += 2;
            const topic = new TextDecoder().decode(u.slice(pos, pos + tLen));
            pos += tLen;
            if (qos > 0) pos += 2;
            const msgStr = new TextDecoder().decode(u.slice(pos, pktEnd));
            try {
              const data = JSON.parse(msgStr);
              // 传输层不按 updatedAt 丢包：公共主题上谁都能发包，未经验签的时间戳不可信（伪造一帧极大的 updatedAt
              // 就能让之后的真快照全被丢掉）。真伪与新旧由订阅者验签后判断。
              // 本端自己以 retain 发布的主题，缓存只保留自己发的版本（重连后据此重发，不能换成别人发的包）。
              for (const [subFilter, set] of this.subs.entries()) {
                if (
                  subFilter === topic ||
                  (subFilter.endsWith('/+') && topic.startsWith(subFilter.slice(0, -1)))
                ) {
                  // 退订后仍可能收到在途消息，不能让已回收的主题重新进入缓存。
                  if (!this.retainedTopics.has(topic)) this.retainedCache.set(topic, data);
                  for (const fn of set) {
                    try { fn(data, topic); } catch {}
                  }
                }
              }
            } catch {}
          }
          offset = pktEnd;
        }
      };

      ws.onclose = () => {
        clearTimeout(connTimeout);
        if (state.ws !== ws) return;
        state.connected = false;
        clearInterval(state.pingTimer);
        this.onStatusChange?.(this.connected, url);
        if (!this.closed) state.reconnectTimer = setTimeout(() => this.connectOne(url), 2500);
      };

      ws.onerror = () => {
        try { ws.close(); } catch {}
      };
    } catch {
      if (!this.closed) state.reconnectTimer = setTimeout(() => this.connectOne(url), 2500);
    }
  }

  publishRaw(pkt) {
    let sent = false;
    for (const c of this.conns.values()) {
      if (c.connected && c.ws?.readyState === 1) {
        try {
          c.ws.send(pkt);
          sent = true;
        } catch {}
      }
    }
    return sent;
  }

  subscribe(topic, fn) {
    if (!this.subs.has(topic)) {
      this.subs.set(topic, new Set());
      for (const c of this.conns.values()) {
        if (c.connected && c.ws?.readyState === 1) {
          try {
            c.ws.send(mqttSubPacket((this.pktId++ & 0x7fff) || 1, topic));
          } catch {}
        }
      }
    }
    this.subs.get(topic).add(fn);
    if (this.retainedCache.has(topic)) {
      setTimeout(() => {
        if (this.subs.get(topic)?.has(fn)) {
          try { fn(this.retainedCache.get(topic), topic); } catch {}
        }
      }, 0);
    }
    return () => {
      this.subs.get(topic)?.delete(fn);
    };
  }

  forgetTopic(topic) {
    this.retainedTopics.delete(topic);
    this.retainedCache.delete(topic);
    if (this.subs.get(topic)?.size === 0) {
      this.subs.delete(topic);
      const id = (this.pktId++ & 0x7fff) || 1;
      const body = [id >> 8, id & 255, ...mqttEncodeStr(topic)];
      this.publishRaw(new Uint8Array([0xa2, ...mqttEncodeLen(body.length), ...body]));
    }
  }

  publish(topic, obj, retain = false) {
    const str = JSON.stringify(obj);
    if (retain) {
      this.retainedCache.set(topic, obj);
      this.retainedTopics.add(topic);
    }
    const pkt = mqttPubPacket(topic, str, retain);
    // retain 主题重连时已按 retainedCache 重发最新帧，不能再从离线队列补发旧帧。
    if (!this.publishRaw(pkt) && !retain) {
      this.outbox.push({ pkt });
      if (this.outbox.length > 50) this.outbox.shift();
    }
  }
}
