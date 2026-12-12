// 梦殒春宵的开局：配板（方古 +1 外来者、亡骨魔 −1 外来者）、镜像双子的对立双子、三个伪装身份，以及按风格选板。
//
// AI 配板：随机抽一批合法的角色袋（7 人以下不放方古与镜像双子，官方说明它们在小局里不公平），按开局强度估出善良胜率，
// 在"离风格目标近"的方案里按温度抽一个（纯随机风格直接随机抽）。有目标时保留一部分"先锁恶魔、再平衡其他角色"的局，
// 避免某个恶魔因为系统性偏离目标而从表里消失。开局强度 = Σ 在场角色的贡献（editions/snv/knowledge.mjs），
// 善良胜率 = logistic(人数偏置 + 开局强度)。开局强度相对同人数随机配板的 z 分记在 room.setupZ，作为实时胜率模型的一项特征。

import { softPick } from '../../ai/choice.mjs';
import { normalizeStConfig, targetWithJitter, temperatureOf } from '../../ai/config.mjs';
import { logistic, round2 } from '../../ai/math.mjs';
import { pick, setupRand, shuffle } from '../../core/random.mjs';
import { getBaseSetup } from '../../rules/setup-counts.mjs';
import { roleAlign, roleName, roleTeam } from '../../rules/registry.mjs';
import { addReminder, clearReminders } from '../../rules/reminders.mjs';
import { SNV_ROLE_STRENGTH, SNV_ROLE_STRENGTH_BY_SIZE, SNV_SETUP_BIAS, SNV_SETUP_SCALE, SNV_DEMON_WEIGHT, SNV_DEMON_VARIETY_RATE, SNV_ROLE_ACTIVITY, snvSetupGroupOf } from './knowledge.mjs';
import { SNV_GROUPS, SNV_OUTSIDER_MOD } from './roles.mjs';

/** 某个恶魔下的标准配比。 */
export function snvCounts(N, demon) {
  const base = getBaseSetup(N);
  const mod = SNV_OUTSIDER_MOD[demon] || 0;
  const outsider = Math.max(0, Math.min(SNV_GROUPS.outsider.length, base.outsider + mod));
  return { townsfolk: N - 1 - base.minion - outsider, outsider, minion: base.minion, demon: 1 };
}

export function snvIsStandard(roles) {
  const demon = roles.find(r => roleTeam(r) === 'demon');
  const want = snvCounts(roles.length, demon);
  const count = t => roles.filter(r => roleTeam(r) === t).length;
  return ['townsfolk', 'outsider', 'minion', 'demon'].every(t => count(t) === want[t]);
}

function snvBluffsFor(roles) {
  return shuffle([...SNV_GROUPS.townsfolk, ...SNV_GROUPS.outsider].filter(r => !roles.includes(r)), setupRand).slice(0, 3);
}

/** 本人数可用的恶魔（7 人以下不放方古）。 */
const snvDemonsFor = N => SNV_GROUPS.demon.filter(d => !(N < 7 && d === 'fanggu'));

/** 按 SNV_DEMON_WEIGHT 抽恶魔；权重只控制出场率，不替代配板强度模型。 */
function pickSnvDemon(N, rand, list = null) {
  const ds = list || snvDemonsFor(N);
  const ws = ds.map(d => Math.max(0.05, SNV_DEMON_WEIGHT[d] ?? 1));
  let z = rand() * ws.reduce((a, b) => a + b, 0);
  for (let i = 0; i < ds.length; i++) {
    z -= ws[i];
    if (z <= 0) return ds[i];
  }
  return ds[ds.length - 1];
}

/** 随机抽一个合法的角色袋（rand 为随机源；demon 不给时按出场权重选恶魔）。 */
function snvSampleBag(N, rand, demon = pickSnvDemon(N, rand)) {
  const small = N < 7;
  const c = snvCounts(N, demon);
  const minions = shuffle(SNV_GROUPS.minion.filter(m => !(small && m === 'eviltwin')), rand).slice(0, c.minion);
  const outsiders = shuffle(SNV_GROUPS.outsider, rand).slice(0, c.outsider);
  const townsfolk = shuffle(SNV_GROUPS.townsfolk, rand).slice(0, c.townsfolk);
  return [demon, ...minions, ...outsiders, ...townsfolk];
}

/** 单个角色的开局强度：优先按人数分段，缺失时回落到全局校准值。 */
export const snvRoleStrength = (role, n) => SNV_ROLE_STRENGTH_BY_SIZE[snvSetupGroupOf(n)]?.[role] ?? SNV_ROLE_STRENGTH[role] ?? 0;

/** 开局强度（对数几率，正 = 偏善良）与估计的善良胜率。 */
export const snvSetupScore = roles => SNV_SETUP_SCALE[snvSetupGroupOf(roles.length)] * roles.reduce((a, r) => a + snvRoleStrength(r, roles.length), 0);
export const snvSetupChance = roles => logistic((SNV_SETUP_BIAS[roles.length] ?? 0) + snvSetupScore(roles));

