// 梦殒春宵 · 行动类镇民（按官方百科的例子）：舞蛇人、哲学家、博学者、艺术家。
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, nightChoiceFor, isHealthy, alignOf } from '../engine.mjs';
import { statementTrue } from '../rules/statements.mjs';
import { snvRoom, cleanup, dawn, dusk, execute, settle, untilPending, allCands, lastInfo, privateOf, ledgerOf, tok, ST, night, fastForward, viewOf } from './lib/snv.mjs';

test.afterEach(cleanup);

test('舞蛇人：选中恶魔时两人交换角色与阵营，原恶魔从此中毒；选中别人无事发生；只能选存活的玩家', () => {
  // 官方例子：舞蛇人选中涡流，舞蛇人变成邪恶的涡流，涡流变成善良的舞蛇人并中毒。
  const room = snvRoom(['snakecharmer', 'clockmaker', 'dreamer', 'vortox', 'oracle', 'witch', 'mathematician']);
  dawn(room, { 0: [3], 2: [1], 5: [1] });
  assert.equal(room.seats[0].role, 'vortox');
  assert.equal(alignOf(room, 0), 'evil');
  assert.equal(room.seats[3].role, 'snakecharmer');
  assert.equal(alignOf(room, 3), 'good');
  assert.equal(isHealthy(room, 3), false, '原恶魔从此中毒');
  assert.ok(privateOf(room, 0).some(t => t.includes('你的角色变了') && t.includes('涡流')));
  assert.ok(privateOf(room, 3).some(t => t.includes('你的角色变了') && t.includes('舞蛇人')));
  assert.equal(ledgerOf(room, 'charm').length, 1);
  execute(room, 6); // 涡流在场：白天必须处决一人
  assert.deepEqual(nightChoiceFor(room, 3), { players: 1, aliveOnly: true }, '中毒的新舞蛇人照常被唤醒');
  night(room, { 3: [0], 0: [1], 2: [1], 5: [1] });
  settle(room);
  assert.equal(room.seats[0].role, 'vortox', '中毒的舞蛇人选中恶魔不会交换');

  const r2 = snvRoom(['snakecharmer', 'clockmaker', 'dreamer', 'nodashii', 'oracle', 'witch', 'mathematician']);
  dawn(r2, { 0: [1], 2: [1], 5: [1] });
  assert.equal(r2.seats[0].role, 'snakecharmer');
  execute(r2, 5);
  assert.throws(() => applyAction(r2, 'night_action', { targets: [5] }, tok(0)), /只能选择存活/);
});

test('哲学家：每局一次选一个善良角色并获得其能力；该角色在场时那名玩家醉酒，哲学家死亡后恢复', () => {
  // 官方例子：哲学家选择筑梦师，当晚像筑梦师一样行动；场上的真筑梦师醉酒。
  const room = snvRoom(['philosopher', 'dreamer', 'clockmaker', 'fanggu', 'oracle', 'witch', 'mathematician']);
  const c = nightChoiceFor(room, 0);
  assert.equal(c.optional, true);
  assert.ok(!c.characters.pool.includes('philosopher') && !c.characters.pool.includes('witch'), '只能选善良角色、不能选哲学家');
  night(room, { 0: { characters: ['dreamer'] }, 1: [3], 5: [2] });
  assert.equal(room.seats[0].ability, 'dreamer');
  assert.equal(isHealthy(room, 1), false, '真筑梦师醉酒');
  let woke = null;
  settle(room, () => null, (w, legal) => { woke = w; return [3]; });
  fastForward(room);
  assert.equal(woke?.role, 'dreamer', '哲学家当晚被唤醒，以筑梦师的身份选人');
  assert.equal(woke.notSelf, true);
  const mine = lastInfo(room, 0);
  assert.deepEqual([mine.ev.k, mine.ev.x, mine.truthful], ['dream', 3, true]);
  assert.equal(ledgerOf(room, 'ability').length, 1);
  execute(room, 0);
  assert.equal(isHealthy(room, 1), true, '哲学家死亡后筑梦师恢复清醒');
  assert.equal(nightChoiceFor(room, 0), null);

  // 选不在场的角色：没人醉酒；能力只能用一次。
  const r2 = snvRoom(['philosopher', 'dreamer', 'clockmaker', 'fanggu', 'oracle', 'witch', 'mathematician']);
  dawn(r2, { 0: { characters: ['sage'] }, 1: [3], 5: [2] });
  assert.equal(r2.seats[0].ability, 'sage');
  assert.ok(r2.seats.every(s => isHealthy(r2, s.index)));
  dusk(r2);
  assert.equal(nightChoiceFor(r2, 0), null, '贤者没有夜间选择');
});

