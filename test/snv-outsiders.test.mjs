// 梦殒春宵 · 外来者（按官方百科的例子）：畸形秀演员、心上人、理发师、呆瓜。
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, isHealthy, alignOf, WAKE_MS, winAlignOf, buildGameRecord } from '../engine.mjs';
import { playRoom } from '../scripts/simulate.mjs';
import { joinRecords } from '../records.mjs';
import { snvRoom, cleanup, dawn, dusk, execute, settle, untilPending, allCands, privateOf, ledgerOf, tok, ST, night, fastForward, viewOf, choose } from './lib/snv.mjs';

test.afterEach(cleanup);

const BASE8 = ['clockmaker', 'dreamer', 'nodashii', 'oracle', 'witch', 'mathematician', 'seamstress'];

test('畸形秀演员：在 App 里声明自己是外来者即违反疯狂，说书人可以处决他（算作当天的处决，随后入夜）；声明镇民没事', () => {
  const room = snvRoom(['mutant', ...BASE8]);
  dawn(room, { 2: [1], 5: [6] });
  applyAction(room, 'declare', { role: 'oracle' }, tok(0));
  let mad = viewOf(room, 'st').storytellerView.edition.madness;
  assert.deepEqual(mad.mad.map(m => [m.seat, m.kind, m.violation]), [[0, 'mutant', null]]);
  applyAction(room, 'declare', { role: 'barber' }, tok(0));
  mad = viewOf(room, 'st').storytellerView.edition.madness;
  assert.match(mad.mad[0].violation, /外来者【理发师】/);
  assert.throws(() => applyAction(room, 'st_tool', { tool: 'mad_execute', seat: 1 }, ST), /没有被要求"疯狂"/);
  applyAction(room, 'st_tool', { tool: 'mad_execute', seat: 0 }, ST);
  assert.equal(room.seats[0].alive, false);
  assert.equal(room.phase, 'night');
  assert.equal(room.day, 2);
  const d = ledgerOf(room, 'death').find(e => e.seat === 0);
  assert.deepEqual([d.cause, d.mad], ['exec', true]);

  // 没在 App 里声明、被人举报（线下自称外来者）：同样算违反。
  const r2 = snvRoom(['mutant', ...BASE8]);
  dawn(r2, { 2: [1], 5: [6] });
  applyAction(r2, 'report', { targetSeat: 0 }, tok(3));
  assert.match(viewOf(r2, 'st').storytellerView.edition.madness.mad[0].violation, /被举报/);
});

test('心上人：死亡时说书人选一名玩家从此醉酒；醉/毒的心上人死亡没有效果', () => {
  const room = snvRoom(['sweetheart', ...BASE8]);
  dawn(room, { 2: [1], 5: [6] });
  execute(room, 0);
  night(room, { 3: [7], 2: [1], 5: [6] });
  const p = untilPending(room, /心上人/);
  assert.ok(p, '心上人死亡当晚由说书人选人醉酒');
  assert.equal(allCands(p).length, 8);
  choose(room, 'sw6');
  settle(room);
  assert.equal(isHealthy(room, 6), false);
  execute(room, 1);
  dawn(room, { 3: [4], 2: [4], 5: [6] });
  assert.equal(isHealthy(room, 6), false, '从此醉酒');
  assert.equal(ledgerOf(room, 'drunk').length, 1, '只触发一次');

  // 哲学家获得心上人的能力：真心上人醉酒，他死亡时没有效果。
  const r2 = snvRoom(['sweetheart', 'philosopher', 'clockmaker', 'nodashii', 'oracle', 'witch', 'mathematician', 'seamstress']);
  dawn(r2, { 1: { characters: ['sweetheart'] }, 5: [2] });
  assert.equal(isHealthy(r2, 0), false, '哲学家获得心上人能力，真心上人醉酒');
  execute(r2, 0);
  dawn(r2, { 3: [4], 5: [2] });
  assert.equal(ledgerOf(r2, 'drunk').length, 0, '醉酒的心上人死亡没有效果');
});

