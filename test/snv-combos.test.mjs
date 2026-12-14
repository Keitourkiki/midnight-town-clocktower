// 梦殒春宵 · 关键组合：涡流与博学者/贤者、舞蛇人换走诺-达鲺、哲学家当舞蛇人、亡骨魔留下洗脑师、麻脸巫婆造恶魔与贤者、
// 方古跳到理发师身上、心上人夜里死亡、醉酒的呆瓜、醉酒的女巫、善良的双子违反疯狂。
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, isHealthy, alignOf, nightChoiceFor, hasAbility } from '../engine.mjs';
import { statementTrue } from '../rules/statements.mjs';
import { snvRoom, cleanup, dawn, dusk, execute, settle, untilPending, allCands, lastInfo, ledgerOf, tok, ST, night, choose, fastForward, viewOf } from './lib/snv.mjs';

test.afterEach(cleanup);

test('涡流 + 博学者：两条信息都是假的；涡流 + 贤者：给出的两人都不是恶魔', () => {
  const room = snvRoom(['savant', 'clockmaker', 'dreamer', 'vortox', 'oracle', 'witch', 'sage'], { aiSt: true });
  dawn(room, { 2: [1], 5: [1] });
  applyAction(room, 'day_ability', { ability: 'savant' }, tok(0));
  fastForward(room);
  const e = lastInfo(room, 0);
  assert.equal(statementTrue(room, e.ev.a), false);
  assert.equal(statementTrue(room, e.ev.b), false);

  const r2 = snvRoom(['savant', 'clockmaker', 'dreamer', 'vortox', 'oracle', 'witch', 'sage']);
  dawn(r2, { 2: [1], 5: [1] });
  execute(r2, 1);
  night(r2, { 3: [6], 2: [4], 5: [4] });
  const p = untilPending(r2, /贤者/);
  assert.ok(allCands(p).every(c => c.evidence.a !== 3 && c.evidence.b !== 3), '涡流在场：贤者的信息也是假的');
  settle(r2);
});

test('舞蛇人换走诺-达鲺：新的诺-达鲺毒他自己的镇民邻座，原诺-达鲺变成中毒的舞蛇人', () => {
  const roles = ['snakecharmer', 'clockmaker', 'witch', 'nodashii', 'oracle', 'dreamer', 'mathematician'];
  const room = snvRoom(roles);
  assert.deepEqual([isHealthy(room, 4), isHealthy(room, 1)], [false, false], '开局：诺-达鲺（3 号）毒两侧最近的镇民 4 号与 1 号（跳过女巫）');
  dawn(room, { 0: [3], 2: [5], 5: [1] });
  assert.equal(room.seats[0].role, 'nodashii');
  assert.equal(isHealthy(room, 3), false, '原诺-达鲺中毒');
  // 新诺-达鲺坐在 0 号：两侧最近的镇民是 1 号与 6 号。
  assert.deepEqual([isHealthy(room, 1), isHealthy(room, 6), isHealthy(room, 4)], [false, false, true]);
});

test('哲学家获得舞蛇人的能力并选中恶魔：恶魔变成中毒的哲学家（持有舞蛇人能力），哲学家变成恶魔', () => {
  const room = snvRoom(['philosopher', 'clockmaker', 'dreamer', 'vigormortis', 'oracle', 'witch', 'mathematician']);
  night(room, { 0: { characters: ['snakecharmer'] }, 2: [1], 5: [1] });
  settle(room, () => null, w => (w.role === 'snakecharmer' ? [3] : [1]));
  fastForward(room);
  assert.equal(room.seats[0].role, 'vigormortis');
  assert.equal(alignOf(room, 0), 'evil');
  assert.equal(room.seats[3].role, 'philosopher');
  assert.equal(room.seats[3].ability, 'snakecharmer');
  assert.equal(alignOf(room, 3), 'good');
  assert.equal(isHealthy(room, 3), false);
});

test('亡骨魔杀死洗脑师：死去的洗脑师保留能力，夜里照常选人，他的疯狂要求照样生效', () => {
  const room = snvRoom(['vigormortis', 'clockmaker', 'cerenovus', 'dreamer', 'oracle', 'savant', 'mathematician']);
  dawn(room, { 2: { targets: [4], characters: ['sage'] }, 3: [1] });
  dusk(room);
  dawn(room, { 0: [2], 2: { targets: [4], characters: ['sage'] }, 3: [1] }, (p, cs) => (/亡骨魔/.test(p.title) ? cs[0] : null));
  assert.equal(room.seats[2].alive, false);
  assert.equal(hasAbility(room.seats[2]), true);
  dusk(room);
  assert.ok(nightChoiceFor(room, 2), '死去的洗脑师当晚仍要选择');
  dawn(room, { 0: [5], 2: { targets: [6], characters: ['oracle'] }, 3: [1] });
  const mad = viewOf(room, 'st').storytellerView.edition.madness.mad;
  assert.deepEqual(mad.map(m => [m.seat, m.role]), [[6, 'oracle']], '疯狂要求来自死去的洗脑师');
});

