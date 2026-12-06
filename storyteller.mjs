// AI 说书人：开局配板/分座、局势估算、裁量点候选打分。
// 纯函数模块，不修改 room，服务端与浏览器房主模式共用。
//
// 局势只依据系统自己掌握的数据：魔典真相、系统发出的每条信息（room.ledger）、
// 公开事件（死亡、处决、提名票型、猎手开枪、贞洁者）。不读取私聊、不采纳公屏跳身份。

import { ROLES, ROLE_GROUPS, shuffle, pick, clampSeatCount, getBaseSetup, roleTeam, roleAlign, roleName, setupRand, ruleRand } from './core.mjs';
import { KNOWLEDGE, knowledgeStrength } from './knowledge.mjs';

// ───────────────────────── 配置 ─────────────────────────

export const ST_MODES = {
  balanced: { label: '平衡局 · 目标五五开', target: 0.5 },
  newbie:   { label: '新手友好 · 略偏善良', target: 0.6 },
  hard:     { label: '高难挑战 · 略偏邪恶', target: 0.4 },
  random:   { label: '纯随机 · 说书人不干预', target: null }
};

export const ST_INTENSITIES = [
  { value: 0.4, label: '轻度干预' },
  { value: 0.7, label: '标准干预' },
  { value: 1, label: '强力干预' }
];

// 白天的即时裁定不能停下来等说书人（停顿本身会泄露"目标是陌客/提名者是间谍"），
// 所以由真人说书人预先设定：ai = 交给 AI 按局势决定，yes / no = 固定登记 / 不登记。
const RULING_VALUES = ['ai', 'yes', 'no'];

// pause：真人说书人在哪些夜间步骤暂停。branch = 只在有实质分歧（多个候选或醉/毒）时停；all = 每条信息都停。
// seating：ai = 按局势决定谁拿哪个身份；random = 官方流程，配板后随机落座。
// rotation：是否按玩家历史做身份/阵营轮换（固定车队可关闭，避免"连当三把好人这把必是邪恶"的场外推理）。
export function normalizeStConfig(cfg) {
  const mode = cfg && ST_MODES[cfg.mode] ? cfg.mode : 'balanced';
  const n = Number(cfg?.intensity);
  const intensity = Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.7;
  const r = cfg?.rulings || {};
  const ruling = v => (RULING_VALUES.includes(v) ? v : 'ai');
  return {
    mode,
    intensity,
    rulings: { recluseSlayer: ruling(r.recluseSlayer), spyVirgin: ruling(r.spyVirgin) },
    pause: cfg?.pause === 'all' ? 'all' : 'branch',
    seating: cfg?.seating === 'random' ? 'random' : 'ai',
    rotation: cfg?.rotation !== false
  };
}

function targetOf(cfg) {
  return ST_MODES[cfg.mode].target;
}

// 强度越高越接近"总选最优"；保留随机性，避免玩家从信息好坏反推局势。
function temperatureOf(cfg) {
  return 0.004 + 0.06 * (1 - cfg.intensity);
}

function nearestKey(table, x) {
  const keys = Object.keys(table || {}).map(Number);
  if (!keys.length) return null;
  return table[keys.reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a))];
}

/**
 * 按效用抽样，带两道反推防护：
 *   1. 赔率上限：任意两个候选的选择概率之比不超过 maxOdds（温度会被自动抬高到满足这一点）；
 *   2. 探索混合：以 explore 的比例与均匀分布混合，任何合法候选都有被选中的可能。
 * 返回 { item, probs }，probs 为每个候选的最终选择概率（写入记录，用于事后评估可被反推的程度）。
 */
function choose(items, utils, cfg, { explore = null } = {}) {
  if (!items.length) return { item: null, probs: [] };
  if (cfg == null) {
    const probs = items.map(() => 1 / items.length);
    return { item: pick(items, ruleRand), probs };
  }
  const st = KNOWLEDGE.storyteller || {};
  const maxOdds = nearestKey(st.maxOdds, cfg.intensity) ?? 12;
  const eta = explore ?? nearestKey(st.explore, cfg.intensity) ?? 0.1;
  const umax = Math.max(...utils);
  const umin = Math.min(...utils);
  const T = Math.max(temperatureOf(cfg), (umax - umin) / Math.log(Math.max(1.0001, maxOdds)));
  const w = utils.map(u => Math.exp((u - umax) / T));
  const sum = w.reduce((a, b) => a + b, 0);
  const probs = w.map(x => (1 - eta) * (x / sum) + eta / items.length);
  let r = ruleRand();
  for (let i = 0; i < items.length; i++) {
    r -= probs[i];
    if (r <= 0) return { item: items[i], probs };
  }
  return { item: items[items.length - 1], probs };
}