test('博学者：每个白天可以拜访一次，得到一真一假两条信息；AI 说书人统一在 4–8 秒后回复', () => {
  const room = snvRoom(['savant', 'clockmaker', 'dreamer', 'vigormortis', 'oracle', 'witch', 'mathematician'], { aiSt: true });
  dawn(room, { 2: [1], 5: [1] });
  applyAction(room, 'day_ability', { ability: 'savant' }, tok(0));
  assert.throws(() => applyAction(room, 'day_ability', { ability: 'savant' }, tok(0)), /已经拜访过/);
  const p = room.stPending;
  assert.equal(p.awaiting, 'timer');
  const wait = p.readyAt - Date.now();
  assert.ok(wait > 3000 && wait <= 8100, `回复延迟 ${wait} 毫秒`);
  assert.equal(lastInfo(room, 0), null, '到点之前没有回复');
  fastForward(room);
  const e = lastInfo(room, 0);
  assert.equal(e.ev.k, 'savant');
  assert.notEqual(statementTrue(room, e.ev.a), statementTrue(room, e.ev.b), '健康：一真一假');
  assert.throws(() => applyAction(room, 'day_ability', { ability: 'savant' }, tok(1)), /只有存活的【博学者】/);

  // 真人说书人看到的候选都满足一真一假。
  const r2 = snvRoom(['savant', 'clockmaker', 'dreamer', 'vigormortis', 'oracle', 'witch', 'mathematician']);
  dawn(r2, { 2: [1], 5: [1] });
  applyAction(r2, 'day_ability', { ability: 'savant' }, tok(0));
  const q = r2.stPending;
  assert.match(q.title, /第 1 天/);
  assert.ok(allCands(q).length > 1 && allCands(q).every(c => c.truthful));
  settle(r2);
  assert.ok(privateOf(r2, 0).some(t => t.includes('一条为真、一条为假')));
});

test('艺术家：每局一次私下问一个是非问题；健康时答案为真；没有真人说书人和大模型时只能问结构化问题', () => {
  const roles = ['artist', 'clockmaker', 'dreamer', 'nodashii', 'oracle', 'witch', 'mathematician', 'seamstress'];
  const room = snvRoom(roles, { aiSt: true });
  dawn(room, { 2: [1], 5: [1] });
  assert.throws(() => applyAction(room, 'day_ability', { ability: 'artist', text: '恶魔是 4 号吗？' }, tok(0)), /只能用结构化提问/);
  applyAction(room, 'day_ability', { ability: 'artist', question: { k: 'align_is', seat: 5, align: 'evil' } }, tok(0));
  assert.throws(() => applyAction(room, 'day_ability', { ability: 'artist', question: { k: 'align_is', seat: 1, align: 'evil' } }, tok(0)), /每局只能用一次/);
  fastForward(room);
  const e = lastInfo(room, 0);
  assert.deepEqual([e.ev.k, e.ev.yes, e.truthful], ['artist', true, true]);

  // 真人说书人：自由提问由说书人判断（候选不标真假）。
  const r2 = snvRoom(roles);
  dawn(r2, { 2: [1], 5: [1] });
  applyAction(r2, 'day_ability', { ability: 'artist', text: '我今晚会死吗？' }, tok(0));
  const p = r2.stPending;
  assert.match(p.title, /提问：我今晚会死吗/);
  assert.ok(allCands(p).every(c => c.truthful === null));
  settle(r2, (q, cs) => cs[0]);
  assert.ok(privateOf(r2, 0).some(t => t.includes('说书人的回答是')));
});

