import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction } from '../rules/actions.mjs';
import { flushDayDecisions, resolvePending } from '../rules/decision.mjs';
import { runNightQueue } from '../rules/night.mjs';
import { bmrTestRoom } from './lib/bmr.mjs';

function village() {
  const room = bmrTestRoom(['gossip', 'sailor', 'fool', 'assassin', 'po']);
  return Object.assign(room, { phase: 'day', night: null, llmTasks: [] });
}
const say = (room, fields, i = 0) => applyAction(room, 'declare_public', fields, 'p' + i);
const statement = { k: 'team_is', seat: 4, team: 'demon' };
function resolveNight(room) {
  room.phase = 'night';
  room.day++;
  room.night = { deaths: [], done: [], outbox: [], holdUntil: Number.MAX_SAFE_INTEGER };
  runNightQueue(room);
}

test('只有白天讨论中的公开存活玩家可以声明，每人每天一次，真伪按当时魔典判断', () => {
  const room = village();
  assert.throws(() => say(room, { text: '任意内容' }), /结构化/);
  assert.throws(() => say(room, { statement: { k: 'role_is', seat: 0, role: 'imp' } }), /无效/);
  assert.throws(() => say(room, { statement }, 9), /存活/);
  for (const phase of ['night', 'vote', 'end']) {
    room.phase = phase;
    assert.throws(() => say(room, { statement }), /白天/);
  }
  room.phase = 'day';
  room.seats[1].feigned = true;
  room.seats[2].alive = false;
  for (const i of [1, 2]) assert.throws(() => say(room, { statement }, i), /存活/);
  say(room, { statement });
  room.seats[4].role = 'goon';
  assert.throws(() => say(room, { statement }), /已发表/);
  say(room, { statement }, 3);
  assert.deepEqual(room.ledger.filter(e => e.t === 'bmr_gossip').map(e => e.truth), [true, false]);
  assert.ok(room.logs.some(m => m.text.includes('1 号公开声明') && m.text.includes('5号是恶魔')));
  room.day++;
  say(room, { statement });
});

test('真人只判断造谣者自由声明，不判断时保留机会，白天结束不以随机结果代判', () => {
  const room = village();
  room.storyteller = { name: '主持', playerToken: 'st' };
  room.advisor = 'llm';
  const fields = { text: '小镇有一名恶魔' };
  say(room, fields, 2);
  assert.ok(!room.stPending);
  say(room, fields);
  assert.equal(room.stPending.kind, 'bmr_gossip_truth');
  assert.equal(room.stPending.manualOnly, true);
  assert.deepEqual(room.llmTasks, []);
  assert.throws(() => say(room, fields), /等待/);
  resolvePending(room, 'unknown', null, '主持');
  say(room, fields);
  flushDayDecisions(room);
  assert.equal(room.ledger.filter(e => e.t === 'bmr_gossip').length, 1);
  say(room, fields);
  resolvePending(room, 'true', null, '主持');
  assert.equal(room.ledger.at(-1).truth, true);
  assert.equal(room.ledger.at(-1).text, fields.text);
});

test('真实且健康的造谣者夜间裁定只列可死亡目标和不致死，不提前消耗免死', () => {
  for (const key of ['none', 'kill3']) {
    const room = village();
    room.storyteller = { name: '主持', playerToken: 'st' };
    say(room, { statement });
    resolveNight(room);
    assert.deepEqual(room.stPending.candidates.map(c => c.key).sort(), ['kill0', 'kill3', 'kill4', 'none']);
    assert.ok(!room.seats[2].bmrOncePer.fool);
    resolvePending(room, key, null, '主持');
    assert.deepEqual(room.night.deaths, key === 'none' ? [] : [3]);
    assert.ok(!room.ledger.some(e => e.t === 'bmr_woke' && e.seat === 0));
  }
});

test('旁人声明、造谣者死亡、醉毒、假声明均无击杀裁定', () => {
  for (const kind of ['other', 'dead', 'drunk', 'poisoned', 'false']) {
    const room = village();
    room.storyteller = { name: '主持', playerToken: 'st' };
    say(room, { statement: { ...statement, seat: kind === 'false' ? 2 : 4 } }, kind === 'other' ? 2 : 0);
    if (kind === 'dead') room.seats[0].alive = false;
    if (['drunk', 'poisoned'].includes(kind)) room.reminders.push({ seat: 0, source: 'st', key: kind });
    resolveNight(room);
    assert.ok(!room.stPending);
    assert.deepEqual(room.night.deaths, []);
  }
});