test('麻脸巫婆造出恶魔的夜晚：说书人决定的死亡不是恶魔杀的，贤者因此死亡时得不到信息', () => {
  const room = snvRoom(['pithag', 'sage', 'dreamer', 'vortox', 'oracle', 'savant', 'mathematician']);
  dawn(room, { 2: [1] });
  execute(room, 6);
  night(room, { 0: { targets: [5], characters: ['fanggu'] }, 3: [4], 2: [1] });
  untilPending(room, /麻脸巫婆造出了新的恶魔/);
  choose(room, 'x1');
  settle(room);
  assert.equal(room.seats[1].alive, false);
  assert.equal(lastInfo(room, 1), null, '死于麻脸巫婆的攻击：贤者没有信息');
});

test('方古杀死理发师：理发师没有死（变成了方古），不会触发理发师的交换', () => {
  const room = snvRoom(['fanggu', 'barber', 'mutant', 'clockmaker', 'dreamer', 'oracle', 'witch', 'savant']);
  dawn(room, { 4: [3], 6: [3] });
  dusk(room);
  dawn(room, { 0: [1], 4: [3], 6: [3] });
  assert.equal(room.seats[1].role, 'fanggu');
  assert.equal(room.seats[1].alive, true);
  assert.equal(ledgerOf(room, 'act').filter(e => e.role === 'barber').length, 0, '没有理发师的唤醒');
});

test('心上人夜里被恶魔杀死：当晚就有人醉酒；醉酒的呆瓜选中邪恶玩家不会让善良落败', () => {
  const room = snvRoom(['sweetheart', 'klutz', 'clockmaker', 'nodashii', 'oracle', 'witch', 'mathematician', 'dreamer']);
  dawn(room, { 5: [6], 7: [2] });
  dusk(room);
  night(room, { 3: [0], 5: [6], 7: [2] });
  untilPending(room, /心上人死亡/);
  choose(room, 'sw1');
  settle(room);
  assert.equal(isHealthy(room, 1), false, '呆瓜醉酒');
  execute(room, 1);
  applyAction(room, 'day_ability', { ability: 'klutz', targetSeat: 3 }, tok(1));
  assert.notEqual(room.phase, 'end', '醉酒的呆瓜选中恶魔：无事发生');
});

test('醉酒的女巫：诅咒不生效，提名者不会死；数学家把这次失效算作一次能力异常', () => {
  const room = snvRoom(['sweetheart', 'witch', 'clockmaker', 'vigormortis', 'oracle', 'dreamer', 'mathematician']);
  dawn(room, { 1: [4], 5: [2] });
  execute(room, 0);
  // 第二夜：女巫先诅咒 4 号（此时清醒），随后心上人的能力让女巫从此醉酒。
  night(room, { 3: [2], 1: [4], 5: [2] });
  untilPending(room, /心上人死亡/);
  choose(room, 'sw1');
  settle(room);
  assert.equal(isHealthy(room, 1), false);
  applyAction(room, 'nominate', { targetSeat: 5 }, tok(4));
  assert.equal(room.seats[4].alive, true, '女巫醉酒：诅咒无效');
  assert.ok(ledgerOf(room, 'abnormal').some(e => e.seat === 1 && e.why === 'witch' && e.phase === 'day'), '记为一次能力异常');
  applyAction(room, 'advance', { force: true }, ST);
  dusk(room);
  dawn(room, { 3: [5], 1: [4], 5: [4] });
  assert.ok(lastInfo(room, 6).ev.n >= 1, '数学家数到了女巫');
});

test('善良的双子违反疯狂：AI 说书人不会因此处决他（那会让邪恶直接获胜）；真人说书人可以自行决定', () => {
  const roles = ['eviltwin', 'clockmaker', 'cerenovus', 'nodashii', 'oracle', 'savant', 'mathematician', 'dreamer'];
  const room = snvRoom(roles, { twin: 1, aiSt: true });
  dawn(room, { 2: { targets: [1], characters: ['savant'] }, 7: [1] });
  applyAction(room, 'declare', { role: 'oracle' }, tok(1));
  dusk(room, tok(0));
  assert.equal(room.seats[1].alive, true);
  assert.ok(room.stLog.some(d => /违反疯狂/.test(d.title) && /善良的双子/.test(d.chosen)));

  const r2 = snvRoom(roles, { twin: 1 });
  dawn(r2, { 2: { targets: [1], characters: ['savant'] }, 7: [1] });
  applyAction(r2, 'declare', { role: 'oracle' }, tok(1));
  applyAction(r2, 'st_tool', { tool: 'mad_execute', seat: 1 }, ST);
  assert.equal(r2.phase, 'end');
  assert.match(r2.winner, /善良的双子被处决/);
});