test('同房连开两局（JSON 往返）再切回暗流涌动：上一局的哲学家能力、死后保留能力、博学者与杂耍艺人的使用记录都不会带进下一局', () => {
  // 第一局：0 号哲学家选博学者，1 号爪牙被亡骨魔杀死后保留能力，2 号杂耍艺人猜过，4 号博学者拜访过。
  let room = snvRoom(['philosopher', 'witch', 'juggler', 'vigormortis', 'savant', 'dreamer', 'oracle']);
  dawn(room, { 0: { characters: ['savant'] } });
  applyAction(room, 'day_ability', { ability: 'savant' }, tok(4));
  settle(room);
  applyAction(room, 'day_ability', { ability: 'juggler', guesses: [{ seat: 1, role: 'witch' }] }, tok(2));
  dusk(room);
  dawn(room, { 3: [1] });
  assert.deepEqual([room.seats[0].ability, room.seats[1].alive, room.seats[1].keepsAbility, Boolean(room.seats[2].juggle), room.seats[4].savantDay], ['savant', false, true, true, 1], '第一局的状态都在');
  applyAction(room, 'st_tool', { tool: 'end', align: 'good' }, ST);
  assert.equal(room.phase, 'end');
  room = JSON.parse(JSON.stringify(room)); // 服务端重启：房间写成 JSON 再读回

  // 第二局：0 号舞蛇人、2 号杂耍艺人、4 号博学者，坐在上一局留下状态的座位上。
  applyAction(room, 'start', {}, tok(0));
  applyAction(room, 'st_setup', { op: 'update', roles: ['snakecharmer', 'clockmaker', 'juggler', 'vigormortis', 'savant', 'witch', 'oracle'], twin: null, bluffKeys: [] }, ST);
  applyAction(room, 'st_setup', { op: 'confirm' }, ST);
  for (const s of room.seats) {
    assert.deepEqual([s.ability, s.keepsAbility, s.juggle, s.savantDay, s.nightChars], [null, false, null, null, []], `${s.index} 号没有上一局的残留`);
  }
  assert.equal(nightChoiceFor(room, 0)?.players, 1, '舞蛇人首夜正常选一名玩家（不会按上一局获得的博学者能力行动）');
  dawn(room, { 0: [1] });
  assert.ok(ledgerOf(room, 'act').some(e => e.seat === 0 && e.role === 'snakecharmer' && e.targets[0] === 1));
  applyAction(room, 'day_ability', { ability: 'savant' }, tok(4));
  settle(room);
  applyAction(room, 'day_ability', { ability: 'juggler', guesses: [{ seat: 3, role: 'vigormortis' }] }, tok(2));
  assert.equal(ledgerOf(room, 'juggle').length, 1, '杂耍艺人第 1 天能猜');
  applyAction(room, 'st_tool', { tool: 'end', align: 'evil' }, ST);

  // 第三局切回暗流涌动：没有任何梦殒春宵的座位或房间状态，视图里也没有剧本字段。
  applyAction(room, 'set_edition', { edition: 'tb' }, tok(0));
  applyAction(room, 'start', {}, tok(0));
  applyAction(room, 'st_setup', { op: 'update', roles: ['washerwoman', 'imp', 'poisoner', 'chef', 'empath', 'monk', 'soldier'], bluffKeys: [] }, ST);
  applyAction(room, 'st_setup', { op: 'confirm' }, ST);
  assert.equal(room.phase, 'night');
  for (const s of room.seats) assert.deepEqual([s.ability, s.keepsAbility, s.juggle, s.savantDay, s.nightRole], [null, false, null, null, null], `${s.index} 号`);
  assert.deepEqual([room.klutzPending, room.barberPending, room.sweetheartSeat, room.fangguJumped, room.decisionQueue, room.llmTasks], [null, null, null, false, [], []]);
  for (let i = 0; i < room.seats.length; i++) {
    const v = viewOf(room, i);
    assert.equal(v.edition, undefined);
    assert.deepEqual(Object.keys(v.viewer).sort(), ['isHost', 'isStoryteller', 'joinPending', 'nightNeed', 'nightPending', 'nightPrompt', 'receivedInfo', 'seat', 'wake', 'watchOnly']);
  }
});