import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomState, applyAction, sanitizeRoomForViewer, getApparentRole, getNightRequiredCount } from '../engine.mjs';
import { createCloudSnapshot, decodeCloudSnapshotForViewer, ensureCloudKeys } from '../cloud.mjs';
import { planSetup, sampleBag } from '../storyteller.mjs';
import { ROLES, ROLE_GROUPS, roleTeam, roleAlign, getBaseSetup } from '../core.mjs';
import { playGame, playRoom } from '../scripts/simulate.mjs';

const tok = i => `p_testtoken${String(i).padStart(3, '0')}`;

function fullRoom(players = 7, { storyteller = false, code = 'TEST01', allowPresets = false } = {}) {
  const room = createRoomState({ code, hostName: 'p0', hostToken: tok(0), fillBots: false, seatCount: players, allowPresets });
  for (let i = 1; i < players; i++) applyAction(room, 'join', { name: `p${i}`, preferredSeat: i }, tok(i));
  if (storyteller) applyAction(room, 'claim_storyteller', { name: 'ST' }, 'st');
  return room;
}

// 确保首夜有信息位（随机配板约 0.5% 的概率一个首夜信息角色都没有），让"夜里会停下来等说书人"的测试稳定。
function ensureWasherwoman(room) {
  const d = room.setupDraft;
  if (d.roles.includes('washerwoman')) return;
  const roles = [...d.roles];
  roles[roles.findIndex(r => roleTeam(r) === 'townsfolk')] = 'washerwoman';
  applyAction(room, 'st_setup', { op: 'update', roles, drunkAs: d.drunkAs, redHerring: d.redHerring, bluffKeys: d.bluffKeys.filter(b => b !== 'washerwoman') }, 'st');
}

function finishNightActions(room) {
  for (const s of room.seats) {
    if (!s.alive || s.nightDone || s.occupantType !== 'human' || room.phase !== 'night' || room.night) continue;
    const need = getNightRequiredCount(getApparentRole(s), room.day);
    const targets = room.seats.map(x => x.index).filter(x => x !== s.index).slice(0, need);
    applyAction(room, 'night_action', { targets }, tok(s.index));
  }
}

test('云同步快照：AES-GCM 加密，各视角只能解出自己的内容', async () => {
  const room = fullRoom(7, { storyteller: true });
  applyAction(room, 'start', {}, tok(0));
  applyAction(room, 'st_setup', { op: 'confirm' }, 'st');
  await ensureCloudKeys(room);
  const snap = await createCloudSnapshot(room);
  const raw = JSON.stringify(snap);
  assert.ok(!raw.includes('你的秘密身份是'), '私密信息不能以明文出现');
  assert.ok(!raw.includes('"ledger"') && !raw.includes(tok(3)), '不含魔典账本与令牌');

  const asHost = await decodeCloudSnapshotForViewer(snap, tok(0));
  const asPlayer = await decodeCloudSnapshotForViewer(snap, tok(3));
  const asSt = await decodeCloudSnapshotForViewer(snap, 'st');
  const asStranger = await decodeCloudSnapshotForViewer(snap, 'nobody');
  assert.equal(asHost.stConfig.mode, 'balanced');
  assert.equal(asPlayer.stConfig, null);
  assert.equal(asPlayer.storytellerView, null);
  assert.equal(asPlayer.viewer.seat, 3);
  assert.equal(asPlayer.seats[3].role, getApparentRole(room.seats[3]));
  assert.equal(asPlayer.seats[4].role, null, '看不到别人的身份');
  assert.ok(asPlayer.logs.some(l => l.kind === 'private' && l.text.includes('你的秘密身份是')));
  assert.ok(asSt.storytellerView && asSt.seats.every(s => s.role));
  assert.equal(asStranger.viewer.seat, -1);
  assert.ok(!asStranger.logs.some(l => l.kind === 'private'));

  // 任何改动都会让房主签名失效，整份快照被拒收
  const tampered = structuredClone(snap);
  const s3 = tampered.seats[3];
  s3.sealed = s3.sealed.slice(0, -4) + (s3.sealed.slice(-4) === 'AAAA' ? 'BBBB' : 'AAAA');
  await assert.rejects(decodeCloudSnapshotForViewer(tampered, tok(3)), /签名无效/);
});

