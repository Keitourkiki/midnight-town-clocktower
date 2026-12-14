import test from 'node:test';
import assert from 'node:assert/strict';
import { nightChoiceFor, runNightQueue } from '../rules/night.mjs';
import { resolvePending } from '../rules/decision.mjs';
import { bmrOnSetup } from '../editions/bmr/setup.mjs';
import { bmrTestRoom } from './lib/bmr.mjs';
import { forAll, integer, pick, record } from './lib/pbt.mjs';

function family(day) {
  const room = bmrTestRoom(['po', 'grandmother', 'gossip', 'assassin', 'minstrel'], day);
  bmrOnSetup(room, { roles: room.setupRoles, grandchild: 2 });
  return room;
}

test('祖母首夜私下得知真孙子，醉毒裁定不改变魔典', () => {
  for (const key of [null, 'drunk', 'poisoned']) {
    const room = family(1);
    room.storyteller = { name: '主持', playerToken: 'st' };
    if (key) room.reminders.push({ key, seat: 1, source: 'st' });
    runNightQueue(room);
    if (key) {
      assert.ok(room.stPending.candidates.some(c => c.truthful));
      resolvePending(room, 'child4', null, '主持');
    }
    assert.deepEqual(room.night.outbox.map(m => m.seat), [1]);
    assert.match(room.night.outbox[0].text, key ? /5 号【吟游诗人】/ : /3 号【造谣者】/);
    assert.equal(room.reminders.find(r => r.key === 'grandchild').seat, 2);
    assert.ok(!room.ledger.some(e => e.t === 'bmr_woke'));
  }
});

test('仅恶魔当夜杀死孙子会使健康祖母经死亡管线结算', () => {
  for (const source of ['po', 'assassin', 'drunk', 'protected']) {
    const room = family(2);
    room.seats[source === 'assassin' ? 3 : 0].nightTargets = [2];
    if (source === 'drunk') room.reminders.push({ key: 'drunk', seat: 1, source: 'st' });
    if (source === 'protected') room.reminders.push({ key: 'protected', seat: 1, source: 'innkeeper', day: 2 });
    runNightQueue(room);
    assert.deepEqual(room.night.deaths, source === 'po' ? [2, 1] : [2]);
    assert.equal(room.ledger.some(e => e.t === 'bmr_saved'), source === 'protected');
  }
});

test('Property 11 侍女按两名目标当夜实际选择独立重建，区分醉毒、被驱魔、被动告知与放弃', () => {
  const yes = pick([true, false]);
  forAll('侍女', record({ first: yes, block: yes, use: yes, attack: yes, poison: yes, drunk: yes,
    a: integer(0, 5), offset: integer(1, 5) }), ({ first, block, use, attack, poison, drunk, a, offset }) => {
    const room = bmrTestRoom(['po', 'exorcist', 'assassin', 'godfather', 'devilsadvocate', 'fool', 'chambermaid'], first ? 1 : 2);
    const pair = [a, (a + offset) % 6];
    room.seats[6].nightTargets = pair;
    room.seats[4].nightTargets = [5];
    if (!first) {
      room.seats[1].nightTargets = [block ? 0 : 5];
      if (attack) room.seats[0].nightTargets = [5];
      if (use) room.seats[2].nightTargets = [5];
    }
    if (poison) room.reminders.push({ key: 'poisoned', seat: 1, source: 'st' });
    if (drunk) room.reminders.push({ key: 'drunk', seat: 2, source: 'st' });
    room.ledger.push({ t: 'bmr_woke', seat: 3, day: room.day - 1 });
    runNightQueue(room);
    const awake = [!first && attack && (!block || poison), !first, !first && use, false, true, false, true];
    const events = room.ledger.filter(e => e.t === 'bmr_woke' && e.day === room.day);
    assert.deepEqual(events.map(e => e.seat).sort(), awake.flatMap((v, j) => v ? [j] : []));
    const msg = room.night.outbox.find(m => m.seat === 6).text;
    assert.ok(msg.includes('有 ' + pair.filter(j => awake[j]).length + ' 人'));
  }, { runs: 300 });
});

test('首夜被动信息不计，存活不足两名其他玩家时侍女不用选择', () => {
  const room = bmrTestRoom(['chambermaid', 'grandmother', 'godfather', 'gossip', 'po'], 1);
  bmrOnSetup(room, { roles: room.setupRoles, grandchild: 3 });
  room.seats[0].nightTargets = [1, 2];
  runNightQueue(room);
  assert.match(room.night.outbox.at(-1).text, /有 0 人/);
  for (const s of room.seats.slice(2)) s.alive = false;
  assert.equal(nightChoiceFor(room, 0), null);
});
