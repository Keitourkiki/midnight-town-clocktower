// 第三轮评审（6-2Astra、Gemini 4 Carbon）的回归测试：每条对应一个被采纳的修正。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomState, applyAction, sanitizeRoomForViewer, getApparentRole, getNightRequiredCount, masterOf } from '../engine.mjs';
import { publicDemonBelief, worldExplains, sampleBag, washerwomanStranded } from '../storyteller.mjs';
import { ensureCloudKeys, createCloudSnapshot, decodeCloudSnapshotForViewer } from '../cloud.mjs';
import { ROLE_GROUPS, roleAlign } from '../core.mjs';

const tok = i => `p_review3_${String(i).padStart(3, '0')}`;
const ST = 'p_review3_storyteller';
const allCands = p => [...p.candidates, ...(p.more || [])];

function rigged(roles, { code = 'RVW301', redHerring = null } = {}) {
  const N = roles.length;
  const room = createRoomState({ code, hostName: 'p0', hostToken: tok(0), fillBots: false, seatCount: N });
  for (let i = 1; i < N; i++) applyAction(room, 'join', { name: `p${i}`, preferredSeat: i }, tok(i));
  applyAction(room, 'claim_storyteller', { name: 'ST' }, ST);
  applyAction(room, 'start', {}, tok(0));
  const drunkAs = roles.includes('drunk') ? ROLE_GROUPS.townsfolk.find(r => !roles.includes(r)) : null;
  const rh = redHerring ?? roles.findIndex(r => roleAlign(r) === 'good' && r !== 'fortune');
  applyAction(room, 'st_setup', { op: 'update', roles, drunkAs, redHerring: rh, bluffKeys: [] }, ST);
  applyAction(room, 'st_setup', { op: 'confirm' }, ST);
  return room;
}

function nightActs(room, targets = {}) {
  for (const s of room.seats) {
    if (!s.alive || s.nightDone || room.phase !== 'night' || room.night) continue;
    const need = getNightRequiredCount(getApparentRole(s), room.day);
    const t = targets[s.index] ?? room.seats.map(x => x.index).filter(x => x !== s.index).slice(0, need);
    applyAction(room, 'night_action', { targets: t }, tok(s.index));
  }
}

function resolveAll(room, onPending = () => undefined) {
  let guard = 0;
  while (room.stPending && guard++ < 60) {
    const p = room.stPending;
    applyAction(room, 'st_decide', { pendingId: p.id, key: onPending(p) ?? p.recommended }, ST);
  }
}

const spyReport = (room, seat) => sanitizeRoomForViewer(room, tok(seat)).logs.find(l => l.text.includes('【间谍第 1 夜魔典密报】'))?.text || '';

test('中毒间谍：密报里的"毒"等提示标记来自展示魔典，不再必然出现在本人身上', () => {
  // 6-2Astra 的固定局：10 人，1 号间谍、2 号投毒者，首夜毒 1 号。
  const roles = ['spy', 'poisoner', 'imp', 'washerwoman', 'librarian', 'investigator', 'chef', 'empath', 'monk', 'soldier'];
  for (let k = 0; k < 20; k++) {
    const room = rigged(roles, { code: `SPY${k}` });
    nightActs(room, { 1: [0] });
    resolveAll(room);
    const text = spyReport(room, 0);
    assert.ok(text, '间谍收到了密报');
    assert.ok(!/1号:间谍\([^)]*毒/.test(text), `本人不再被标"毒"：${text.slice(0, 80)}`);
    assert.ok(/2号:投毒者/.test(text) && /3号:小恶魔/.test(text), '邪恶阵营保持真实');
  }
  // 健康间谍看到真实的中毒标记。
  const room = rigged(roles, { code: 'SPYOK1' });
  nightActs(room, { 1: [6] });
  resolveAll(room);
  assert.match(spyReport(room, 0), /7号:厨师\([^)]*毒/);
});