test('占卜师会出现在随机配板里，也不再固定作为恶魔伪装', () => {
  let inPlay = 0;
  let asBluff = 0;
  for (let k = 0; k < 300; k++) {
    if (sampleBag(7).bag.includes('fortune')) inPlay++;
    const plan = planSetup({ seatInfo: Array.from({ length: 7 }, () => ({ human: true })), config: { mode: 'random' } });
    if (plan.bluffKeys.includes('fortune')) asBluff++;
  }
  assert.ok(inPlay > 60, `占卜师上场 ${inPlay}/300`);
  assert.ok(asBluff < 250, `占卜师作为伪装 ${asBluff}/300`);
});

test('AI 开局方案符合官方配比、角色唯一、伪装与酒鬼身份不在场', () => {
  for (const N of [5, 6, 7, 9, 10, 12, 15]) {
    for (const mode of ['balanced', 'newbie', 'hard', 'random']) {
      const seatInfo = Array.from({ length: N }, (_, i) => ({ human: i < 3 }));
      const p = planSetup({ seatInfo, config: { mode } });
      const count = t => p.roles.filter(r => roleTeam(r) === t).length;
      const base = getBaseSetup(N);
      const baron = p.roles.includes('baron');
      assert.equal(p.roles.length, N);
      assert.equal(new Set(p.roles).size, N, '角色不重复');
      assert.equal(count('demon'), 1);
      assert.equal(count('minion'), base.minion);
      assert.equal(count('outsider'), Math.min(4, base.outsider + (baron ? 2 : 0)));
      if (p.roles.includes('drunk')) {
        assert.equal(roleTeam(p.drunkAs), 'townsfolk');
        assert.ok(!p.roles.includes(p.drunkAs));
      }
      assert.equal(p.bluffKeys.length, 3);
      for (const b of p.bluffKeys) assert.ok(roleAlign(b) === 'good' && b !== 'drunk' && !p.roles.includes(b) && b !== p.drunkAs);
      assert.equal(roleAlign(p.roles[p.redHerring]), 'good');
      assert.ok(p.pGood > 0 && p.pGood < 1);
    }
  }
});

test('预设房间号锁定的身份会被保留（仅在开启预设时）', () => {
  const room = fullRoom(7, { code: 'IMP001', allowPresets: true });
  applyAction(room, 'start', {}, tok(0));
  assert.equal(room.seats[0].role, 'imp');
  assert.equal(room.presetLocks, 1);
  assert.equal(sanitizeRoomForViewer(room, tok(2)).presetLocks, 1, '所有玩家都能看到这是测试预设局');

  const off = fullRoom(7, { code: 'IMP001' });
  applyAction(off, 'start', {}, tok(0));
  assert.equal(off.presetLocks, 0, '默认关闭：房间号不会锁定身份');
});

test('平衡风格的开局方案贴近目标胜率', () => {
  const seatInfo = Array.from({ length: 9 }, () => ({ human: true }));
  const ps = Array.from({ length: 30 }, () => planSetup({ seatInfo, config: { mode: 'balanced' } }).pGood);
  const mean = ps.reduce((a, b) => a + b, 0) / ps.length;
  assert.ok(Math.abs(mean - 0.5) < 0.06, `平均 ${mean}`);
  const easy = Array.from({ length: 30 }, () => planSetup({ seatInfo, config: { mode: 'newbie' } }).pGood);
  assert.ok(easy.reduce((a, b) => a + b, 0) / 30 > mean);
});

test('健康且清醒的玩家只会拿到真实信息（无陌客/间谍的对局）', () => {
  let checked = 0;
  for (let g = 0; g < 60; g++) {
    const { room } = playGame({ players: [7, 9, 11][g % 3], mode: ['balanced', 'hard', 'newbie'][g % 3] });
    if (room.seats.some(s => s.role === 'recluse' || s.role === 'spy')) continue;
    for (const e of room.ledger) {
      if (e.t !== 'info' || e.custom || !e.healthy) continue;
      checked++;
      assert.equal(e.truthful, true, `第 ${e.day} 夜 ${e.seat + 1} 号 ${e.role} 收到假信息：${JSON.stringify(e.ev)}`);
    }
  }
  assert.ok(checked > 50, `只检查了 ${checked} 条`);
});

