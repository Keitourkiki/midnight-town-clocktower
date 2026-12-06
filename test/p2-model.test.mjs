// P2 模型改动：按答案空间的噪声、按人数分组的胜率系数、模型版本开关、并行自对局与串行逐局相同。
import test from 'node:test';
import assert from 'node:assert/strict';
import { setModelVariant, modelVariant } from '../ai/model.mjs';
import { itemNoise } from '../ai/evidence.mjs';
import { WIN_COEF, WIN_COEF_V2, WIN_FEATURES, winCoefFor, winGroupOf } from '../ai/winmodel.mjs';
import { runPool } from '../scripts/lib/sim-pool.mjs';
import { baselineRow } from '../scripts/lib/sim-worker.mjs';
import { playGameSafe, seedGame, unseedGame, warmSetupBaselines } from '../scripts/simulate.mjs';

test('按答案空间的噪声：共情者 1/3、占卜 1/2、洗衣妇几乎总与世界相容；v1 开关下一律 0.5', () => {
  try {
    setModelVariant('v2');
    assert.equal(itemNoise({ k: 'empath', nb: [1, 2], n: 1 }, 7, 1), 1 / 3);
    assert.equal(itemNoise({ k: 'ft', a: 1, b: 2, yes: true }, 7, 1), 0.5);
    const ww = itemNoise({ k: 'pair_tf', a: 1, b: 2 }, 7, 1);
    assert.ok(ww > 0.9 && ww < 1, `洗衣妇 ${ww}`);
    const inv = itemNoise({ k: 'pair_min', a: 1, b: 2 }, 7, 1);
    assert.ok(inv > 0.3 && inv < 0.4, `调查员 ${inv}`);
    assert.ok(itemNoise({ k: 'reveal', x: 1, role: 'imp' }, 7, 1) < itemNoise({ k: 'reveal', x: 1, role: 'chef' }, 7, 1), '显示邪恶角色的随机答案更少见');
    assert.equal(itemNoise({ k: 'no_out' }, 7, 1), 1, '没有登记的种类不说明来源可靠');
    setModelVariant('v1');
    for (const ev of [{ k: 'empath', nb: [1, 2], n: 1 }, { k: 'pair_tf', a: 1, b: 2 }, { k: 'no_out' }]) assert.equal(itemNoise(ev, 7, 1), 0.5);
  } finally {
    setModelVariant('v2');
  }
});

test('胜率系数：v2 按 5–6 / 7–9 / 10–15 人分组，长度与特征表一致；v1 开关下用 v1 的单组系数', () => {
  assert.deepEqual([5, 6, 7, 9, 10, 15].map(winGroupOf), ['small', 'small', 'mid', 'mid', 'big', 'big']);
  for (const g of ['small', 'mid', 'big']) assert.equal(WIN_COEF_V2[g].length, WIN_FEATURES.length, `${g}：每个特征都有系数`);
  try {
    setModelVariant('v1');
    assert.equal(winCoefFor(13), WIN_COEF);
    assert.deepEqual(modelVariant(), { noise: 'flat', coef: 'v1' });
  } finally {
    setModelVariant('v2');
  }
  assert.equal(winCoefFor(13), WIN_COEF_V2.big);
  assert.throws(() => setModelVariant('v3'), /未知的模型版本/);
});

test('并行自对局与串行逐局相同（每局只取决于自己的种子）', async () => {
  const jobs = [7, 10].flatMap(players => [0, 1, 2].map(g => ({ players, mode: 'balanced', seed: 'pooltest', g, intensity: 0.7 })));
  const par = await runPool(jobs, { kind: 'row', threads: 2, batch: 2 });
  warmSetupBaselines();
  const seq = jobs.map(j => {
    seedGame(`${j.seed}:${j.players}:${j.g}`);
    try { return baselineRow(playGameSafe({ players: j.players, mode: j.mode, intensity: j.intensity }), j.seed, j.g); } finally { unseedGame(); }
  });
  assert.deepEqual(par, seq);
});
