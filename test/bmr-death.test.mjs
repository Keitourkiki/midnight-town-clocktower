import test from 'node:test';
import assert from 'node:assert/strict';
import { bmrDeathOutcome } from '../editions/bmr/death.mjs';
import { bmrResolveDeath } from '../editions/bmr/act.mjs';
import { bmrApparentAlive, bmrLivingNeighbors, bmrRevive } from '../editions/bmr/common.mjs';
import { forAll, pick, record } from './lib/pbt.mjs';

test('Property 4：死亡优先级覆盖全部 256 种组合，真死后重复结算无效', () => {
  const fields = ['trulyDead', 'feigning', 'sailorSelfHealthy', 'protectedByTeaLady', 'protectedByInnkeeper',
    'zombuulHealthyUnfed', 'foolHealthyUnused', 'assassin'];
  const verify = ({ assassin, ...state }) => {
    const shield = state.sailorSelfHealthy || state.protectedByTeaLady || state.protectedByInnkeeper;
    const expected = [
      [state.trulyDead, 'none'], [state.feigning, 'death'], [shield && !assassin, 'saved'],
      [state.zombuulHealthyUnfed, 'feign'], [!assassin && state.foolHealthyUnused, 'saved'], [true, 'death']
    ].find(([enabled]) => enabled)[1];
    const result = bmrDeathOutcome(Object.freeze(state), { assassin });
    assert.deepEqual(result, { outcome: expected, consumedFoolAbility: expected === 'saved' && !shield });
    if (expected === 'death' || expected === 'none') {
      assert.deepEqual(bmrDeathOutcome({ ...state, trulyDead: true }, { assassin }), { outcome: 'none', consumedFoolAbility: false });
    }
  };
  forAll('死亡优先级', record(Object.fromEntries(fields.map(k => [k, pick([true, false])]))), verify);
  for (let mask = 0; mask < 256; mask++) {
    verify(Object.fromEntries(fields.map((key, i) => [key, Boolean(mask & (1 << i))])));
  }
});

function night(...roles) {
  const seats = roles.map((role, index) => ({ role, index, alive: true, ghostVote: true, bmrOncePer: {} }));
  return { seats, edition: 'bmr', phase: 'night', day: 2, night: { deaths: [], outbox: [] }, ledger: [], reminders: [] };
}

test('茶艺师跳过假死邻座，保护优先于弄臣，阵营改变后立即重算', () => {
  const room = night('tealady', 'zombuul', 'fool', 'assassin', 'gossip');
  assert.equal(bmrResolveDeath(room, 1, { assassin: true }).outcome, 'feign');
  assert.equal(bmrApparentAlive(room, 1), false);
  assert.equal(room.seats[1].alive, true);
  assert.equal(room.seats[1].keepsAbility, true);
  assert.equal(bmrRevive(room, 1, 3), false);
  assert.deepEqual(bmrLivingNeighbors(room, 0), [4, 2]);
  bmrResolveDeath(room, 2);
  assert.equal(room.ledger.at(-1).by, 'tealady');
  assert.deepEqual(room.seats[2].bmrOncePer, {});
  room.seats[4].align = 'evil';
  assert.equal(bmrResolveDeath(room, 2).consumedFoolAbility, true);
  assert.equal(bmrResolveDeath(room, 1).outcome, 'death');
  assert.equal(room.seats[1].keepsAbility, false);
  assert.deepEqual(room.night.deaths, [1]);
  assert.equal(bmrResolveDeath(room, 1).outcome, 'none');
  assert.deepEqual(room.ledger.map(e => e.t), ['bmr_feign', 'bmr_saved', 'bmr_saved', 'death']);
  assert.deepEqual(room.night.outbox, []);
});

test('复活恢复投票和自身的一次性能力，不影响其他座位，重复复活无效', () => {
  const room = night('fool', 'courtier', 'sailor', 'assassin', 'po');
  room.reminders.push({ key: 'used', seat: 1 });
  bmrResolveDeath(room, 0);
  assert.equal(bmrResolveDeath(room, 0).outcome, 'death');
  room.seats[0].ghostVote = false;
  assert.equal(bmrRevive(room, 0, 1), true);
  assert.deepEqual(room.ledger.at(-1), { t: 'bmr_revive', day: 2, seat: 0, by: 1 });
  assert.equal(bmrRevive(room, 0, 1), false);
  assert.equal(room.seats[0].ghostVote, true);
  assert.deepEqual(room.reminders, [{ key: 'used', seat: 1 }]);
  assert.equal(bmrResolveDeath(room, 0).consumedFoolAbility, true);
  assert.equal(bmrResolveDeath(room, 0, { assassin: true }).outcome, 'death');
});

test('水手中毒后不再免死，旅店老板只保护当晚，刺客穿透保护', () => {
  const room = night('sailor', 'innkeeper', 'tinker', 'assassin', 'pukka');
  assert.equal(bmrResolveDeath(room, 0).outcome, 'saved');
  room.reminders.push({ key: 'poisoned', seat: 0, source: 'st' });
  assert.equal(bmrResolveDeath(room, 0).outcome, 'death');
  for (const seat of [2, 3]) room.reminders.push({ key: 'protected', source: 'innkeeper', day: 2, seat, by: 1 });
  assert.equal(bmrResolveDeath(room, 2).outcome, 'saved');
  assert.equal(bmrResolveDeath(room, 3, { assassin: true }).outcome, 'death');
  room.day++;
  assert.equal(bmrResolveDeath(room, 2).outcome, 'death');
});