test('自对局在各人数、各风格下都能正常结束', () => {
  for (const players of [5, 8, 12, 15]) {
    for (const mode of ['random', 'balanced', 'newbie', 'hard']) {
      const r = playGame({ players, mode });
      assert.equal(r.room.phase, 'end');
      assert.ok(r.winner);
    }
  }
});

test('真人说书人：开局先进入发身份阶段，可调整后确认', () => {
  const room = fullRoom(7, { storyteller: true });
  applyAction(room, 'start', {}, tok(0));
  assert.equal(room.phase, 'setup');
  assert.ok(room.seats.every(s => s.role === null), '确认前不发身份');
  assert.equal(sanitizeRoomForViewer(room, tok(1)).storytellerView, null);

  const view = sanitizeRoomForViewer(room, 'st').storytellerView;
  const roles = [...view.setupDraft.roles];
  [roles[0], roles[1]] = [roles[1], roles[0]];
  applyAction(room, 'st_setup', { op: 'update', roles, drunkAs: view.setupDraft.drunkAs, redHerring: view.setupDraft.redHerring, bluffKeys: view.setupDraft.bluffKeys }, 'st');
  assert.throws(() => applyAction(room, 'st_setup', { op: 'update', roles: roles.map(() => 'imp') }, 'st'), /同一角色/);
  assert.throws(() => applyAction(room, 'st_setup', { op: 'confirm' }, tok(0)), /说书人/);
  applyAction(room, 'st_setup', { op: 'confirm' }, 'st');
  assert.equal(room.phase, 'night');
  assert.deepEqual(room.seats.map(s => s.role), roles);
  assert.equal(room.stLog.at(-1).by, '说书人');
});

test('真人说书人：夜晚逐条裁定，可自定义信息，也可一键采纳 AI', () => {
  const room = fullRoom(9, { storyteller: true });
  applyAction(room, 'st_config', { pause: 'all' }, 'st'); // 每条信息都停下来，保证测试里一定有待裁定项
  applyAction(room, 'start', {}, tok(0));
  ensureWasherwoman(room);
  applyAction(room, 'st_setup', { op: 'confirm' }, 'st');
  finishNightActions(room);
  assert.equal(room.phase, 'night');
  assert.ok(room.stPending, '应停在第一个信息裁定');
  assert.equal(sanitizeRoomForViewer(room, tok(2)).viewer.nightPrompt.includes('说书人正在'), true);

  const p = room.stPending;
  applyAction(room, 'st_decide', { pendingId: p.id, text: '这是说书人手写的信息' }, 'st');
  const find = () => room.logs.find(l => l.seat === p.seat && l.text.includes('这是说书人手写的信息'));
  if (room.phase === 'night') assert.equal(find(), undefined, '夜里的信息先放进待发箱，黎明统一送达');
  assert.throws(() => applyAction(room, 'st_decide', { key: 'x' }, tok(1)), /说书人/);

  applyAction(room, 'st_auto', {}, 'st');
  assert.equal(room.phase, 'day');
  assert.equal(room.stPending, null);
  const log = find();
  assert.ok(log, '自定义信息在黎明送达');
  assert.ok(log.text.startsWith(p.prefix), '沿用该角色的信息格式');
});

test('说书人席：重复入座保持原状，只有布尔值 true 才表示离席', () => {
  const room = createRoomState({ code: 'RETRY', hostName: '房主', hostToken: tok(0) });
  applyAction(room, 'claim_storyteller', { name: '说书人' }, 'st');
  const before = structuredClone(room);
  for (const leave of [undefined, false, 'false', 'true', 1]) {
    applyAction(room, 'claim_storyteller', { name: '重试', leave }, 'st');
    assert.deepEqual(room.storyteller, before.storyteller);
    assert.deepEqual(room, before);
  }
  applyAction(room, 'claim_storyteller', { leave: true }, tok(0));
  assert.deepEqual(room, before);
  applyAction(room, 'claim_storyteller', { leave: true }, 'st');
  assert.equal(room.storyteller, null);
  assert.equal(room.seats.filter(s => s.playerToken === 'st').length, 1);
  const left = structuredClone(room);
  applyAction(room, 'claim_storyteller', { leave: true }, 'st');
  assert.deepEqual(room, left);
});

