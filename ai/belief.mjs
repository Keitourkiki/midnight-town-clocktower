// 公开信念：在可能世界上累积证据权重，得到"线下交流后全桌会多怀疑谁"。

import { consistent, deathKeysOf, evidenceSig, itemLik, itemNoise, mixSource, publicLik, sourceParams } from './evidence.mjs';
import { worlds } from './worlds.mjs';
import { editionOf } from '../rules/registry.mjs';
import { getBaseSetup } from '../rules/setup-counts.mjs';

/**
 * opts（只供模拟使用）：ledger = 只用这部分账本（某名玩家知道的信息）；sourceParams(e) = 覆盖信息来源的分享/可靠程度。
 */
export function makeContext(room, opts = {}) {
  const N = room.seats.length;
  const m = getBaseSetup(N).minion;
  const W = worlds(N, m);
  const alive = room.seats.map(s => s.alive);
  const deathKey = deathKeysOf(room);
  const w = new Float64Array(W.n).fill(1);
  const sources = new Map();
  const publicOf = editionOf(room).publicEvidenceOf;
  for (const e of opts.ledger || room.ledger || []) {
    if (e.t === 'info' && e.ev && !e.custom) {
      const p = opts.sourceParams ? opts.sourceParams(e) : sourceParams(room, e.seat, e.role);
      if (!p) continue;
      let src = sources.get(e.seat);
      if (!src) sources.set(e.seat, (src = { ...p, k: 0, nz: 1, seen: new Set(), lrel: new Float64Array(W.n).fill(1) }));
      const sig = evidenceSig(e.ev, e.day, deathKey);
      const repeat = src.seen.has(sig);
      src.seen.add(sig);
      const tm = { day: e.day, deathKey };
      for (let j = 0; j < W.n; j++) src.lrel[j] *= itemLik(e.ev, W.demon[j], W.mask[j], N, alive, tm);
      if (!repeat) {
        src.k++;
        src.nz *= itemNoise(e.ev, N, m);
      }
    } else {
      const ev = publicOf ? publicOf(e) : null;
      if (ev) for (let j = 0; j < W.n; j++) w[j] *= publicLik(ev, W.demon[j], W.mask[j]);
    }
  }
  for (const src of sources.values()) {
    for (let j = 0; j < W.n; j++) w[j] *= mixSource(src, src.lrel[j], src.nz);
  }
  return { room, N, m, W, w, sources, alive, deathKey };
}

/** 在基础权重上追加一条假设的私密信息（并入该来源）与若干公开后果。 */
export function hypWeights(ctx, info, pub) {
  const { room, N, m, W, sources, alive, deathKey } = ctx;
  const w = Float64Array.from(ctx.w);
  if (info) {
    const p = sourceParams(room, info.seat, info.role);
    const src = sources.get(info.seat);
    const day = room.day || 1;
    if (p) {
      const nz0 = src ? src.nz : 1;
      const nz1 = src?.seen.has(evidenceSig(info.ev, day, deathKey)) ? nz0 : nz0 * itemNoise(info.ev, N, m);
      const tm = { day, deathKey };
      for (let j = 0; j < W.n; j++) {
        const lr0 = src ? src.lrel[j] : 1;
        const old = src ? mixSource(src, lr0, nz0) : 1;
        w[j] = (w[j] / old) * mixSource(src || p, lr0 * itemLik(info.ev, W.demon[j], W.mask[j], N, alive, tm), nz1);
      }
    }
  }
  for (const ev of pub || []) for (let j = 0; j < W.n; j++) w[j] *= publicLik(ev, W.demon[j], W.mask[j]);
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

/** 某个世界（恶魔座位 + 全部邪恶座位）能否同时解释信息账本里的所有信息（测试与调试用）。 */
export function worldExplains(room, demon, evilSeats) {
  const N = room.seats.length;
  const alive = room.seats.map(s => s.alive);
  const deathKey = deathKeysOf(room);
  let mask = 0;
  for (const i of evilSeats) mask |= 1 << i;
  return (room.ledger || []).every(e => !(e.t === 'info' && e.ev && !e.custom) || consistent(e.ev, demon, mask, N, alive, { day: e.day, deathKey }));
}
