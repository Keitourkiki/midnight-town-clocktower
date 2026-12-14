// 公开信念：在可能世界上累积证据权重，得到"线下交流后全桌会多怀疑谁"。

import { consistent, deathKeysOf, evidenceSig, itemLikFor, itemNoise, mixSource, publicLik, sourceParams } from './evidence.mjs';
import { worlds } from './worlds.mjs';
import { editionOf } from '../rules/registry.mjs';
import { getBaseSetup } from '../rules/setup-counts.mjs';

/**
 * 剧本可以给世界加一个"类型"维度（梦殒春宵：恶魔是不是涡流），并给出每个世界的先验权重与公开的局面事实
 * （每天谁投了票、谁提名了……，供证据判定使用）。暗流涌动没有这些：世界只有"恶魔座位 + 邪恶阵营"，先验都是 1。
 */
function worldsOf(room, N, m) {
  const ed = editionOf(room);
  return ed.worlds ? ed.worlds(N, m) : worlds(N, m);
}

/**
 * opts（只供模拟使用）：ledger = 只用这部分账本（某名玩家知道的信息）；sourceParams(e) = 覆盖信息来源的分享/可靠程度。
 * 不带 opts 时按房间状态缓存（账本长度、天数、阶段、生死与真人分布不变时结果不变；ctx 只读）。
 */
const CTX_CACHE = new WeakMap();
export function makeContext(room, opts = {}) {
  if (opts.ledger || opts.sourceParams) return buildContext(room, opts);
  const stamp = `${room.edition || ''}|${room.ledger?.length || 0}|${room.day}|${room.phase}|${room.seats.map(s => `${s.alive ? 1 : 0}${s.occupantType === 'human' ? 1 : 0}`).join('')}`;
  const hit = CTX_CACHE.get(room);
  if (hit && hit.stamp === stamp) return hit.ctx;
  const ctx = buildContext(room, opts);
  CTX_CACHE.set(room, { stamp, ctx });
  return ctx;
}

function buildContext(room, opts) {
  const N = room.seats.length;
  const m = getBaseSetup(N).minion;
  const W = worldsOf(room, N, m);
  const alive = room.seats.map(s => s.alive);
  const deathKey = deathKeysOf(room);
  const ed = editionOf(room);
  const facts = ed.worldFacts ? ed.worldFacts(room) : undefined;
  const w = ed.worldPrior ? ed.worldPrior(room, W, facts) : new Float64Array(W.n).fill(1);
  const T = W.type;
  const sources = new Map();
  const publicOf = ed.publicEvidenceOf;
  for (const e of opts.ledger || room.ledger || []) {
    if ((e.t === 'info' || (ed.observationKind && e.t === ed.observationKind)) && e.ev && !e.custom) {
      const p = opts.sourceParams ? opts.sourceParams(e) : sourceParams(room, e.seat, e.role);
      if (!p) continue;
      let src = sources.get(e.seat);
      if (!src) sources.set(e.seat, (src = { ...p, k: 0, nz: 1, seen: new Set(), lrel: new Float64Array(W.n).fill(1) }));
      const sig = evidenceSig(e.ev, e.day, deathKey);
      const repeat = src.seen.has(sig);
      src.seen.add(sig);
      const tm = facts ? { day: e.day, deathKey, facts } : { day: e.day, deathKey };
      const lik = itemLikFor(e.ev);
      for (let j = 0; j < W.n; j++) src.lrel[j] *= lik(W.demon[j], W.mask[j], N, alive, tm, T ? T[j] : 0);
      if (!repeat) {
        src.k++;
        src.nz *= itemNoise(e.ev, N, m);
      }
    } else {
      const ev = publicOf ? publicOf(e) : null;
      if (ev) for (let j = 0; j < W.n; j++) w[j] *= publicLik(ev, W.demon[j], W.mask[j], T ? T[j] : 0);
    }
  }
  for (const src of sources.values()) {
    for (let j = 0; j < W.n; j++) w[j] *= mixSource(src, src.lrel[j], src.nz);
  }
  return { room, N, m, W, w, sources, alive, deathKey, facts };
}

/** 在基础权重上追加一条假设的私密信息（并入该来源）与若干公开后果。 */
export function hypWeights(ctx, info, pub, possible = null, matches = null) {
  const { room, N, m, W, sources, alive, deathKey, facts } = ctx;
  const T = W.type;
  const w = Float64Array.from(ctx.w);
  if (info) {
    const p = sourceParams(room, info.seat, info.role);
    const src = sources.get(info.seat);
    const day = room.day || 1;
    if (p) {
      const nz0 = src ? src.nz : 1;
      const nz1 = src?.seen.has(evidenceSig(info.ev, day, deathKey)) ? nz0 : nz0 * itemNoise(info.ev, N, m);
      const tm = facts ? { day, deathKey, facts } : { day, deathKey };
      const lik = itemLikFor(info.ev, matches);
      for (let j = 0; j < W.n; j++) {
        // 只略过这次假设一定不会读的权重，保留缓存以供下一次复活等假设使用。
        if (possible && !possible[W.demon[j]]) continue;
        const lr0 = src ? src.lrel[j] : 1;
        const old = src ? mixSource(src, lr0, nz0) : 1;
        w[j] = (w[j] / old) * mixSource(src || p, lr0 * lik(W.demon[j], W.mask[j], N, alive, tm, T ? T[j] : 0, j), nz1);
      }
    }
  }
  for (const ev of pub || []) for (let j = 0; j < W.n; j++) w[j] *= publicLik(ev, W.demon[j], W.mask[j], T ? T[j] : 0);
  return w;
}

// 票型压力：只有接近处决门槛的票才说明全桌真的在怀疑谁；加平滑底数，前期权重很低。
export function votePressure(room, alive) {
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

/** 某个世界（恶魔座位 + 全部邪恶座位，梦殒春宵另有世界类型）能否同时解释信息账本里的所有信息（测试与调试用）。 */
export function worldExplains(room, demon, evilSeats, type = 0) {
  const N = room.seats.length;
  const alive = room.seats.map(s => s.alive);
  const deathKey = deathKeysOf(room);
  const facts = editionOf(room).worldFacts?.(room);
  let mask = 0;
  for (const i of evilSeats) mask |= 1 << i;
  return (room.ledger || []).every(e => !(e.t === 'info' && e.ev && !e.custom)
    || consistent(e.ev, demon, mask, N, alive, facts ? { day: e.day, deathKey, facts } : { day: e.day, deathKey }, type));
}
