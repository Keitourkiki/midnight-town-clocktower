// 梦殒春宵的证据种类与世界类型。AI 说书人的公开信念（ai/belief.mjs）只通过剧本登记读取这里的定义。
//
// 世界 = 现在的恶魔座位 d + 邪恶阵营 mask + 类型 type（0：恶魔不是涡流；1：恶魔是涡流）。涡流世界里镇民的信息一律为假，
// 所以同一条信息在两类世界里的含义正好相反；先验按开局时恶魔是涡流的概率给，"某天没人被处决、对局却继续了"会压低涡流世界。
//
// 世界只知道阵营、不知道每个人的具体角色，所以不用暗流涌动的"成立/不成立"，而是给出相对似然 lik（与 noise 同一尺度）：
//   lik(ev, d, mask, N, alive, tm, type) ≈ P(说书人给出这条信息 | 世界) × 常数（同一种信息的常数相同；多数信息完全吻合时为 1，筑梦师最大为 1/3）。
// 这样"筑梦师看到 X 是【方古】或【某镇民】"会把 X 往恶魔那边推（但不排除 X 是善良的），涡流世界里则几乎不提供信息。
// 剧本的角色数（SNV_G 个善良角色、SNV_E 个邪恶角色、Mn 个爪牙角色）从角色表读出；"另外几种恶魔"在小局里不含方古。

import { formerDemon, worldBit } from '../../ai/evidence.mjs';
import { combos } from '../../ai/worlds.mjs';
import { SNV_GROUPS } from './roles.mjs';

const SNV_G = SNV_GROUPS.townsfolk.length + SNV_GROUPS.outsider.length;
const SNV_E = SNV_GROUPS.minion.length + SNV_GROUPS.demon.length;
const SNV_MN = SNV_GROUPS.minion.length;
const SNV_TF_SHARE = SNV_GROUPS.townsfolk.length / SNV_G; // 善良玩家是镇民的先验
const snvIsDemonKey = r => SNV_GROUPS.demon.includes(r);
const snvIsMinionKey = r => SNV_GROUPS.minion.includes(r);
const SNV_VORTOX = 1;

/** 不涉及涡流的恶魔种类（7 人以下的 AI 配板不放方古）。 */
const snvOtherDemons = N => SNV_GROUPS.demon.filter(r => r !== 'vortox' && !(N < 7 && r === 'fanggu'));

/** 现在的恶魔恰好是 role 的概率（世界只知道是不是涡流）。 */
function snvDemonIs(role, type, N) {
  if (role === 'vortox') return type === SNV_VORTOX ? 1 : 0;
  if (type === SNV_VORTOX) return 0;
  return snvOtherDemons(N).includes(role) ? 1 / snvOtherDemons(N).length : 0;
}

/** 座位 x 在这个世界里恰好是角色 role 的概率。 */
function snvRoleProb(x, role, d, mask, N, type) {
  if (snvIsDemonKey(role)) return x === d ? snvDemonIs(role, type, N) : 0;
  if (snvIsMinionKey(role)) return worldBit(mask, x) && x !== d ? 1 / SNV_MN : 0;
  return worldBit(mask, x) ? 0 : 1 / SNV_G;
}

/** 信息所在时刻（夜晚 day 的结算之后、次日白天的处决之前）座位 x 是否已经死亡。 */
const snvDeadAt = (tm, x) => (tm?.deathKey?.[x] ?? Infinity) < 2 * (tm?.day ?? Infinity) + 0.5;

/** 恶魔到最近爪牙的步数（死者也算座位）；没有爪牙时为 null。 */
function snvClockOf(d, mask, N) {
  let best = null;
  for (let x = 0; x < N; x++) {
    if (x === d || !worldBit(mask, x)) continue;
    const k = Math.min((x - d + N) % N, (d - x + N) % N);
    if (best == null || k < best) best = k;
  }
  return best;
}