function softPick(items, utilOf, temperature) {
  if (!items.length) return null;
  if (temperature == null) return pick(items, setupRand);
  const u = items.map(utilOf);
  const max = Math.max(...u);
  const w = u.map(x => Math.exp((x - max) / Math.max(1e-4, temperature)));
  let r = setupRand() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < items.length; i++) {
    r -= w[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

const logistic = x => 1 / (1 + Math.exp(-x));
const clamp01 = (x, lo = 0.02, hi = 0.98) => Math.max(lo, Math.min(hi, x));
const round2 = x => Math.round(x * 100) / 100;

// ───────────────────────── 角色强度 ─────────────────────────

// 角色强度、组合修正、伪装价值等先验全部来自 knowledge.mjs，可由社区经验覆盖。

export const INFO_ROLES = new Set(['washerwoman', 'librarian', 'investigator', 'chef', 'empath', 'fortune', 'undertaker', 'ravenkeeper']);
const ONGOING_INFO = new Set(['empath', 'fortune', 'undertaker', 'ravenkeeper']);

/**
 * 角色强度。按人数分段给出的值直接插值；单个数值时，外来者/爪牙按 sizeScaling 随人数放大
 * （人少时每个外来者、每个爪牙的影响更大）。
 */
export function roleStrength(key, seatCount) {
  const n = clampSeatCount(seatCount);
  const { value, perSize } = knowledgeStrength(key, n);
  if (perSize) return value;
  const scale = KNOWLEDGE.sizeScaling?.[roleTeam(key)] || 0;
  return value * (1 + (10 - n) * scale);
}

const bluffValue = k => KNOWLEDGE.bluffValue?.[k] ?? 0.5;

// ───────────────────────── 开局配板 ─────────────────────────

function fillTeam(locked, pool, count) {
  return [...locked, ...shuffle(pool.filter(r => !locked.includes(r)), setupRand)].slice(0, Math.max(count, locked.length));
}

/**
 * 健康洗衣妇必须能指认另一名镇民（或可登记为镇民的间谍）。5 人男爵局只剩 1 名镇民：
 * 若这名镇民是洗衣妇、又没有间谍，她首夜没有任何合法信息。这种角色袋直接重抽。
 */
export function washerwomanStranded(bag) {
  return bag.includes('washerwoman') && !bag.includes('spy') && !bag.some(r => r !== 'washerwoman' && roleTeam(r) === 'townsfolk');
}

/** 按官方配比抽一个合法的暗流涌动角色袋（男爵 +2 外来者 -2 镇民），lockedRoles 必定在袋内。 */
export function sampleBag(seatCount, lockedRoles = []) {
  for (let t = 0; t < 30; t++) {
    const r = sampleBagOnce(seatCount, lockedRoles);
    if (!washerwomanStranded(r.bag)) return r;
  }
  return sampleBagOnce(seatCount, lockedRoles);
}

function sampleBagOnce(seatCount, lockedRoles) {
  const N = clampSeatCount(seatCount);
  const base = getBaseSetup(N);
  const locked = [...new Set(lockedRoles.filter(r => ROLES[r] && r !== 'imp'))];
  const lockOf = team => locked.filter(r => roleTeam(r) === team);

  const minions = fillTeam(lockOf('minion'), ROLE_GROUPS.minion, base.minion);
  const hasBaron = minions.includes('baron');
  const lockTf = lockOf('townsfolk');
  let outsiderCount = Math.min(ROLE_GROUPS.outsider.length, base.outsider + (hasBaron ? 2 : 0));
  outsiderCount = Math.max(outsiderCount, lockOf('outsider').length);
  outsiderCount = Math.min(outsiderCount, Math.max(0, N - 1 - minions.length - lockTf.length));
  const outsiders = fillTeam(lockOf('outsider'), ROLE_GROUPS.outsider, outsiderCount);
  const townsfolk = fillTeam(lockTf, ROLE_GROUPS.townsfolk, N - 1 - minions.length - outsiders.length);

  return { bag: [...townsfolk, ...outsiders, ...minions, 'imp'].slice(0, N), hasBaron };
}

function assignWithLocks(bag, locks, N) {
  const roles = new Array(N).fill(null);
  const pool = [...bag];
  for (const [k, r] of Object.entries(locks || {})) {
    const i = Number(k);
    const pos = pool.indexOf(r);
    if (i >= 0 && i < N && pos !== -1 && !roles[i]) {
      roles[i] = r;
      pool.splice(pos, 1);
    }
  }
  const rest = shuffle(pool, setupRand);
  for (let i = 0; i < N; i++) if (!roles[i]) roles[i] = rest.pop();
  return roles;
}

/**
 * 座位效果：该座位能发挥出角色强度的几成。以"普通真人 = 1"为基准，不按房间均值归一化，
 * 这样与按全真人标定的随机配板分布处在同一尺度。
 * AI 补位玩家按角色区分（被动角色几乎不折损，依赖线下沟通的信息位几乎作废）。
 */
function seatEffect(info, role) {
  if (!info || !info.human) return KNOWLEDGE.aiSeatFactor?.[role] ?? 0.35;
  const sp = KNOWLEDGE.skillPrior || { a: 5, b: 10, min: 0.85, max: 1.15 };
  const g = Number(info.hist?.games) || 0;
  const w = Math.min(g, Number(info.hist?.wins) || 0);
  const skill = (w + sp.a) / (g + sp.b); // 0 局时为 0.5
  return Math.max(sp.min, Math.min(sp.max, 0.8 + 0.4 * skill));
}

function bluffPool(roles, drunkAs) {
  return [...ROLE_GROUPS.townsfolk, ...ROLE_GROUPS.outsider].filter(r => r !== 'drunk' && r !== drunkAs && !roles.includes(r));
}

function randomExtras(roles) {
  const drunkAs = roles.includes('drunk') ? pick(ROLE_GROUPS.townsfolk.filter(r => !roles.includes(r)), setupRand) || null : null;
  const goodSeats = roles.map((_, i) => i).filter(i => roleAlign(roles[i]) === 'good');
  return {
    drunkAs,
    redHerring: goodSeats.length ? pick(goodSeats, setupRand) : null,
    bluffKeys: shuffle(bluffPool(roles, drunkAs), setupRand).slice(0, 3)
  };
}

/** 评估一套开局（角色落座 + 酒鬼假身份 + 红鲱鱼 + 恶魔伪装）。score 越高越偏善良。 */
export function evaluateSetup({ roles, seatInfo = null, drunkAs = null, redHerring = null, bluffKeys = [] }) {
  const N = roles.length;
  const eff = roles.map((r, i) => (seatInfo ? seatEffect(seatInfo[i], r) : 1));
  const w = i => eff[i];
  let good = 0;
  let evil = 0;
  const goodPos = [];
  roles.forEach((r, i) => {
    const s = roleStrength(r, N) * w(i);
    if (roleAlign(r) === 'evil') evil += s;
    else if (s > 0) goodPos.push(s);
    else good += s;
  });
  const decay = KNOWLEDGE.goodDiminishing ?? 0.8;
  goodPos.sort((a, b) => b - a).forEach((s, k) => { good += s * decay ** k; });
  for (const syn of KNOWLEDGE.synergy || []) {
    if (syn.roles.every(r => roles.includes(r))) good += Number(syn.value) || 0;
  }

  const drunkSeat = roles.indexOf('drunk');
  if (drunkSeat !== -1 && drunkAs) {
    good -= 0.5 * roleStrength(drunkAs, N) * (INFO_ROLES.has(drunkAs) ? 1 : 0.4) * w(drunkSeat);
  }
  if (redHerring != null && roles[redHerring] && roles.includes('fortune')) {
    good -= 0.3 * Math.max(0, roleStrength(roles[redHerring], N)) * w(redHerring);
  }
  if (N >= 7) evil += 0.4 * bluffKeys.reduce((a, k) => a + bluffValue(k), 0);

  const isEvil = i => (roleAlign(roles[((i % N) + N) % N]) === 'evil' ? 1 : 0);
  const chef = roles.indexOf('chef');
  if (chef !== -1) {
    let pairs = 0;
    for (let i = 0; i < N; i++) pairs += isEvil(i) & isEvil(i + 1);
    if (pairs > 0) good += 0.6 * w(chef);
  }
  const emp = roles.indexOf('empath');
  if (emp !== -1 && isEvil(emp - 1) + isEvil(emp + 1) !== 1) good += 0.5 * w(emp);

  return { good, evil, score: good - evil };
}

const BASELINE = new Map();
function setupBaseline(N) {
  if (BASELINE.has(N)) return BASELINE.get(N);
  const xs = [];
  for (let t = 0; t < 600; t++) {
    const roles = shuffle(sampleBag(N).bag, setupRand);
    xs.push(evaluateSetup({ roles, ...randomExtras(roles) }).score);
  }
  // 用中位数居中：男爵配板形成一条偏邪恶的长尾，均值会被拉低。
  xs.sort((a, b) => a - b);
  const mu = xs[Math.floor(xs.length / 2)];
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mu) ** 2, 0) / xs.length) || 1;
  const out = { mu, sd };
  BASELINE.set(N, out);
  return out;
}

