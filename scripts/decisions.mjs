// 固定裁定点上的两个模型版本对照（v2 演进方案 P2 的 C4），以及"可反推性"指标。
//
//   node scripts/decisions.mjs                          # 默认 160 局（5/7/10/13 人 × balanced/newbie/hard），种子 c4
//   node scripts/decisions.mjs --games 400 --seed c4b --out docs/baseline/tb-decisions
//
// 做法：用当前模型（v2）带种子跑自对局，在每次裁定打分之前把房间状态与候选原样存下来；然后对每个裁定点，
// 分别用 v1、v2 模型（ai/model.mjs）在同一个随机种子下重新打分，比较两边的选择分布。
// 因为是同一批局面，差异只来自模型本身，不受"之后的局面因为选择不同而分叉"的影响。
//
// 可反推性：AI 选候选时依据"善良当前是否领先目标"（看不见的状态 A）。玩家能看到的是醉/毒玩家拿到真信息还是假信息（T）。
// 指标 = 互信息 I(T; A)（比特，越小越好）：在 A 不同时 T 的分布差多少。按每个裁定点的"真信息概率"计算期望，
// 不依赖一次抽样的结果。v1 与 v2 在同一批裁定点上计算，可以直接比较。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { playGameSafe, warmSetupBaselines, seedGame, unseedGame } from './simulate.mjs';
import { rankCandidates, setDecisionCapture } from '../ai/policy.mjs';
import { setModelVariant } from '../ai/model.mjs';
import { setRandomStreams, seededRandom } from '../core.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d = null) => {
  const i = process.argv.indexOf(`--${k}`);
  return i !== -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : d;
};
const games = Number(arg('games', 160));
const seed = arg('seed', 'c4');
const sizes = String(arg('sizes', '5,7,10,13')).split(',').map(Number);
const modes = String(arg('modes', 'balanced,newbie,hard')).split(',');
const agents = arg('agents', 'v1');

const H = p => (p <= 0 || p >= 1 ? 0 : -(p * Math.log2(p) + (1 - p) * Math.log2(1 - p)));
const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const r3 = x => (x == null ? null : Math.round(x * 1000) / 1000);

function kindOf(cands, meta) {
  if (cands.some(c => c.evidence)) return meta.droisoned ? 'info:醉/毒' : 'info:健康';
  if (cands.some(c => c.effect?.heir != null)) return '传位';
  if (cands.some(c => c.effect && 'victim' in c.effect)) return '镇长转移';
  return '白天即时裁定';
}

// ── 1. 采集裁定点 ──
warmSetupBaselines();
setModelVariant('v2');
const points = [];
let g = 0;
for (let k = 0; k < games; k++) {
  const players = sizes[k % sizes.length];
  const mode = modes[Math.floor(k / sizes.length) % modes.length];
  seedGame(`${seed}:${players}:${k}`);
  setDecisionCapture(({ room, candidates, meta }) => {
    points.push({ game: k, players, mode, room: structuredClone(room), candidates: structuredClone(candidates), meta: structuredClone(meta) });
  });
  try {
    playGameSafe({ players, mode, intensity: 0.7, agents });
  } finally {
    setDecisionCapture(null);
    unseedGame();
  }
  g++;
}
console.log(`采集 ${g} 局、${points.length} 个裁定点`);

// ── 2. 两个模型在同一批裁定点上打分 ──
function score(p, model, k) {
  setModelVariant(model);
  setRandomStreams({ rule: seededRandom(`${seed}:dp:${k}`), setup: seededRandom('s'), misc: seededRandom('m'), id: seededRandom('i') });
  try {
    const cands = structuredClone(p.candidates);
    const r = rankCandidates(structuredClone(p.room), cands, structuredClone(p.meta));
    const probs = Object.fromEntries(cands.map(c => [c.key, c.prob ?? 0]));
    const truthMass = cands.reduce((a, c) => a + (c.truthful ? c.prob ?? 0 : 0), 0);
    return { probs, best: r.sorted[0]?.key ?? null, pBefore: r.pBefore, target: r.target, truthMass };
  } finally {
    setRandomStreams(null);
  }
}

const rows = points.map((p, k) => ({ p, kind: kindOf(p.candidates, p.meta), v1: score(p, 'v1', k), v2: score(p, 'v2', k) }));
setModelVariant('v2');