/** 两种答案以上、真假确定的信息：正常世界只有真答案（=1），涡流世界在 K−1 个假答案里随便给一个。 */
const snvExact = (ok, type, K) => (type === SNV_VORTOX ? (ok ? 0 : 1 / Math.max(1, K - 1)) : ok ? 1 : 0);
/** 真假只有一定概率的信息（p = 在这个世界里为真的概率）。 */
const snvSoft = (p, type) => (type === SNV_VORTOX ? 1 - p : p);

/** 陈述 DSL 在这个世界里为真的概率（博学者、艺术家）。 */
export function statementProb(s, d, mask, N, tm, type) {
  const bit = i => worldBit(mask, i);
  const aliveAt = i => !snvDeadAt(tm, i);
  switch (s?.k) {
    case 'role_is': return snvRoleProb(s.seat, s.role, d, mask, N, type);
    case 'align_is': return (bit(s.seat) ? 'evil' : 'good') === s.align ? 1 : 0;
    case 'team_is':
      if (s.team === 'demon') return s.seat === d ? 1 : 0;
      if (s.team === 'minion') return bit(s.seat) && s.seat !== d ? 1 : 0;
      return bit(s.seat) ? 0 : s.team === 'townsfolk' ? SNV_TF_SHARE : 1 - SNV_TF_SHARE;
    case 'same_align': return bit(s.a) === bit(s.b) ? 1 : 0;
    case 'role_in_play':
      if (snvIsDemonKey(s.role)) return snvDemonIs(s.role, type, N);
      if (snvIsMinionKey(s.role)) return Math.min(1, (snvPopcount(mask) - 1) / SNV_MN);
      return Math.min(1, (N - snvPopcount(mask)) / SNV_G);
    case 'demon_is_role': return snvDemonIs(s.role, type, N);
    case 'demon_among': return (s.seats || []).includes(d) ? 1 : 0;
    case 'evil_count_among': return (s.seats || []).filter(bit).length === s.n ? 1 : 0;
    case 'evil_neighbors': {
      const nb = [];
      for (const dir of [-1, 1]) {
        for (let k = 1; k < N; k++) {
          const j = (((s.seat + dir * k) % N) + N) % N;
          if (aliveAt(j)) { if (j !== s.seat) nb.push(j); break; }
        }
      }
      return [...new Set(nb)].filter(bit).length === s.n ? 1 : 0;
    }
    case 'dead_evil_count': {
      let n = 0;
      for (let x = 0; x < N; x++) if (!aliveAt(x) && bit(x)) n++;
      return n === s.n ? 1 : 0;
    }
    case 'minion_next_to_demon': return [-1, 1].some(k => bit((d + k + N) % N)) ? 1 : 0;
    default: return 0.5; // 外来者人数等：世界里看不出来
  }
}

function snvPopcount(x) {
  let n = 0;
  for (let v = x >>> 0; v; v &= v - 1) n++;
  return n;
}

/** 若干次独立猜测里恰好猜对 n 个的概率。 */
function snvCountProb(ps, n) {
  let dist = [1];
  for (const p of ps) {
    const next = new Array(dist.length + 1).fill(0);
    dist.forEach((q, k) => { next[k] += q * (1 - p); next[k + 1] += q * p; });
    dist = next;
  }
  return dist[n] ?? 0;
}

const snvVoted = (tm, day, d) => (tm?.facts?.voters?.[day] || []).includes(d);
const snvMinionNominated = (tm, day, d, mask) => (tm?.facts?.nominators?.[day] || []).some(x => x !== d && worldBit(mask, x));