/** 当前缓存的开局基线（每个人数随机配板强度分的中位数 mu 与离散度 sd）。 */
export function getSetupBaselines() {
  return Object.fromEntries([...BASELINE].map(([n, v]) => [n, { mu: v.mu, sd: v.sd }]));
}

/** 用给定数值覆盖开局基线（只供测试与离线脚本：黄金对照把基线钉在录制时的数值上，抽样方式变了也不影响对照）。 */
export function pinSetupBaselines(values) {
  BASELINE.clear();
  for (const [n, v] of Object.entries(values || {})) {
    if (Number.isFinite(v?.mu) && Number.isFinite(v?.sd)) BASELINE.set(Number(n), { mu: v.mu, sd: v.sd });
  }
}

/** 同人数随机配板强度分的离散程度（校准脚本把胜率系数换算回"强度分"时使用）。 */
export function setupScale(seatCount) {
  return setupBaseline(clampSeatCount(seatCount)).sd;
}

/** 配板强度相对同人数随机配板分布的 z 分。 */
export function setupZ(score, seatCount) {
  const { mu, sd } = setupBaseline(clampSeatCount(seatCount));
  return (score - mu) / sd;
}

// 善良胜率 = logistic(setupBias[人数] + setupSlope × z)，参数在 knowledge.mjs。
// 不直接用自对局拟合的斜率：模拟代理不会用贞洁者、镇长、管家等技巧，也不会伪装，拟合值（约 0.24）会严重低估角色强度差异。
export function setupWinChance(score, seatCount) {
  const n = clampSeatCount(seatCount);
  const bias = Number(KNOWLEDGE.setupBias?.[n]) || 0;
  return clamp01(logistic(bias + (KNOWLEDGE.setupSlope ?? 1.2) * setupZ(score, n)));
}

function varietyPenalty(roles, seatInfo, rotation = true) {
  let pen = 0;
  roles.forEach((r, i) => {
    const s = seatInfo[i];
    const h = s?.hist;
    if (!s?.human || !h) return;
    if (h.lastRole === r) pen += 1;
    pen += 0.3 * (Number(h.roles?.[r]) || 0);
    if (rotation && h.lastAlign && h.lastAlign === roleAlign(r)) pen += 0.35 * (Number(h.alignStreak) || 1);
  });
  return pen;
}

