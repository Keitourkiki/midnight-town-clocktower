import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomState } from '../rules/room.mjs';
import { checkWin } from '../rules/win.mjs';
import { resolvePending } from '../rules/decision.mjs';
import { nightChoiceFor, runNightQueue, setupNight, submitNightActionState } from '../rules/night.mjs';
import { hasAbility } from '../rules/seats.mjs';
import { bmrApplyDecision, bmrPoStep, bmrPukkaStep, bmrResolveDeath, bmrShabalothStep } from '../editions/bmr/act.mjs';
import { isPoisoned } from '../rules/status.mjs';
import { arrayOf, forAll, integer, pick, record } from './lib/pbt.mjs';

function demonRoom(role) {
  const room = createRoomState({ code: 'DEMON1', seatCount: 5, hostName: '甲', hostToken: 'p0' });
  Object.assign(room, { edition: 'bmr', phase: 'night', day: 2, ledger: [], reminders: [], forecasts: [], stLog: [], nightMinMs: 60000,
    night: { deaths: [], done: [], outbox: [] }, setupRoles: [role, 'gossip', 'pacifist', 'minstrel', 'mastermind'] });
  room.seats.forEach((s, i) => Object.assign(s, { role: room.setupRoles[i], occupantType: 'human',
    alive: true, playerToken: 'p' + i, nightTargets: [], nightChars: [], bmrOncePer: {} }));
  return room;
}

test('僵怖被处决后假死，另两人存活时不判胜，白天无人死亡后仍可入队并行动', () => {
  const room = demonRoom('zombuul');
  room.day = 1;
  room.phase = 'day';
  room.night = null;
  room.seats[3].alive = room.seats[4].alive = false;
  bmrResolveDeath(room, 0, { cause: 'exec' });
  assert.equal(checkWin(room), false);
  assert.equal(hasAbility(room.seats[0]), true);
  room.phase = 'night';
  room.day++;
  assert.equal(nightChoiceFor(room, 0), null);
  room.day++;
  setupNight(room);
  assert.equal(room.seats[0].nightDone, false);
  for (const i of [1, 2]) submitNightActionState(room, { playerToken: 'p' + i });
  assert.equal(room.night, null);
  submitNightActionState(room, { playerToken: 'p0', targets: [2] });
  assert.ok(room.night.done.includes('zombuul:0'));
  assert.deepEqual(room.night.deaths, [2]);
  assert.equal(room.night.aliveAtStart[0], false);
  assert.ok(room.ledger.some(e => e.t === 'bmr_woke' && e.seat === 0));
});

test('醉酒或中毒的僵怖跳过假死，恶魔死亡判善良胜', () => {
  for (const key of ['drunk', 'poisoned']) {
    const room = demonRoom('zombuul');
    room.reminders.push({ key, source: 'st', seat: 0 });
    assert.equal(bmrResolveDeath(room, 0).outcome, 'death');
    assert.equal(checkWin(room), true);
    assert.match(room.winner, /^善良/);
  }
});

test('Property 6：普卡先结算旧毒再换目标，醉毒期间暂停且保留标记', () => {
  const event = record({ status: pick(['drunk', 'poisoned', null, null]), target: integer(1, 4), blocked: pick([true, false]) });
  forAll('普卡延迟', arrayOf(event, { min: 3, max: 25 }), events => {
    const room = demonRoom('pukka');
    let pending = null;
    const dead = new Set();
    for (const [k, { status, target, blocked }] of events.entries()) {
      room.day = k + 1;
      room.reminders = room.reminders.filter(r => r.source !== 'st');
      if (status) room.reminders.push({ key: status, seat: 0, source: 'st' });
      if (pending != null) assert.equal(isPoisoned(room, pending), !status);
      room.night.exorcised = blocked ? 0 : null;
      room.seats[0].nightTargets = [target];
      if (!status) {
        if (pending != null) dead.add(pending);
        pending = blocked ? null : target;
      }
      bmrPukkaStep(room, 0);
      assert.deepEqual(room.reminders.filter(r => r.source === 'pukka').map(r => r.seat), pending == null ? [] : [pending]);
      assert.deepEqual(room.night.deaths, [...dead]);
    }
  });
});

test('普卡首夜下毒，醉酒后恢复，受驱魔仍结算旧毒且不留下新毒', () => {
  const room = demonRoom('pukka');
  room.day = 1;
  room.seats[1].role = 'sailor';
  assert.equal(nightChoiceFor(room, 0).players, 1);
  room.seats[0].nightTargets = [1];
  bmrPukkaStep(room, 0);
  assert.ok(isPoisoned(room, 1));
  room.day++;
  room.reminders.push({ key: 'drunk', seat: 0, source: 'st' });
  room.seats[0].nightTargets = [2];
  bmrPukkaStep(room, 0);
  assert.ok(!isPoisoned(room, 1) && room.seats[1].alive);
  room.day++;
  room.reminders.pop();
  room.night.exorcised = 0;
  bmrPukkaStep(room, 0);
  assert.deepEqual(room.night.deaths, [1]);
  assert.ok(!isPoisoned(room, 1) && !isPoisoned(room, 2));
});