// 同人数随机配板强度的均值与标准差：用固定种子的内部随机数抽 600 个角色袋，不消耗引擎的随机流。
const SNV_SETUP_BASE = new Map();
function snvSetupBaseline(N) {
  if (SNV_SETUP_BASE.has(N)) return SNV_SETUP_BASE.get(N);
  let s = 0x2545f491 ^ N;
  const rand = () => ((s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x6d2b79f5) >>> 0) / 4294967296);
  const xs = Array.from({ length: 600 }, () => snvSetupScore(snvSampleBag(N, rand)));
  const mu = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mu) ** 2, 0) / xs.length) || 1;
  const out = { mu, sd };
  SNV_SETUP_BASE.set(N, out);
  return out;
}

/** 开局强度相对同人数随机配板的 z 分。 */
export function snvSetupZ(roles) {
  const { mu, sd } = snvSetupBaseline(roles.length);
  return (snvSetupScore(roles) - mu) / sd;
}

/** 真人玩家的身份重复/阵营连庄惩罚；与暗流涌动同尺度，但不依赖暗流涌动的角色知识。 */
function snvVarietyPenalty(roles, seatInfo, rotation = true) {
  let pen = 0;
  roles.forEach((r, i) => {
    const s = seatInfo?.[i];
    const h = s?.hist;
    if (!s?.human || !h) return;
    if (h.lastRole === r) pen += 1;
    pen += 0.3 * (Number(h.roles?.[r]) || 0);
    if (rotation && h.lastAlign && h.lastAlign === roleAlign(r)) pen += 0.35 * (Number(h.alignStreak) || 1);
  });
  return pen;
}