test('理发师交换角色时，哲学家造成的醉酒随所选角色转移，阵营不变', () => {
  for (const targets of [[1, 5], [5, 1]]) {
    const room = snvRoom(['barber', 'clockmaker', 'philosopher', 'vortox', 'oracle', 'witch', 'mathematician', 'seamstress']);
    try {
      dawn(room, { 2: { characters: ['clockmaker'] }, 5: [6] });
      assert.equal(isHealthy(room, 1), false);
      execute(room, 0);
      night(room, { 3: [7], 5: [6] });
      applyAction(room, 'night_wake', { targets }, tok(3));
      settle(room);
      assert.equal(room.seats[5].role, 'clockmaker');
      assert.equal(alignOf(room, 5), 'evil');
      assert.equal(isHealthy(room, 1), true, '原持有者清醒');
      assert.equal(isHealthy(room, 5), false, '新持有者醉酒');
      assert.equal(isHealthy(room, 2), true);
    } finally {
      cleanup();
    }
  }
});

test('理发师：今天白天或今晚死亡，当晚唤醒恶魔，他可以选两名玩家（不能是另一个恶魔，可以是自己）交换角色，阵营不变；也可以不换', () => {
  const room = snvRoom(['barber', 'clockmaker', 'dreamer', 'vortox', 'oracle', 'witch', 'mathematician', 'seamstress']);
  dawn(room, { 2: [1], 5: [6] });
  execute(room, 0);
  night(room, { 3: [7], 2: [1], 5: [6] });
  const w = room.night.wake;
  assert.deepEqual({ seat: w.seat, role: w.role, count: w.count, optional: w.optional }, { seat: 3, role: 'barber', count: 2, optional: true });
  assert.equal(viewOf(room, 3).viewer.wake.role, 'barber');
  assert.equal(viewOf(room, 1).viewer.wake ?? null, null, '只有恶魔看得到唤醒');
  applyAction(room, 'night_wake', { targets: [1, 2] }, tok(3));
  settle(room);
  assert.deepEqual([room.seats[1].role, room.seats[2].role], ['dreamer', 'clockmaker']);
  assert.deepEqual([alignOf(room, 1), alignOf(room, 2)], ['good', 'good']);
  assert.ok(privateOf(room, 1).some(t => t.includes('理发师') && t.includes('筑梦师')));
  assert.equal(ledgerOf(room, 'barber').length, 1);

  // 官方例子：涡流与存活的女巫交换——旧涡流变成邪恶的女巫，女巫变成邪恶的涡流。
  const r2 = snvRoom(['barber', 'clockmaker', 'dreamer', 'vortox', 'oracle', 'witch', 'mathematician', 'seamstress']);
  dawn(r2, { 2: [1], 5: [6] });
  execute(r2, 0);
  night(r2, { 3: [7], 2: [1], 5: [6] });
  applyAction(r2, 'night_wake', { targets: [3, 5] }, tok(3));
  settle(r2);
  assert.deepEqual([r2.seats[3].role, r2.seats[5].role], ['witch', 'vortox']);
  assert.deepEqual([alignOf(r2, 3), alignOf(r2, 5)], ['evil', 'evil']);

  // 也可以不换。
  const r3 = snvRoom(['barber', 'clockmaker', 'dreamer', 'vortox', 'oracle', 'witch', 'mathematician', 'seamstress']);
  dawn(r3, { 2: [1], 5: [6] });
  execute(r3, 0);
  night(r3, { 3: [7], 2: [1], 5: [6] });
  applyAction(r3, 'night_wake', { targets: [] }, tok(3));
  settle(r3);
  assert.equal(ledgerOf(r3, 'barber').length, 0);
  assert.equal(r3.phase, 'day');

  // 官方例子：恶魔把存活的玩家与死去的理发师交换，场上就有了一个存活的理发师。他第二天被处决，第二晚恶魔再被唤醒一次。
  const r4 = snvRoom(['barber', 'clockmaker', 'dreamer', 'vortox', 'oracle', 'witch', 'mathematician', 'seamstress']);
  dawn(r4, { 2: [1], 5: [6] });
  execute(r4, 7);
  night(r4, { 3: [0], 2: [1], 5: [6] });
  applyAction(r4, 'night_wake', { targets: [0, 4] }, tok(3));
  settle(r4);
  assert.deepEqual([r4.seats[4].role, r4.seats[4].alive, r4.seats[0].role], ['barber', true, 'oracle']);
  execute(r4, 4);
  night(r4, { 3: [1], 2: [1], 5: [6] });
  assert.equal(r4.night?.wake?.role, 'barber', '新的理发师死亡：当晚再次唤醒恶魔');
  applyAction(r4, 'night_wake', { targets: [] }, tok(3));
  settle(r4);
});