export const SNV_INFO_EVIDENCE = {
  clock: {
    lik: (ev, d, mask, N, alive, tm, type) => snvExact(ev.n === snvClockOf(d, mask, N), type, Math.floor(N / 2)),
    noise: (ev, N) => 1 / Math.max(1, Math.floor(N / 2))
  },
  // 筑梦师：真信息里"他的角色"一定在两者之中；世界只知道阵营，所以按"他恰好是那个角色"的概率给似然（乘 SNV_G 归一）。
  dream: {
    lik(ev, d, mask, N, alive, tm, type) {
      const x = ev.x;
      if (type === SNV_VORTOX) {
        if (!worldBit(mask, x)) return 1 / SNV_E;
        if (x === d) return ev.evil === 'vortox' ? 0 : 1 / (SNV_E - 1);
        return (snvIsMinionKey(ev.evil) ? 1 - 1 / SNV_MN : 1) / (SNV_E - 1);
      }
      if (!worldBit(mask, x)) return 1 / SNV_E;
      return snvRoleProb(x, ev.evil, d, mask, N, type);
    },
    noise: () => 1 / SNV_E,
    floor: 1 / SNV_E
  },
  flower: {
    lik: (ev, d, mask, N, alive, tm, type) => snvExact(ev.yes === snvVoted(tm, tm.day - 1, d), type, 2),
    noise: () => 0.5
  },
  crier: {
    lik: (ev, d, mask, N, alive, tm, type) => snvExact(ev.yes === snvMinionNominated(tm, tm.day - 1, d, mask), type, 2),
    noise: () => 0.5
  },
  oracle: {
    lik(ev, d, mask, N, alive, tm, type) {
      let dead = 0;
      let evil = 0;
      for (let x = 0; x < N; x++) if (snvDeadAt(tm, x)) { dead++; if (worldBit(mask, x)) evil++; }
      return snvExact(ev.n === evil, type, dead + 1);
    },
    noise: (ev, N) => 1 / Math.max(2, Math.min(N, ev.n + 2))
  },
  same: {
    lik: (ev, d, mask, N, alive, tm, type) => snvExact(ev.yes === (worldBit(mask, ev.a) === worldBit(mask, ev.b)), type, 2),
    noise: () => 0.5
  },
  juggle: {
    lik(ev, d, mask, N, alive, tm, type) {
      const ps = (ev.guesses || []).map(g => snvRoleProb(g.seat, g.role, d, mask, N, type));
      const p = snvCountProb(ps, ev.n);
      return type === SNV_VORTOX ? (1 - p) / Math.max(1, ps.length) : p;
    },
    noise: ev => 1 / ((ev.guesses?.length || 0) + 1)
  },
  // 贤者：两人之一是杀死他的恶魔（现在的恶魔，或当晚之后才死去的前任恶魔）。
  sage: {
    lik(ev, d, mask, N, alive, tm, type) {
      const hit = [ev.a, ev.b].some(x => x === d || formerDemon(mask, alive, tm, x));
      const pairs = ((N - 1) * (N - 2)) / 2;
      return type === SNV_VORTOX ? (hit ? 0 : (N - 2) / Math.max(1, pairs - (N - 2))) : hit ? 1 : 0;
    },
    noise: (ev, N) => (N - 2) / Math.max(1, ((N - 1) * (N - 2)) / 2)
  },
  // 博学者：健康时一真一假；涡流世界两条都假。
  savant: {
    lik(ev, d, mask, N, alive, tm, type) {
      const p1 = statementProb(ev.a, d, mask, N, tm, type);
      const p2 = statementProb(ev.b, d, mask, N, tm, type);
      return type === SNV_VORTOX ? (1 - p1) * (1 - p2) : p1 * (1 - p2) + p2 * (1 - p1);
    },
    noise: () => 0.5
  },
  artist: {
    lik(ev, d, mask, N, alive, tm, type) {
      const p = statementProb(ev.q, d, mask, N, tm, type);
      return snvSoft(ev.yes ? p : 1 - p, type);
    },
    noise: () => 0.5
  }
  // 数学家的数字只与"谁的能力失效"有关，世界里看不出来，不登记。
};