test('公开信念不依赖玩家看不到的身份：交换洗衣妇信息里两人的真实身份，信念不变', () => {
  const room = rigged(['washerwoman', 'imp', 'poisoner', 'chef', 'empath', 'monk', 'soldier']);
  nightActs(room, { 2: [6] });
  resolveAll(room);
  const ev = room.ledger.find(e => e.t === 'info' && e.seat === 0)?.ev;
  assert.ok(ev && ev.k === 'pair_tf');
  assert.equal(ev.c, undefined, '不再记录"会出面认领的真目标"');
  const before = publicDemonBelief(room);
  const mirror = structuredClone(room);
  [mirror.seats[ev.a].role, mirror.seats[ev.b].role] = [mirror.seats[ev.b].role, mirror.seats[ev.a].role];
  const after = publicDemonBelief(mirror);
  before.forEach((p, i) => assert.ok(Math.abs(p - after[i]) < 1e-12, `${i + 1} 号：${p} vs ${after[i]}`));
});

test('占卜师：首夜对红唇的"否"与她继任后对同一对的"是"能被同一条角色变化解释', () => {
  // 0 号占卜师，1 号小恶魔，2 号红唇女郎；红鲱鱼设在 3 号。首夜查 2、4 号得"否"，白天小恶魔死亡、红唇继任，次夜再查得"是"。
  const room = rigged(['fortune', 'imp', 'scarlet', 'chef', 'empath', 'monk', 'soldier'], { redHerring: 3 });
  nightActs(room, { 0: [2, 4] });
  resolveAll(room);
  applyAction(room, 'st_tool', { tool: 'kill', seat: 1 }, ST);
  assert.equal(room.seats[2].role, 'imp', '红唇女郎继任');
  applyAction(room, 'advance', {}, ST);
  nightActs(room, { 0: [2, 4], 2: [6], 5: [3] }); // 新恶魔刀健康的士兵（无人死亡）
  resolveAll(room);
  const ft = room.ledger.filter(e => e.t === 'info' && e.seat === 0).map(e => e.ev.yes);
  assert.deepEqual(ft, [false, true]);
  assert.equal(worldExplains(room, 2, [1, 2]), true, '前任恶魔 1 号 + 继任的 2 号能解释两次结果');
  assert.equal(worldExplains(room, 2, [2, 5]), false, '没有前任恶魔时，首夜的"否"与 2 号是恶魔矛盾');
});

test('同一来源重复给出完全相同的静态信息：不再证明来源可靠（噪声指数不增加）', () => {
  const room = rigged(['empath', 'imp', 'poisoner', 'chef', 'monk', 'soldier', 'mayor']);
  nightActs(room, { 2: [5] });
  resolveAll(room);
  const info = room.ledger.find(e => e.t === 'info' && e.seat === 0);
  const base = publicDemonBelief(room);
  const shift = extra => {
    const r = structuredClone(room);
    r.ledger.push(extra);
    const b = publicDemonBelief(r);
    return b.reduce((a, p, i) => a + Math.abs(p - base[i]), 0);
  };
  const repeat = shift({ ...structuredClone(info), day: 2 });
  // 同一约束换个写法（邻座顺序颠倒）会被当成一条新信息，噪声指数 +1。
  const fresh = shift({ ...structuredClone(info), day: 2, ev: { ...info.ev, nb: [...info.ev.nb].reverse() } });
  assert.ok(repeat > 0, '重复的内容仍计入可靠分支');
  assert.ok(repeat < fresh, `重复 ${repeat.toFixed(4)} 应小于新信息 ${fresh.toFixed(4)}`);
});

test('醉/毒厨师的数字上限不再取决于场上有没有陌客', () => {
  const room = rigged(['chef', 'imp', 'poisoner', 'empath', 'monk', 'soldier', 'mayor']);
  nightActs(room, { 2: [0] });
  let chef = null;
  resolveAll(room, p => { if (p.seat === 0) chef = p; });
  assert.ok(chef);
  assert.ok(allCands(chef).some(c => c.key === 'c2'), '没有陌客时中毒厨师也可能拿到 2');
});

