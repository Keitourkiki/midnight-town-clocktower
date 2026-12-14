import test from 'node:test';
import assert from 'node:assert/strict';
import { endDay } from '../rules/day.mjs';
import { isDrunk } from '../rules/status.mjs';
import { reminderActive } from '../rules/reminders.mjs';
import { bmrOnExecute } from '../editions/bmr/hooks.mjs';
import { bmrTestRoom } from './lib/bmr.mjs';
import { arrayOf, forAll, integer, pick, record } from './lib/pbt.mjs';

test('Property 17 四类醉酒的有效窗口、来源失效、恢复与刷新', () => {
  const event = pick(['normal', 'dead', 'changed', 'poisoned', 'drunk', 'refresh']);
  forAll('醉酒窗口', record({ day: integer(1, 12), source: pick(['sailor', 'innkeeper', 'minstrel', 'courtier']),
    events: arrayOf(event, { min: 5, max: 10 }) }), ({ day, source, events }) => {
    const room = bmrTestRoom([source, 'gossip', 'assassin', 'mastermind', 'po'], day);
    const mark = { key: 'drunk', by: 0, seat: 1, source, while: source, untilDay: day + 3, expireAtDusk: day };
    let last = day + (source === 'courtier' ? 2 : source === 'minstrel' ? 1 : 0);
    if (source === 'minstrel') bmrOnExecute(room, 2);
    else room.reminders.push(mark);
    for (const action of events) {
      const s = room.seats[0];
      s.alive = action !== 'dead';
      s.role = action === 'changed' ? 'gambler' : source;
      const sick = ['poisoned', 'drunk'].includes(action);
      if (sick) room.reminders.push({ source: 'st', key: action, seat: 0 });
      if (source === 'minstrel' && action === 'refresh') {
        bmrOnExecute(room, 3);
        last = room.day + 1;
      }
      const marks = room.reminders.filter(r => r.source === source && r.seat === 1);
      assert.equal(marks.length, 1);
      const paused = sick && ['minstrel', 'courtier'].includes(source);
      const active = room.day <= last && !paused && !['dead', 'changed'].includes(action);
      for (const phase of ['night', 'day']) {
        room.phase = phase;
        assert.equal(reminderActive(room, marks[0]), active);
      }
      if (sick) room.reminders.pop();
      room.day++;
    }
  }, { runs: 400 });
});

test('吟游诗人仅在爪牙真死于处决时灌醉其他所有人，连续处决刷新到新期限', () => {
  const room = bmrTestRoom(['minstrel', 'assassin', 'devilsadvocate', 'gossip', 'po']);
  for (const seat of [1, 2, 1]) {
    Object.assign(room, { phase: 'day', night: null, onTheBlock: { seat } });
    endDay(room);
    if (room.day <= 4) assert.deepEqual(room.seats.map((_, i) => isDrunk(room, i)), [false, true, true, true, true]);
    else assert.ok(room.seats.every((_, i) => !isDrunk(room, i)));
  }
  assert.deepEqual(room.ledger.filter(e => e.t === 'bmr_minion_executed').map(e => e.seat), [1, 2]);
  assert.deepEqual(room.ledger.filter(e => e.t === 'execution').map(e => e.died), [true, true, false]);
});
