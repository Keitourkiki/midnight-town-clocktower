import test from 'node:test';
import assert from 'node:assert/strict';
import { seededRandom, setRandomStreams, shuffle } from '../core/random.mjs';
import { storytellerSetupState } from '../rules/setup.mjs';
import { buildGameRecord } from '../rules/history.mjs';
import { editionOf } from '../rules/registry.mjs';
import { BMR_GROUPS, BMR_ROLES } from '../editions/bmr/roles.mjs';
import { bmrAssignRoles, bmrCounts, bmrIsStandard, bmrSampleBag, bmrValidateSetup } from '../editions/bmr/setup.mjs';
import { arrayOf, forAll, integer, oneOf, pick, record } from './lib/pbt.mjs';

const pool = Object.keys(BMR_ROLES);
const roomFor = n => ({ edition: 'bmr', seats: Array.from({ length: n }, () => ({})), reminders: [] });
const outsiderBase = [0, 1, 0, 1, 2, 0, 1, 2, 0, 1, 2];

function withSetup(seed, fn) {
  try {
    setRandomStreams({ setup: seededRandom(seed) });
    fn();
  } finally {
    setRandomStreams(null);
  }
}

test('黯月初升：5–15 人配比和所有恶魔，教父调整只决定标准配比', () => withSetup('配比', () => {
  for (let n = 5; n <= 15; n++) {
    const outsider = outsiderBase[n - 5];
    const minion = n < 10 ? 1 : n < 13 ? 2 : 3;
    const townsfolk = n - outsider - minion - 1;
    for (const demon of BMR_GROUPS.demon) {
      assert.deepEqual(bmrCounts(n, demon), { townsfolk, outsider, minion, demon: 1 });
      for (const delta of [-1, 0, 1]) {
        if (outsider + delta < 0) {
          assert.throws(() => bmrCounts(n, demon, delta));
          continue;
        }
        const bag = [...BMR_GROUPS.townsfolk.slice(0, townsfolk - delta), ...BMR_GROUPS.outsider.slice(0, outsider + delta),
          ...BMR_GROUPS.minion.slice(0, minion), demon];
        assert.equal(bmrIsStandard(bag), delta !== 0);
        const room = roomFor(n);
        const draft = bmrValidateSetup(room, { roles: bag });
        assert.equal(editionOf(room).describeSetup(draft).notes.some(note => note.includes('非标准')), delta === 0);
        assert.equal(buildGameRecord({ ...room, setupRoles: bag }).standardSetup, delta !== 0);
        bag[bag.indexOf('godfather')] = 'mastermind';
        assert.equal(bmrIsStandard(bag), delta === 0);
      }
    }
  }
}));

test('Property 1：任意配板的校验、附加身份与落座多重集', () => {
  const gen = record({ n: integer(5, 15), seed: integer(0, 1000000), random: pick([true, false]) });
  forAll('黯月配板', rand => {
    const input = gen(rand);
    const n = input.n;
    const roles = oneOf(
      r => bmrSampleBag(n, r),
      r => shuffle(pool, r).slice(0, n),
      arrayOf(pick([...pool, 'imp', 'constructor', null]), { min: n, max: n })
    )(rand);
    return { ...input, roles };
  }, ({ n, seed, roles, random }) => withSetup(seed, () => {
    const count = team => roles.filter(r => BMR_GROUPS[team].includes(r)).length;
    const valid = roles.every(r => pool.includes(r)) && new Set(roles).size === n && count('demon') === 1;
    const validate = () => bmrValidateSetup(roomFor(n), { roles, grandchild: roles.indexOf('grandmother'), lunaticDemon: 'imp' });
    if (!valid) return assert.throws(validate, /角色|恶魔/);
    const d = validate();
    const delta = count('outsider') - outsiderBase[n - 5];
    assert.equal(bmrIsStandard(roles), count('minion') === (n < 10 ? 1 : n < 13 ? 2 : 3)
      && (roles.includes('godfather') ? Math.abs(delta) === 1 : delta === 0));
    if (roles.includes('grandmother') && count('townsfolk') + count('outsider') >= 2) {
      assert.notEqual(roles[d.grandchild], 'grandmother');
      assert.equal(BMR_ROLES[roles[d.grandchild]][4], 'good');
    } else assert.equal(d.grandchild, null);
    assert.equal(d.lunaticDemon, roles.includes('lunatic') ? roles.find(r => BMR_GROUPS.demon.includes(r)) : null);
    assert.equal(new Set(d.bluffKeys).size, 3);
    assert.ok(d.bluffKeys.every(r => !roles.includes(r) && BMR_ROLES[r][4] === 'good'));
    const seats = roles.map((lastRole, i) => ({ human: i % 2 === 0, hist: { lastRole, lastAlign: 'evil' } }));
    const assigned = bmrAssignRoles(d.roles, seats, { seating: random ? 'random' : 'optimized' });
    assert.deepEqual([...assigned].sort(), [...roles].sort());
    assert.deepEqual(d.roles, roles);
  }), { runs: 1200 });
});

