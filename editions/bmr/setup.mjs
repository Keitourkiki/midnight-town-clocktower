import { normalizeStConfig, targetWithJitter, temperatureOf } from '../../ai/config.mjs';
import { logistic } from '../../ai/math.mjs';
import { BMR_ROLE_STRENGTH, BMR_ROLE_STRENGTH_BY_SIZE, BMR_SETUP_SCALE, BMR_SETUP_BIAS, bmrSetupGroupOf } from './knowledge.mjs';
// 黯月初升的恶魔不改变配比。只有教父改变外来者数，镇民反向调整。
import { softPick } from '../../ai/choice.mjs';
import { pick, seededRandom, setupRand, shuffle } from '../../core/random.mjs';
import { addReminder, clearReminders } from '../../rules/reminders.mjs';
import { getBaseSetup } from '../../rules/setup-counts.mjs';
import { addLog } from '../../rules/log.mjs';
import { BMR_GROUPS, BMR_ROLES } from './roles.mjs';

export function bmrCounts(n, demon, delta = 0) {
  if (!Number.isInteger(n) || n < 5 || n > 15) throw new Error('黯月初升需要 5 至 15 人');
  if (demon != null && !BMR_GROUPS.demon.includes(demon)) throw new Error('恶魔不属于黯月初升');
  const base = getBaseSetup(n);
  if (![-1, 0, 1].includes(delta) || base.outsider + delta < 0) throw new Error('外来者调整数量无效');
  return { ...base, townsfolk: base.townsfolk - delta, outsider: base.outsider + delta };
}

function bmrDistribution(roles) {
  return Object.fromEntries(Object.entries(BMR_GROUPS).map(([team, pool]) =>
    [team, roles.filter(r => pool.includes(r)).length]));
}

export function bmrIsStandard(roles) {
  if (!Array.isArray(roles) || roles.length < 5 || roles.length > 15 || new Set(roles).size !== roles.length) return false;
  const actual = bmrDistribution(roles);
  const base = bmrCounts(roles.length);
  const delta = actual.outsider - base.outsider;
  if (roles.includes('godfather') ? Math.abs(delta) !== 1 : delta !== 0) return false;
  return actual.demon === 1 && actual.minion === base.minion && actual.townsfolk === base.townsfolk - delta;
}

export function bmrValidateSetup(room, draft) {
  const n = room.seats.length;
  if (n < 5 || n > 15) throw new Error('黯月初升需要 5 至 15 人');
  if (!Array.isArray(draft?.roles) || draft.roles.length !== n) throw new Error('身份列表与座位数不一致');
  const roles = [...draft.roles];
  if (roles.some(r => typeof r !== 'string' || !Object.hasOwn(BMR_ROLES, r))) throw new Error('存在未知角色');
  if (new Set(roles).size !== n) throw new Error('同一角色不能分给两名玩家');
  const demons = roles.filter(r => BMR_GROUPS.demon.includes(r));
  if (demons.length !== 1) throw new Error('场上需要恰好一个恶魔');
  let grandchild = null, lunaticDemon = null;
  if (roles.includes('grandmother')) {
    const candidates = roles.flatMap((r, i) => r !== 'grandmother' && BMR_ROLES[r][4] === 'good' ? [i] : []);
    grandchild = candidates.includes(draft.grandchild) ? draft.grandchild : pick(candidates, setupRand) ?? null;
  }
  if (roles.includes('lunatic')) {
    lunaticDemon = BMR_GROUPS.demon.includes(draft.lunaticDemon) ? draft.lunaticDemon : demons[0];
  }
  const available = [...BMR_GROUPS.townsfolk, ...BMR_GROUPS.outsider].filter(r => !roles.includes(r));
  const preferred = Array.isArray(draft.bluffKeys) ? draft.bluffKeys.filter(r => available.includes(r)) : [];
  const bluffKeys = [...new Set([...preferred, ...shuffle(available, setupRand)])].slice(0, 3);
  const plan = { roles, bluffKeys, grandchild, lunaticDemon, drunkAs: null, redHerring: null };
  if (lunaticDemon && n >= 7) {
    const choose = (pool, preferred, count) => {
      const valid = Array.isArray(preferred) ? preferred.filter(v => pool.includes(v)) : [];
      return [...new Set([...valid, ...shuffle(pool, setupRand)])].slice(0, count);
    };
    const seats = roles.flatMap((r, i) => r === 'lunatic' ? [] : [i]);
    const count = roles.filter(r => BMR_GROUPS.minion.includes(r)).length;
    plan.lunaticMinions = choose(seats, draft.lunaticMinions, count);
    plan.lunaticBluffs = choose([...BMR_GROUPS.townsfolk, ...BMR_GROUPS.outsider], draft.lunaticBluffs, 3);
  }
  return plan;
}

