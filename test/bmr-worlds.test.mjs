import test from 'node:test';
import assert from 'node:assert/strict';
import { bmrWorlds, bmrWorldFacts } from '../editions/bmr/evidence.mjs';
import { makeContext } from '../ai/belief.mjs';
import { evaluate } from '../ai/evaluate.mjs';

function example(n, ledger) {
  return { edition: 'bmr', day: 3, phase: 'day', ledger, seats: Array.from({ length: n }, (_, i) => ({
    role: i === 0 ? 'zombuul' : 'fool', alive: i > 1, occupantType: 'human'
  })) };
}

test('Property 12 · 每种人数和爪牙数的合法三元组无重无漏，二次死亡不可假死', () => {
  for (let n = 5; n <= 15; n++) for (let m = 1; m <= 3; m++) {
    const W = bmrWorlds(n, m);
    const room = example(n, [
      { t: 'death', day: 1, seat: 0 }, { t: 'death', day: 1, seat: 1 },
      { t: 'bmr_revive', day: 2, seat: 1 }, { t: 'death', day: 3, seat: 1 }
    ]);
    const types = bmrWorldFacts(room).demonTypes();
    let combinations = 1;
    for (let k = 1; k <= m; k++) combinations *= (n - k) / k;
    const seen = new Set();
    let legal = 0;
    for (let j = 0; j < W.n; j++) {
      const d = W.demon[j], mask = W.mask[j], t = W.type[j];
      assert.ok(d >= 0 && d < n && mask < 1 << n && (mask & (1 << d)));
      assert.equal(mask.toString(2).split('1').length, m + 2);
      assert.ok(t === 0 || t === 1);
      seen.add([d, mask, t].join('/'));
      const possible = !!(types[d] & (1 << t));
      assert.equal(possible, d > 1 || (d === 0 && t === 1));
      legal += Number(possible);
    }
    assert.equal(W.n, seen.size);
    assert.equal(W.n, Math.round(2 * n * combinations));
    assert.equal(legal, Math.round((2 * n - 3) * combinations));
  }
});

test('公开死亡、平安夜和复活假设改变信念，驱魔结果和假死身份无影响', () => {
  const a = example(7, [{ t: 'death', day: 1, seat: 0 }, { t: 'death', day: 2, seat: 1, cause: 'night' }]);
  const b = structuredClone(a);
  b.seats[0].alive = b.seats[0].feigned = true;
  b.ledger[0].t = 'bmr_feign';
  b.ledger.push({ t: 'bmr_exorcist', day: 2, blocked: true, target: 0 });
  const ctx = makeContext(a), base = evaluate(ctx);
  assert.deepEqual(base.belief, evaluate(makeContext(b)).belief);
  assert.ok(base.belief[0] > 0);
  assert.ok(Math.abs(base.extra.typedP - ctx.facts.posterior.zombuul) < 1e-9);
  const revival = evaluate(ctx, { revives: [0] });
  assert.equal(revival.demonSeat, 0);
  assert.equal(base.alive[0], false);
  assert.ok(revival.belief[0] > base.belief[0]);
  const quiet = bmrWorldFacts(example(7, a.ledger.slice(0, 1)));
  assert.ok(quiet.posterior.zombuul > ctx.facts.posterior.zombuul);
  assert.ok(Math.abs(Object.values(quiet.posterior).reduce((a, b) => a + b) - 1) < 1e-9);
});

test('同一玩家的多晚观察作为单一来源，重复报告不重复折算噪声', () => {
  const room = example(7, ['bmr_exorcist', 'bmr_exorcist', 'bmr_gambler'].map((k, i) => ({
    t: 'bmr_observation', day: 2, seat: i < 2 ? 3 : 4, ev: { k, target: 2, guess: 'po', quiet: true }
  })));
  const ctx = makeContext(room);
  assert.equal(ctx.sources.size, 2);
  assert.equal(ctx.sources.get(3).k, 1);
  assert.ok(evaluate(ctx).belief[2] > evaluate(ctx).belief[5]);
});