test('黯月初升：随机配板标准，逐人数覆盖教父所有可行调整与四个恶魔', () => withSetup('配板覆盖', () => {
  for (let n = 5; n <= 15; n++) {
    const room = roomFor(n);
    const demons = new Set(), deltas = new Set();
    for (let i = 0; i < 300; i++) {
      const { roles } = editionOf(room).planSetup(room);
      assert.ok(bmrIsStandard(roles));
      demons.add(roles.find(r => BMR_GROUPS.demon.includes(r)));
      deltas.add(roles.filter(r => BMR_GROUPS.outsider.includes(r)).length - outsiderBase[n - 5]);
    }
    assert.deepEqual(demons, new Set(BMR_GROUPS.demon));
    assert.deepEqual(deltas, new Set(outsiderBase[n - 5] ? [-1, 0, 1] : [0, 1]));
  }
}));

test('黯月初升：说书人可指定零号座位和另一恶魔，不合法时自动重选，再开不留标记', () => withSetup('说书人', () => {
  const room = { ...roomFor(5), phase: 'setup', storyteller: { playerToken: 'st' }, setupDraft: {} };
  const roles = ['sailor', 'grandmother', 'lunatic', 'assassin', 'po'];
  const update = fields => storytellerSetupState(room, { playerToken: 'st', op: 'update', roles, ...fields });
  update({ grandchild: 0, lunaticDemon: 'pukka', bluffKeys: ['imp', 'po', 'fool', 'fool'] });
  const d = room.setupDraft;
  assert.equal(d.bluffKeys[0], 'fool');
  assert.match(d.notes[0], /非标准.*不参与/);
  assert.throws(() => update({ roles: [...roles.slice(0, 4), 'imp'] }), /未知角色/);
  assert.equal(room.setupDraft, d);
  for (const grandchild of [1, 3, 4, -1, 5]) {
    update({ grandchild, lunaticDemon: 'imp' });
    assert.ok([0, 2].includes(room.setupDraft.grandchild));
    assert.equal(room.setupDraft.lunaticDemon, 'po');
  }
  const ed = editionOf(room);
  ed.onSetup(room, d);
  assert.equal(room.bmrLunaticDemon, 'pukka');
  assert.deepEqual(room.reminders.map(r => [r.key, r.seat, r.by]), [['grandchild', 0, 1]]);
  update({ roles: ['sailor', 'fool', 'gossip', 'mastermind', 'po'] });
  ed.onSetup(room, room.setupDraft);
  assert.equal(room.bmrLunaticDemon, null);
  assert.deepEqual(room.reminders, []);
  update({ roles: ['grandmother', 'assassin', 'godfather', 'mastermind', 'po'] });
  assert.equal(room.setupDraft.grandchild, null);
  assert.match(room.setupDraft.notes.join(' '), /没有其他善良玩家/);
  ed.onSetup(room, room.setupDraft);
  assert.deepEqual(room.reminders, []);
}));