export function bmrDescribeSetup({ roles, grandchild, lunaticDemon }) {
  const c = bmrDistribution(roles);
  const notes = [`配板：${c.townsfolk}镇民 · ${c.outsider}外来者 · ${c.minion}爪牙 · ${c.demon}恶魔`];
  if (!bmrIsStandard(roles)) notes.unshift('⚠ 非标准配比：允许开局，不参与角色强度校准。');
  if (grandchild != null) notes.push(`祖母的孙子：${grandchild + 1}号【${BMR_ROLES[roles[grandchild]][0]}】`);
  else if (roles.includes('grandmother')) notes.push('⚠ 没有其他善良玩家，无法指定孙子。');
  if (lunaticDemon) notes.push(`疯子所见的身份：【${BMR_ROLES[lunaticDemon][0]}】`);
  const score = bmrSetupScore(roles);
  return { notes, pGood: logistic(score + BMR_SETUP_BIAS[roles.length]), score, good: null, evil: null };
}

function bmrCombinations(size, count) {
  let result = 1;
  for (let k = 1; k <= count; k++) result = result * (size - k + 1) / k;
  return result;
}

// 同一配比下均匀抽子集。先按组合数选配比，避免低估有更多合法角色袋的分支。
export function bmrSampleBag(n, rand = setupRand, demon = pick(BMR_GROUPS.demon, rand)) {
  const base = bmrCounts(n, demon);
  const { townsfolk, outsider, minion } = BMR_GROUPS;
  const others = minion.filter(r => r !== 'godfather');
  const options = (base.outsider ? [0, 1, -1] : [0, 1]).map(delta => {
    const c = bmrCounts(n, demon, delta);
    const otherCount = c.minion - Number(delta !== 0);
    const weight = bmrCombinations(others.length, otherCount) * bmrCombinations(townsfolk.length, c.townsfolk)
      * bmrCombinations(outsider.length, c.outsider);
    return { c, delta, otherCount, weight };
  });
  let draw = rand() * options.reduce((sum, o) => sum + o.weight, 0);
  const { c, delta, otherCount } = options.find(o => (draw -= o.weight) < 0) ?? options.at(-1);
  return [
    ...shuffle(townsfolk, rand).slice(0, c.townsfolk),
    ...shuffle(outsider, rand).slice(0, c.outsider),
    ...shuffle(others, rand).slice(0, otherCount),
    ...(delta ? ['godfather'] : []), demon
  ];
}

// 与梦殒春宵同样只对座次打分。把每晚有选择的角色优先留给真人。
const BMR_ACTIVE = new Set(['sailor', 'chambermaid', 'exorcist', 'innkeeper', 'gambler', 'gossip',
  'lunatic', 'devilsadvocate', ...BMR_GROUPS.demon]);

export function bmrAssignRoles(bag, seatInfo = null, cfg = {}) {
  const humans = seatInfo?.filter(s => s.human).length ?? 0;
  if (!humans || cfg.seating === 'random' || (humans === bag.length && !seatInfo.some(s => s.hist))) {
    return shuffle(bag, setupRand);
  }
  const options = Array.from({ length: humans * 2 >= bag.length ? 16 : 40 }, () => shuffle(bag, setupRand));
  return softPick(options, roles => {
    let activity = 0, penalty = 0;
    roles.forEach((r, i) => {
      const s = seatInfo[i];
      if (!s?.human) return;
      if (BMR_ACTIVE.has(r)) activity++;
      const h = s.hist;
      if (!h) return;
      if (h.lastRole === r) penalty++;
      penalty += 0.3 * (Number(h.roles?.[r]) || 0);
      if (cfg.rotation !== false && h.lastAlign === BMR_ROLES[r][4]) penalty += 0.35 * (Number(h.alignStreak) || 1);
    });
    return 0.05 * activity / humans - 0.025 * penalty;
  }, 0.04);
}

