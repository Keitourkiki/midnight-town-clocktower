// 梦殒春宵 · 恶魔（按官方百科的例子）：方古、亡骨魔、诺-达鲺、涡流，以及它们的配比修正。
import test from 'node:test';
import assert from 'node:assert/strict';
import { isHealthy, alignOf, hasAbility, nightChoiceFor } from '../engine.mjs';
import { snvCounts, snvIsStandard } from '../editions/snv/setup.mjs';
import { snvRoom, cleanup, dawn, dusk, execute, settle, untilPending, allCands, everyCand, lastInfo, privateOf, ledgerOf, night, choose } from './lib/snv.mjs';

test.afterEach(cleanup);

test('配比修正：方古 +1 外来者，亡骨魔 −1 外来者；诺-达鲺与涡流按标准配比', () => {
  assert.deepEqual(snvCounts(8, 'nodashii'), { townsfolk: 5, outsider: 1, minion: 1, demon: 1 });
  assert.deepEqual(snvCounts(8, 'fanggu'), { townsfolk: 4, outsider: 2, minion: 1, demon: 1 });
  assert.deepEqual(snvCounts(8, 'vigormortis'), { townsfolk: 6, outsider: 0, minion: 1, demon: 1 });
  assert.deepEqual(snvCounts(7, 'vigormortis'), { townsfolk: 5, outsider: 0, minion: 1, demon: 1 }, '外来者不会少于 0');
  assert.equal(snvIsStandard(['fanggu', 'witch', 'mutant', 'klutz', 'clockmaker', 'dreamer', 'oracle', 'sage']), true);
  assert.equal(snvIsStandard(['fanggu', 'witch', 'mutant', 'clockmaker', 'dreamer', 'oracle', 'sage', 'savant']), false);
});

test('方古：第二夜起每晚杀一人；杀死的第一个外来者变成邪恶的方古，原方古代替他死亡；之后再杀外来者就是普通死亡', () => {
  const roles = ['fanggu', 'mutant', 'klutz', 'clockmaker', 'dreamer', 'oracle', 'witch', 'savant'];
  const room = snvRoom(roles);
  assert.equal(nightChoiceFor(room, 0), null, '首夜不行动');
  dawn(room, { 4: [3], 6: [3] });
  dusk(room);
  dawn(room, { 0: [1], 4: [3], 6: [3] });
  assert.equal(room.seats[0].alive, false, '原方古死亡');
  assert.equal(room.seats[1].alive, true);
  assert.equal(room.seats[1].role, 'fanggu');
  assert.equal(alignOf(room, 1), 'evil');
  assert.ok(privateOf(room, 1).some(t => t.includes('方古跳到了你身上')));
  assert.equal(room.phase, 'day', '新方古存活，对局继续');
  dusk(room);
  dawn(room, { 1: [2], 4: [3], 6: [3] });
  assert.equal(room.seats[2].alive, false, '第二个外来者正常死亡');
  assert.equal(room.seats[2].role, 'klutz');
  assert.equal(ledgerOf(room, 'jump').length, 1);
});

test('亡骨魔：第二夜起每晚杀一人；被杀的爪牙保留能力，并让他的一名镇民邻座中毒；亡骨魔死后都恢复', () => {
  const roles = ['vigormortis', 'clockmaker', 'witch', 'dreamer', 'oracle', 'savant', 'mathematician'];
  const room = snvRoom(roles);
  dawn(room, { 2: [4], 3: [1] });
  dusk(room);
  night(room, { 0: [2], 2: [4], 3: [1] });
  const p = untilPending(room, /亡骨魔杀死了爪牙/);
  assert.ok(p, '说书人选择中毒的镇民邻座');
  assert.deepEqual(allCands(p).map(c => c.effect.poison).sort(), [1, 3], '女巫两侧最近的镇民');
  choose(room, 'vp3');
  settle(room);
  assert.equal(room.seats[2].alive, false);
  assert.equal(hasAbility(room.seats[2]), true, '死去的女巫保留能力');
  assert.equal(isHealthy(room, 3), false);
  execute(room, 0);
  assert.equal(room.phase, 'end', '亡骨魔被处决：善良获胜');
  assert.equal(hasAbility(room.seats[2]), false, '亡骨魔死后被杀的爪牙失去能力');
  assert.equal(isHealthy(room, 3), true, '毒随之解除');
});

