import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction } from '../rules/actions.mjs';
import { applyLlmTaskResult } from '../rules/decision.mjs';
import { endDay } from '../rules/day.mjs';
import { nextTimerAt, runTimers } from '../rules/night.mjs';
import { setClock } from '../core/clock.mjs';
import { buildLlmTaskMessages, parseLlmTask } from '../llm.mjs';
import { bmrTestRoom } from './lib/bmr.mjs';
import { arrayOf, forAll, integer, pick, record } from './lib/pbt.mjs';

function village() {
  const room = bmrTestRoom(['gossip', 'sailor', 'fool', 'assassin', 'po']);
  return Object.assign(room, { phase: 'day', night: null, advisor: 'llm', llmTasks: [] });
}
const say = (room, text = '5号是恶魔') => applyAction(room, 'declare_public', { text }, 'p0');
const row = room => room.ledger.find(e => e.t === 'bmr_gossip');

test('Property 13 昵称按来源替换，保留协议和固定角色列表，不二次替换座位号', () => {
  const gen = record({ n: integer(5, 15), word: pick(['甲', '.*[$&]', '小明(托管)', '小明(AI补位)', '🪄', 'a\nb', '「】', 'x"y']),
    digits: arrayOf(integer(0, 99), { min: 3, max: 7 }) });
  forAll('造谣者提示词', gen, ({ n, word, digits }) => {
    const room = bmrTestRoom(Array(n).fill('gossip'));
    const names = ['小明', '小明同学', '1号', '造谣者', '号', ...Array.from({ length: n - 5 }, (_, i) => word + digits.join('') + '_' + i)];
    room.seats.forEach((s, i) => { s.name = names[i]; });
    room.storyteller = { name: '主持' + word };
    const task = { kind: 'bmr_gossip', seat: 0, text: names.join('|') + '|' + room.storyteller.name };
    const messages = buildLlmTaskMessages(room, task);
    const input = JSON.parse(messages[1].content);
    assert.equal(input.declaration, names.map((_, i) => (i + 1) + '号').join('|') + '|说书人');
    assert.ok(input.roles.includes('造谣者'));
    assert.doesNotMatch(JSON.stringify(messages), /小明|主持|托管|AI补位/);
    room.seats.forEach(s => { s.role = 'po'; });
    assert.deepEqual(buildLlmTaskMessages(room, task), messages);
  }, { runs: 250 });
  const room = village();
  room.seats[1].name = '柏(托管)';
  const input = buildLlmTaskMessages(room, { kind: 'bmr_gossip', seat: 0, text: '柏与柏(托管)' });
  assert.equal(JSON.parse(input[1].content).declaration, '2号与2号');
});

test('大模型只翻译，回调按当前魔典求值，拒绝重复提交和重复回调', () => {
  const room = village();
  say(room);
  const [task] = room.llmTasks;
  assert.equal(task.kind, 'bmr_gossip');
  assert.throws(() => say(room), /等待/);
  const answer = parseLlmTask('{"statement":{"k":"align_is","seat":5,"align":"good"},"truth":false}', room, task);
  room.seats[4].align = 'good';
  assert.ok(applyLlmTaskResult(room, { id: task.id, ...answer }));
  assert.equal(row(room).statement.seat, 4);
  assert.equal(row(room).truth, true);
  assert.equal(applyLlmTaskResult(room, { id: task.id, ...answer }), false);
  assert.throws(() => say(room), /已发表/);
});

test('故障注入，非法 JSON、空翻译、越界、无预算、超时和回调校验失败均私下退回，机会保留', () => {
  let now = 100;
  setClock(() => now);
  try {
    for (const failure of ['非法', '{"statement":null}', '{"statement":{"k":"team_is","seat":6,"team":"demon"}}',
      '{"statement":{"k":"constructor"}}', '预算用尽', 'timer', 'late', 'invalid']) {
      const room = village();
      say(room);
      const [task] = room.llmTasks;
      const id = task.id;
      if (failure === 'timer' || failure === 'late') {
        assert.equal(nextTimerAt(room), task.deadline);
        now = task.deadline;
        if (failure === 'timer') assert.ok(runTimers(room));
        else applyLlmTaskResult(room, { id, result: { statement: { k: 'outsider_count', n: 0 } } });
      } else if (failure === 'invalid') {
        applyLlmTaskResult(room, { id, result: { statement: { k: 'role_is', seat: 8, role: 'po' } } });
      } else {
        if (failure !== '预算用尽') assert.throws(() => parseLlmTask(failure, room, task));
        applyLlmTaskResult(room, { id, error: failure });
      }
      assert.equal(applyLlmTaskResult(room, { id }), false);
      assert.equal(row(room), undefined);
      assert.deepEqual(room.logs.filter(m => m.text.includes('无法判断')).map(m => m.seat), [0]);
      say(room, '再试');
      endDay(room);
      assert.deepEqual(room.llmTasks, []);
      assert.equal(row(room), undefined);
    }
  } finally { setClock(null); }
});
