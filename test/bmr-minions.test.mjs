import test from 'node:test';
import assert from 'node:assert/strict';
import { nightChoiceFor, runNightQueue, submitNightActionState } from '../rules/night.mjs';
import { resolvePending } from '../rules/decision.mjs';
import { bmrTestRoom } from './lib/bmr.mjs';

test('教父按开局名单私下得知外来者，首夜不选人也不计入侍女唤醒', () => {
  const room = bmrTestRoom(['godfather', 'goon', 'tinker', 'gossip', 'po'], 1);
  room.seats[2].role = 'fool';
  assert.equal(nightChoiceFor(room, 0), null);
  runNightQueue(room);
  assert.deepEqual(room.night.outbox.map(m => m.seat), [0]);
  assert.match(room.night.outbox[0].text, /修补匠、莽夫/);
  assert.ok(!room.ledger.some(e => e.t === 'bmr_woke'));
});

test('醉毒教父的首夜信息允许真假两类裁定，空名单也能给出', () => {
  for (const key of ['drunk', 'poisoned']) {
    const room = bmrTestRoom(['godfather', 'tinker', 'minstrel', 'gossip', 'po'], 1);
    room.reminders.push({ key, seat: 0, source: 'st' });
    room.storyteller = { name: '主持', playerToken: 'st' };
    runNightQueue(room);
    const options = [...room.stPending.candidates, ...room.stPending.more];
    assert.equal(options.filter(c => c.truthful).length, 1);
    assert.equal(options.length, 16);
    assert.deepEqual(room.night.outbox, []);
    resolvePending(room, options.find(c => c.msg.includes('没有外来者')).key, null, '说书人');
    assert.match(room.night.outbox[0].text, /没有外来者/);
    assert.equal(room.night.outbox[0].seat, 0);
  }
});

test('教父只响应前一个白天的外来者死亡，同一天多人死亡也只行动一次', () => {
  for (const cause of ['exec', 'day', 'night']) {
    const room = bmrTestRoom(['godfather', 'tinker', 'moonchild', 'gossip', 'po']);
    room.ledger.push({ t: 'death', day: 0, seat: 1, cause: 'day' });
    assert.equal(nightChoiceFor(room, 0), null);
    for (const seat of [1, 2]) {
      room.seats[seat].alive = false;
      room.ledger.push({ t: 'death', day: 1, seat, cause });
    }
    assert.equal(nightChoiceFor(room, 0)?.players ?? 0, cause === 'night' ? 0 : 1);
    room.seats[0].nightTargets = [3];
    runNightQueue(room);
    assert.deepEqual(room.night.deaths, cause === 'night' ? [] : [3]);
    assert.equal(room.ledger.filter(e => e.t === 'bmr_woke' && e.seat === 0).length, cause === 'night' ? 0 : 1);
  }
});

test('魔鬼代言人记录选择时的健康状态，次夜不能重复选零号座位', () => {
  for (const healthy of [true, false]) {
    const room = bmrTestRoom(['gossip', 'devilsadvocate', 'minstrel', 'pacifist', 'po'], 1);
    if (!healthy) room.reminders.push({ key: 'drunk', seat: 1, source: 'st' });
    room.seats[1].nightTargets = [0];
    runNightQueue(room);
    assert.deepEqual(room.night.deaths, []);
    assert.deepEqual(room.night.outbox, []);
    room.reminders = healthy ? [{ key: 'drunk', seat: 1, source: 'st' }] : [];
    assert.deepEqual(room.ledger.find(e => e.t === 'bmr_da'), { t: 'bmr_da', day: 1, seat: 1, target: 0, healthy });
    room.day++;
    room.night = null;
    const choose = target => submitNightActionState(room, { playerToken: 'p1', targets: [target] });
    assert.throws(() => choose(0), /连续/);
    choose(2);
    assert.deepEqual(room.seats[1].nightTargets, [2]);
  }
});

test('刺客穿透水手、茶艺师、旅店老板和弄臣的免死，选中莽夫也会死亡', () => {
  for (const role of ['sailor', 'fool', 'goon', 'gossip', 'tinker']) {
    const room = bmrTestRoom(['assassin', role, 'tealady', 'innkeeper', 'po']);
    if (role !== 'gossip') room.seats[2].role = 'minstrel';
    if (role === 'tinker') room.reminders.push({ key: 'protected', seat: 1, source: 'innkeeper', day: 2, by: 3 });
    room.seats[0].nightTargets = [1];
    runNightQueue(room);
    assert.deepEqual(room.night.deaths, [1], role);
    assert.equal(room.seats[1].bmrOncePer.fool, undefined);
    assert.deepEqual(room.ledger.find(e => e.t === 'bmr_assassin'), { t: 'bmr_assassin', day: 2, seat: 0, target: 1 });
    assert.equal(nightChoiceFor(room, 0), null);
  }
});

test('刺客放弃时保留能力，醉毒时一经选择就消耗且不杀人', () => {
  for (const key of [null, 'drunk', 'poisoned']) {
    const room = bmrTestRoom(['assassin', 'gossip', 'minstrel', 'pacifist', 'po']);
    if (key) {
      room.reminders.push({ key, seat: 0, source: 'st' });
      room.seats[0].nightTargets = [1];
    }
    runNightQueue(room);
    assert.deepEqual(room.night.deaths, []);
    assert.equal(room.reminders.filter(r => r.key === 'used').length, key ? 1 : 0);
    assert.equal(room.ledger.some(e => e.t === 'bmr_woke' && e.seat === 0), Boolean(key));
    room.day++;
    assert.equal(nightChoiceFor(room, 0) === null, Boolean(key));
  }
});
