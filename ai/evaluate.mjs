// 局势评估：公开信念（每个座位是恶魔的概率）+ 实时胜率，可叠加一条假设的信息或公开后果。

import { hypWeights, makeContext, votePressure } from './belief.mjs';
import { pendingInfoOf, stateFeatures, winChance } from './winmodel.mjs';

/** 当前局势的特征向量（供校准脚本与对局记录使用）。 */
export function currentFeatures(room) {
  const r = evaluate(makeContext(room));
  const roles = room.seats.map(s => s.role);
  return stateFeatures(room, roles, r.alive, r.demonSeat, r.pTrue, pendingInfoOf(room));
}

export function evaluate(ctx, hyp = {}) {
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

/** 公开视角下每个座位是恶魔的概率（供 AI 补位玩家/模拟对局使用）。 */
export function publicDemonBelief(room) {
  return evaluate(makeContext(room)).belief;
}

/** 只用部分信息时每个座位是恶魔的概率（模拟 v2：某名玩家自己知道的信息）。opts 见 makeContext。 */
export function beliefFromLedger(room, opts) {
  return evaluate(makeContext(room, opts)).belief;
}
