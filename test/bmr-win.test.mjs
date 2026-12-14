import test from 'node:test';
import assert from 'node:assert/strict';
import { endDay } from '../rules/day.mjs';
import { submitNightActionState } from '../rules/night.mjs';
import { checkWin, winAlignOf } from '../rules/win.mjs';
import { sanitizeRoomForViewer } from '../rules/view.mjs';
import { bmrSettleMastermindDay } from '../editions/bmr/hooks.mjs';
import { bmrTestRoom } from './lib/bmr.mjs';
import { arrayOf, forAll, pick, record } from './lib/pbt.mjs';

function makeDay(demon = 'po') {
  const room = bmrTestRoom([demon, 'mastermind', 'fool', 'gossip', 'minstrel'], 1);
  return Object.assign(room, { phase: 'day', night: null, nightMinMs: 0 });
}

function dusk(room, seat) {
  room.onTheBlock = seat == null ? null : { seat, votes: 4 };
  endDay(room);
}

function completeNight(room) {
  for (const s of room.seats) {
    if (s.alive) submitNightActionState(room, { playerToken: s.playerToken });
  }
  assert.equal(room.phase, 'day');
}

test('Property 7：真存活、假死、恶魔死亡原因与主谋延长的判胜参考模型', () => {
  const bool = pick([true, false]);
  const gen = record({
    demon: pick(['alive', 'feigned', 'executed', 'night']), alive: arrayOf(bool, { min: 4, max: 4 }),
    status: pick([null, 'drunk', 'poisoned']), extended: bool, executed: pick([null, 0, 1, 2, 3, 4]),
    align: pick(['good', 'evil'])
  });
  forAll('主谋延长', gen, ({ demon, alive, status, extended, executed, align }) => {
    const room = makeDay('zombuul');
    const demonAlive = !extended && (demon === 'alive' || demon === 'feigned');
    Object.assign(room.seats[0], { alive: demonAlive, feigned: demonAlive && demon === 'feigned' });
    alive.forEach((value, i) => { room.seats[i + 1].alive = value; });
    if (status) room.reminders.push({ key: status, seat: 1, source: 'st' });
    if (!demonAlive) {
      const cause = extended || demon === 'executed' ? 'exec' : 'night';
      room.ledger.push({ t: 'death', seat: 0, day: 1, cause });
      room.lastExecutedSeat = cause === 'exec' ? 0 : null;
    }
    if (extended) {
      room.bmrMastermind = { day: 1, extraExecuted: false };
      room.day = 2;
      room.lastExecutedSeat = null;
    }
    const postpone = extended || (demon === 'executed' && alive[0] && !status);
    const expected = postpone ? null : !demonAlive ? 'good' : alive.filter(Boolean).length <= 1 ? 'evil' : null;
    assert.equal(checkWin(room), expected !== null);
    assert.equal(room.winner ? winAlignOf(room.winner) : null, expected);
    assert.equal(Boolean(room.bmrMastermind), postpone);
    if (!extended) return;
    room.lastExecutedSeat = executed;
    if (executed != null) room.seats[executed].align = align;
    bmrSettleMastermindDay(room);
    bmrSettleMastermindDay(room);
    assert.equal(checkWin(room), true);
    assert.equal(winAlignOf(room.winner), executed != null && align === 'good' ? 'evil' : 'good');
    assert.equal(room.ledger.filter(e => e.t === 'bmr_mastermind_day').length, 1);
  }, { runs: 1000 });
});

test('恶魔被处决后延长一夜一天，处决按实际阵营判负，未死亡和无人处决也能结算', () => {
  for (const [seat, expected] of [[null, 'good'], [1, 'good'], [2, 'evil'], [3, 'evil'], [4, 'good']]) {
    const room = makeDay();
    room.seats[4].align = 'evil';
    dusk(room, 0);
    assert.deepEqual(room.bmrMastermind, { day: 1, extraExecuted: false });
    assert.equal(room.phase, 'night');
    assert.equal(room.day, 2);
    assert.equal(room.ledger.filter(e => e.t === 'death' && e.seat === 0).length, 1);
    const restored = JSON.parse(JSON.stringify(room));
    completeNight(restored);
    const view = sanitizeRoomForViewer(restored, 'p3');
    assert.equal(view.seats[0].role, null);
    assert.equal(view.bmrMastermind, undefined);
    assert.doesNotMatch(JSON.stringify(view.logs), /主谋|恶魔已死|恶魔已伏诛/);
    dusk(restored, seat);
    assert.equal(restored.phase, 'end');
    assert.equal(winAlignOf(restored.winner), expected);
    assert.equal(restored.bmrMastermind.extraExecuted, seat != null);
    if (seat === 2) assert.equal(restored.seats[2].alive, true, '弄臣免死仍算被处决');
  }
});

test('仅两人存活也延长，触发之后主谋死亡、醉酒或中毒均不取消', () => {
  for (const key of ['death', 'drunk', 'poisoned']) {
    const room = makeDay();
    room.seats[3].alive = room.seats[4].alive = false;
    dusk(room, 0);
    assert.equal(room.phase, 'night');
    if (key === 'death') room.seats[1].alive = false;
    else room.reminders.push({ key, seat: 1, source: 'st' });
    assert.equal(checkWin(room), false);
    completeNight(room);
    dusk(room, 2);
    assert.equal(winAlignOf(room.winner), 'evil');
  }
});

test('僵怖第一次被处决只假死，第二次真死才触发主谋', () => {
  const room = makeDay('zombuul');
  dusk(room, 0);
  assert.ok(room.seats[0].alive && room.seats[0].feigned);
  assert.ok(!room.bmrMastermind);
  completeNight(room);
  dusk(room, 0);
  assert.ok(!room.seats[0].alive && !room.seats[0].feigned && !room.seats[0].keepsAbility);
  assert.deepEqual(room.bmrMastermind, { day: 2, extraExecuted: false });
});