test('掩护世界的假传位不会把真恶魔扶成掩护恶魔', () => {
  const room = rigged(['empath', 'imp', 'poisoner', 'chef', 'monk', 'soldier', 'mayor']);
  nightActs(room, { 2: [6] });
  resolveAll(room);
  applyAction(room, 'st_tool', { tool: 'kill', seat: 5 }, ST);
  room.coverWorld = { demon: 5, evil: [5, 1] }; // 掩护恶魔已死，唯一的掩护爪牙恰好是真恶魔
  applyAction(room, 'advance', {}, ST);
  nightActs(room, { 2: [0], 1: [6], 4: [3] });
  resolveAll(room);
  assert.ok(room.coverWorld, '为中毒的共情者建立了掩护世界');
  assert.notEqual(room.coverWorld.demon, 1);
});

test('5 人男爵局不会抽出"唯一的镇民是洗衣妇、又没有间谍"的角色袋', () => {
  for (let k = 0; k < 3000; k++) assert.equal(washerwomanStranded(sampleBag(5).bag), false);
});

test('醉/毒送葬者的假角色：标出与他人自认身份撞车的选项，不在场的角色另行标记', () => {
  const room = rigged(['undertaker', 'imp', 'poisoner', 'chef', 'empath', 'monk', 'soldier']);
  nightActs(room, { 2: [6] });
  resolveAll(room);
  applyAction(room, 'nominate', { targetSeat: 2 }, tok(3));
  for (let i = 0; i < 7; i++) if (room.phase === 'vote') applyAction(room, 'vote', { yes: true }, tok(i));
  assert.equal(room.onTheBlock?.seat, 2);
  applyAction(room, 'st_tool', { tool: 'poison', seat: 0 }, ST);
  applyAction(room, 'advance', {}, ST);
  assert.equal(room.lastExecutedSeat, 2);
  nightActs(room, { 1: [6], 5: [3] });
  let und = null;
  resolveAll(room, p => { if (p.seat === 0 && p.title.includes('送葬者')) und = p; });
  assert.ok(und, '中毒送葬者的信息需要裁定');
  const byKey = Object.fromEntries(allCands(und).map(c => [c.key, c]));
  assert.equal(byKey.chef.clash, true, '3 号自认厨师，报"厨师"会撞车');
  assert.match(byKey.chef.tag, /撞车/);
  assert.equal(byKey.washerwoman.outOfPlay, true);
  assert.equal(byKey.poisoner.truthful, true);
});

test('投票：每人只能表决一次；死去的管家可以自由使用亡灵票', () => {
  const room = rigged(['butler', 'imp', 'poisoner', 'chef', 'empath', 'monk', 'soldier']);
  nightActs(room, { 0: [3], 2: [6] });
  resolveAll(room);
  assert.equal(masterOf(room, 0), 3);
  applyAction(room, 'nominate', { targetSeat: 5 }, tok(4));
  assert.throws(() => applyAction(room, 'vote', { yes: true }, tok(0)), /管家规则/, '活着的管家：主人没举手不能赞成');
  applyAction(room, 'vote', { yes: false }, tok(3));
  assert.throws(() => applyAction(room, 'vote', { yes: true }, tok(3)), /已经表决过/, '不能先放后举、先举后放');
  for (const i of [0, 1, 2, 4, 5, 6]) if (room.phase === 'vote') applyAction(room, 'vote', { yes: false }, tok(i));

  applyAction(room, 'st_tool', { tool: 'kill', seat: 0 }, ST);
  applyAction(room, 'nominate', { targetSeat: 6 }, tok(5));
  applyAction(room, 'vote', { yes: false }, tok(3));
  applyAction(room, 'vote', { yes: true }, tok(0));
  assert.equal(room.voteState.votes[0], true, '死去的管家不受主人限制');
});