test('呆瓜：被处决后公开选一名存活玩家（真人限时 30 秒、夜晚结算等他）；选中邪恶玩家则善良落败，选中善良玩家无事', () => {
  const room = snvRoom(['klutz', ...BASE8]);
  dawn(room, { 2: [1], 5: [6] });
  execute(room, 0);
  assert.equal(room.phase, 'night');
  assert.ok(room.klutzPending?.deadline > 0 && room.klutzPending.deadline - Date.now() <= WAKE_MS);
  assert.ok(viewOf(room, 0).viewer.klutz, '呆瓜本人看到选人提示');
  assert.equal(viewOf(room, 1).viewer.klutz, undefined);
  night(room, { 3: [7], 2: [1], 5: [6] });
  assert.equal(room.night, null, '夜晚结算等呆瓜选完');
  assert.throws(() => applyAction(room, 'day_ability', { ability: 'klutz', targetSeat: 0 }, tok(0)), /存活的其他玩家/);
  applyAction(room, 'day_ability', { ability: 'klutz', targetSeat: 1 }, tok(0));
  assert.ok(room.logs.some(l => l.kind !== 'private' && l.text.includes('呆瓜') && l.text.includes('公开选择了 2 号')));
  settle(room);
  assert.equal(room.phase, 'day', '选中善良玩家：对局继续');

  const r2 = snvRoom(['klutz', ...BASE8]);
  dawn(r2, { 2: [1], 5: [6] });
  execute(r2, 0);
  applyAction(r2, 'day_ability', { ability: 'klutz', targetSeat: 5 }, tok(0));
  assert.equal(r2.phase, 'end');
  assert.match(r2.winner, /邪恶阵营获胜（呆瓜选中了邪恶玩家）/);

  // 超时由 AI 代选。
  const r3 = snvRoom(['klutz', ...BASE8]);
  dawn(r3, { 2: [1], 5: [6] });
  execute(r3, 0);
  fastForward(r3);
  assert.equal(r3.klutzPending, null);
  assert.equal(ledgerOf(r3, 'klutz').length, 1);
});

test('呆瓜是邪恶的（例如理发师交换角色后）时选中邪恶玩家，善良获胜：复盘、对局记录、玩家历史、自对局统计、旧记录的读取四处一致', () => {
  const room = snvRoom(['klutz', ...BASE8]);
  dawn(room, { 2: [1], 5: [6] });
  room.seats[0].align = 'evil'; // 交换角色时阵营不变：邪恶玩家拿到了呆瓜
  execute(room, 0);
  applyAction(room, 'day_ability', { ability: 'klutz', targetSeat: 5 }, tok(0));
  assert.equal(room.phase, 'end');
  assert.equal(room.winner, '善良阵营获胜（邪恶的呆瓜选中了邪恶玩家）');
  assert.equal(winAlignOf(room.winner), 'good');
  assert.equal(room.review.winAlign, 'good', '判词里提到"邪恶"，但胜方是善良');
  for (const p of room.review.roster) assert.equal(p.won, p.align === 'good', `${p.seat} 号的胜负`);
  assert.equal(buildGameRecord(room).outcome.winAlign, 'good');
  assert.equal(playRoom(room).goodWin, true);
  for (const s of room.seats) assert.equal(room.playerHistory[s.playerToken].wins, alignOf(room, s.index) === 'good' ? 1 : 0, `${s.index} 号的胜场`);
  // 旧版服务端写下的记录（winAlign 记反了）：读取时按判词开头纠正。
  const old = { type: 'game', id: 'old1', outcome: { winner: room.winner, winAlign: 'evil', days: room.day } };
  assert.equal(joinRecords([old])[0].outcome.winAlign, 'good');
  assert.equal(joinRecords([{ ...old, outcome: { winAlign: 'evil' } }])[0].outcome.winAlign, 'evil', '没有判词的记录保持原样');
});
