import test from 'node:test';
import assert from 'node:assert/strict';
import { storytellerToolState } from '../rules/st-tools.mjs';
import { resolvePending } from '../rules/decision.mjs';
import { runNightQueue, checkNightComplete } from '../rules/night.mjs';
import { bmrTinkerDecision } from '../editions/bmr/tinker.mjs';
import { bmrTestRoom } from './lib/bmr.mjs';

function game(phase = 'day') {
  const room = bmrTestRoom(['tinker', 'gossip', 'assassin', 'minstrel', 'po'], 1);
  room.storyteller = { name: '主持', playerToken: 'st' };
  room.phase = phase;
  if (phase !== 'night') room.night = null;
  return room;
}
const kill = (room, seat = 0) => storytellerToolState(room, { playerToken: 'st', tool: 'tinker_kill', seat });

test('修补匠工具只接受存活健康的修补匠，受保护时成功回执，白天公告不说原因', () => {
  const room = game();
  assert.throws(() => kill(room, 1), /修补匠/);
  room.seats[0].feigned = true;
  assert.throws(() => kill(room), /已经死亡/);
  room.seats[0].feigned = false;
  room.reminders.push({ key: 'poisoned', seat: 0, source: 'st' });
  assert.throws(() => kill(room), /中毒/);
  room.reminders.pop();
  room.seats[1].role = 'tealady';
  room.seats[2].role = 'pacifist';
  kill(room);
  assert.match(room.stLog.at(-1).chosen, /被挡下，没有死亡/);
  assert.ok(room.seats[0].alive);
  room.seats[1].alive = false;
  kill(room);
  assert.match(room.logs.at(-1).text, /1 号.*死亡/);
  assert.doesNotMatch(room.logs.at(-1).text, /修补匠/);
  assert.throws(() => kill(room), /已经死亡/);
});

test('夜间裁定在黎明公告，真人可在收取选择时安排死亡，不会提前公开', () => {
  for (const early of [false, true]) {
    const room = game('night');
    if (early) {
      room.night = null;
      kill(room);
      assert.ok(room.seats[0].alive);
      for (const s of room.seats) s.nightDone = true;
      checkNightComplete(room);
    } else {
      room.night.holdUntil = 0;
      runNightQueue(room);
      assert.equal(room.stPending.kind, 'bmr_tinker');
      resolvePending(room, 'yes', null, '主持');
    }
    assert.equal(room.phase, 'day');
    assert.ok(room.logs.some(m => /昨夜.*1 号.*惨遭/.test(m.text)));
    assert.equal(room.ledger.filter(e => e.t === 'death').length, 1);
  }
});

test('修补匠会让存活数降到两人时 AI 无死亡选项，真人仍可裁决并立即判胜', () => {
  const room = game();
  assert.ok(bmrTinkerDecision(room).candidates.some(c => c.key === 'yes'));
  room.seats[1].alive = room.seats[2].alive = false;
  assert.equal(bmrTinkerDecision(room), undefined);
  assert.equal(room.winner, null);
  kill(room);
  assert.match(room.winner, /^邪恶阵营获胜/);
});
