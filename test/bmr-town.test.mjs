import test from 'node:test';
import assert from 'node:assert/strict';
import { runNightQueue, nightChoiceFor } from '../rules/night.mjs';
import { resolvePending } from '../rules/decision.mjs';
import { isDrunk } from '../rules/status.mjs';
import { bmrTestRoom } from './lib/bmr.mjs';

function village(day = 2) {
  const room = bmrTestRoom(['sailor', 'innkeeper', 'gambler', 'gossip', 'po'], day);
  room.storyteller = { name: '主持', playerToken: 'st' };
  return room;
}

test('水手选自己必醉，选择别人时说书人选一人醉，健康水手免死', () => {
  for (const target of [0, 3]) {
    const room = village();
    room.seats[0].nightTargets = [target];
    room.seats[4].nightTargets = [0];
    runNightQueue(room);
    if (target) {
      assert.deepEqual(room.stPending.candidates.map(c => c.effect.seat).sort(), [0, 3]);
      resolvePending(room, 'drunk3', null, '主持');
    }
    assert.equal(room.reminders.find(r => r.key === 'drunk').seat, target);
    assert.equal(room.seats[0].alive, target !== 0);
    assert.equal(room.ledger.filter(e => e.t === 'bmr_woke' && e.seat === 0).length, 1);
  }
});

test('旅店老板保护两人、其中一人醉酒，能同时挡下赌徒猜错和恶魔击杀', () => {
  const room = village();
  room.seats[1].nightTargets = [2, 3];
  room.seats[2].nightTargets = [4];
  room.seats[2].nightChars = ['pukka'];
  room.seats[4].nightTargets = [3];
  runNightQueue(room);
  resolvePending(room, 'drunk3', null, '主持');
  assert.deepEqual(room.ledger.filter(e => e.t === 'bmr_saved').map(e => e.seat), [2, 3]);
  assert.ok(isDrunk(room, 3) && !isDrunk(room, 2));
  assert.deepEqual(room.night.deaths, []);
});

test('旅店老板与赌徒首夜不行动，赌徒仅健康猜错时死亡', () => {
  const first = village(1);
  for (const i of [1, 2]) assert.equal(nightChoiceFor(first, i), null);
  for (const guess of ['po', 'pukka', 'zombuul']) {
    const room = village();
    room.seats[2].nightTargets = [4];
    room.seats[2].nightChars = [guess];
    if (guess === 'pukka') room.reminders.push({ key: 'poisoned', source: 'st', seat: 2 });
    runNightQueue(room);
    assert.deepEqual(room.night.deaths, guess === 'zombuul' ? [2] : []);
  }
});

test('水手和旅店老板醉酒覆盖当夜和白天，下一夜解除，来源失去能力后提前失效', () => {
  for (const by of [0, 1]) {
    const room = village();
    room.seats[by].nightTargets = by ? [2, 3] : [3];
    runNightQueue(room);
    resolvePending(room, 'drunk3', null, '主持');
    assert.ok(isDrunk(room, 3));
    room.phase = 'day';
    assert.ok(isDrunk(room, 3));
    room.seats[by].alive = false;
    assert.ok(!isDrunk(room, 3));
    room.seats[by].alive = true;
    room.day++;
    room.phase = 'night';
    assert.ok(!isDrunk(room, 3));
  }
});

test('侍臣连续三夜三天，醉毒或死亡暂停，恢复不延长，选场外角色也消耗', () => {
  for (const role of ['po', 'courtier', 'pukka']) {
    const room = bmrTestRoom(['courtier', 'fool', 'gambler', 'tinker', 'po'], 1);
    room.seats[0].nightChars = [role];
    runNightQueue(room);
    assert.equal(nightChoiceFor(room, 0), null);
    const seat = role === 'courtier' ? 0 : 4;
    for (room.day = 1; room.day <= 4; room.day++) {
      for (const phase of ['night', 'day']) {
        room.phase = phase;
        assert.equal(isDrunk(room, seat), role !== 'pukka' && room.day <= 3);
      }
      if (room.day === 2 && role === 'po') {
        for (const key of ['drunk', 'poisoned']) {
          room.reminders.push({ key, seat: 0, source: 'st' });
          assert.ok(!isDrunk(room, seat));
          room.reminders.pop();
          assert.ok(isDrunk(room, seat));
        }
        room.seats[0].alive = false;
        assert.ok(!isDrunk(room, seat));
        room.seats[0].alive = true;
      }
    }
  }
});
