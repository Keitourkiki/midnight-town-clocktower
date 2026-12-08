// 开局配板与分座：配板评估、开局基线、按局势选板与落座。

import { softPick } from './choice.mjs';
import { normalizeStConfig, targetOf, temperatureOf } from './config.mjs';
import { clamp01, logistic, round2 } from './math.mjs';
import { INFO_ROLES, bluffValue, roleStrength } from './strength.mjs';
import { combos } from './worlds.mjs';
import { pick, setupRand, shuffle } from '../core/random.mjs';
import { KNOWLEDGE } from '../editions/tb/knowledge.mjs';
import { ROLES, ROLE_GROUPS } from '../editions/tb/roles.mjs';
import { roleAlign, roleName, roleTeam } from '../rules/registry.mjs';
import { clampSeatCount, getBaseSetup } from '../rules/setup-counts.mjs';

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

// 善良胜率 = logistic(setupBias[人数] + setupSlope × z)，参数在 editions/tb/knowledge.mjs。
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
export function planSetup({ seatInfo, locks = {}, config, targetOverride }) {
  const N = seatInfo.length;
  const cfg = normalizeStConfig(config);
  const target = targetOverride !== undefined ? targetOverride : targetOf(cfg);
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
