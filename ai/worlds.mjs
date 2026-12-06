// 可能世界的枚举：所有"恶魔座位 + 爪牙集合"组合（按人数缓存）。

const COMBOS = new Map();
export function combos(n, k) {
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
export function worlds(N, m) {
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

export function adjPairs(mask, N) {
  const rot = (mask >>> 1) | ((mask & 1) << (N - 1));
  return popcount(mask & rot);
}