test('沙巴洛斯先反刍至多一人，随后按选择顺序结算，免死玩家不在反刍候选中', () => {
  const room = demonRoom('shabaloth');
  room.seats[2].role = 'sailor';
  room.seats[0].nightTargets = [4, 2];
  bmrShabalothStep(room, 0);
  assert.deepEqual(room.night.deaths, [4]);
  room.day++;
  room.night.deaths = [];
  room.seats[0].nightTargets = [3, 1];
  const decision = bmrShabalothStep(room, 0);
  assert.deepEqual(decision.candidates.map(c => c.effect.revive), [null, 4]);
  assert.deepEqual(room.night.deaths, []);
  bmrApplyDecision(room, decision, decision.candidates[1]);
  assert.equal(room.seats[4].alive, true);
  assert.deepEqual(room.night.deaths, [3, 1]);
  room.day++;
  assert.deepEqual(bmrShabalothStep(room, 0).candidates.map(c => c.effect.revive), [null, 3, 1]);
});

test('珀首夜不行动，醉酒放弃也蓄力，三人按序结算后恢复单选', () => {
  const room = demonRoom('po');
  room.day = 1;
  bmrPoStep(room, 0);
  room.day++;
  assert.equal(nightChoiceFor(room, 0).players, 1);
  room.reminders.push({ key: 'drunk', source: 'st', seat: 0 });
  bmrPoStep(room, 0);
  room.day++;
  room.reminders.pop();
  assert.equal(nightChoiceFor(room, 0).players, 3);
  room.seats[0].nightTargets = [3, 1, 4];
  bmrPoStep(room, 0);
  assert.deepEqual(room.night.deaths, [3, 1, 4]);
  room.day++;
  assert.equal(nightChoiceFor(room, 0).players, 1);
  room.seats[0].nightTargets = [2];
  bmrPoStep(room, 0);
  assert.deepEqual(room.night.deaths, [3, 1, 4, 2]);
});

function exorcism(role) {
  const room = demonRoom(role);
  room.night.holdUntil = Number.MAX_SAFE_INTEGER;
  room.seats[1].role = 'exorcist';
  room.seats[1].nightTargets = [0];
  return room;
}

test('驱魔人：旧毒照常致死，四种恶魔都跳过当晚选择，次夜不可重复选择', () => {
  for (const role of ['pukka', 'zombuul', 'po', 'shabaloth']) {
    const room = exorcism(role);
    if (role === 'pukka') room.reminders.push({ key: 'poisoned', seat: 2, by: 0, source: 'pukka', while: 'pukka' });
    room.seats[0].nightTargets = role === 'po' ? [] : role === 'shabaloth' ? [3, 4] : [3];
    runNightQueue(room);
    assert.equal(room.night.exorcised, 0);
    assert.deepEqual(room.night.deaths, role === 'pukka' ? [2] : []);
    assert.ok(!room.night.done.includes(role + ':0'));
    assert.equal(isPoisoned(room, 3), false);
    assert.deepEqual(room.night.outbox.map(m => m.seat), [0]);
    assert.match(room.night.outbox[0].text, /2 号是驱魔人/);
    room.day++;
    room.night = null;
    if (role === 'po') assert.equal(nightChoiceFor(room, 0).players, 1);
    assert.throws(() => submitNightActionState(room, { playerToken: 'p1', targets: [0] }), /连续/);
  }
});

test('被驱魔不消耗已蓄力的珀，也不阻止沙巴洛斯处理上夜反刍', () => {
  const room = exorcism('po');
  room.seats[0].poCharge = true;
  room.seats[0].nightTargets = [1, 2, 3];
  runNightQueue(room);
  assert.equal(room.seats[0].poCharge, true);
  const shab = exorcism('shabaloth');
  shab.day = 3;
  shab.seats[2].alive = false;
  shab.seats[0].nightTargets = [3, 4];
  shab.ledger.push({ t: 'bmr_shabaloth', day: 2, seat: 0, targets: [1, 2] });
  shab.storyteller = { playerToken: 'st', name: '说书人' };
  runNightQueue(shab);
  assert.equal(shab.stPending?.kind, 'bmr_regurgitate');
  resolvePending(shab, 'revive2', null, '说书人');
  assert.equal(shab.seats[2].alive, true);
  assert.ok(!shab.night.done.includes('shabaloth:0'));
  assert.deepEqual(shab.night.deaths, []);
});