const BMR_SETUP_MOMENTS = new Map();
function bmrSetupScore(roles) {
  const group = bmrSetupGroupOf(roles.length);
  const weights = BMR_ROLE_STRENGTH_BY_SIZE[group];
  return BMR_SETUP_SCALE[group] * roles.reduce((sum, r) => sum + (weights[r] ?? BMR_ROLE_STRENGTH[r]), 0);
}

export function bmrSetupZ(roles) {
  const n = roles.length;
  if (!BMR_SETUP_MOMENTS.has(n)) {
    // 独立随机流，冷热缓存与其他剧本的历史均不会改变本局配板。
    const rng = seededRandom('bmr-scale:' + n);
    const xs = Array.from({ length: 1024 }, () => bmrSetupScore(bmrSampleBag(n, rng)));
    const mean = xs.reduce((a, b) => a + b) / xs.length;
    const sd = Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / xs.length);
    BMR_SETUP_MOMENTS.set(n, { mean, sd });
  }
  const { mean, sd } = BMR_SETUP_MOMENTS.get(n);
  return sd ? (bmrSetupScore(roles) - mean) / sd : 0;
}

export function bmrPlanSetup(room, { seatInfo } = {}) {
  const n = room.seats.length;
  const cfg = normalizeStConfig(room.stConfig);
  const target = targetWithJitter(cfg, room.stTargetJitter);
  const demonVariety = target != null && setupRand() < .6;
  const fixed = demonVariety ? pick(BMR_GROUPS.demon, setupRand) : undefined;
  const bag = target == null ? bmrSampleBag(n) : softPick(
    Array.from({ length: 48 }, () => bmrSampleBag(n, setupRand, fixed)),
    roles => -Math.abs(logistic(bmrSetupScore(roles) + BMR_SETUP_BIAS[n]) - target), temperatureOf(cfg));
  const roles = bmrAssignRoles(bag, seatInfo, cfg);
  const draft = bmrValidateSetup(room, { roles });
  return { ...draft, ...bmrDescribeSetup(draft), target, demonVariety };
}

export function bmrOnSetup(room, plan) {
  (room.ledger ??= []).push({ t: 'bmr_setup', day: 0, grandchild: plan.grandchild ?? null, lunaticDemon: plan.lunaticDemon ?? null });
  room.setupZ = Math.round(bmrSetupZ(plan.roles) * 1000) / 1000;
  clearReminders(room, r => r.key === 'grandchild');
  const by = plan.roles.indexOf('grandmother');
  if (by >= 0 && plan.grandchild != null) addReminder(room, { key: 'grandchild', seat: plan.grandchild, by, source: 'grandmother', while: 'always' });
  room.bmrLunaticDemon = plan.roles.includes('lunatic') ? plan.lunaticDemon : null;
}

export function bmrAfterDeal(room, plan) {
  const i = plan.roles.indexOf('lunatic');
  if (i < 0) return;
  const demon = plan.roles.findIndex(r => BMR_GROUPS.demon.includes(r));
  addLog(room, `【恶魔首夜信息】${i + 1} 号「${room.seats[i].name}」是疯子。`, { seat: demon });
  if (plan.roles.length < 7) {
    addLog(room, `【弦月局规则】当前为 ${plan.roles.length} 人弦月局，恶魔与爪牙首夜互不认识，且恶魔不获得不在场伪装身份。`, { seat: i });
    return;
  }
  const minions = plan.lunaticMinions.map(j => `${j + 1}号「${room.seats[j].name}」`).join('、');
  const bluffs = plan.lunaticBluffs.map(r => BMR_ROLES[r][0]).join('、');
  addLog(room, `【恶魔首夜信息】你的爪牙同伴是：${minions || '无'}。本局不在场的三个善良身份伪装：${bluffs}。`, { seat: i });
}