test('亡骨魔醉酒时失去能力：被杀爪牙带来的毒解除，中毒的镇民邻座恢复健康，之后拿到的都是真信息', () => {
  // 9 人：亡骨魔 −1 外来者后还剩 1 名外来者（心上人）。
  const room = snvRoom(['vigormortis', 'clockmaker', 'witch', 'dreamer', 'oracle', 'sweetheart', 'mathematician', 'savant', 'seamstress']);
  dawn(room, { 2: [4], 3: [1] });
  dusk(room);
  night(room, { 0: [2], 2: [4], 3: [1] });
  assert.ok(untilPending(room, /亡骨魔杀死了爪牙/));
  choose(room, 'vp3');
  settle(room);
  assert.equal(isHealthy(room, 3), false, '女巫被亡骨魔杀死，邻座的筑梦师中毒');
  // 处决心上人，当晚说书人让亡骨魔醉酒。
  execute(room, 5);
  night(room, { 0: [6], 2: [4], 3: [1] });
  assert.ok(untilPending(room, /心上人/));
  choose(room, 'sw0');
  settle(room);
  assert.equal(isHealthy(room, 0), false, '亡骨魔醉酒');
  assert.equal(isHealthy(room, 3), true, '亡骨魔失去能力，筑梦师的毒解除');
  dusk(room);
  night(room, { 0: [7], 2: [4], 3: [1] });
  const p = untilPending(room, /筑梦师/);
  assert.ok(p, '筑梦师当晚得到信息');
  assert.ok(everyCand(p, c => c.truthful), '健康的筑梦师只会拿到真信息');
});

test('诺-达鲺：顺、逆时针离他最近的两名镇民中毒（跳过外来者与爪牙，不论生死）；诺-达鲺死亡后解除', () => {
  // 官方例子：诺-达鲺两侧分别是外来者与爪牙，再往外的镇民中毒。
  const roles = ['clockmaker', 'mutant', 'nodashii', 'witch', 'dreamer', 'oracle', 'savant', 'mathematician'];
  const room = snvRoom(roles);
  assert.deepEqual(room.seats.map(s => isHealthy(room, s.index)), [false, true, true, true, false, true, true, true]);
  dawn(room, { 3: [5], 4: [5] });
  assert.equal(lastInfo(room, 7).healthy, true);
  execute(room, 2);
  assert.equal(room.phase, 'end');
  assert.ok(isHealthy(room, 0) && isHealthy(room, 4), '诺-达鲺死后两人恢复');
});

test('涡流：镇民的能力只会产生错误信息（醉/毒时也一样）；某个白天无人被处决，邪恶在黄昏获胜', () => {
  const roles = ['clockmaker', 'dreamer', 'vortox', 'witch', 'oracle', 'mathematician', 'seamstress'];
  const room = snvRoom(roles);
  night(room, { 1: [2], 3: [5] });
  const p = untilPending(room, /筑梦师/);
  assert.ok(allCands(p).every(c => c.truthful === false && c.evidence.evil !== 'vortox'), '筑梦师只能得到错误的两个角色');
  settle(room);
  assert.equal(lastInfo(room, 0).truthful, false, '钟表匠的数字也是错的');
  assert.equal(lastInfo(room, 5).truthful, false, '数学家的数字也是错的');
  dusk(room);
  assert.equal(room.phase, 'end');
  assert.match(room.winner, /涡流：今天无人被处决/);

  // 处决了人，对局就继续。
  const r2 = snvRoom(roles);
  dawn(r2, { 1: [2], 3: [5] });
  execute(r2, 6);
  assert.equal(r2.phase, 'night');
});