// ── 3. 汇总 ──
function tv(a, b) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  let s = 0;
  for (const k of keys) s += Math.abs((a[k] || 0) - (b[k] || 0));
  return s / 2;
}

/** 互信息 I(T; A)：A = 善良当前是否领先目标（按该模型自己的估计），T = 醉/毒玩家拿到真信息。 */
function leak(list, side) {
  const xs = list.filter(r => r[side].target != null);
  if (xs.length < 10) return null;
  const ahead = xs.filter(r => r[side].pBefore > r[side].target);
  const behind = xs.filter(r => r[side].pBefore <= r[side].target);
  const pa = ahead.length / xs.length;
  const m1 = mean(ahead.map(r => r[side].truthMass)) ?? 0;
  const m0 = mean(behind.map(r => r[side].truthMass)) ?? 0;
  const mbar = pa * m1 + (1 - pa) * m0;
  return { n: xs.length, bits: r3(H(mbar) - (pa * H(m1) + (1 - pa) * H(m0)) ) , truthIfAhead: r3(m1), truthIfBehind: r3(m0), aheadShare: r3(pa) };
}

const kinds = [...new Set(rows.map(r => r.kind))].sort();
const table = kinds.map(kind => {
  const xs = rows.filter(r => r.kind === kind);
  return {
    kind,
    n: xs.length,
    tv: r3(mean(xs.map(r => tv(r.v1.probs, r.v2.probs)))),
    sameBest: r3(mean(xs.map(r => (r.v1.best === r.v2.best ? 1 : 0)))),
    pBeforeV1: r3(mean(xs.map(r => r.v1.pBefore))),
    pBeforeV2: r3(mean(xs.map(r => r.v2.pBefore))),
    truthMassV1: kind.startsWith('info') ? r3(mean(xs.map(r => r.v1.truthMass))) : null,
    truthMassV2: kind.startsWith('info') ? r3(mean(xs.map(r => r.v2.truthMass))) : null
  };
});
const droisoned = rows.filter(r => r.kind === 'info:醉/毒');
const leakV1 = leak(droisoned, 'v1');
const leakV2 = leak(droisoned, 'v2');

const out = path.resolve(ROOT, arg('out', 'docs/baseline/tb-decisions'));
const report = { generatedAt: new Date().toISOString(), seed, games: g, agents, points: rows.length, table, leak: { v1: leakV1, v2: leakV2 } };
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(`${out}.json`, JSON.stringify(report, null, 2) + '\n');

const pct = x => (x == null ? '—' : `${Math.round(x * 100)}%`);
const md = [
  `# 固定裁定点上的 v1 / v2 模型对照（${path.basename(out)}）`, '',
  `由 \`node scripts/decisions.mjs\` 生成：种子 \`${seed}\`，${g} 局（${sizes.join('/')} 人 × ${modes.join('/')}，模拟玩家 ${agents}），${rows.length} 个裁定点。`,
  '裁定点来自 v2 模型的自对局；每个点在同一个随机种子下分别用 v1、v2 打分。', '',
  '| 裁定类型 | 个数 | 选择分布的总变差距离 | 最优候选相同 | 打分前的善良胜率 v1 → v2 | 真信息概率 v1 → v2 |',
  '|---|---|---|---|---|---|',
  ...table.map(t => `| ${t.kind} | ${t.n} | ${t.tv} | ${pct(t.sameBest)} | ${pct(t.pBeforeV1)} → ${pct(t.pBeforeV2)} | ${t.truthMassV1 == null ? '—' : `${pct(t.truthMassV1)} → ${pct(t.truthMassV2)}`} |`),
  '', '## 可反推性（醉/毒玩家的信息）', '',
  '互信息 I(真/假信息; 善良是否领先目标)，单位比特，越小越难从信息真假反推 AI 的判断。',
  '', '| 模型 | 裁定点 | 互信息 | 领先时真信息概率 | 落后时真信息概率 | 领先的比例 |', '|---|---|---|---|---|---|',
  ...[['v1', leakV1], ['v2', leakV2]].map(([m, l]) => (l ? `| ${m} | ${l.n} | ${l.bits} | ${pct(l.truthIfAhead)} | ${pct(l.truthIfBehind)} | ${pct(l.aheadShare)} |` : `| ${m} | — | — | — | — | — |`)),
  ''
];
fs.writeFileSync(`${out}.md`, md.join('\n'));
console.log(md.join('\n'));
