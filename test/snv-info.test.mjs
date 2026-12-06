// 梦殒春宵 · 信息类镇民（按官方百科的例子）：钟表匠、筑梦师、数学家、卖花女孩、城镇公告员、神谕者、女裁缝、杂耍艺人、贤者。
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, nightChoiceFor, isHealthy, roleDef } from '../engine.mjs';
import { snvRoom, cleanup, dawn, dusk, nominate, execute, settle, untilPending, allCands, lastInfo, privateOf, tok, night } from './lib/snv.mjs';

test.afterEach(cleanup);

test('钟表匠：首夜得知恶魔与最近爪牙相隔几步（健康时只有真实步数）；中毒时说书人可以给假数字，数学家把它算作一次异常', () => {
  // 官方例子：恶魔与爪牙中间隔着一人，钟表匠得知 2。
  const room = snvRoom(['clockmaker', 'dreamer', 'seamstress', 'fanggu', 'oracle', 'witch', 'mathematician']);
  dawn(room);
  const ck = lastInfo(room, 0);
  assert.deepEqual([ck.ev.k, ck.ev.n, ck.truthful, ck.healthy], ['clock', 2, true, true]);
  assert.ok(privateOf(room, 0).some(t => t.includes('相隔 2 步')));
  assert.equal(lastInfo(room, 6).ev.n, 0, '没有能力异常');

  // 诺-达鲺坐在钟表匠旁边：钟表匠中毒，说书人给了假数字。
  const r2 = snvRoom(['clockmaker', 'nodashii', 'dreamer', 'witch', 'oracle', 'seamstress', 'mathematician']);
  assert.equal(isHealthy(r2, 0), false);
  dawn(r2, {}, (p, cs) => (/钟表匠/.test(p.title) ? cs.find(c => !c.truthful) : null));
  assert.equal(lastInfo(r2, 0).truthful, false);
  assert.equal(lastInfo(r2, 6).ev.n, 1, '数学家：钟表匠的能力因诺-达鲺而未正常生效');
});

test('筑梦师：选一名其他玩家，得知一个善良角色和一个邪恶角色，其中之一是他的角色；不能选自己', () => {
  const room = snvRoom(['dreamer', 'clockmaker', 'seamstress', 'vigormortis', 'oracle', 'witch', 'mathematician']);
  assert.throws(() => applyAction(room, 'night_action', { targets: [0] }, tok(0)), /除你自己以外/);
  night(room, { 0: [3] });
  const p = untilPending(room, /筑梦师/);
  assert.ok(p, '筑梦师的信息需要说书人选择');
  const cs = allCands(p);
  assert.ok(cs.every(c => c.evidence.evil === 'vigormortis' && c.truthful), '健康：所有候选都包含他真实的恶魔角色');
  assert.ok(cs.every(c => ['townsfolk', 'outsider'].includes(roleDef(c.evidence.good).team)), '另一个是善良角色');
  settle(room);
  const e = lastInfo(room, 0);
  assert.equal(e.ev.x, 3);
  assert.equal(e.ev.evil, 'vigormortis');
});

test('数学家：只数"从上个黎明起因为别的角色而未正常生效"的人数，不含自己；醉/毒时说书人可以给任意数字', () => {
  const room = snvRoom(['mathematician', 'nodashii', 'clockmaker', 'dreamer', 'witch', 'seamstress', 'oracle']);
  // 诺-达鲺（1号）的镇民邻座是 0 号数学家与 2 号钟表匠：数学家自己中毒。
  assert.equal(isHealthy(room, 0), false);
  night(room, { 3: [1] });
  const p = untilPending(room, /数学家/, (q, cs) => (/钟表匠/.test(q.title) ? cs.find(c => !c.truthful) : null));
  assert.ok(p, '中毒的数学家有多个候选');
  assert.ok(allCands(p).some(c => !c.truthful) && allCands(p).some(c => c.truthful));
  const truth = allCands(p).find(c => c.truthful);
  assert.equal(truth.evidence.n, 1, '真实答案：钟表匠一次异常（数学家自己不算）');
  settle(room);
});

