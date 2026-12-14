// 梦殒春宵 · 爪牙（按官方百科的例子）：镜像双子、女巫、洗脑师、麻脸巫婆。
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, nightChoiceFor, alignOf, reminders, winAlignOf, buildGameRecord } from '../engine.mjs';
import { playRoom } from '../scripts/simulate.mjs';
import { snvRoom, cleanup, dawn, dusk, execute, nominate, settle, untilPending, allCands, privateOf, ledgerOf, tok, ST, night, viewOf, choose } from './lib/snv.mjs';

test.afterEach(cleanup);

test('镜像双子：首夜两人互相得知对方的身份；善良的双子被处决邪恶获胜；双子都存活时恶魔死了善良也不能获胜', () => {
  const roles = ['eviltwin', 'clockmaker', 'dreamer', 'fanggu', 'oracle', 'savant', 'mathematician', 'seamstress'];
  const room = snvRoom(roles, { twin: 1 });
  dawn(room, { 2: [1] });
  assert.ok(privateOf(room, 0).some(t => t.includes('对立双子是 2 号') && t.includes('钟表匠')));
  assert.ok(privateOf(room, 1).some(t => t.includes('1 号') && t.includes('镜像双子') && t.includes('邪恶')));
  execute(room, 1);
  assert.equal(room.phase, 'end');
  assert.match(room.winner, /善良的双子被处决/);
  // 判词里提到"善良"，但胜方是邪恶：自对局统计、复盘、对局记录、玩家历史四处一致。
  assert.equal(winAlignOf(room.winner), 'evil');
  assert.equal(playRoom(room).goodWin, false, '自对局统计不能按判词里有"善良"记成善良获胜');
  assert.equal(room.review.winAlign, 'evil');
  assert.equal(buildGameRecord(room).outcome.winAlign, 'evil');
  for (const s of room.seats) assert.equal(room.playerHistory[s.playerToken].wins, alignOf(room, s.index) === 'evil' ? 1 : 0, `${s.index} 号的胜场`);

  const r2 = snvRoom(roles, { twin: 1 });
  dawn(r2, { 2: [1] });
  execute(r2, 3); // 处决方古
  assert.equal(r2.phase, 'night', '双子都存活：善良不能获胜，对局继续');
  dawn(r2, { 2: [1] });
  execute(r2, 0); // 处决邪恶的双子
  assert.equal(r2.phase, 'end');
  assert.match(r2.winner, /善良阵营获胜/);

  // 说书人把对立双子填成邪恶玩家时，配板校验会改成一名善良玩家。
  const r3 = snvRoom(roles, { twin: 3 });
  const tw = reminders(r3).find(r => r.key === 'twin');
  assert.equal(tw.by, 0);
  assert.equal(alignOf(r3, tw.seat), 'good');
});

test('女巫：被诅咒的玩家明天发起提名就会死亡；只剩三名玩家存活时女巫失去能力', () => {
  const room = snvRoom(['witch', 'clockmaker', 'dreamer', 'vigormortis', 'oracle', 'savant', 'mathematician']);
  dawn(room, { 0: [4], 2: [1] });
  nominate(room, 1, 2, []); // 没被诅咒的人提名：无事
  assert.equal(room.seats[1].alive, true);
  applyAction(room, 'nominate', { targetSeat: 5 }, tok(4));
  assert.equal(room.seats[4].alive, false, '被诅咒的提名者死亡');
  const d = ledgerOf(room, 'death').find(e => e.seat === 4);
  assert.equal(d.cause, 'witch');
  assert.ok(room.logs.some(l => l.cue === 'witch'));

  const r2 = snvRoom(['witch', 'clockmaker', 'vigormortis', 'oracle', 'savant']);
  dawn(r2, { 0: [1] });
  applyAction(r2, 'st_tool', { tool: 'kill', seat: 3 }, ST);
  applyAction(r2, 'st_tool', { tool: 'kill', seat: 4 }, ST);
  dusk(r2);
  assert.equal(nightChoiceFor(r2, 0), null, '只剩三人存活：女巫不再被唤醒');
});

