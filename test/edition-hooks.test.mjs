import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, createRoomState, editionOf, sanitizeRoomForViewer } from '../engine.mjs';
import { endDay } from '../rules/day.mjs';
import { trulyAlive } from '../rules/seats.mjs';
import { checkWin } from '../rules/win.mjs';
import { seededRandom, setRandomSource } from '../core/random.mjs';

// 用固定的五人局验证共享调用点，避免依赖新剧本的具体角色裁定。
function withHooks(hooks, run) {
  const room = createRoomState({ code: 'HOOK01', hostName: '甲', hostToken: 'seat0', seatCount: 5 });
  const ed = editionOf(room);
  const saved = Object.getOwnPropertyDescriptors(ed);
  try {
    setRandomSource(seededRandom('共享钩子'));
    for (let i = 1; i < 5; i++) applyAction(room, 'join', { name: '玩家' + i, preferredSeat: i }, 'seat' + i);
    applyAction(room, 'start', {}, 'seat0');
    Object.assign(room, { phase: 'day', day: 1, night: null, ledger: [], reminders: [] });
    room.seats.forEach((s, i) => Object.assign(s, { role: ['saint', 'soldier', 'chef', 'poisoner', 'imp'][i], alive: true }));
    Object.assign(ed, hooks);
    run(room);
  } finally {
    for (const key of Object.keys(hooks)) {
      if (saved[key]) Object.defineProperty(ed, key, saved[key]);
      else delete ed[key];
    }
    setRandomSource(null);
  }
}

test('共享钩子：公开存活决定提名和幽灵票消耗，冻结视角优先，胜负仍按真实存活', () => {
  withHooks({ apparentAlive: (room, i) => i === 0 ? false : undefined }, room => {
    assert.equal(trulyAlive(room, 0), true);
    assert.equal(sanitizeRoomForViewer(room, 'seat1').seats[0].alive, false);
    room.night = { aliveAtStart: room.seats.map(() => true) };
    assert.equal(sanitizeRoomForViewer(room, 'seat1').seats[0].alive, true);
    room.night = null;
    const nominate = (i, targetSeat) => applyAction(room, 'nominate', { targetSeat }, 'seat' + i);
    assert.throws(() => nominate(0, 1), /不能发起提名/);
    nominate(1, 0);
    for (let i = 0; i < 5; i++) applyAction(room, 'vote', { yes: i < 2 }, 'seat' + i);
    assert.equal(room.onTheBlock.seat, 0);
    assert.equal(room.seats[0].ghostVote, false);
    nominate(2, 1);
    assert.equal(room.voteState.votes[0], false, '幽灵票已用的玩家自动弃票');
    delete room.voteState.votes[0]; // 即使存档缺失自动弃票，投票入口也必须拒绝。
    assert.throws(() => applyAction(room, 'vote', { yes: true }, 'seat0'), /亡灵票已耗尽/);
    room.seats[1].alive = room.seats[2].alive = false;
    assert.equal(checkWin(room), false);
  });
});

test('共享钩子：处决未死亡时不触发死亡回调、圣徒胜负或死亡记录', () => {
  withHooks({ resolveExecution: () => ({ died: false }), onExecute: assert.fail, afterExecute: assert.fail }, room => {
    room.onTheBlock = { seat: 0, votes: 3 };
    endDay(room);
    assert.equal(room.lastExecutedSeat, 0);
    assert.equal(room.seats[0].alive, true);
    assert.equal(room.winner, null);
    assert.ok(room.ledger.some(e => e.t === 'execution' && e.seat === 0 && e.died === false));
    assert.ok(!room.ledger.some(e => e.t === 'death' && e.cause === 'exec'));
  });
});

test('共享钩子：恶魔死亡可暂缓判胜，即使只剩两人', () => {
  let calls = 0;
  withHooks({ onDemonDown: () => ++calls === 1 }, room => {
    assert.equal(checkWin(room), false);
    assert.equal(calls, 0);
    for (const s of room.seats.slice(2)) s.alive = false;
    assert.equal(checkWin(room), false);
    assert.equal(room.winner, null);
    assert.equal(checkWin(room), true);
    assert.match(room.winner, /^善良/);
  });
});

test('共享钩子：黄昏特殊胜负在处决结果确定后、常规判胜之前结算一次', () => {
  for (const seat of [null, 1, 4]) {
    let calls = 0;
    withHooks({
      resolveExecution: () => ({ died: seat === 4 }),
      afterDusk(room) {
        calls++;
        assert.equal(room.lastExecutedSeat, seat);
        assert.equal(room.seats[4].alive, seat !== 4);
        assert.equal(room.winner, null);
        room.winner = '邪恶阵营获胜（特殊判定）';
      }
    }, room => {
      if (seat != null) room.onTheBlock = { seat, votes: 4 };
      endDay(room);
      assert.equal(calls, 1);
      assert.equal(room.phase, 'end');
      assert.match(room.winner, /^邪恶/);
    });
  }
});

test('切换剧本后再开局不会保留上一局的主谋延长和疯子身份', () => {
  withHooks({}, room => {
    room.phase = 'end';
    room.bmrMastermind = { day: 3, extraExecuted: true };
    room.bmrLunaticDemon = 'po';
    applyAction(room, 'start', {}, 'seat0');
    assert.equal(room.bmrMastermind, undefined);
    assert.equal(room.bmrLunaticDemon, undefined);
  });
});
