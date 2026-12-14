import test from 'node:test';
import assert from 'node:assert/strict';
import { nightChoiceFor, runNightQueue, submitWakeChoiceState } from '../rules/night.mjs';
import { bmrRevive } from '../editions/bmr/common.mjs';
import { bmrTestRoom } from './lib/bmr.mjs';

function lab(role) {
  const room = bmrTestRoom(['professor', role, 'gossip', 'tinker', 'po']);
  Object.assign(room.seats[1], { alive: false, ghostVote: false, bmrOncePer: { fool: true } });
  room.seats[0].nightTargets = [1];
  room.reminders.push({ key: 'used', seat: 1, source: 'fool' });
  return room;
}

test('教授只复活死亡镇民，恢复票权和每局一次能力，醉毒和选错也消耗', () => {
  for (const role of ['fool', 'godfather', 'goon', 'minstrel']) {
    const room = lab(role);
    if (role === 'minstrel') room.reminders.push({ key: 'drunk', seat: 0, source: 'st' });
    runNightQueue(room);
    assert.equal(room.seats[0].bmrOncePer.professor, true);
    assert.equal(nightChoiceFor(room, 0), null);
    assert.equal(room.seats[1].alive, role === 'fool');
    assert.equal(room.seats[1].ghostVote, role === 'fool');
    assert.equal(Boolean(room.seats[1].bmrOncePer.fool), role !== 'fool');
  }
});

test('唯一死者已先被复活，教授仍唤醒并消耗能力，复活只记录一次', () => {
  const room = lab('fool');
  room.seats[4].role = 'shabaloth';
  bmrRevive(room, 1, 4);
  assert.equal(nightChoiceFor(room, 0), null);
  runNightQueue(room);
  assert.equal(room.seats[0].bmrOncePer.professor, true);
  assert.equal(room.ledger.filter(e => e.t === 'bmr_woke' && e.seat === 0).length, 1);
  assert.equal(room.ledger.filter(e => e.t === 'bmr_revive').length, 1);
});

test('复活的侍女当晚单独唤醒，黎明先公布死亡再公布复活，隐去来源', () => {
  const room = lab('chambermaid');
  room.seats[4].nightTargets = [3];
  room.night.holdUntil = 0;
  runNightQueue(room);
  assert.equal(room.night.wake.seat, 1);
  assert.ok(!room.logs.some(m => m.text.includes('复活')));
  submitWakeChoiceState(room, { playerToken: 'p1', targets: [0, 4] });
  assert.equal(room.phase, 'day');
  assert.ok(room.logs.some(m => m.seat === 1 && /有 2 人/.test(m.text)));
  const messages = room.logs.filter(m => m.kind === 'system' && m.day === room.day).map(m => m.text);
  assert.match(messages[0], /4 号.*惨遭/);
  assert.match(messages[1], /2 号.*复活/);
  assert.doesNotMatch(messages[1], /教授/);
});

test('复活祖母和教父在自己的步骤重新获得私密信息', () => {
  for (const role of ['grandmother', 'godfather']) {
    const room = lab(role);
    if (role === 'grandmother') room.reminders.push({ key: 'grandchild', seat: 2, by: 1 });
    else {
      room.seats[0].nightTargets = [];
      bmrRevive(room, 1, 4);
    }
    assert.deepEqual(room.night.outbox, []);
    runNightQueue(room);
    assert.deepEqual(room.night.outbox.map(m => m.seat), [1]);
    assert.match(room.night.outbox[0].text, role === 'grandmother' ? /3 号【造谣者】/ : /修补匠/);
  }
});

test('反刍后续跑不补做早于沙巴洛斯的步骤，教父重获首夜信息并可结算当晚击杀', () => {
  const early = lab('sailor');
  early.seats[4].role = 'shabaloth';
  bmrRevive(early, 1, 4);
  runNightQueue(early);
  assert.ok(!early.night.wake);
  const room = lab('godfather');
  room.seats[4].role = 'shabaloth';
  room.seats[3].alive = false;
  room.ledger.push({ t: 'death', cause: 'exec', seat: 3, day: 1 });
  bmrRevive(room, 1, 4);
  runNightQueue(room);
  assert.equal(room.night.wake.seat, 1);
  submitWakeChoiceState(room, { playerToken: 'p1', targets: [2] });
  assert.deepEqual(room.night.deaths, [2]);
  assert.match(room.night.outbox[0].text, /修补匠/);
});
