// 带类型的世界只缓存静态组合。复活假设会重新打开已排除的恶魔座位。
import { worlds } from '../../ai/worlds.mjs';
import { BMR_GROUPS } from './roles.mjs';

const BMR_WORLDS = new Map();
export function bmrWorlds(N, m) {
  const key = N + ':' + m;
  if (!BMR_WORLDS.has(key)) {
    const base = worlds(N, m);
    const n = 2 * base.n;
    const demon = new Int8Array(n), mask = new Int32Array(n), type = new Int8Array(n);
    for (const offset of [0, base.n]) {
      demon.set(base.demon, offset);
      mask.set(base.mask, offset);
    }
    type.fill(1, base.n);
    BMR_WORLDS.set(key, { n, demon, mask, type });
  }
  return BMR_WORLDS.get(key);
}

// 只取公开生死，忽略死因来源、阵营与驱魔是否命中。假死后的真死不会再公告。
export function bmrWorldFacts(room) {
  const deaths = room.seats.map(() => 0);
  const dead = room.seats.map(() => false);
  const nights = new Map(), daytime = new Set(), diedTonight = new Set();
  const last = (room.day || 0) - Number(room.phase === 'night');
  for (const e of room.ledger || []) {
    if (e.day > last && (e.cause === 'night' || e.t === 'bmr_revive')) continue;
    if (e.t === 'bmr_revive') dead[e.seat] = false;
    if ((e.t !== 'death' && e.t !== 'bmr_feign') || dead[e.seat]) continue;
    deaths[e.seat]++;
    dead[e.seat] = true;
    if (e.cause === 'night') {
      nights.set(e.day, (nights.get(e.day) || 0) + 1);
      if (e.day === last) diedTonight.add(e.seat);
    } else daytime.add(e.day);
  }
  // 每晚 0、1、2、至少 3 人死亡的初始似然，留出其他角色造成的死亡和保护。
  const posterior = { zombuul: .25, pukka: .25, shabaloth: .25, po: .25 };
  for (let day = 2; day <= last; day++) {
    const count = Math.min(3, nights.get(day) || 0);
    posterior.zombuul *= (daytime.has(day - 1) ? [.68, .23, .07, .02] : [.31, .49, .15, .05])[count];
    posterior.pukka *= [.3, .5, .15, .05][count];
    posterior.shabaloth *= [.16, .34, .38, .12][count];
    posterior.po *= [.39, .34, .14, .13][count];
    const z = Object.values(posterior).reduce((a, b) => a + b);
    for (const k of Object.keys(posterior)) posterior[k] /= z;
  }
  // 位 0 为普通恶魔，位 1 为僵怖。假设处决首次死亡者时允许假死。
  function demonTypes(hyp = {}) {
    return deaths.map((n, i) => {
      if (hyp.kills?.includes(i)) return n === 0 ? 2 : 0;
      if (!dead[i] || hyp.revives?.includes(i)) return 3;
      return n === 1 ? 2 : 0;
    });
  }
  return { posterior, nights, deaths, diedTonight, demonTypes };
}

export function bmrWorldPrior(room, W, facts = bmrWorldFacts(room)) {
  const types = facts.demonTypes();
  const p = facts.posterior.zombuul;
  // 每类先验平分给合法座位。未开放的座位保留单座权重，评估时再按假设过滤。
  const weights = [1 - p, p].map((v, t) => v / Math.max(1, types.filter(x => x & (1 << t)).length));
  return Float64Array.from(W.type, t => weights[t]);
}

export const BMR_INFO_EVIDENCE = {
  bmr_grandmother: { holds: (e, d, mask) => !(mask & (1 << e.child)), noise: (e, N, m) => (N - m - 1) / N },
  bmr_chambermaid: {
    // 世界中只有恶魔类别可知，另一座位的唤醒概率边缘化。首夜只有普卡能主动选择。
    lik(e, d, mask, N, alive, tm, type) {
      if (!e.pair.includes(d)) return [.25, .5, .25][e.count];
      const wake = tm.day === 1 ? (type ? 0 : 1 / 3) : type ? .38 : .8;
      return [(1 - wake) / 2, .5, wake / 2][e.count];
    }, noise: () => 1 / 3
  },
  bmr_gambler: {
    lik(e, d, mask, N, alive, tm, type) {
      const plausible = BMR_GROUPS.demon.includes(e.guess)
        ? e.target === d && Boolean(type) === (e.guess === 'zombuul')
        : e.target !== d && Boolean(mask & (1 << e.target)) === BMR_GROUPS.minion.includes(e.guess);
      return plausible === e.survived ? 1 : e.survived ? .32 : .75;
    }
  },
  bmr_exorcist: { lik: (e, d) => d !== e.target ? 1 : e.quiet ? 1.7 : .65 }
};

export const BMR_PUBLIC_EVIDENCE = {
  bmr_returned: (e, d) => d === e.seat ? .15 : 1
};

export function bmrPublicEvidence(e) {
  return e.t === 'bmr_returned' ? { k: 'bmr_returned', seat: e.seat } : null;
}

// 赌徒与驱魔人只分享自己的尝试和黎明公告，不能得知赌错、被保护或驱魔命中与否。
export function bmrObservations(room) {
  const today = room.ledger.filter(e => e.day === room.day);
  const { diedTonight } = bmrWorldFacts({ ...room, phase: 'day' });
  for (const { t, seat, role, targets, chars } of today) {
    if (t !== 'act' || !targets?.length || !['gambler', 'exorcist'].includes(role)) continue;
    if (!today.some(e => e.t === 'bmr_woke' && e.seat === seat)) continue;
    const ev = role === 'gambler'
      ? { k: 'bmr_gambler', target: targets[0], guess: chars?.[0], survived: !diedTonight.has(seat) }
      : { k: 'bmr_exorcist', target: targets[0], quiet: !diedTonight.size };
    room.ledger.push({ t: 'bmr_observation', day: room.day, seat, role, ev });
  }
}