/** 有 AI 补位时，真人手里角色的平均“有事可做”程度；不参与胜率估算。 */
function snvHumanActivity(roles, seatInfo) {
  const xs = roles.filter((_, i) => seatInfo?.[i]?.human).map(r => SNV_ROLE_ACTIVITY[r] ?? 0.6);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

/**
 * 角色袋确定后的落座。官方随机落座仍可用 stConfig.seating='random' 切回；
 * 默认像真人说书人一样照顾体验：AI 补位多的时候让真人拿更需要参与的身份，并避免同一玩家连续拿相同身份/阵营。
 * 这里只影响“谁拿哪个身份”，不改角色袋的胜率校准值（否则会让实时胜率模型与自对局校准错位）。
 */
export function snvAssignRoles(bag, seatInfo = null, cfg = {}) {
  const N = bag.length;
  if (!seatInfo?.length || cfg.seating === 'random') return shuffle(bag, setupRand);
  const humans = seatInfo.filter(s => s.human).length;
  if (!humans) return shuffle(bag, setupRand);
  // 全真人且还没有任何历史时，所有候选的体验分完全相同；直接随机落座，既不浪费随机流，也保持自对局基线可复现。
  if (humans === N && !seatInfo.some(s => s.human && s.hist)) return shuffle(bag, setupRand);
  const per = humans * 2 >= N ? 16 : 40;
  const options = [];
  for (let k = 0; k < per; k++) {
    const roles = shuffle(bag, setupRand);
    options.push({
      roles,
      variety: snvVarietyPenalty(roles, seatInfo, cfg.rotation !== false),
      activity: snvHumanActivity(roles, seatInfo)
    });
  }
  return softPick(options, o => -0.025 * o.variety + 0.05 * o.activity, 0.04).roles;
}

/** 按风格选板（ctx.locks 为预设锁定，本剧本不用）。 */
export function snvPlanSetup(room, ctx = {}) {
  const N = room.seats.length;
  const cfg = normalizeStConfig(room.stConfig);
  const target = targetWithJitter(cfg, room.stTargetJitter);
  // 先把可用恶魔按出场权重洗成候选顺序，再在候选恶魔下各抽一批爪牙、外来者与镇民的组合。
  // 纯随机风格只用第一种：恶魔按出场权重分布。其他风格通常在两种之间按目标取舍；多样性局先锁第一种，再由其余角色补偿强度。
  const avail = snvDemonsFor(N);
  const pool = [];
  while (avail.length) {
    const d = pickSnvDemon(N, setupRand, avail);
    pool.push(d);
    avail.splice(avail.indexOf(d), 1);
  }
  // 多样性探索：有目标时也有一部分局先锁定恶魔，再只在这个恶魔下优化其余角色。
  // 否则只要某个恶魔系统性地离目标更远，它就会从平衡局里消失（校准前的亡骨魔就是这样）。
  const varietyPick = target != null && setupRand() < SNV_DEMON_VARIETY_RATE;
  const demons = target == null || varietyPick ? pool.slice(0, 1) : pool.slice(0, 2);
  const seen = new Set();
  const options = [];
  for (let t = 0; t < 80; t++) {
    const bag = snvSampleBag(N, setupRand, demons[t % demons.length]);
    const key = [...bag].sort().join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    options.push({ bag, p: snvSetupChance(bag) });
  }
  // 纯随机风格：直接随机抽；其他风格：按与目标的距离加温度抽样（与暗流涌动的配板相同的温度）。
  const chosen = target == null ? pick(options, setupRand) : softPick(options, o => -Math.abs(o.p - target), temperatureOf(cfg));
  const roles = snvAssignRoles(chosen.bag, ctx.seatInfo, cfg);
  const plan = { roles, drunkAs: null, redHerring: null, bluffKeys: snvBluffsFor(roles), good: null, evil: null, notes: [], target, demonVariety: varietyPick };
  plan.twin = roles.includes('eviltwin') ? pick(roles.map((r, i) => i).filter(i => roleAlign(roles[i]) === 'good'), setupRand) : null;
  Object.assign(plan, snvDescribeSetup(plan));
  const seatInfo = ctx.seatInfo || [];
  const humans = seatInfo.filter(s => s.human).length;
  const seatOptimized = cfg.seating !== 'random' && humans > 0 && (humans < N || seatInfo.some(s => s.human && s.hist));
  if (seatOptimized) plan.notes.push('落座已参考真人/AI 分布、玩家身份轮换与桌面参与度');
  return plan;
}

function snvSetupNotes(plan) {
  const roles = plan.roles;
  const demon = roles.find(r => roleTeam(r) === 'demon');
  const c = snvCounts(roles.length, demon);
  const notes = [`配板：${c.townsfolk}镇民 · ${c.outsider}外来者 · ${c.minion}爪牙 · 1恶魔（${roleName(demon)}${SNV_OUTSIDER_MOD[demon] ? `，${SNV_OUTSIDER_MOD[demon] > 0 ? '+' : ''}${SNV_OUTSIDER_MOD[demon]} 外来者` : ''}）`];
  if (plan.demonVariety) notes.push('恶魔多样性：本局先锁定恶魔，再只在该恶魔下优化其余角色');
  if (plan.twin != null) notes.push(`镜像双子的对立双子：${plan.twin + 1}号【${roleName(roles[plan.twin])}】`);
  notes.push(`开局强度 z = ${snvSetupZ(roles).toFixed(2)}（相对同人数的随机配板；系数来自自对局，真实对局积累后再校准）`);
  return notes;
}

/** 说书人修改后的配板：角色必须属于本剧本、不重复、恰好一个恶魔；镜像双子的对立双子必须是善良玩家。 */
export function snvValidateSetup(room, d) {
  const N = room.seats.length;
  if (!Array.isArray(d.roles) || d.roles.length !== N) throw new Error('身份列表与座位数不一致');
  const roles = d.roles.map(String);
  const all = new Set(Object.values(SNV_GROUPS).flat());
  if (roles.some(r => !all.has(r))) throw new Error('存在未知角色');
  if (new Set(roles).size !== N) throw new Error('同一角色不能分给两名玩家');
  if (roles.filter(r => roleTeam(r) === 'demon').length !== 1) throw new Error('场上需要恰好一个恶魔');
  const goods = roles.map((r, i) => i).filter(i => roleAlign(roles[i]) === 'good');
  const tw = Number(d.twin);
  const twin = roles.includes('eviltwin') ? (goods.includes(tw) ? tw : pick(goods, setupRand) ?? null) : null;
  const ok = r => all.has(r) && roleAlign(r) === 'good' && !roles.includes(r);
  const bluffKeys = [...new Set((Array.isArray(d.bluffKeys) ? d.bluffKeys : []).filter(ok))].slice(0, 3);
  for (const r of snvBluffsFor(roles)) if (bluffKeys.length < 3 && !bluffKeys.includes(r)) bluffKeys.push(r);
  return { roles, drunkAs: null, redHerring: null, bluffKeys, twin };
}

export function snvDescribeSetup(draft) {
  const notes = snvSetupNotes(draft);
  const standard = snvIsStandard(draft.roles);
  if (!standard) notes.unshift('⚠ 非标准配比：允许开局，但胜率估算不再可靠，也不参与统计。');
  return { pGood: round2(snvSetupChance(draft.roles)), good: null, evil: null, score: round2(snvSetupScore(draft.roles)), notes };
}

/** 发身份后：镜像双子与对立双子配对；记下开局强度的 z 分。 */
export function snvOnSetup(room, plan) {
  clearReminders(room, r => r.key === 'twin');
  const evil = room.seats.findIndex(s => s.role === 'eviltwin');
  if (evil !== -1 && plan.twin != null) {
    addReminder(room, { key: 'twin', seat: plan.twin, by: evil, source: 'eviltwin', while: 'always' });
    room.ledger.push({ t: 'twin', day: room.day, seat: evil, x: plan.twin });
  }
  room.setupZ = Math.round(snvSetupZ(plan.roles) * 1000) / 1000;
  room.fangguJumped = false;
  room.sweetheartDied = false;
  room.sweetheartHandled = false;
  room.sweetheartSeat = null;
  room.barberPending = null;
  room.klutzPending = null;
}