test('房主在场时不能被接管；对局中途接手的房主不能入座说书人席', () => {
  const room = createRoomState({ code: 'HOST01', hostName: 'h', hostToken: tok(0), fillBots: true, seatCount: 7 });
  applyAction(room, 'join', { name: 'a', preferredSeat: 1 }, tok(1));
  applyAction(room, 'start', {}, tok(0));
  assert.throws(() => applyAction(room, 'claim_host', {}, tok(1)), /房主仍在房间里/);
  assert.equal(sanitizeRoomForViewer(room, tok(1)).seats.some(s => s.isHostSeat), true, '前端据此隐藏"接管房主"按钮');
  applyAction(room, 'leave', {}, tok(0));
  applyAction(room, 'claim_host', {}, tok(1));
  assert.equal(room.hostToken, tok(1));
  assert.throws(() => applyAction(room, 'claim_storyteller', { name: 'x' }, tok(1)), /中途接手的房主/);
});

test('夜里只有说书人和本人能看到"是否完成夜间行动"，其他人只看到未完成人数', () => {
  const room = rigged(['fortune', 'imp', 'poisoner', 'chef', 'empath', 'monk', 'soldier']);
  applyAction(room, 'night_action', { targets: [] }, tok(3));
  const v = sanitizeRoomForViewer(room, tok(4));
  assert.equal(v.seats[3].nightDone, null);
  assert.equal(typeof v.seats[4].nightDone, 'boolean');
  assert.equal(v.viewer.nightPending, 6);
  assert.equal(sanitizeRoomForViewer(room, ST).seats[3].nightDone, true);
});

test('日志编号是不透明的随机串，不能从编号间隔推断别人收到了几条私密信息', () => {
  const room = rigged(['fortune', 'imp', 'poisoner', 'chef', 'empath', 'monk', 'soldier']);
  const ids = room.logs.map(l => l.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every(id => typeof id === 'string' && !/^\d+$/.test(id)));
});

test('云快照：公开日志里没有私密日志的痕迹，各座位的加密包长度相同，夜间完成状态加密', async () => {
  const room = rigged(['spy', 'imp', 'poisoner', 'chef', 'empath', 'monk', 'soldier', 'mayor', 'virgin', 'slayer']);
  applyAction(room, 'whisper', { target: 4, text: '悄悄话' }, tok(3));
  applyAction(room, 'night_action', { targets: [] }, tok(3));
  await ensureCloudKeys(room);
  const snap = await createCloudSnapshot(room);
  const raw = JSON.stringify(snap.logs);
  assert.ok(!raw.includes('"private"') && !raw.includes('"whisper"'), '公开日志里只有公开日志');
  const lens = snap.seats.filter(s => s.sealed).map(s => s.sealed.length);
  assert.equal(new Set(lens).size, 1, `加密包长度：${[...new Set(lens)].join(', ')}`);
  assert.ok(snap.seats.every(s => s.nightDone == null), '夜里不公开谁已完成');
  const asImp = await decodeCloudSnapshotForViewer(snap, tok(1));
  assert.ok(asImp.logs.some(l => l.text.includes('【恶魔首夜信息】')), '恶魔仍能解出自己的私密信息');
  const as4 = await decodeCloudSnapshotForViewer(snap, tok(4));
  assert.ok(as4.logs.some(l => l.text === '悄悄话'), '私聊对象能解出私聊');
  assert.equal((await decodeCloudSnapshotForViewer(snap, tok(5))).logs.some(l => l.text === '悄悄话'), false);
  assert.equal(as4.viewer.nightPending, 9);
  const asSt = await decodeCloudSnapshotForViewer(snap, ST);
  assert.equal(asSt.seats[3].nightDone, true, '说书人看得到');
});
