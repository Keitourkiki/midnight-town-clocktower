// 局势评估：公开信念（每个座位是恶魔的概率）+ 实时胜率，可叠加一条假设的信息或公开后果。

import { hypWeights, makeContext, votePressure } from './belief.mjs';
import { pendingInfoOf, stateFeatures, winChance } from './winmodel.mjs';
import { roleTeam } from '../rules/registry.mjs';

/** 当前局势的特征向量（供校准脚本与对局记录使用）。 */
export function currentFeatures(room) {
  const r = evaluate(makeContext(room));
  const roles = room.seats.map(s => s.role);
  return stateFeatures(room, roles, r.alive, r.demonSeat, r.pTrue, pendingInfoOf(room), r.extra);
}

/**
 * hyp：info（一条假设的私密信息）、public（公开后果）、kills（将死的座位）、roleChanges（[座位, 角色]）、
 * revives（将复活的座位）、sick（将要醉/毒的座位，梦殒春宵的心上人与亡骨魔）。
 */
export function evaluate(ctx, hyp = {}, matches = null) {
  const { room, N, W } = ctx;
  const kills = new Set(hyp.kills || []);
  const alive = room.seats.map((s, i) => (s.alive || Boolean(hyp.revives?.includes(i))) && !kills.has(i));
  // 真存活用于胜负模型，公开的恶魔座位按世界类型单独判定。
  const eligible = ctx.facts?.demonTypes?.(hyp);
  const w = hyp.info || hyp.public?.length ? hypWeights(ctx, hyp.info, hyp.public, eligible || alive, matches) : ctx.w;
  const roles = room.seats.map(s => s.role);
  for (const [i, r] of hyp.roleChanges || []) roles[i] = r;
  // 按"恶魔类别"找恶魔（暗流涌动只有小恶魔，与 v1 相同）；梦殒春宵可能同时有两个恶魔，取座位号最小的存活恶魔。
  const demonSeat = roles.findIndex((r, i) => roleTeam(r) === 'demon' && alive[i]);

  const demon = new Float64Array(N);
  const T = W.type;
  let Z = 0;
  let V = 0;
  for (let j = 0; j < W.n; j++) {
    const d = W.demon[j];
    if (eligible ? !(eligible[d] & (1 << T[j])) : !alive[d]) continue;
    const x = w[j];
    demon[d] += x;
    Z += x;
    if (T && T[j]) V += x;
  }
  // 每个座位是邪恶的概率：只有局势分析（analyzeRoom）读它；给候选打分时不需要，所以用到时才算（与原来逐项相同的累加顺序）。
  let evilCache = null;
  const evilBelief = () => {
    if (evilCache) return evilCache;
    const evil = new Float64Array(N);
    for (let j = 0; j < W.n; j++) {
      if (eligible ? !(eligible[W.demon[j]] & (1 << T[j])) : !alive[W.demon[j]]) continue;
      const x = w[j];
      const msk = W.mask[j];
      for (let i = 0; i < N; i++) if ((msk >>> i) & 1) evil[i] += x;
    }
    if (Z > 0) for (let i = 0; i < N; i++) evil[i] /= Z;
    evilCache = Array.from(evil);
    return evilCache;
  };
  if (Z > 0) {
    for (let i = 0; i < N; i++) {
      demon[i] /= Z;
    }
  }
  const pr = votePressure(room, eligible ? eligible.map(Boolean) : alive);
  const belief = Array.from(demon, (x, i) => (pr ? (1 - pr.lambda) * x + pr.lambda * pr.p[i] : x));
  const pTrue = demonSeat === -1 ? 1 : belief[demonSeat] || 0;
  const pending = Math.max(0, pendingInfoOf(room) - (hyp.info ? 1 : 0));
  // 剧本模型的额外输入；暗流涌动没有世界类型，也没有醉/毒假设，保持 null（与 v1 的调用完全相同）。
  const extra = eligible ? { typedP: Z > 0 ? V / Z : 0, sick: hyp.sick || [] } : T || hyp.sick?.length ? { vortoxP: Z > 0 ? V / Z : 0, sick: hyp.sick || [] } : null;
  return {
    pGood: winChance(room, roles, alive, demonSeat, pTrue, pending, extra),
    pTrue,
    demonSeat,
    belief,
    get evilBelief() { return evilBelief(); },
    alive,
    extra,
    execLeft: Math.floor((alive.filter(Boolean).length - 1) / 2)
  };
}

/** 公开视角下每个座位是恶魔的概率（供 AI 补位玩家/模拟对局使用）。 */
export function publicDemonBelief(room) {
  return evaluate(makeContext(room)).belief;
}

/** 只用部分信息时每个座位是恶魔的概率（模拟 v2：某名玩家自己知道的信息）。opts 见 makeContext。 */
export function beliefFromLedger(room, opts) {
  return evaluate(makeContext(room, opts)).belief;
}