export const SNV_PUBLIC_EVIDENCE = {
  // 恶魔很少在夜里杀自己的爪牙（亡骨魔会，所以比暗流涌动的 0.3 宽一些）。
  snv_nightdeath: (ev, d, mask) => (ev.x !== d && worldBit(mask, ev.x) ? 0.45 : 1),
  // 洗脑师、女巫通常选善良玩家：因疯狂被处决、提名后被诅咒死亡的人更可能是善良的。
  snv_mad: (ev, d, mask) => (worldBit(mask, ev.x) ? 0.5 : 1),
  snv_witch: (ev, d, mask) => (worldBit(mask, ev.x) ? 0.5 : 1),
  // 呆瓜公开选人后对局继续：被选的人是善良的（除非呆瓜醉/毒）。
  snv_klutz: (ev, d, mask) => (worldBit(mask, ev.x) ? 0.15 : 1)
};

/** 账本条目 → 公开事件；其他条目返回 null。 */
export function snvPublicEvidence(e) {
  if (e.t === 'death' && e.cause === 'night') return { k: 'snv_nightdeath', x: e.seat };
  if (e.t === 'death' && e.cause === 'exec' && e.mad) return { k: 'snv_mad', x: e.seat };
  if (e.t === 'death' && e.cause === 'witch') return { k: 'snv_witch', x: e.seat };
  if (e.t === 'klutz') return { k: 'snv_klutz', x: e.x };
  return null;
}

/** 公开的局面事实：每天谁投过赞成、谁发起过提名；白天没人被处决、对局却继续了的天数（涡流本该获胜）。 */
export function snvWorldFacts(room) {
  const voters = {};
  const nominators = {};
  const execDays = new Set();
  let lastDay = 0;
  for (const e of room.ledger || []) {
    if (e.t === 'vote') (voters[e.day] = voters[e.day] || []).push(...(e.voters || []));
    if (e.t === 'nom' && e.from >= 0) (nominators[e.day] = nominators[e.day] || []).push(e.from);
    if (e.t === 'death' && e.cause === 'exec') execDays.add(e.day);
    if (e.t === 'phase' && e.phase === 'day') lastDay = e.day;
  }
  // 第 d 天结束（进入第 d+1 夜）且对局还在继续：当天没人被处决就说明涡流不在（或醉/毒）。
  const finished = room.phase === 'end' ? lastDay : room.phase === 'night' ? room.day - 1 : lastDay - 1;
  let quietDays = 0;
  for (let d = 1; d <= finished; d++) if (!execDays.has(d)) quietDays++;
  return { voters, nominators, quietDays };
}

const SNV_TYPED = new Map();
/** 带类型的世界：每个"恶魔座位 + 邪恶阵营"组合各有"不是涡流"与"是涡流"两份。 */
export function snvWorlds(N, m) {
  const key = `${N}:${m}`;
  if (SNV_TYPED.has(key)) return SNV_TYPED.get(key);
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
  const n = demon.length;
  const W = {
    n: 2 * n,
    demon: Int8Array.from([...demon, ...demon]),
    mask: Int32Array.from([...mask, ...mask]),
    type: Int8Array.from({ length: 2 * n }, (_, j) => (j < n ? 0 : SNV_VORTOX))
  };
  SNV_TYPED.set(key, W);
  return W;
}

/** 世界的先验：恶魔是涡流的开局概率（AI 配板在各种恶魔里均匀抽，小局不放方古），每个"安静的一天"再乘 0.05。 */
export function snvWorldPrior(room, W, facts) {
  const N = room.seats.length;
  const pv = 1 / (snvOtherDemons(N).length + 1);
  const quiet = 0.05 ** (facts?.quietDays || 0);
  const w = new Float64Array(W.n);
  for (let j = 0; j < W.n; j++) w[j] = W.type[j] === SNV_VORTOX ? pv * quiet : 1 - pv;
  return w;
}

/** 公开视角下"恶魔是涡流"的概率（供胜率特征使用）。 */
export function vortoxBelief(ctx) {
  const { W, w, alive } = ctx;
  if (!W.type) return 0;
  let z = 0;
  let v = 0;
  for (let j = 0; j < W.n; j++) {
    if (!alive[W.demon[j]]) continue;
    z += w[j];
    if (W.type[j] === SNV_VORTOX) v += w[j];
  }
  return z > 0 ? v / z : 0;
}