test('卖花女孩：第二夜起得知今天白天是否有恶魔投过票；城镇公告员：是否有爪牙发起过提名', () => {
  const roles = ['flowergirl', 'towncrier', 'clockmaker', 'fanggu', 'oracle', 'witch', 'dreamer'];
  const room = snvRoom(roles);
  assert.equal(nightChoiceFor(room, 0), null, '首夜不行动');
  dawn(room, { 5: [2], 6: [1] });
  assert.equal(lastInfo(room, 0), null, '卖花女孩首夜没有信息');
  nominate(room, 5, 2, [3, 5]); // 女巫（爪牙）提名，恶魔赞成
  dusk(room);
  dawn(room, { 3: [6], 5: [4], 6: [1] });
  assert.equal(lastInfo(room, 0).ev.yes, true, '恶魔投过票');
  assert.equal(lastInfo(room, 1).ev.yes, true, '爪牙提名过');

  nominate(room, 2, 4, [2]); // 镇民提名，只有镇民赞成
  dusk(room);
  dawn(room, { 3: [4], 5: [2] });
  assert.equal(lastInfo(room, 0).ev.yes, false);
  assert.equal(lastInfo(room, 1).ev.yes, false);
});

test('神谕者：第二夜起得知死亡玩家中有几名邪恶', () => {
  const room = snvRoom(['oracle', 'clockmaker', 'dreamer', 'fanggu', 'seamstress', 'witch', 'mathematician']);
  dawn(room, { 5: [1], 2: [1] });
  execute(room, 5); // 处决女巫（邪恶）
  dawn(room, { 3: [1], 2: [3] }); // 方古杀 1 号（善良）
  const e = lastInfo(room, 0);
  assert.deepEqual([e.ev.k, e.ev.n, e.truthful], ['oracle', 1, true]);
});

test('女裁缝：每局一次，选除自己以外的两名玩家，得知是否同一阵营；也可以不用', () => {
  const room = snvRoom(['seamstress', 'clockmaker', 'dreamer', 'vigormortis', 'oracle', 'witch', 'mathematician']);
  assert.equal(nightChoiceFor(room, 0).optional, true);
  assert.throws(() => applyAction(room, 'night_action', { targets: [0, 3] }, tok(0)), /除你自己以外/);
  dawn(room, { 0: [], 2: [1] });
  assert.equal(lastInfo(room, 0), null, '不用就没有信息');
  dusk(room);
  dawn(room, { 0: [3, 5], 2: [1], 3: [1], 5: [2] });
  const e = lastInfo(room, 0);
  assert.deepEqual([e.ev.k, e.ev.yes], ['same', true], '恶魔与女巫同为邪恶');
  dusk(room);
  assert.equal(nightChoiceFor(room, 0), null, '用过之后不再唤醒');
});

test('杂耍艺人：首个白天公开猜测最多五人的角色，当晚得知猜对几个（按猜测时的角色）；只能猜一次', () => {
  const room = snvRoom(['juggler', 'clockmaker', 'dreamer', 'fanggu', 'oracle', 'witch', 'mathematician']);
  dawn(room, { 2: [1], 5: [1] });
  const guesses = [{ seat: 3, role: 'fanggu' }, { seat: 1, role: 'clockmaker' }, { seat: 5, role: 'cerenovus' }];
  applyAction(room, 'day_ability', { ability: 'juggler', guesses }, tok(0));
  assert.throws(() => applyAction(room, 'day_ability', { ability: 'juggler', guesses }, tok(0)), /只能在自己的首个白天猜测一次/);
  assert.ok(room.logs.some(l => l.kind !== 'private' && l.text.includes('公开猜测')), '猜测是公开的');
  dusk(room);
  dawn(room, { 2: [1], 3: [4], 5: [1] });
  const e = lastInfo(room, 0);
  assert.deepEqual([e.ev.k, e.ev.n, e.truthful], ['juggle', 2, true]);
});

test('贤者：被恶魔杀死时得知两名玩家，其中一名是那个恶魔；被处决时什么也得不到', () => {
  const room = snvRoom(['sage', 'clockmaker', 'dreamer', 'nodashii', 'oracle', 'witch', 'mathematician']);
  dawn(room, { 2: [1], 5: [1] });
  dusk(room);
  night(room, { 3: [0], 2: [1], 5: [1] });
  const p = untilPending(room, /贤者/);
  assert.ok(p);
  assert.ok(allCands(p).every(c => c.evidence.a === 3 || c.evidence.b === 3), '健康：两人之一是杀死他的恶魔');
  settle(room);
  assert.ok(privateOf(room, 0).some(t => t.includes('杀死你的恶魔')));

  const r2 = snvRoom(['sage', 'clockmaker', 'dreamer', 'nodashii', 'oracle', 'witch', 'mathematician']);
  dawn(r2, { 2: [1], 5: [1] });
  execute(r2, 0);
  dawn(r2, { 3: [1], 2: [4], 5: [1] });
  assert.equal(lastInfo(r2, 0), null, '被处决的贤者没有信息');
});
