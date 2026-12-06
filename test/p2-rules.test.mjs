// P2 规则修正的回归测试：权限、守鸦人官方流程、夜晚节奏、私密信息保留、贞洁者、猎手、过场动画标记。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRoomState, applyAction, sanitizeRoomForViewer, getApparentRole, getNightRequiredCount, runTimers, nextTimerAt, WAKE_MS
} from '../engine.mjs';
import { ROLE_GROUPS, roleAlign, setClock, clockNow } from '../core.mjs';

const tok = i => `p_p2_${String(i).padStart(3, '0')}`;
const ST = 'p_p2_storyteller';

/** 全真人房间，真人说书人发牌；aiSt 为 true 时发完牌说书人离席，由 AI 说书人接手。 */
function rigged(roles, { aiSt = false, code = 'P2RULE' } = {}) {
  const N = roles.length;
  const room = createRoomState({ code, hostName: 'p0', hostToken: tok(0), fillBots: false, seatCount: N });
  for (let i = 1; i < N; i++) applyAction(room, 'join', { name: `p${i}`, preferredSeat: i }, tok(i));
  applyAction(room, 'claim_storyteller', { name: 'ST' }, ST);
  applyAction(room, 'start', {}, tok(0));
  const drunkAs = roles.includes('drunk') ? ROLE_GROUPS.townsfolk.find(r => !roles.includes(r)) : null;
  const redHerring = roles.findIndex(r => roleAlign(r) === 'good' && r !== 'fortune');
  applyAction(room, 'st_setup', { op: 'update', roles, drunkAs, redHerring, bluffKeys: [] }, ST);
  applyAction(room, 'st_setup', { op: 'confirm' }, ST);
  if (aiSt) applyAction(room, 'claim_storyteller', { leave: true }, ST);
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

function resolveAll(room) {
  let guard = 0;
  while (room.stPending && guard++ < 60) applyAction(room, 'st_decide', { pendingId: room.stPending.id, key: room.stPending.recommended }, ST);
}

/** 让到点的定时事项立即发生（假时钟跳到到点时刻）。 */
function fastForward(room) {
  const at = nextTimerAt(room);
  if (at == null) return false;
  const base = Math.max(at, clockNow());
  setClock(() => base);
  try { return runTimers(room); } finally { setClock(null); }
}

function toNight2(room) {
  nightActs(room);
  resolveAll(room);
  fastForward(room);
  assert.equal(room.phase, 'day');
  applyAction(room, 'advance', {}, room.storyteller ? ST : tok(0));
  assert.equal(room.phase, 'night');
  assert.equal(room.day, 2);
}

const RAVEN = ['ravenkeeper', 'imp', 'poisoner', 'chef', 'empath', 'soldier', 'mayor'];

test('开局权限：坐在 1 号位但不是房主的玩家不能开局', () => {
  const room = createRoomState({ code: 'P2START', hostName: 'host', hostToken: tok(0), fillBots: true, seatCount: 7 });
  applyAction(room, 'claim_seat', { targetSeat: 4 }, tok(0));
  applyAction(room, 'join', { name: 'guest', preferredSeat: 0 }, tok(9));
  assert.equal(room.seats[0].playerToken, tok(9));
  assert.throws(() => applyAction(room, 'start', {}, tok(9)), /仅房主或说书人/);
  applyAction(room, 'start', {}, tok(0));
  assert.notEqual(room.phase, 'lobby');
});

test('强制推进：只有房主和说书人的 force 有效；其他玩家带 force 只算提议结束白天，也不能直接结束投票', () => {
  const room = rigged(RAVEN, { code: 'P2FORC' });
  nightActs(room);
  resolveAll(room);
  assert.equal(room.phase, 'day');
  applyAction(room, 'advance', { force: true }, tok(3));
  assert.equal(room.phase, 'day', '普通玩家带 force 不会结束白天');
  assert.equal(room.seats[3].dayEndReady, true);
  applyAction(room, 'nominate', { targetSeat: 1 }, tok(4));
  assert.equal(room.phase, 'vote');
  assert.throws(() => applyAction(room, 'advance', { force: true }, tok(3)), /请先完成当前投票/);
  applyAction(room, 'advance', { force: true }, tok(0));
  assert.equal(room.phase, 'day', '房主可以直接结束投票');
});

test('守鸦人（官方流程）：夜里不再预选；被恶魔杀死后单独唤醒选人，只有他本人看得到提示，选择后得知该玩家的角色', () => {
  const room = rigged(RAVEN, { aiSt: true, code: 'P2RAV1' });
  assert.equal(getNightRequiredCount('ravenkeeper', 2), 0);
  toNight2(room);
  nightActs(room, { 1: [0], 2: [4] }); // 小恶魔杀 0 号守鸦人
  assert.ok(room.night?.wake, '守鸦人被唤醒');
  assert.equal(room.night.wake.seat, 0);
  assert.equal(room.night.wake.deadline - clockNow() <= WAKE_MS, true);
  const mine = sanitizeRoomForViewer(room, tok(0));
  assert.deepEqual({ role: mine.viewer.wake.role, count: mine.viewer.wake.count }, { role: 'ravenkeeper', count: 1 });
  assert.match(mine.viewer.nightPrompt, /守鸦人/);
  assert.equal(mine.seats[0].alive, true, '黎明前本人看到的存活状态仍冻结在入夜时');
  for (let i = 1; i < 7; i++) assert.equal(sanitizeRoomForViewer(room, tok(i)).viewer.wake, null, `${i} 号看不到唤醒`);
  assert.throws(() => applyAction(room, 'night_wake', { targets: [1] }, tok(2)), /没有需要你做的夜间选择/);
  assert.throws(() => applyAction(room, 'night_wake', { targets: [] }, tok(0)), /选择 1 名玩家/);
  applyAction(room, 'night_wake', { targets: [1] }, tok(0));
  assert.equal(room.night?.wake ?? null, null);
  fastForward(room);
  assert.equal(room.phase, 'day');
  const info = room.logs.filter(l => l.kind === 'private' && l.seat === 0 && l.text.includes('临终查验'));
  assert.equal(info.length, 1);
  assert.match(info[0].text, /2 号「p1」/);
  assert.equal(info[0].cue, 'ravenkeeper');
  assert.ok(room.ledger.some(e => e.t === 'act' && e.seat === 0 && e.role === 'ravenkeeper' && e.wake && e.targets[0] === 1));
});

test('守鸦人：30 秒内没选，由 AI 代选；没被杀的守鸦人不会被唤醒', () => {
  const room = rigged(RAVEN, { aiSt: true, code: 'P2RAV2' });
  toNight2(room);
  nightActs(room, { 1: [0], 2: [4] });
  assert.ok(room.night.wake);
  assert.equal(runTimers(room), false, '没到点不会代选');
  assert.ok(fastForward(room), '到点后代选');
  assert.equal(room.night?.wake ?? null, null);
  fastForward(room);
  assert.equal(room.phase, 'day');
  assert.equal(room.logs.filter(l => l.seat === 0 && l.text.includes('临终查验')).length, 1);

  const calm = rigged(RAVEN, { aiSt: true, code: 'P2RAV3' });
  toNight2(calm);
  nightActs(calm, { 1: [3], 2: [4] }); // 小恶魔杀 3 号厨师
  assert.equal(calm.night?.wake ?? null, null);
});

test('守鸦人：AI 补位玩家当场选；被唤醒的玩家离开、改由 AI 托管时也当场代选', () => {
  const room = createRoomState({ code: 'P2RAV4', hostName: 'p0', hostToken: tok(0), fillBots: true, seatCount: 7 });
  applyAction(room, 'claim_storyteller', { name: 'ST' }, ST);
  applyAction(room, 'start', {}, tok(0));
  const roles = ['imp', 'ravenkeeper', 'poisoner', 'chef', 'empath', 'soldier', 'mayor'];
  applyAction(room, 'st_setup', { op: 'update', roles, drunkAs: null, redHerring: 3, bluffKeys: [] }, ST);
  applyAction(room, 'st_setup', { op: 'confirm' }, ST);
  applyAction(room, 'claim_storyteller', { leave: true }, ST);
  nightActs(room);
  resolveAll(room);
  fastForward(room);
  applyAction(room, 'advance', {}, tok(0));
  applyAction(room, 'night_action', { targets: [1] }, tok(0)); // 房主是小恶魔，杀 1 号（AI 守鸦人）
  assert.equal(room.night?.wake ?? null, null, 'AI 补位的守鸦人不挂起');
  fastForward(room);
  assert.equal(room.phase, 'day');
  assert.ok(room.ledger.some(e => e.t === 'act' && e.seat === 1 && e.role === 'ravenkeeper' && e.wake));

  const human = rigged(RAVEN, { aiSt: true, code: 'P2RAV5' });
  toNight2(human);
  nightActs(human, { 1: [0], 2: [4] });
  assert.ok(human.night.wake);
  applyAction(human, 'leave', {}, tok(0));
  assert.equal(human.night?.wake ?? null, null, '离开后由 AI 代选');
});

test('夜晚节奏：AI 说书人局从第二夜起至少 10 秒加 0–5 秒随机；首夜与真人说书人局不加', () => {
  const ai = rigged(RAVEN, { aiSt: true, code: 'P2PACE' });
  nightActs(ai);
  assert.equal(ai.phase, 'day', '首夜不等待');
  applyAction(ai, 'advance', {}, tok(0));
  const t0 = clockNow();
  nightActs(ai, { 1: [3], 2: [4] });
  assert.equal(ai.night?.awaitDawn, true);
  const wait = ai.night.holdUntil - t0;
  assert.ok(wait >= 9900 && wait <= 15100, `等待 ${wait} 毫秒`);
  fastForward(ai);
  assert.equal(ai.phase, 'day');

  const human = rigged(RAVEN, { code: 'P2PAC2' });
  toNight2(human);
  nightActs(human, { 1: [3], 2: [4] });
  resolveAll(human);
  assert.equal(human.phase, 'day', '真人说书人局不加等待');
});

test('私密信息整局保留：公屏刷屏几百条后，玩家仍看得到自己的身份消息', () => {
  const room = rigged(RAVEN, { code: 'P2LOGS' });
  nightActs(room);
  resolveAll(room);
  for (let i = 0; i < 400; i++) applyAction(room, 'chat', { text: `刷屏 ${i}` }, tok(i % 7));
  const v = sanitizeRoomForViewer(room, tok(4));
  assert.ok(v.logs.some(l => l.kind === 'private' && l.text.startsWith('你的秘密身份')), '身份消息还在');
  assert.ok(v.logs.some(l => l.kind === 'private' && l.text.includes('共情者')), '首夜信息还在');
  assert.ok(room.logs.filter(l => l.kind !== 'private').length <= 260, '其他日志仍按 260 条截断');
});

test('贞洁者：说书人代为发起的提名不消耗贞洁者的能力', () => {
  const room = rigged(['virgin', 'imp', 'poisoner', 'chef', 'empath', 'soldier', 'mayor'], { code: 'P2VIRG' });
  nightActs(room, { 2: [5] });
  resolveAll(room);
  applyAction(room, 'nominate', { targetSeat: 0 }, ST);
  assert.equal(room.seats[0].virginUsed, false);
  applyAction(room, 'advance', { force: true }, ST); // 结束这次投票
  applyAction(room, 'advance', { force: true }, ST); // 结束白天
  nightActs(room, { 1: [5], 2: [6] }); // 小恶魔刀士兵（无事），投毒者毒镇长
  resolveAll(room);
  assert.equal(room.phase, 'day');
  applyAction(room, 'nominate', { targetSeat: 0 }, tok(3)); // 厨师（镇民）提名贞洁者
  assert.equal(room.seats[3].alive, false, '镇民提名者被当场处决');
  assert.equal(room.phase, 'night');
});

test('猎手：可以选择已死的玩家，无事发生，能力照样用掉', () => {
  const room = rigged(['slayer', 'imp', 'poisoner', 'chef', 'empath', 'soldier', 'mayor'], { code: 'P2SLAY' });
  nightActs(room, { 2: [5] });
  resolveAll(room);
  applyAction(room, 'st_tool', { tool: 'kill', seat: 3 }, ST);
  applyAction(room, 'slayer_shot', { targetSeat: 3 }, tok(0));
  assert.equal(room.seats[0].slayerUsed, true);
  assert.ok(room.ledger.some(e => e.t === 'slayer_miss' && e.x === 3));
  assert.throws(() => applyAction(room, 'slayer_shot', { targetSeat: 1 }, tok(0)), /只能发动一次/);
});

test('过场动画：信息正文提到别的角色时，按信息本身的角色播放（v1 会放错）', () => {
  const room = rigged(['washerwoman', 'imp', 'poisoner', 'monk', 'empath', 'soldier', 'mayor'], { code: 'P2CUES' });
  nightActs(room, { 2: [5] });
  resolveAll(room);
  const ww = room.logs.find(l => l.seat === 0 && l.text.includes('洗衣妇首夜信息'));
  assert.ok(ww);
  assert.equal(ww.cue, 'washerwoman');
  const reveal = room.logs.find(l => l.seat === 3 && l.text.startsWith('你的秘密身份'));
  assert.equal(reveal.cue, 'reveal:monk');
});
