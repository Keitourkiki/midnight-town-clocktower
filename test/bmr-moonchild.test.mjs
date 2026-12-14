import test from 'node:test';
import assert from 'node:assert/strict';
import { setClock } from '../core/clock.mjs';
import { dayAbilityState, endDay } from '../rules/day.mjs';
import { checkNightComplete, nextTimerAt, releaseDawn, runNightQueue, runTimers } from '../rules/night.mjs';
import { bmrResolveDeath } from '../editions/bmr/act.mjs';
import { bmrTestRoom } from './lib/bmr.mjs';

const moon = () => bmrTestRoom(['moonchild', 'gossip', 'grandmother', 'minstrel', 'po']);
const choose = (room, targetSeat) => dayAbilityState(room, { playerToken: 'p0', ability: 'moonchild', targetSeat });
function execute() {
  const room = moon();
  Object.assign(room, { phase: 'day', night: null, onTheBlock: { seat: 0 } });
  endDay(room);
  for (const s of room.seats) s.nightDone = true;
  checkNightComplete(room);
  return room;
}

test('处决月之子等待玩家，选择时锁定目标阵营，发动时检查月之子健康', () => {
  for (const key of ['good', 'evil', 'poisoned']) {
    const room = execute();
    assert.equal(room.night, null);
    assert.throws(() => choose(room, 0), /存活/);
    assert.throws(() => choose(room, 8), /存活/);
    room.seats[1].align = key === 'evil' ? 'evil' : 'good';
    room.seats[3].nightDone = false;
    choose(room, 1);
    assert.throws(() => choose(room, 1), /现在不需要/);
    room.seats[1].align = key === 'evil' ? 'good' : 'evil';
    if (key === 'poisoned') room.reminders.push({ seat: 0, key, source: 'st' });
    room.seats[3].nightDone = true;
    checkNightComplete(room);
    assert.equal(room.seats[1].alive, key !== 'good');
    assert.ok(room.logs.some(m => m.kind === 'system' && m.text.includes('公开选择了 2 号')));
  }
});

test('处决后最多等 30 秒，超时仅代选一次并继续夜晚', () => {
  let now = 100;
  setClock(() => now);
  try {
    const room = execute();
    assert.equal(nextTimerAt(room), 30100);
    now = 30099;
    assert.equal(runTimers(room), false);
    now++;
    assert.ok(runTimers(room));
    assert.equal(room.phase, 'day');
    assert.equal(room.ledger.filter(e => e.t === 'bmr_moonchild').length, 1);
    assert.throws(() => choose(room, 1), /现在不需要/);
  } finally { setClock(null); }
});

test('月之子夜里死亡到黎明才要求选择，白天结束前未选则代选', () => {
  const room = moon();
  bmrResolveDeath(room, 0, { by: 4 });
  runNightQueue(room);
  assert.ok(!room.bmrMoonchildPending);
  room.night.holdUntil = 0;
  releaseDawn(room);
  assert.equal(room.bmrMoonchildPending.seat, 0);
  endDay(room);
  assert.ok(!room.bmrMoonchildPending);
  assert.equal(room.ledger.filter(e => e.t === 'bmr_moonchild').length, 1);
});