// 有 AI 补位时，真人手里角色的平均"可玩性"（0–1）。全真人局恒为常数，不影响选择。
function humanActivity(roles, seatInfo) {
  const xs = roles.filter((_, i) => seatInfo[i]?.human).map(r => KNOWLEDGE.activity?.[r] ?? 0.6);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

function tuneExtras(roles, seatInfo, target, T) {
  const N = roles.length;
  const util = ex => (target == null ? 0 : -Math.abs(setupWinChance(evaluateSetup({ roles, seatInfo, ...ex }).score, N) - target));
  const cur = randomExtras(roles);

  if (roles.includes('drunk')) {
    const opts = ROLE_GROUPS.townsfolk.filter(r => !roles.includes(r));
    cur.drunkAs = softPick(opts, d => util({ ...cur, drunkAs: d, bluffKeys: cur.bluffKeys.filter(b => b !== d) }), T) || null;
    cur.bluffKeys = cur.bluffKeys.filter(b => b !== cur.drunkAs);
  }
  const goodSeats = roles.map((_, i) => i).filter(i => roleAlign(roles[i]) === 'good');
  if (goodSeats.length) cur.redHerring = softPick(goodSeats, rh => util({ ...cur, redHerring: rh }), T);

  const pool = bluffPool(roles, cur.drunkAs);
  const combos = [];
  for (let t = 0; t < 18 && pool.length; t++) combos.push(shuffle(pool, setupRand).slice(0, 3));
  if (combos.length) cur.bluffKeys = softPick(combos, b => util({ ...cur, bluffKeys: b }), T);
  return cur;
}

export function describeSetup({ roles, seatInfo, drunkAs, redHerring, bluffKeys }) {
  const N = roles.length;
  const ev = evaluateSetup({ roles, seatInfo, drunkAs, redHerring, bluffKeys });
  const pGood = setupWinChance(ev.score, N);
  const count = t => roles.filter(r => roleTeam(r) === t).length;
  const base = getBaseSetup(N);
  const notes = [];
  const std = roles.includes('baron') ? { ...base, townsfolk: base.townsfolk - 2, outsider: base.outsider + 2 } : base;
  const deviates = count('townsfolk') !== std.townsfolk || count('outsider') !== std.outsider || count('minion') !== std.minion || count('demon') !== 1;
  notes.push(`配板：${count('townsfolk')}镇民 · ${count('outsider')}外来者 · ${count('minion')}爪牙 · ${count('demon')}恶魔${roles.includes('baron') ? '（男爵 +2 外来者）' : ''}${deviates ? ' ⚠ 与标准配比不同' : ''}`);
  notes.push(`角色强度：善良 ${ev.good.toFixed(1)} / 邪恶 ${ev.evil.toFixed(1)}（已按 ${N} 人局与真人/AI 分布折算）`);
  if (seatInfo?.some(s => !s.human)) {
    const infoHumans = roles.map((r, i) => (INFO_ROLES.has(r) && seatInfo[i].human ? `${roleName(r)}(${i + 1}号)` : null)).filter(Boolean);
    const evilHumans = roles.filter((r, i) => roleAlign(r) === 'evil' && seatInfo[i].human).length;
    const evilTotal = roles.filter(r => roleAlign(r) === 'evil').length;
    notes.push(`AI 补位玩家不会分享信息：真人手里的信息位 ${infoHumans.join('、') || '无'}；邪恶阵营真人 ${evilHumans}/${evilTotal}`);
  }
  if (seatInfo?.some(s => s.human && (Number(s.hist?.games) || 0) >= 3)) notes.push('已参考真人玩家的历史胜率与身份轮换');
  return { pGood: round2(pGood), good: round2(ev.good), evil: round2(ev.evil), score: ev.score, notes };
}

/**
 * 生成开局方案：按人数与角色强度挑配板，再按真人/AI 分布、玩家水平与身份轮换决定谁拿哪个身份。
 * seatInfo: [{ human: boolean, hist: playerHistory 记录 }]；locks: { 座位号: 角色 }（预设房间号锁定）。
 */
export function planSetup({ seatInfo, locks = {}, config }) {
  const N = seatInfo.length;
  const cfg = normalizeStConfig(config);
  const target = targetOf(cfg);
  const T = target == null ? null : temperatureOf(cfg);
  const lockedRoles = Object.values(locks);

  const seen = new Set();
  const bags = [];
  for (let t = 0; t < 70; t++) {
    const { bag } = sampleBag(N, lockedRoles);
    const key = [...bag].sort().join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    const roles = assignWithLocks(bag, locks, N);
    bags.push({ bag, p: setupWinChance(evaluateSetup({ roles, ...randomExtras(roles) }).score, N) });
  }
  const shortlist = target == null
    ? shuffle(bags, setupRand).slice(0, 6)
    : [...bags].sort((a, b) => Math.abs(a.p - target) - Math.abs(b.p - target)).slice(0, 8).concat(shuffle(bags, setupRand).slice(0, 2));

  // 每个候选落座都先调好酒鬼假身份/红鲱鱼/伪装，保证被选中方案的评估值就是最终值。
  // seating = random（官方流程）时每个角色袋只随机落座一次，AI 只挑角色袋。
  const options = [];
  const humans = seatInfo.filter(s => s.human).length;
  const hasBots = humans < N;
  const perBag = cfg.seating === 'random' ? 1 : humans * 2 >= N ? 16 : 40; // AI 多时真人拿到什么身份决定大局
  for (const b of shortlist) {
    for (let k = 0; k < perBag; k++) {
      const roles = assignWithLocks(b.bag, locks, N);
      const extras = tuneExtras(roles, seatInfo, target, T);
      const p = setupWinChance(evaluateSetup({ roles, seatInfo, ...extras }).score, N);
      options.push({
        roles, extras, p,
        variety: cfg.seating === 'random' ? 0 : varietyPenalty(roles, seatInfo, cfg.rotation),
        activity: hasBots && cfg.seating !== 'random' ? humanActivity(roles, seatInfo) : 0
      });
    }
  }
  const chosen = softPick(options, o => (target == null ? 0 : -Math.abs(o.p - target)) - 0.025 * o.variety + 0.05 * o.activity, T ?? 0.03);
  const plan = { roles: chosen.roles, ...chosen.extras };
  return { ...plan, ...describeSetup({ ...plan, seatInfo }), mode: cfg.mode, target };
}

// ───────────────────────── 公开信息推理（可能世界） ─────────────────────────
// 枚举所有"恶魔座位 + 爪牙集合"组合，用系统发出的信息与公开事件给每个组合打权重，
// 得到"如果善良玩家在线下交流了信息，他们会多怀疑谁"。
//
// 同一名玩家的多条信息不是独立证据：如果他是酒鬼或一直被毒，所有信息一起作废。
// 所以按"信息来源"建模：P(来源 j 的全部信息 | 世界) = (1−分享) + 分享 × [(1−不可靠)·Π一致性 + 不可靠·噪声^k]。

const ONE_SHOT = new Set(['washerwoman', 'librarian', 'investigator', 'chef']);
const MISS = 0.05; // 可靠来源给出与该世界矛盾的信息的概率
const RH_MISS = 0.3; // 占卜师"是"但两人都不是恶魔：可能是红鲱鱼
const NOISE = 0.5; // 不可靠来源每条信息的似然（与世界无关）

const COMBOS = new Map();
function combos(n, k) {
  const key = `${n}:${k}`;
  if (COMBOS.has(key)) return COMBOS.get(key);
  const out = [];
  const cur = [];
  (function rec(start) {
    if (cur.length === k) return void out.push([...cur]);
    for (let i = start; i < n; i++) {
      cur.push(i);
      rec(i + 1);
      cur.pop();
    }
  })(0);
  COMBOS.set(key, out);
  return out;
}

const WORLDS = new Map();
function worlds(N, m) {
  const key = `${N}:${m}`;
  if (WORLDS.has(key)) return WORLDS.get(key);
  const demon = [];
  const mask = [];
  for (let d = 0; d < N; d++) {
    const others = Array.from({ length: N }, (_, i) => i).filter(i => i !== d);
    for (const c of combos(N - 1, m)) {
      let msk = 1 << d;
      for (const j of c) msk |= 1 << others[j];
      demon.push(d);
      mask.push(msk);
    }
  }
  const W = { n: demon.length, demon: Int8Array.from(demon), mask: Int32Array.from(mask) };
  WORLDS.set(key, W);
  return W;
}

function popcount(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function adjPairs(mask, N) {
  const rot = (mask >>> 1) | ((mask & 1) << (N - 1));
  return popcount(mask & rot);
}

/**
 * 一条私密信息在某个世界里是否成立（不含任何折扣）。
 * 世界只描述"现在的恶魔 d + 邪恶阵营"。恶魔可能中途换人（自刀传位、红唇继任），所以按信息所在的那一晚判断：
 * 一名在那晚之后才死去的邪恶玩家，可以是当时的恶魔（前任恶魔）；此时现在的恶魔 d 当晚还只是爪牙。
 * tm = { day: 信息所在的夜晚, deathKey: 每个座位的死亡时刻（2×天 + 白天死亡 1 / 夜里死亡 0） }。
 */
function consistent(ev, d, mask, N, alive, tm = null) {
  const bit = i => (mask >>> i) & 1;
  const at = 2 * (tm?.day ?? Infinity) + 0.5; // 夜里的信息在当晚的死亡之后、次日白天之前
  const formerDemon = x => Boolean(alive && !alive[x] && bit(x) && (tm?.deathKey?.[x] ?? Infinity) > at);
  const dLaterHeir = exclude => {
    for (let x = 0; x < N; x++) if (!exclude.includes(x) && x !== d && formerDemon(x)) return true;
    return false;
  };
  switch (ev.k) {
    case 'pair_tf':
    case 'pair_out':
      return !(bit(ev.a) && bit(ev.b));
    case 'pair_min': {
      // 现在的恶魔若是之后才继任的，当晚他还是爪牙。
      const minion = i => bit(i) && (i !== d || dLaterHeir([i]));
      return minion(ev.a) || minion(ev.b);
    }
    case 'chef':
      return adjPairs(mask, N) === ev.n;
    case 'empath':
      return ev.nb.reduce((c, i) => c + bit(i), 0) === ev.n;
    case 'ft': {
      // "是"：当晚的恶魔在两人之中——可以是现在的恶魔，也可以是那晚之后才死去的前任恶魔。
      // "否"：现在的恶魔若在两人之中，只有他是之后才继任的（当晚另有其人是恶魔），这条"否"才成立。
      const pair = [ev.a, ev.b];
      if (ev.yes) return pair.some(x => x === d || formerDemon(x));
      return !pair.includes(d) || dLaterHeir(pair);
    }
    case 'reveal':
      return (roleAlign(ev.role) === 'evil') === Boolean(bit(ev.x));
    default:
      return true;
  }
}

// 旧记录里的 ev.c（"会出面认领的真目标"）不再使用：那是从魔典真相推出来的，线下有没有人认领系统并没有观察到，
// 用它会让"公开信念"依赖玩家看不到的身份（交换两人的真实身份、信息不变，信念却会变）。自对局里去掉它对预测准确度没有可测的影响。
function itemLik(ev, d, mask, N, alive, tm) {
  return consistent(ev, d, mask, N, alive, tm) ? 1 : ev.k === 'ft' && ev.yes ? RH_MISS : MISS;
}

/**
 * 同一来源重复给出完全相同的静态信息（例如共情者邻座和数字都没变）：不可靠来源按掩护世界回答时也会一模一样地重复，
 * 所以重复不能证明来源可靠——噪声指数 k 不再增加；信息内容仍按一次新的报告计入可靠分支。
 */
function evidenceSig(ev, day, deathKey) {
  const { c, ...core } = ev;
  if (ev.k !== 'ft') return JSON.stringify(core);
  // 占卜：期间若有人死亡（恶魔可能已换人），同一对的同一结果就是新信息。
  const at = 2 * day + 0.5;
  const deaths = (deathKey || []).filter(x => x != null && x < at).length;
  return `${JSON.stringify(core)}|${deaths}`;
}

function deathKeysOf(room) {
  const key = new Array(room.seats.length).fill(null);
  for (const e of room.ledger || []) if (e.t === 'death') key[e.seat] = 2 * e.day + (e.cause === 'night' ? 0 : 1);
  return key;
}

function publicLik(ev, d, mask) {
  const bit = i => (mask >>> i) & 1;
  switch (ev.k) {
    case 'nightdeath':
      return ev.x !== d && bit(ev.x) ? 0.3 : 1;
    case 'slayer_miss':
      return ev.x === d ? 0.6 : 1;
    case 'virgin':
      return bit(ev.n) ? 0.1 : 1;
    default:
      return 1;
  }
}

/** 某座位作为信息来源的分享程度与可靠程度；AI 补位玩家不分享（返回 null）。 */
function sourceParams(room, seat, role) {
  const s = room.seats[seat];
  if (!s || s.occupantType !== 'human') return null;
  const K = KNOWLEDGE.infoShare || {};
  const R = KNOWLEDGE.infoReliability || {};
  const oneShot = ONE_SHOT.has(role);
  const sh = !s.alive ? K.dead ?? 0.9 : oneShot ? K.firstNight ?? 0.85 : (room.day || 1) <= 2 ? K.ongoingEarly ?? 0.55 : K.ongoingLate ?? 0.85;
  const q = 1 - (oneShot ? R.firstNight ?? 0.88 : R.ongoing ?? 0.8);
  return { sh, q };
}

const mixSource = (p, lrel, k) => (1 - p.sh) + p.sh * ((1 - p.q) * lrel + p.q * NOISE ** k);

function makeContext(room) {
  const N = room.seats.length;
  const W = worlds(N, getBaseSetup(N).minion);
  const alive = room.seats.map(s => s.alive);
  const deathKey = deathKeysOf(room);
  const w = new Float64Array(W.n).fill(1);
  const sources = new Map();
  for (const e of room.ledger || []) {
    if (e.t === 'info' && e.ev && !e.custom) {
      const p = sourceParams(room, e.seat, e.role);
      if (!p) continue;
      let src = sources.get(e.seat);
      if (!src) sources.set(e.seat, (src = { ...p, k: 0, seen: new Set(), lrel: new Float64Array(W.n).fill(1) }));
      const sig = evidenceSig(e.ev, e.day, deathKey);
      const repeat = src.seen.has(sig);
      src.seen.add(sig);
      const tm = { day: e.day, deathKey };
      for (let j = 0; j < W.n; j++) src.lrel[j] *= itemLik(e.ev, W.demon[j], W.mask[j], N, alive, tm);
      if (!repeat) src.k++;
    } else {
      const ev = e.t === 'death' && e.cause === 'night' ? { k: 'nightdeath', x: e.seat }
        : e.t === 'slayer_miss' ? { k: 'slayer_miss', x: e.x }
        : e.t === 'virgin' ? { k: 'virgin', n: e.n } : null;
      if (ev) for (let j = 0; j < W.n; j++) w[j] *= publicLik(ev, W.demon[j], W.mask[j]);
    }
  }
  for (const src of sources.values()) {
    for (let j = 0; j < W.n; j++) w[j] *= mixSource(src, src.lrel[j], src.k);
  }
  return { room, N, W, w, sources, alive, deathKey };
}

/** 在基础权重上追加一条假设的私密信息（并入该来源）与若干公开后果。 */
function hypWeights(ctx, info, pub) {
  const { room, N, W, sources, alive, deathKey } = ctx;
  const w = Float64Array.from(ctx.w);
  if (info) {
    const p = sourceParams(room, info.seat, info.role);
    const src = sources.get(info.seat);
    const day = room.day || 1;
    if (p) {
      const k0 = src ? src.k : 0;
      const k1 = src?.seen.has(evidenceSig(info.ev, day, deathKey)) ? k0 : k0 + 1;
      const tm = { day, deathKey };
      for (let j = 0; j < W.n; j++) {
        const lr0 = src ? src.lrel[j] : 1;
        const old = src ? mixSource(src, lr0, k0) : 1;
        w[j] = (w[j] / old) * mixSource(src || p, lr0 * itemLik(info.ev, W.demon[j], W.mask[j], N, alive, tm), k1);
      }
    }
  }
  for (const ev of pub || []) for (let j = 0; j < W.n; j++) w[j] *= publicLik(ev, W.demon[j], W.mask[j]);
  return w;
}

// 票型压力：只有接近处决门槛的票才说明全桌真的在怀疑谁；加平滑底数，前期权重很低。
function votePressure(room, alive) {
  const N = room.seats.length;
  const raw = new Float64Array(N);
  let total = 0;
  for (const v of room.ledger || []) {
    if (v.t !== 'vote' || !alive[v.x]) continue;
    const need = Math.ceil(Math.max(1, v.alive) / 2);
    const x = 0.6 ** Math.max(0, (room.day || 0) - v.day) * Math.min(1.5, (v.yes / need) ** 2);
    raw[v.x] += x;
    total += x;
  }
  if (total <= 0) return null;
  const A = alive.filter(Boolean).length;
  const alpha = 0.3 / Math.max(1, A);
  const p = Array.from(raw, (x, i) => (alive[i] ? (x + alpha) / (total + alpha * A) : 0));
  const lambdaMax = A <= 5 ? 0.25 : (room.day || 0) <= 1 ? 0.05 : 0.15;
  return { p, lambda: lambdaMax * (1 - Math.exp(-total)) };
}

function isHealthyIn(room, i, roles) {
  if (roles[i] === 'drunk') return false;
  if (room.stPoison != null && room.stPoison === i) return false;
  const p = room.poisonedBy;
  const active = room.poisoned != null && (p == null || (room.seats[p]?.alive && roles[p] === 'poisoner'));
  return !(active && room.poisoned === i);
}

// 实时局势特征。系数 WIN_COEF 由 scripts/calibrate.mjs 用自对局结果拟合（带方向约束的逻辑回归）。
export const WIN_FEATURES = [
  'bias', 'logitDemonBelief', 'executionsLeft', 'goodMinusEvil', 'infoAlive',
  'scarlet', 'slayer', 'saint', 'mayor', 'soldier', 'monk', 'poisoner', 'spy',
  'beliefXlate', 'aliveCount', 'day',
  'aiGoodShare', 'aiEvilShare', 'infoPendingTonight', 'aliveFour', 'deadEvil', 'drunkInfo',
  // 大局修正 max(0, 人数 − 7)：自对局里 7 人局校准良好，10 人、13 人局模型系统性高估善良，开局时最明显（约 10 个百分点），
  // 而大多数裁定恰好发生在首夜。bigGame 全程生效，bigEarly 只在第一天（含首夜）生效。
  'bigGame', 'bigEarly'
];
// 由 scripts/calibrate.mjs --sim 1650 拟合（牛顿法，每局总权重 1，按整局分组 5 折交叉验证 Brier 0.186；第三轮改推理模型、加大局修正后重拟合）。
// aiGoodShare/aiEvilShare 在自对局里恒为 0、无法拟合，沿用旧版按经验设定的值；真实对局积累后由 --records 校准。
// logitDemonBelief 偏大：模拟玩家完全按公开推断投票，真人还会用线下分享的私密信息，真实数据会把它往下修。
export const WIN_COEF = [-0.13, 2.82, 0, 0.32, 0.37, -0.68, 0.38, -0.32, 0.26, 0.23, 0, -0.08, 0, 1.08, -0.16, -0.1, -2.2, 0, 0.13, 0, 0, 0, 0.04, -0.05];

function stateFeatures(room, roles, alive, demonSeat, pTrue, pendingInfo = 0) {
  const aliveIdx = roles.map((_, i) => i).filter(i => alive[i]);
  const A = aliveIdx.length;
  if (demonSeat === -1) return { terminal: 0.98 };
  if (A <= 2) return { terminal: 0.02 };

  const good = aliveIdx.filter(i => roleAlign(roles[i]) === 'good');
  const evilAlive = aliveIdx.filter(i => roleAlign(roles[i]) === 'evil');
  const human = i => room.seats[i]?.occupantType === 'human';
  const appRole = i => (roles[i] === 'drunk' ? room.seats[i]?.drunkAs : roles[i]);
  const has = (r, need = () => true) => (aliveIdx.some(i => roles[i] === r && need(i)) ? 1 : 0);
  const healthy = i => isHealthyIn(room, i, roles);
  const pt = Math.min(0.99, Math.max(0.01, pTrue));
  const logitBelief = Math.log(pt / (1 - pt)) - Math.log(1 / (A - 1)); // 相对"完全没线索"的程度
  const execLeft = Math.floor((A - 1) / 2);
  const x = [
    1,
    logitBelief,
    execLeft,
    good.length - evilAlive.length,
    good.filter(i => ONGOING_INFO.has(appRole(i)) && roles[i] !== 'drunk' && human(i)).length,
    has('scarlet') && A >= 5 ? 1 : 0,
    aliveIdx.some(i => roles[i] === 'slayer' && !room.seats[i]?.slayerUsed && human(i)) ? 1 : 0,
    has('saint'),
    has('mayor', healthy),
    has('soldier', healthy),
    has('monk'),
    has('poisoner'),
    has('spy'),
    logitBelief / Math.max(1, execLeft), // 处决机会越少，锁定恶魔越关键
    A,
    room.day || 0,
    good.length ? good.filter(i => !human(i)).length / good.length : 0,
    evilAlive.length ? evilAlive.filter(i => !human(i)).length / evilAlive.length : 0,
    pendingInfo,
    A === 4 ? 1 : 0,
    roles.filter((r, i) => !alive[i] && roleAlign(r) === 'evil').length,
    aliveIdx.some(i => roles[i] === 'drunk' && ONGOING_INFO.has(room.seats[i]?.drunkAs) && human(i)) ? 1 : 0,
    Math.max(0, roles.length - 7),
    (room.day || 0) <= 1 ? Math.max(0, roles.length - 7) : 0
  ];
  return { x, shift: 0 };
}

function winChance(room, roles, alive, demonSeat, pTrue, pendingInfo) {
  const f = stateFeatures(room, roles, alive, demonSeat, pTrue, pendingInfo);
  if (f.terminal != null) return f.terminal;
  const z = f.x.reduce((a, v, k) => a + v * (WIN_COEF[k] || 0), 0) + f.shift;
  return clamp01(logistic(z));
}

// 今夜还没送达的真人信息条数（由引擎在夜晚结算时维护），黎明后为 0。
const pendingInfoOf = room => (room.night && Number(room.night.pendingInfo)) || 0;

/** 当前局势的特征向量（供校准脚本与对局记录使用）。 */
export function currentFeatures(room) {
  const r = evaluate(makeContext(room));
  const roles = room.seats.map(s => s.role);
  return stateFeatures(room, roles, r.alive, r.demonSeat, r.pTrue, pendingInfoOf(room));
}

function evaluate(ctx, hyp = {}) {
  const { room, N, W } = ctx;
  const w = hyp.info || hyp.public?.length ? hypWeights(ctx, hyp.info, hyp.public) : ctx.w;
  const kills = new Set(hyp.kills || []);
  const alive = room.seats.map((s, i) => s.alive && !kills.has(i));
  const roles = room.seats.map(s => s.role);
  for (const [i, r] of hyp.roleChanges || []) roles[i] = r;
  const demonSeat = roles.findIndex((r, i) => r === 'imp' && alive[i]);

  const demon = new Float64Array(N);
  const evil = new Float64Array(N);
  let Z = 0;
  for (let j = 0; j < W.n; j++) {
    const d = W.demon[j];
    if (!alive[d]) continue;
    const x = w[j];
    demon[d] += x;
    Z += x;
    const msk = W.mask[j];
    for (let i = 0; i < N; i++) if ((msk >>> i) & 1) evil[i] += x;
  }
  if (Z > 0) {
    for (let i = 0; i < N; i++) {
      demon[i] /= Z;
      evil[i] /= Z;
    }
  }
  const pr = votePressure(room, alive);
  const belief = Array.from(demon, (x, i) => (pr ? (1 - pr.lambda) * x + pr.lambda * pr.p[i] : x));
  const pTrue = demonSeat === -1 ? 1 : belief[demonSeat] || 0;
  const pending = Math.max(0, pendingInfoOf(room) - (hyp.info ? 1 : 0));
  return {
    pGood: winChance(room, roles, alive, demonSeat, pTrue, pending),
    pTrue,
    demonSeat,
    belief,
    evilBelief: Array.from(evil),
    alive,
    execLeft: Math.floor((alive.filter(Boolean).length - 1) / 2)
  };
}

/** 某个世界（恶魔座位 + 全部邪恶座位）能否同时解释信息账本里的所有信息（测试与调试用）。 */
export function worldExplains(room, demon, evilSeats) {
  const N = room.seats.length;
  const alive = room.seats.map(s => s.alive);
  const deathKey = deathKeysOf(room);
  let mask = 0;
  for (const i of evilSeats) mask |= 1 << i;
  return (room.ledger || []).every(e => !(e.t === 'info' && e.ev && !e.custom) || consistent(e.ev, demon, mask, N, alive, { day: e.day, deathKey }));
}

/** 公开视角下每个座位是恶魔的概率（供 AI 补位玩家/模拟对局使用）。 */
export function publicDemonBelief(room) {
  return evaluate(makeContext(room)).belief;
}

/** 本局实际使用的目标胜率：风格目标 + 开局时抽的隐藏偏移（只有说书人可见）。 */
export function gameTarget(room) {
  const cfg = normalizeStConfig(room.stConfig);
  const base = targetOf(cfg);
  if (base == null) return null;
  const j = Number(room.stTargetJitter) || 0;
  return Math.max(0.25, Math.min(0.75, base + j));
}

const ANALYSIS_CACHE = new WeakMap();

/** 说书人魔典里显示的实时局势。 */
export function analyzeRoom(room) {
  const stamp = `${room.updatedAt}:${room.ledger?.length || 0}:${room.phase}:${pendingInfoOf(room)}`;
  const hit = ANALYSIS_CACHE.get(room);
  if (hit && hit.stamp === stamp) return hit.value;

  const cfg = normalizeStConfig(room.stConfig);
  let value;
  if (!room.seats.some(s => s.role)) {
    value = null;
  } else {
    const r = evaluate(makeContext(room));
    const ranked = r.belief.map((p, i) => ({ seat: i, p })).filter(x => r.alive[x.seat]).sort((a, b) => b.p - a.p);
    const rank = 1 + ranked.filter(x => x.p > r.pTrue + 1e-6).length; // 并列不算排在前面
    const A = r.alive.filter(Boolean).length;
    const notes = [];
    if (r.demonSeat !== -1) {
      notes.push(`公开信息指向真恶魔 ${r.demonSeat + 1} 号的概率 ${Math.round(r.pTrue * 100)}%（嫌疑排名第 ${rank}/${ranked.length}）`);
    }
    notes.push(`存活 ${A} 人，按常规节奏善良约剩 ${Math.max(1, r.execLeft)} 次处决机会`);
    const infoHumans = room.seats.filter(s => s.alive && s.occupantType === 'human' && ONGOING_INFO.has(s.role)).map(s => `${s.index + 1}号${roleName(s.role)}`);
    if (infoHumans.length) notes.push(`仍在产出信息的真人：${infoHumans.join('、')}`);
    const flags = [];
    if (room.seats.some(s => s.alive && s.role === 'scarlet') && A >= 5) flags.push('红唇女郎可继任');
    if (room.seats.some(s => s.alive && s.role === 'slayer' && !s.slayerUsed)) flags.push('猎手未开枪');
    if (room.seats.some(s => s.alive && s.role === 'saint')) flags.push('圣徒存活');
    if (room.seats.some(s => s.alive && s.role === 'mayor')) flags.push('镇长存活');
    if (flags.length) notes.push(flags.join(' · '));
    const goodAlive = room.seats.filter(s => s.alive && roleAlign(s.role) === 'good');
    const goodBots = goodAlive.filter(s => s.occupantType !== 'human').length;
    if (goodBots * 2 > goodAlive.length) {
      notes.push(`善良阵营 ${goodBots}/${goodAlive.length} 为 AI 补位玩家（不分享信息、不主动提名），估算已按此下调；发给 AI 的信息不影响局势`);
    }
    value = {
      pGood: round2(r.pGood),
      target: gameTarget(room),
      mode: cfg.mode,
      intensity: cfg.intensity,
      demonSeat: r.demonSeat,
      pTrue: round2(r.pTrue),
      suspects: ranked.slice(0, 5).map(x => ({ seat: x.seat, p: round2(x.p), evil: round2(r.evilBelief[x.seat]) })),
      notes
    };
  }
  ANALYSIS_CACHE.set(room, { stamp, value });
  return value;
}

/**
 * 给一个裁量点的所有合法候选打分并选出 AI 推荐。
 * 候选字段：key, label, evidence?(私密信息内容), publicEvidence?(全场可见的后果), kills?, roleChanges?,
 *          truthful(是否与魔典本体相符), cover(是否与掩护世界一致)。
 * meta：seat 私密信息接收者；role 接收者的表面角色；highLeverage 高杠杆裁定；droisoned 接收者醉/毒。
 * 返回按效用由高到低排序的候选（附 pGood、surprise、prob）与推荐 key。
 */
export function rankCandidates(room, candidates, meta = {}) {
  const t0 = decisionProbe ? performance.now() : 0;
  const cfg = normalizeStConfig(room.stConfig);
  const target = gameTarget(room);
  const ctx = makeContext(room);
  const base = evaluate(ctx);
  const st = KNOWLEDGE.storyteller || {};
  const memo = new Map();
  for (const c of candidates) {
    const info = c.evidence && meta.seat != null ? { seat: meta.seat, role: meta.role || room.seats[meta.seat]?.role, ev: c.evidence } : null;
    const hyp = { info, public: c.publicEvidence || [], kills: c.kills, roleChanges: c.roleChanges };
    const key = JSON.stringify(hyp);
    if (!memo.has(key)) memo.set(key, evaluate(ctx, hyp));
    const r = memo.get(key);
    c.pGood = round2(r.pGood);
    c.pTrueAfter = r.pTrue;
    c.execLeftAfter = r.execLeft;
    // 假信息的"意外程度"：按公开信息，这条信息与多少可能世界相容（只算一致/不一致，不含折扣）。
    c.surprise = c.evidence && c.truthful === false ? round2(surprise(ctx, c.evidence)) : 0;
  }
  const gap = target == null ? 0 : Math.abs(base.pGood - target);
  const band = st.toleranceBand ?? 0.15;
  const bw = st.bandWeight ?? 0.4;
  const wBal = gap >= band ? 1 : bw + (1 - bw) * (gap / band);
  // 悬念：还剩 2 次以上处决机会时，不希望一方提前"锁死"局面。只惩罚已经领先（相对目标）的一方继续锁死：
  // 善良落后时锁定恶魔是翻盘，不该被压；否则这一项会系统性地偏向邪恶（自对局 13 人局约 −4 个百分点）。
  // "彻底隐身"的下限相对均匀先验 1/(存活−1)：15 人局开局先验本来只有 0.07，7 人局是 0.17，用固定的 0.03 尺度不一致。
  const aliveNow = base.alive.filter(Boolean).length;
  const lockLow = st.lockLowRel != null ? st.lockLowRel / Math.max(1, aliveNow - 1) : st.lockLow ?? 0.03;
  const suspense = c => {
    if (c.execLeftAfter < 2) return 0;
    const goodAhead = target == null || c.pGood >= target;
    const hi = goodAhead ? Math.max(0, c.pTrueAfter - (st.lockHigh ?? 0.6)) : 0;
    const lo = !goodAhead || target == null ? Math.max(0, lockLow - c.pTrueAfter) : 0;
    return -(hi + lo);
  };
  // 送葬者/守鸦人的假角色：与别人自认的身份撞车会让双方当场对质，最容易露馅；
  // 顺着恶魔的伪装说最自然；不在场的角色次之。真信息不受影响。
  const naturalness = c => {
    if (c.truthful !== false || c.evidence?.k !== 'reveal') return 0;
    return (c.bluffMatch ? st.revealBluffBonus ?? 0 : 0) + (c.outOfPlay ? st.revealOutOfPlayBonus ?? 0 : 0) - (c.clash ? st.revealClashPenalty ?? 0 : 0);
  };
  const util = c => (target == null ? 0
    : -wBal * Math.abs(c.pGood - target) + (st.suspenseWeight ?? 0) * suspense(c)
      - (st.falseInfoPlausibility ?? 0) * c.surprise + (c.cover ? st.coverWorldBonus ?? 0 : 0) + naturalness(c));
  const utils = candidates.map(util);
  candidates.forEach((c, i) => { c.util = Math.round(utils[i] * 10000) / 10000; });
  const explore = meta.highLeverage ? Math.max(st.highLeverageExplore ?? 0.2, nearestKey(st.explore, cfg.intensity) ?? 0.1) : null;
  let { probs } = choose(candidates, utils, target == null ? null : cfg, { explore });
  // 醉/毒玩家保留拿到真信息的最低概率，避免"信息怪 = 必中毒"。
  const floor = st.droisonedTruthFloor ?? 0;
  if (meta.droisoned && floor > 0 && target != null) {
    const tMass = candidates.reduce((a, c, i) => a + (c.truthful ? probs[i] : 0), 0);
    if (tMass > 0 && tMass < floor) {
      probs = probs.map((p, i) => (candidates[i].truthful ? (p * floor) / tMass : (p * (1 - floor)) / (1 - tMass)));
    }
  }
  candidates.forEach((c, i) => { c.prob = Math.round(probs[i] * 1000) / 1000; });
  let r = ruleRand();
  let chosen = candidates[candidates.length - 1];
  for (let i = 0; i < candidates.length; i++) {
    r -= probs[i];
    if (r <= 0) { chosen = candidates[i]; break; }
  }
  const order = candidates.map((c, i) => [c, utils[i]]).sort((a, b) => b[1] - a[1]).map(x => x[0]);
  const f = stateFeatures(room, room.seats.map(s => s.role), base.alive, base.demonSeat, base.pTrue, pendingInfoOf(room));
  if (decisionProbe) decisionProbe({ ms: performance.now() - t0, candidates: candidates.length, players: room.seats.length });
  return { recommended: chosen?.key ?? null, pBefore: round2(base.pGood), target, sorted: order, features: f.x || null };
}

let decisionProbe = null;
/** 性能探针：每次裁定打分后回调 { ms, candidates, players }。只供基线报表测量单次裁定耗时；传 null 关闭。 */
export function setDecisionProbe(fn) {
  decisionProbe = typeof fn === 'function' ? fn : null;
}

/** 假信息的意外程度 = −ln(与它相容的世界所占的权重)，加 1% 底数避免无穷大。 */
function surprise(ctx, ev) {
  const { W, w, N, alive, deathKey, room } = ctx;
  const tm = { day: room.day || 1, deathKey };
  let z0 = 0;
  let z1 = 0;
  for (let j = 0; j < W.n; j++) {
    if (!alive[W.demon[j]]) continue;
    z0 += w[j];
    if (consistent(ev, W.demon[j], W.mask[j], N, alive, tm)) z1 += w[j];
  }
  return z0 > 0 ? -Math.log((z1 + 0.01 * z0) / (1.01 * z0)) : 0;
}

/**
 * 房间级"掩护世界"：说书人为醉/毒玩家虚构的一套邪恶阵营（恶魔 + 爪牙），所有醉/毒玩家的假信息都按它回答，
 * 彼此一致、多晚自洽。按当前公开推断的权重抽取（越合理越容易被抽中），排除：真实邪恶阵营、
 * 真恶魔当掩护恶魔、以及 excludeSeats（醉/毒玩家本人，他们相信自己是善良的）出现在邪恶阵营里。
 */
export function sampleCoverWorld(room, excludeSeats = []) {
  const ctx = makeContext(room);
  const { W, w, N } = ctx;
  let trueMask = 0;
  room.seats.forEach((s, i) => { if (roleAlign(s.role) === 'evil') trueMask |= 1 << i; });
  const trueDemon = room.seats.findIndex(s => s.alive && s.role === 'imp');
  let excl = 0;
  for (const i of excludeSeats) excl |= 1 << i;
  const ok = [];
  let total = 0;
  for (let j = 0; j < W.n; j++) {
    const msk = W.mask[j];
    if (!room.seats[W.demon[j]].alive || msk & excl || msk === trueMask || W.demon[j] === trueDemon) continue;
    ok.push(j);
    total += w[j];
  }
  if (!ok.length) return null;
  let r = ruleRand() * total;
  let j = ok[ok.length - 1];
  for (const k of ok) {
    r -= w[k];
    if (r <= 0) { j = k; break; }
  }
  const evil = [];
  for (let i = 0; i < N; i++) if ((W.mask[j] >>> i) & 1) evil.push(i);
  return { demon: W.demon[j], evil };
}