test('洗脑师：选一名玩家和一个善良角色，他明天要在 App 里声明成该角色；没做到（声明别的、或没声明又被举报）算违反疯狂', () => {
  const roles = ['cerenovus', 'clockmaker', 'dreamer', 'nodashii', 'oracle', 'savant', 'mathematician'];
  const room = snvRoom(roles);
  const c = nightChoiceFor(room, 0);
  assert.equal(c.players, 1);
  assert.ok(c.characters.pool.includes('mutant') && !c.characters.pool.includes('witch'), '只能选善良角色');
  dawn(room, { 0: { targets: [1], characters: ['savant'] }, 2: [1] });
  assert.ok(privateOf(room, 1).some(t => t.includes('洗脑师') && t.includes('博学者')));
  assert.deepEqual(viewOf(room, 1).viewer.mad, { role: 'savant' });
  assert.equal(viewOf(room, 2).viewer.mad, undefined, '别人看不到');
  const madOf = r => viewOf(r, 'st').storytellerView.edition.madness.mad.find(m => m.seat === 1);
  assert.equal(madOf(room).violation, null);
  applyAction(room, 'declare', { role: 'savant' }, tok(1));
  assert.equal(madOf(room).violation, null, '声明了指定角色：已经疯狂');
  applyAction(room, 'report', { targetSeat: 1 }, tok(4));
  assert.equal(madOf(room).violation, null, '声明过之后举报无效');
  applyAction(room, 'declare', { role: 'clockmaker' }, tok(1));
  assert.match(madOf(room).violation, /最后一次声明的是【钟表匠】/);

  const r2 = snvRoom(roles);
  dawn(r2, { 0: { targets: [1], characters: ['savant'] }, 2: [1] });
  applyAction(r2, 'report', { targetSeat: 1 }, tok(4));
  assert.match(madOf(r2).violation, /被举报/);
  applyAction(r2, 'st_tool', { tool: 'mad_execute', seat: 1 }, ST);
  assert.equal(r2.seats[1].alive, false);
  assert.equal(r2.phase, 'night');
  assert.deepEqual(viewOf(r2, 1).viewer.mad, undefined, '入夜后不再显示疯狂要求');
});

test('麻脸巫婆：第二夜起把一名玩家变成不在场的角色（阵营不变）；角色已在场则无事发生；造出恶魔时当晚的死亡由说书人决定', () => {
  const roles = ['pithag', 'clockmaker', 'dreamer', 'vortox', 'oracle', 'savant', 'mathematician'];
  const room = snvRoom(roles);
  assert.equal(nightChoiceFor(room, 0), null, '首夜不行动');
  dawn(room, { 2: [1] });
  execute(room, 6);
  dawn(room, { 0: { targets: [1], characters: ['sage'] }, 3: [5], 2: [4] });
  assert.equal(room.seats[1].role, 'sage');
  assert.equal(alignOf(room, 1), 'good');
  assert.ok(privateOf(room, 1).some(t => t.includes('麻脸巫婆改变了你') && t.includes('贤者')));
  execute(room, 4);
  // 官方例子：麻脸巫婆想把人变成已经在场的角色（这里是已死的神谕者），无事发生。
  dawn(room, { 0: { targets: [2], characters: ['oracle'] }, 3: [1], 2: [3] });
  assert.equal(room.seats[2].role, 'dreamer', '神谕者在场：无事发生');

  const r2 = snvRoom(roles);
  dawn(r2, { 2: [1] });
  execute(r2, 6);
  night(r2, { 0: { targets: [1], characters: ['nodashii'] }, 3: [5], 2: [4] });
  const p = untilPending(r2, /麻脸巫婆造出了新的恶魔/);
  assert.ok(p, '造出恶魔：说书人决定当晚的死亡');
  assert.equal(r2.seats[1].role, 'nodashii');
  assert.equal(alignOf(r2, 1), 'good', '善良玩家变成的恶魔仍是善良的');
  assert.ok(allCands(p).some(c => c.key === 'none'));
  choose(r2, 'x4');
  settle(r2);
  assert.equal(r2.seats[4].alive, false);
  assert.equal(ledgerOf(r2, 'hag_kill').length, 1, '额外的死亡算麻脸巫婆的攻击');
});
