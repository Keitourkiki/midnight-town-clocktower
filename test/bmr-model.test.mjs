import test from 'node:test';
import assert from 'node:assert/strict';
import { seededRandom, setRandomStreams } from '../core/random.mjs';
import { BMR_WIN_FEATURES, BMR_WIN_SIGN, bmrStateFeatures, bmrWinCoefFor } from '../editions/bmr/winmodel.mjs';
import { BMR_ROLE_PRIOR } from '../editions/bmr/knowledge.mjs';
import { BMR_ROLES } from '../editions/bmr/roles.mjs';
import { bmrIsStandard, bmrPlanSetup, bmrSampleBag, bmrSetupZ } from '../editions/bmr/setup.mjs';

test('按风格选择角色袋，混合落座保留原袋，随机配板的 z 分按人数居中', () => {
  assert.deepEqual(Object.keys(BMR_ROLE_PRIOR).sort(), Object.keys(BMR_ROLES).sort());
  const totals = { newbie: 0, balanced: 0, hard: 0 };
  const locks = new Set();
  try {
    for (let n = 5; n <= 15; n++) {
      const seats = Array.from({ length: n }, (_, i) => ({ human: i % 2 === 0 }));
      const rng = seededRandom('reference:' + n);
      const zs = Array.from({ length: 500 }, () => bmrSetupZ(bmrSampleBag(n, rng)));
      assert.ok(Math.abs(zs.reduce((a, b) => a + b) / zs.length) < .25);
      for (let j = 0; j < 16; j++) for (const mode of Object.keys(totals)) {
        function plan(seatInfo) {
          setRandomStreams({ setup: seededRandom([n, j, mode].join('-')) });
          return bmrPlanSetup({ seats, stConfig: { mode, intensity: .7 } }, { seatInfo });
        }
        const a = plan(seats), b = plan(null);
        assert.ok(bmrIsStandard(a.roles));
        assert.deepEqual(a.roles.sort(), b.roles.sort());
        totals[mode] += a.pGood;
        locks.add(a.demonVariety);
      }
    }
    assert.equal(locks.size, 2);
    assert.ok(totals.newbie > totals.balanced && totals.balanced > totals.hard);
  } finally { setRandomStreams(null); }
});

test('胜率特征保留假死僵怖和主谋延长，计入蓄力、保护和醉毒假设', () => {
  const roles = ['zombuul', 'mastermind', 'tealady', 'fool', 'sailor'];
  const room = { edition: 'bmr', ledger: [], day: 2, seats: roles.map((role, i) => ({ role, alive: true, feigned: i === 0 })) };
  const view = (d, sick = []) => {
    const { x } = bmrStateFeatures(room, roles, room.seats.map(s => s.alive), d, .2, 0, { sick });
    assert.equal(x.length, BMR_WIN_FEATURES.length);
    assert.ok(x.every(Number.isFinite));
    return Object.fromEntries(BMR_WIN_FEATURES.map((k, i) => [k, x[i]]));
  };
  for (let n = 5; n <= 15; n++) {
    const w = bmrWinCoefFor(n);
    assert.equal(w.length, BMR_WIN_FEATURES.length);
    BMR_WIN_FEATURES.forEach((k, i) => assert.ok((BMR_WIN_SIGN[k] || 0) * w[i] >= 0));
  }
  assert.equal(view(0).aliveCount, 5);
  const shift = day => bmrStateFeatures({ ...room, day }, roles, roles.map(() => true), 0, .2, 0).shift;
  assert.ok(Number.isFinite(shift(1)));
  assert.notEqual(shift(1), 0);
  assert.equal(shift(2), 0);
  assert.equal(view(0).feigned, 1);
  room.seats[0].feigned = false;
  roles[0] = room.seats[0].role = 'po';
  room.seats[0].poCharge = true;
  assert.equal(view(0).poCharge, 1);
  assert.equal(view(0, [0]).sickEvil, 1);
  room.seats[1].alive = false;
  room.seats[0].alive = false;
  room.bmrMastermind = { day: 1 };
  assert.equal(view(-1).mastermindDay, 1);
  assert.equal(view(-1).protectedGood, 2);
});