test('真人说书人离席时，挂起的裁定由 AI 接手', () => {
  const room = fullRoom(9, { storyteller: true });
  applyAction(room, 'st_config', { pause: 'all' }, 'st'); // 每条信息都停下来，保证测试里一定有待裁定项
  applyAction(room, 'start', {}, tok(0));
  ensureWasherwoman(room);
  applyAction(room, 'st_setup', { op: 'confirm' }, 'st');
  finishNightActions(room);
  assert.ok(room.stPending);
  const pending = structuredClone(room.stPending);
  applyAction(room, 'claim_storyteller', {}, 'st');
  assert.deepEqual(room.stPending, pending, '重复入座不会把待裁定事项转交 AI');
  applyAction(room, 'claim_storyteller', { leave: true }, 'st');
  assert.equal(room.phase, 'day');
});

test('魔典工具：发信息、改身份、宣布死亡触发胜负', () => {
  const room = fullRoom(7, { storyteller: true });
  applyAction(room, 'start', {}, tok(0));
  applyAction(room, 'st_setup', { op: 'confirm' }, 'st');
  applyAction(room, 'st_tool', { tool: 'info', seat: 2, text: '你被说书人点名' }, 'st');
  assert.ok(sanitizeRoomForViewer(room, tok(2)).logs.some(l => l.text.includes('你被说书人点名')));
  assert.ok(!sanitizeRoomForViewer(room, tok(3)).logs.some(l => l.text.includes('你被说书人点名')));

  const target = room.seats.find(s => s.role !== 'imp' && roleAlign(s.role) === 'good').index;
  applyAction(room, 'st_tool', { tool: 'role', seat: target, role: 'soldier', notify: true }, 'st');
  assert.equal(room.seats[target].role, 'soldier');

  room.seats.forEach(s => { if (s.role === 'scarlet') s.role = 'poisoner'; });
  const imp = room.seats.find(s => s.role === 'imp').index;
  applyAction(room, 'st_tool', { tool: 'kill', seat: imp }, 'st');
  assert.equal(room.phase, 'end');
  assert.match(room.winner, /善良/);
  assert.ok(room.review.decisions.length >= 3);
});

test('非说书人不能使用魔典工具，大厅里只有房主能改风格', () => {
  const room = fullRoom(7);
  assert.throws(() => applyAction(room, 'st_config', { mode: 'hard' }, tok(2)), /房主/);
  applyAction(room, 'st_config', { mode: 'hard', intensity: 1 }, tok(0));
  assert.equal(room.stConfig.mode, 'hard');
  applyAction(room, 'start', {}, tok(0));
  assert.throws(() => applyAction(room, 'st_tool', { tool: 'kill', seat: 1 }, tok(0)), /说书人/);
});

test('玩家中途离开只托管其本人，不重置他人已提交的夜间行动', () => {
  const room = fullRoom(7);
  applyAction(room, 'start', {}, tok(0));
  const first = room.seats.find(s => getNightRequiredCount(getApparentRole(s), 1) > 0) || room.seats[0];
  const need = getNightRequiredCount(getApparentRole(first), 1);
  applyAction(room, 'night_action', { targets: room.seats.map(x => x.index).filter(x => x !== first.index).slice(0, need) }, tok(first.index));
  const leaver = room.seats.find(s => s.index !== first.index && !s.nightDone);
  applyAction(room, 'leave', {}, tok(leaver.index));
  assert.equal(room.seats[first.index].nightDone, true);
});

test('旧版持久化房间（缺少说书人字段）仍可继续操作', () => {
  const room = fullRoom(7);
  for (const k of ['stConfig', 'ledger', 'stLog', 'stPending', 'setupDraft', 'night', 'bluffKeys']) delete room[k];
  applyAction(room, 'start', {}, tok(0));
  assert.equal(room.phase, 'night');
  assert.ok(sanitizeRoomForViewer(room, tok(0)));
});

// ── 自对局僵局判定与镇长和平胜利的边界 ──
// 自对局沿用 sim_<座位号> / sim_st 的令牌约定，所以这里按同样的约定摆局面，再交给 playRoom 打完。
const simTok = i => `sim_${i}`;
const STOP = new Error('stop');

