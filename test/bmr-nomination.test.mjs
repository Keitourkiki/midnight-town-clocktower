import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction } from '../rules/actions.mjs';
import { endDay } from '../rules/day.mjs';
import { setClock } from '../core/clock.mjs';
import { bmrTestRoom } from './lib/bmr.mjs';

function meeting(edition) {
  const roles = {
    tb: ['chef', 'soldier', 'saint', 'poisoner', 'imp'],
    snv: ['artist', 'savant', 'juggler', 'witch', 'vortox'],
    bmr: ['zombuul', 'gossip', 'minstrel', 'gambler', 'exorcist']
  };
  const room = bmrTestRoom(roles[edition]);
  Object.assign(room, { edition, phase: 'day', night: null, logs: [] });
  room.seats.forEach((s, i) => { s.name = '玩家' + i; });
  return room;
}
const nominate = (room, i, targetSeat) => applyAction(room, 'nominate', { targetSeat }, 'p' + i);
function vote(room) {
  for (let i = 0; i < 5; i++) applyAction(room, 'vote', { yes: i < 2 }, 'p' + i);
}

test('真死玩家可被提名和处决，计入当天处决且不再死亡、不触发吟游诗人', () => {
  const room = meeting('bmr');
  Object.assign(room.seats[0], { role: 'po' });
  Object.assign(room.seats[4], { alive: false, role: 'assassin' });
  assert.throws(() => nominate(room, 4, 1), /不能发起提名/);
  nominate(room, 1, 4);
  vote(room);
  endDay(room);
  assert.equal(room.lastExecutedSeat, 4);
  assert.deepEqual(room.ledger.filter(e => e.t === 'execution'), [{ t: 'execution', day: 2, seat: 4, died: false }]);
  assert.ok(!room.ledger.some(e => ['death', 'bmr_minion_executed'].includes(e.t)));
  assert.ok(room.logs.some(e => /5 号.*被处决但未死亡/.test(e.text)));
});

test('暗流涌动和梦殒春宵保留原提名校验、表决记录、门槛和幽灵票消耗', () => {
  setClock(() => 1234);
  try {
    for (const edition of ['tb', 'snv']) {
      const room = meeting(edition);
      room.seats[0].alive = false;
      assert.throws(() => nominate(room, 1, 0), { message: '只能提名当前存活的玩家' });
      assert.throws(() => nominate(room, 0, 1), { message: '亡灵可以发言和举手投票，但不能发起提名' });
      nominate(room, 1, 2);
      vote(room);
      const actual = [room.ledger, room.logs.map(l => l.text), room.seats.map(s => s.ghostVote), room.onTheBlock];
      const expected = [
        [{ t: 'nom', day: 2, from: 1, x: 2, at: 1234 }, { t: 'vote', day: 2, x: 2, yes: 2, alive: 4, voters: [0, 1] }],
        ['⚖ 2 号「玩家1」提名处决 3 号「玩家2」！请全体玩家表决（上处决台需至少 2 票）。',
          '1 号「玩家0」已表决：【举手赞成】。', '2 号「玩家1」已表决：【举手赞成】。',
          '3 号「玩家2」已表决：【弃票】。', '4 号「玩家3」已表决：【弃票】。', '5 号「玩家4」已表决：【弃票】。',
          '📊 对 3 号「玩家2」的投票结束：共 2 票赞成（门槛 2 票，举手：1号、2号）。',
          '🔔 3 号「玩家2」（2 票）站上了处决台！若白天结束前无人获得更高票数，将被处决。'],
        [false, true, true, true, true], { seat: 2, votes: 2, tied: false }
      ];
      if (edition === 'snv') {
        expected[0].splice(1, 0, { t: 'snv_nom', day: 2, from: 1, minion: false });
        expected[0].push({ t: 'snv_vote', day: 2, demonVoted: false });
      }
      assert.equal(JSON.stringify(actual), JSON.stringify(expected));
    }
  } finally { setClock(null); }
});

test('假死僵怖不能发起提名，可以被提名且仅有一张幽灵票，处决后真死', () => {
  const room = meeting('bmr');
  room.seats[0].feigned = true;
  assert.throws(() => nominate(room, 0, 1), /不能发起提名/);
  nominate(room, 1, 0);
  vote(room);
  assert.equal(room.onTheBlock.seat, 0);
  assert.equal(room.seats[0].ghostVote, false);
  nominate(room, 2, 3);
  assert.equal(room.voteState.votes[0], false);
  for (let i = 1; i < 5; i++) applyAction(room, 'vote', { yes: false }, 'p' + i);
  endDay(room);
  assert.ok(!room.seats[0].alive && !room.seats[0].feigned);
  assert.equal(room.winner.startsWith('善良阵营获胜'), true);
});