function simRigged(roles, { drunkAs = null } = {}) {
  const N = roles.length;
  const room = createRoomState({ code: 'MAYOR3', hostName: 'p0', hostToken: simTok(0), fillBots: false, seatCount: N });
  for (let i = 1; i < N; i++) applyAction(room, 'join', { name: `p${i}`, preferredSeat: i }, simTok(i));
  applyAction(room, 'claim_storyteller', { name: 'ST' }, 'sim_st');
  applyAction(room, 'start', {}, simTok(0));
  const redHerring = roles.findIndex(r => roleAlign(r) === 'good' && r !== 'drunk');
  applyAction(room, 'st_setup', { op: 'update', roles, drunkAs, redHerring, bluffKeys: [] }, 'sim_st');
  applyAction(room, 'st_setup', { op: 'confirm' }, 'sim_st');
  return room;
}

/** 用自对局打完首夜，停在第一个白天。 */
function toFirstDay(room) {
  try { playRoom(room, { onDay: () => { throw STOP; } }); } catch (e) { if (e !== STOP) throw e; }
  assert.equal(room.phase, 'day');
  assert.equal(room.day, 1);
}

/** 说书人宣布 keep 以外的存活座位死亡，只剩 3 人。 */
function downToThree(room, keep) {
  for (const s of room.seats) if (s.alive && !keep.includes(s.index)) applyAction(room, 'st_tool', { tool: 'kill', seat: s.index }, 'sim_st');
  assert.equal(room.seats.filter(s => s.alive).length, 3);
}

const MAYOR_TABLE = ['mayor', 'imp', 'scarlet', 'chef', 'empath', 'monk', 'soldier'];

test('自对局跳过僵局时不会吞掉"3 人存活 + 健康清醒镇长 + 无人处决"的善良胜利', () => {
  const room = simRigged(MAYOR_TABLE);
  // 第一个白天只剩镇长、小恶魔、士兵 3 人，不提名、直接结束白天。
  const r = playRoom(room, {
    onDay: rm => {
      if (rm.day !== 1) return;
      downToThree(rm, [0, 1, 6]);
      applyAction(rm, 'advance', { force: true }, simTok(0));
    }
  });
  assert.equal(r.room.phase, 'end', '这局在黄昏就已分出胜负，不会走到 400 步上限被计为僵局');
  assert.match(r.winner, /镇长和平胜利/);
  assert.equal(r.goodWin, true);
  assert.equal(r.days, 1);
});

test('镇长和平胜利的反例：有人被处决、镇长中毒、酒鬼以为自己是镇长，都不会触发', () => {
  // 有处决：3 人里处决士兵 → 剩 2 人，邪恶屠城。
  const exec = simRigged(MAYOR_TABLE);
  toFirstDay(exec);
  downToThree(exec, [0, 1, 6]);
  applyAction(exec, 'nominate', { targetSeat: 6 }, simTok(0));
  for (const i of [0, 1, 6]) applyAction(exec, 'vote', { yes: true }, simTok(i));
  if (exec.phase === 'vote') applyAction(exec, 'advance', { force: true }, simTok(0)); // 死者留着亡灵票不表决，由房主结束投票
  assert.equal(exec.onTheBlock?.seat, 6);
  applyAction(exec, 'advance', { force: true }, simTok(0));
  assert.equal(exec.phase, 'end');
  assert.doesNotMatch(exec.winner, /镇长/);
  assert.match(exec.winner, /邪恶/);

  // 镇长中毒（说书人手动下毒，持续到清除）。
  const poisoned = simRigged(MAYOR_TABLE);
  toFirstDay(poisoned);
  downToThree(poisoned, [0, 1, 6]);
  applyAction(poisoned, 'st_tool', { tool: 'poison', seat: 0 }, 'sim_st');
  applyAction(poisoned, 'advance', { force: true }, simTok(0));
  assert.equal(poisoned.phase, 'night', '中毒的镇长不触发，进入下一夜');
  assert.equal(poisoned.winner, null);

  // 酒鬼以为自己是镇长（真实身份是酒鬼）。
  const drunk = simRigged(['drunk', 'imp', 'scarlet', 'chef', 'empath', 'monk', 'soldier'], { drunkAs: 'mayor' });
  assert.equal(drunk.seats[0].drunkAs, 'mayor');
  toFirstDay(drunk);
  downToThree(drunk, [0, 1, 6]);
  applyAction(drunk, 'advance', { force: true }, simTok(0));
  assert.equal(drunk.phase, 'night');
  assert.equal(drunk.winner, null);
});

test('角色表完整', () => {
  const all = Object.values(ROLE_GROUPS).flat();
  assert.equal(all.length, 22);
  for (const r of all) assert.ok(ROLES[r]);
});
