// 规则与防泄露回归测试：每条都对应一条评审意见里被采纳的修正。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRoomState, applyAction, sanitizeRoomForViewer, getApparentRole, getNightRequiredCount, releaseDawn, reminders
} from '../engine.mjs';
import { ensureCloudKeys, createCloudSnapshot, decodeCloudSnapshotForViewer, sealCommand, openCommand, keyFingerprint } from '../cloud.mjs';
import { buildDecisionMessages, buildSummaryMessages } from '../llm.mjs';
import { ROLE_GROUPS, roleAlign, poisonedSeat, isPoisoned, setRandomStreams } from '../core.mjs';
import { setMaster } from '../rules/reminders.mjs';

const tok = i => `p_rules${String(i).padStart(3, '0')}`;
const ST = 'p_rules_storyteller';
const allCands = p => [...p.candidates, ...(p.more || [])];

/** 全真人房间 + 真人说书人，按给定身份发牌。 */
function rigged(roles, { names = [], code = 'RULES1' } = {}) {
  const N = roles.length;
  const room = createRoomState({ code, hostName: names[0] || 'p0', hostToken: tok(0), fillBots: false, seatCount: N });
  for (let i = 1; i < N; i++) applyAction(room, 'join', { name: names[i] || `p${i}`, preferredSeat: i }, tok(i));
  applyAction(room, 'claim_storyteller', { name: 'ST' }, ST);
  applyAction(room, 'start', {}, tok(0));
  const drunkAs = roles.includes('drunk') ? ROLE_GROUPS.townsfolk.find(r => !roles.includes(r)) : null;
  const redHerring = roles.findIndex(r => roleAlign(r) === 'good' && r !== 'fortune');
  applyAction(room, 'st_setup', { op: 'update', roles, drunkAs, redHerring, bluffKeys: [] }, ST);
  applyAction(room, 'st_setup', { op: 'confirm' }, ST);
  return room;
}

/** 所有存活真人提交夜间行动；targets 可按座位指定目标。 */
function nightActs(room, targets = {}) {
  for (const s of room.seats) {
    if (!s.alive || s.nightDone || room.phase !== 'night' || room.night) continue;
    const need = getNightRequiredCount(getApparentRole(s), room.day);
    const t = targets[s.index] ?? room.seats.map(x => x.index).filter(x => x !== s.index).slice(0, need);
    applyAction(room, 'night_action', { targets: t }, tok(s.index));
  }
}

/** 逐条裁定；onPending 返回 key 则按它裁定，否则采纳 AI 推荐。 */
function resolveAll(room, onPending = () => undefined) {
  let guard = 0;
  while (room.stPending && guard++ < 60) {
    const p = room.stPending;
    applyAction(room, 'st_decide', { pendingId: p.id, key: onPending(p) ?? p.recommended }, ST);
  }
}

function toNight2(room) {
  nightActs(room);
  resolveAll(room);
  assert.equal(room.phase, 'day');
  applyAction(room, 'advance', {}, ST);
  assert.equal(room.phase, 'night');
  assert.equal(room.day, 2);
}

test('厨师：陌客夹在两名邪恶之间时，按相邻对逐对登记，可以得到 1', () => {
  // 1 号小恶魔、3 号男爵，2 号陌客夹在中间：真实为 0 对，陌客两侧分别登记可得 0/1/2。
  const room = rigged(['chef', 'imp', 'recluse', 'baron', 'saint', 'washerwoman', 'empath']);
  nightActs(room);
  let chef = null;
  resolveAll(room, p => { if (p.seat === 0 && p.title.includes('厨师')) chef = p; });
  assert.ok(chef, '厨师有多个合法数字，应停下来等说书人');
  const legal = allCands(chef).filter(c => c.truthful).map(c => c.key).sort();
  assert.deepEqual(legal, ['c0', 'c1', 'c2']);
});

test('图书管理员：唯一的外来者是陌客时，可以得到"没有外来者"', () => {
  const room = rigged(['librarian', 'imp', 'recluse', 'scarlet', 'chef', 'empath', 'monk']);
  nightActs(room);
  let lib = null;
  resolveAll(room, p => { if (p.seat === 0) lib = p; });
  const none = allCands(lib).find(c => c.key === 'none');
  assert.ok(none && none.truthful, '"0" 是合法信息');
});

test('镇长：死亡转移给已死玩家时无人死亡；转移目标不包含小恶魔本人', () => {
  const room = rigged(['mayor', 'imp', 'scarlet', 'chef', 'empath', 'monk', 'soldier']);
  nightActs(room);
  resolveAll(room);
  applyAction(room, 'st_tool', { tool: 'kill', seat: 3 }, ST); // 3 号厨师（座位 3）白天死亡
  applyAction(room, 'advance', {}, ST);
  assert.equal(room.day, 2);
  nightActs(room, { 1: [0], 5: [6] }); // 小恶魔刀镇长，僧侣守 6 号
  let kill = null;
  resolveAll(room, p => {
    if (p.kind !== 'kill') return undefined;
    kill = p;
    return 'b3';
  });
  assert.ok(kill, '袭击镇长时由说书人决定是否转移');
  const keys = allCands(kill).map(c => c.key);
  assert.ok(!keys.includes('b1'), '不建议转给小恶魔本人');
  const toDead = allCands(kill).find(c => c.key === 'b3');
  assert.deepEqual(toDead.kills, []);
  assert.equal(room.phase, 'day');
  assert.deepEqual(room.seats.map(s => s.alive), [true, true, true, false, true, true, true], '平安夜');
});

test('僧侣保护小恶魔时，小恶魔自刀无效，也不会传位', () => {
  const room = rigged(['monk', 'imp', 'scarlet', 'chef', 'empath', 'soldier', 'mayor']);
  toNight2(room);
  nightActs(room, { 0: [1], 1: [1] });
  resolveAll(room);
  assert.equal(room.phase, 'day');
  assert.equal(room.seats[1].alive, true);
  assert.equal(room.seats[1].role, 'imp');
  assert.equal(room.seats[2].role, 'scarlet');
  assert.ok(room.ledger.some(e => e.t === 'saved' && e.seat === 1 && e.by === 'monk'));
});

test('投毒者死亡后中毒立即解除；说书人手动设置的中毒不受影响', () => {
  const room = rigged(['poisoner', 'imp', 'empath', 'chef', 'monk', 'soldier', 'mayor']);
  toNight2(room);
  // 第二夜：投毒者毒共情者，小恶魔随后杀死投毒者 → 共情者在之后的步骤里是健康的。
  nightActs(room, { 0: [2], 1: [0], 4: [6] });
  let empath = null;
  resolveAll(room, p => { if (p.seat === 2) empath = p; });
  assert.equal(room.seats[0].alive, false);
  assert.equal(reminders(room).find(r => r.key === 'poisoned' && r.source === 'poisoner')?.seat, 2);
  assert.equal(poisonedSeat(room), null, '投毒者已死，中毒失效');
  if (empath) {
    assert.ok(!empath.title.includes('中毒'));
    assert.ok(allCands(empath).every(c => c.truthful), '健康的共情者只能拿到真实数字');
  }
  applyAction(room, 'st_tool', { tool: 'poison', seat: 4 }, ST);
  assert.equal(isPoisoned(room, 4), true, '说书人手动中毒不依赖投毒者存活');
  applyAction(room, 'advance', {}, ST);
  assert.equal(room.day, 3);
  nightActs(room, { 1: [0], 4: [6] }); // 小恶魔刀已死的 0 号（无事发生）
  resolveAll(room);
  assert.equal(room.phase, 'day');
  assert.equal(isPoisoned(room, 4), true, '入夜结算不会清掉手动中毒');
  applyAction(room, 'st_tool', { tool: 'poison', seat: null }, ST);
  assert.equal(isPoisoned(room, 4), false);
});

// 10 人标准配板（7 镇民 / 0 外来者 / 2 爪牙 / 1 恶魔）：0 投毒者、1 小恶魔、2 红唇女郎。
const SCARLET_TABLE = ['poisoner', 'imp', 'scarlet', 'chef', 'empath', 'monk', 'soldier', 'washerwoman', 'librarian', 'investigator'];

test('中毒的红唇女郎：≥5 人存活时小恶魔被处决，不会继任，善良直接获胜', () => {
  const room = rigged(SCARLET_TABLE);
  nightActs(room, { 0: [2] }); // 首夜投毒者毒红唇女郎，毒持续到白天
  resolveAll(room);
  assert.equal(room.phase, 'day');
  assert.equal(isPoisoned(room, 2), true);
  applyAction(room, 'nominate', { targetSeat: 1 }, tok(3));
  for (let i = 0; i < SCARLET_TABLE.length; i++) applyAction(room, 'vote', { yes: true }, tok(i));
  assert.equal(room.onTheBlock?.seat, 1);
  applyAction(room, 'advance', {}, ST); // 10 人存活时处决小恶魔
  assert.equal(room.seats[1].alive, false);
  assert.equal(room.seats[2].role, 'scarlet', '中毒的红唇女郎不继任');
  assert.ok(!room.ledger.some(e => e.t === 'scarlet'));
  assert.equal(room.phase, 'end');
  assert.match(room.winner, /善良/);
});

test('中毒的红唇女郎：小恶魔自刀时不强制继任，但仍可作为普通存活爪牙被选为继任者', () => {
  const room = rigged(SCARLET_TABLE);
  toNight2(room);
  nightActs(room, { 0: [2], 1: [1], 5: [3] }); // 投毒者毒红唇（先于小恶魔结算），小恶魔自刀，僧侣守 3 号
  let starpass = null;
  resolveAll(room, p => {
    if (p.kind !== 'starpass') return undefined;
    starpass = p;
    return 'h2';
  });
  assert.ok(starpass, '红唇中毒时不走强制继任，而是由说书人在存活爪牙里挑继任者');
  assert.deepEqual(allCands(starpass).map(c => c.key).sort(), ['h0', 'h2'], '候选包含中毒的红唇女郎与投毒者');
  assert.equal(room.phase, 'day');
  assert.equal(room.seats[1].alive, false);
  assert.equal(room.seats[2].role, 'imp', '中毒的红唇女郎被选中继任');
  assert.equal(room.seats[0].role, 'poisoner');
  assert.ok(room.ledger.some(e => e.t === 'starpass' && e.seat === 2));
  assert.ok(!room.ledger.some(e => e.t === 'scarlet'));
  assert.equal(room.winner, null);
});

test('健康的红唇女郎：≥5 人存活时小恶魔自刀，强制由她继任，不再让说书人挑选', () => {
  const room = rigged(SCARLET_TABLE);
  toNight2(room);
  nightActs(room, { 0: [3], 1: [1], 5: [4] }); // 投毒者毒 3 号厨师，红唇健康
  let starpass = null;
  resolveAll(room, p => { if (p.kind === 'starpass') starpass = p; });
  assert.equal(starpass, null);
  assert.equal(room.phase, 'day');
  assert.equal(room.seats[2].role, 'imp');
  assert.equal(room.seats[0].role, 'poisoner');
});

test('黎明前：玩家看到的生死冻结在入夜时，私密信息在黎明统一送达', () => {
  const room = rigged(['empath', 'imp', 'poisoner', 'chef', 'monk', 'soldier', 'washerwoman']);
  toNight2(room);
  // 投毒者毒共情者（让共情者的信息需要裁定），小恶魔刀 3 号；共情者在小恶魔之后结算。
  nightActs(room, { 1: [3], 2: [0], 4: [5] });
  assert.ok(room.stPending, '应停在某个裁定上');
  while (room.stPending && room.seats[3].alive) applyAction(room, 'st_decide', { pendingId: room.stPending.id, key: room.stPending.recommended }, ST);
  assert.equal(room.seats[3].alive, false, '魔典里 3 号已死');
  if (room.phase === 'night') {
    assert.equal(sanitizeRoomForViewer(room, tok(0)).seats[3].alive, true, '玩家在黎明前仍看到 3 号存活');
    assert.equal(sanitizeRoomForViewer(room, ST).seats[3].alive, false, '说书人看到真实状态');
    const before = sanitizeRoomForViewer(room, tok(0)).logs.filter(l => l.kind === 'private' && l.text.includes('共情者第 2 夜')).length;
    assert.equal(before, 0, '夜里不提前送达私密信息');
  }
  resolveAll(room);
  assert.equal(room.phase, 'day');
  assert.equal(sanitizeRoomForViewer(room, tok(0)).seats[3].alive, false);
});

test('统一夜晚时长：到点前不天亮，releaseDawn 之后才公布', async () => {
  const room = createRoomState({ code: 'DAWN01', hostName: 'h', hostToken: tok(0), fillBots: true, seatCount: 7 });
  room.nightMinMs = 60;
  applyAction(room, 'start', {}, tok(0));
  const need = getNightRequiredCount(getApparentRole(room.seats[0]), 1);
  applyAction(room, 'night_action', { targets: [1, 2].slice(0, need) }, tok(0));
  assert.equal(room.phase, 'night');
  assert.equal(room.night.awaitDawn, true);
  assert.equal(releaseDawn(room), false, '未到时间');
  await new Promise(r => setTimeout(r, 120));
  assert.equal(releaseDawn(room), true);
  assert.equal(room.phase, 'day');
});

test('恶魔首夜只得知爪牙座位，不得知爪牙的具体角色', () => {
  const room = rigged(['imp', 'baron', 'chef', 'saint', 'recluse', 'empath', 'monk']);
  const log = room.logs.find(l => l.seat === 0 && l.text.includes('【恶魔首夜信息】'));
  assert.ok(log && log.text.includes('2号'));
  assert.ok(!/男爵|投毒者|间谍|红唇女郎/.test(log.text));
});

test('对局进行中不会通过 myHistory 泄露酒鬼的真实身份', () => {
  const room = rigged(['drunk', 'imp', 'poisoner', 'chef', 'monk', 'soldier', 'mayor']);
  const v = sanitizeRoomForViewer(room, tok(0));
  assert.equal(v.seats[0].role, room.seats[0].drunkAs, '酒鬼看到的是自己以为的身份');
  assert.ok(!JSON.stringify(v).includes('"drunk"'), '视图里没有任何地方出现 drunk');
});

test('下发的日志不含任何令牌', () => {
  const room = rigged(['chef', 'imp', 'poisoner', 'empath', 'monk', 'soldier', 'mayor']);
  applyAction(room, 'whisper', { target: 2, text: '悄悄话' }, tok(1));
  for (const viewer of [tok(1), tok(2), tok(3), ST]) {
    const raw = JSON.stringify(sanitizeRoomForViewer(room, viewer).logs);
    for (let i = 0; i < 7; i++) assert.ok(!raw.includes(tok(i)), `日志里出现了 ${i} 号的令牌`);
    assert.ok(!raw.includes(ST));
  }
});

test('中途加入需要房主批准；对局中只有房主能入座说书人席', () => {
  const room = createRoomState({ code: 'JOIN01', hostName: 'h', hostToken: tok(0), fillBots: true, seatCount: 7 });
  applyAction(room, 'join', { name: '早到', preferredSeat: 1 }, tok(1));
  applyAction(room, 'start', {}, tok(0));
  applyAction(room, 'join', { name: '新来的' }, 'p_latecomer_1');
  const late = sanitizeRoomForViewer(room, 'p_latecomer_1');
  assert.equal(late.viewer.seat, -1, '不会自动顶替 AI 座位');
  assert.equal(late.viewer.joinPending, true);
  assert.deepEqual(sanitizeRoomForViewer(room, tok(1)).joinRequests, [], '非房主看不到申请');
  const [req] = sanitizeRoomForViewer(room, tok(0)).joinRequests;
  assert.equal(req.name, '新来的');
  assert.throws(() => applyAction(room, 'join_request', { requestId: req.id, seat: 3 }, tok(1)), /房主/);
  assert.throws(() => applyAction(room, 'join_request', { requestId: req.id, seat: 1 }, tok(0)), /AI 托管/);
  applyAction(room, 'join_request', { requestId: req.id, seat: 3 }, tok(0));
  assert.equal(sanitizeRoomForViewer(room, 'p_latecomer_1').viewer.seat, 3);

  assert.throws(() => applyAction(room, 'claim_storyteller', { name: 'x' }, tok(1)), /房主/);
  applyAction(room, 'claim_storyteller', { name: '房主说书' }, tok(0));
  assert.equal(room.storyteller.playerToken, tok(0));
  applyAction(room, 'claim_storyteller', { leave: true }, tok(0));
  applyAction(room, 'join', { name: 'h' }, tok(0));
  assert.equal(sanitizeRoomForViewer(room, tok(0)).viewer.seat, -1, '看过魔典的人终局前不能回到玩家席');
  assert.equal(sanitizeRoomForViewer(room, tok(0)).viewer.watchOnly, true);
});

test('云同步：快照有房主签名，指纹固定后拒收冒名快照；命令加密且两分钟后失效', async () => {
  const room = rigged(['chef', 'imp', 'poisoner', 'empath', 'monk', 'soldier', 'mayor']);
  await ensureCloudKeys(room);
  const snap = await createCloudSnapshot(room);
  const fp = await keyFingerprint(room.cloudKeys.sign.pub);
  const v = await decodeCloudSnapshotForViewer(snap, tok(3), fp);
  assert.equal(v.hostKeyFp, fp);
  assert.ok(!JSON.stringify(snap).includes('"d"'), '快照里没有私钥');

  // 冒名者用自己的密钥签一份同房间号的快照：签名本身有效，但指纹对不上。
  const fake = structuredClone(room);
  delete fake.cloudKeys;
  await ensureCloudKeys(fake);
  const forged = await createCloudSnapshot(fake);
  await assert.rejects(decodeCloudSnapshotForViewer(forged, tok(3), fp), /房主密钥与之前不一致/);

  const cmd = { code: room.code, action: 'chat', text: 'hi', playerToken: tok(2) };
  const pkt = await sealCommand(room.cloudKeys.ecdh.pub, cmd);
  assert.ok(!JSON.stringify(pkt).includes(tok(2)), '令牌不以明文出现在公共主题上');
  const opened = await openCommand(room.cloudKeys.ecdh.priv, pkt);
  assert.equal(opened.playerToken, tok(2));
  assert.equal(opened.cid, pkt.cid, '命令号用于接收方去重，防止重放');
  assert.equal(await openCommand(fake.cloudKeys.ecdh.priv, pkt), null, '别的密钥解不开');

  const realNow = Date.now;
  Date.now = () => realNow() - 5 * 60e3;
  let stale;
  try { stale = await sealCommand(room.cloudKeys.ecdh.pub, cmd); } finally { Date.now = realNow; }
  assert.equal(await openCommand(room.cloudKeys.ecdh.priv, stale), null, '过期命令被拒绝');
});

test('云快照与服务端视图一致：酒鬼本人对局中看到以为的身份，终局揭晓时看到"酒鬼"；其他玩家、旁观者、说书人同样一致', async () => {
  const room = rigged(['drunk', 'imp', 'poisoner', 'chef', 'empath', 'monk', 'soldier']);
  await ensureCloudKeys(room);
  const tokens = [...room.seats.map(s => s.playerToken), ST, 'p_rules_spectator'];
  const pick = v => v.seats.map(s => [s.role, s.roleName, s.roleAlign]);
  const same = async when => {
    const snap = await createCloudSnapshot(room);
    for (const t of tokens) assert.deepEqual(pick(await decodeCloudSnapshotForViewer(snap, t)), pick(sanitizeRoomForViewer(room, t)), `${when} · 视角 ${t}`);
  };
  await same('首夜');
  assert.notEqual(sanitizeRoomForViewer(room, tok(0)).seats[0].role, 'drunk', '对局中酒鬼本人看到的是以为的身份');
  applyAction(room, 'st_tool', { tool: 'end', align: 'evil' }, ST);
  assert.equal(room.phase, 'end');
  await same('终局');
  const me = (await decodeCloudSnapshotForViewer(await createCloudSnapshot(room), tok(0))).seats[0];
  assert.equal(me.role, 'drunk');
  assert.match(me.roleName, /^酒鬼/);
});

test('私聊只按令牌显示：大厅换座、下一局换座的新主人看不到前任的私聊；对局中途经批准接管 AI 座位，能看到本局与该座位有关的私聊（大厅的看不到）', async () => {
  const sees = async (room, t, text) => {
    const server = sanitizeRoomForViewer(room, t).logs.some(l => l.text === text);
    const cloud = (await decodeCloudSnapshotForViewer(await createCloudSnapshot(room), t)).logs.some(l => l.text === text);
    assert.equal(cloud, server, `云快照与服务端视图一致：${t} / ${text}`);
    return server;
  };
  // 大厅换座：A 在 1 号位收到私聊后离开，C 坐进 1 号位。
  const room = createRoomState({ code: 'WHSP01', hostName: 'h', hostToken: tok(0), fillBots: true, seatCount: 5 });
  await ensureCloudKeys(room);
  applyAction(room, 'join', { name: 'A', preferredSeat: 1 }, tok(1));
  applyAction(room, 'join', { name: 'B', preferredSeat: 2 }, tok(2));
  applyAction(room, 'whisper', { target: 1, text: '大厅给1号' }, tok(2));
  applyAction(room, 'whisper', { target: 3, text: '大厅给3号' }, tok(2));
  assert.ok(await sees(room, tok(1), '大厅给1号'));
  applyAction(room, 'leave', {}, tok(1));
  applyAction(room, 'join', { name: 'C', preferredSeat: 1 }, tok(3));
  assert.equal(sanitizeRoomForViewer(room, tok(3)).viewer.seat, 1);
  assert.equal(await sees(room, tok(3), '大厅给1号'), false, '大厅换座：新主人看不到前任的私聊');
  assert.ok(await sees(room, tok(2), '大厅给1号'), '发送者照常看得到');

  // 对局中途接管：B 给 AI 托管的 3 号位发私聊，D 申请接管、房主批准后能看到本局这条，看不到大厅那条。
  applyAction(room, 'start', {}, tok(0));
  applyAction(room, 'whisper', { target: 3, text: '本局给3号' }, tok(2));
  applyAction(room, 'join', { name: 'D' }, tok(4));
  const req = room.joinRequests.find(r => r.token === tok(4));
  applyAction(room, 'join_request', { requestId: req.id, seat: 3 }, tok(0));
  assert.equal(sanitizeRoomForViewer(room, tok(4)).viewer.seat, 3);
  assert.ok(await sees(room, tok(4), '本局给3号'), '接管者能看到本局发给这个座位的私聊');
  assert.equal(await sees(room, tok(4), '大厅给3号'), false, '大厅里发给这个座位的私聊不带过去');

  // 下一局换座：X 在 2 号位收到私聊，终局后离开，Z 坐进 2 号位，这一局与下一局都看不到。
  const r2 = rigged(['washerwoman', 'imp', 'poisoner', 'chef', 'empath', 'monk', 'soldier'], { code: 'WHSP02' });
  await ensureCloudKeys(r2);
  applyAction(r2, 'whisper', { target: 2, text: '上一局给2号' }, tok(3));
  assert.ok(await sees(r2, tok(2), '上一局给2号'));
  applyAction(r2, 'st_tool', { tool: 'end', align: 'good' }, ST);
  applyAction(r2, 'leave', {}, tok(2));
  applyAction(r2, 'join', { name: 'Z', preferredSeat: 2 }, tok(9));
  assert.equal(sanitizeRoomForViewer(r2, tok(9)).viewer.seat, 2);
  assert.equal(await sees(r2, tok(9), '上一局给2号'), false, '终局后换座：新主人看不到');
  applyAction(r2, 'advance', {}, ST);
  assert.notEqual(r2.phase, 'end', '开了新的一局');
  assert.equal(await sees(r2, tok(9), '上一局给2号'), false, '下一局里同样看不到');
});

test('发给大模型的提示词里没有玩家昵称；代为裁定时不给胜率数字', () => {
  const names = ['张三丰', '李寻欢', '王语嫣', '赵敏敏', '周芷若', '黄药师', '欧阳锋'];
  const room = rigged(['washerwoman', 'imp', 'poisoner', 'chef', 'empath', 'monk', 'soldier'], { names });
  nightActs(room);
  const p = room.stPending;
  assert.ok(p);
  for (const decide of [false, true]) {
    const text = JSON.stringify(buildDecisionMessages(room, decide ? { ...p, advisorKeys: p.candidates.slice(0, 2).map(c => c.key) } : p, { decide }));
    for (const n of names) assert.ok(!text.includes(n), `提示词里出现了昵称 ${n}`);
    assert.equal(text.includes('善良胜率'), !decide);
  }
  resolveAll(room);
  applyAction(room, 'st_tool', { tool: 'end', align: 'good' }, ST);
  const summary = JSON.stringify(buildSummaryMessages(room));
  for (const n of names) assert.ok(!summary.includes(n), `终局讲述提示词里出现了昵称 ${n}`);
});

test('旧版房间（中毒、僧侣保护、红鲱鱼、管家主人存在旧字段里，没有剧本与座位阵营字段）迁移后，各视角与中毒判定不变', () => {
  const room = rigged(['poisoner', 'imp', 'butler', 'fortune', 'monk', 'empath', 'chef'], { code: 'RULES9' });
  toNight2(room);
  nightActs(room, { 0: [5], 1: [6], 2: [4], 3: [1, 2], 4: [3] });
  resolveAll(room);
  assert.equal(room.phase, 'day');
  applyAction(room, 'st_tool', { tool: 'poison', seat: 6 }, ST);
  const rs = reminders(room);
  for (const key of ['poisoned', 'protected', 'red_herring', 'master']) assert.ok(rs.some(r => r.key === key), `应有 ${key} 标记`);

  // 还原成旧版字段：房间上的 poisoned/poisonedBy/stPoison/monkProtected/redHerring，座位上的 masterSeat。
  const legacy = structuredClone(room);
  const find = pred => legacy.reminders.find(pred) || null;
  const pp = find(r => r.key === 'poisoned' && r.source === 'poisoner');
  Object.assign(legacy, {
    poisoned: pp?.seat ?? null, poisonedBy: pp?.by ?? null,
    stPoison: find(r => r.key === 'poisoned' && r.source === 'st')?.seat ?? null,
    monkProtected: find(r => r.key === 'protected')?.seat ?? null,
    redHerring: find(r => r.key === 'red_herring')?.seat ?? null
  });
  for (const s of legacy.seats) {
    s.masterSeat = find(r => r.key === 'master' && r.by === s.index)?.seat ?? null;
    delete s.align;
  }
  delete legacy.reminders;
  delete legacy.edition;

  for (const t of [...room.seats.map((_, i) => tok(i)), ST, null]) {
    assert.deepEqual(sanitizeRoomForViewer(legacy, t), sanitizeRoomForViewer(room, t), `视角 ${t} 不变`);
  }
  for (let i = 0; i < room.seats.length; i++) assert.equal(isPoisoned(legacy, i), isPoisoned(room, i));
  for (const k of ['poisoned', 'poisonedBy', 'stPoison', 'monkProtected', 'redHerring']) assert.ok(!(k in legacy), `旧字段 ${k} 已移除`);
  assert.ok(legacy.seats.every(s => !('masterSeat' in s)));
  const norm = list => list.map(r => JSON.stringify([r.key, r.seat, r.source, r.until])).sort();
  assert.deepEqual(norm(legacy.reminders), norm(rs));
  applyAction(legacy, 'ready', {}, tok(1)); // 任意操作都会先补齐旧字段
  assert.equal(legacy.edition, 'tb');
  assert.deepEqual(legacy.seats.map(s => s.align), room.seats.map(s => s.align));
});
/** 0–3 号真人、4 号 AI 补位的管家（主人是 1 号真人）、5–6 号 AI 补位；走到第一天白天。 */
function butlerRoom(code) {
  const room = createRoomState({ code, hostName: 'p0', hostToken: tok(0), fillBots: true, seatCount: 7 });
  for (let i = 1; i < 4; i++) applyAction(room, 'join', { name: `p${i}`, preferredSeat: i }, tok(i));
  applyAction(room, 'claim_storyteller', { name: 'ST' }, ST);
  applyAction(room, 'start', {}, tok(0));
  applyAction(room, 'st_setup', { op: 'update', roles: ['imp', 'poisoner', 'chef', 'empath', 'butler', 'monk', 'soldier'], drunkAs: null, redHerring: 2, bluffKeys: [] }, ST);
  applyAction(room, 'st_setup', { op: 'confirm' }, ST);
  for (const s of room.seats) {
    if (s.occupantType !== 'human' || s.nightDone || room.phase !== 'night' || room.night) continue;
    const need = getNightRequiredCount(getApparentRole(s), room.day);
    applyAction(room, 'night_action', { targets: room.seats.map(x => x.index).filter(x => x !== s.index).slice(0, need) }, tok(s.index));
  }
  resolveAll(room);
  assert.equal(room.phase, 'day');
  assert.equal(room.seats[4].occupantType, 'bot');
  setMaster(room, 4, 1);
  return room;
}

/** 2 号提名 3 号；misc 流固定为 0，所有 AI 补位玩家的投票意向都是赞成。 */
function nominateWithYesBots(room) {
  setRandomStreams({ misc: () => 0 });
  try {
    applyAction(room, 'nominate', { targetSeat: 3 }, tok(2));
  } finally {
    setRandomStreams(null);
  }
  assert.equal(room.phase, 'vote');
}
const lastVote = room => room.ledger.filter(e => e.t === 'vote').at(-1);

test('AI 补位的管家：主人还没表决时不提前投票（圆桌显示思考中）；主人赞成才跟着投，主人弃票或没表决就被强制结算时弃票；死去的管家可以自由投亡灵票', () => {
  // 主人赞成：管家按意向投赞成。
  const a = butlerRoom('BUTL01');
  nominateWithYesBots(a);
  assert.equal(a.voteState.votes[4], undefined, '主人没表决前，管家的票还没落下');
  assert.equal(sanitizeRoomForViewer(a, tok(1)).voteState.votes[4], undefined, '其他人看到的是"思考中"');
  assert.deepEqual([a.voteState.votes[5], a.voteState.votes[6]], [true, true], '其他 AI 补位照常立即投票');
  assert.ok(!JSON.stringify(sanitizeRoomForViewer(a, tok(2))).includes('pendingBotVotes'), '待定意向不在任何视图里');
  applyAction(a, 'vote', { yes: true }, tok(1));
  assert.equal(a.voteState.votes[4], true, '主人赞成后管家落票');
  for (const i of [0, 2, 3]) applyAction(a, 'vote', { yes: false }, tok(i));
  assert.deepEqual(lastVote(a).voters, [1, 4, 5, 6]);

  // 主人弃票：管家弃票（原来已经记成赞成）。
  const b = butlerRoom('BUTL02');
  nominateWithYesBots(b);
  applyAction(b, 'vote', { yes: false }, tok(1));
  assert.equal(b.voteState.votes[4], false);
  for (const i of [0, 2, 3]) applyAction(b, 'vote', { yes: true }, tok(i));
  assert.deepEqual(lastVote(b).voters, [0, 2, 3, 5, 6]);
  assert.equal(b.onTheBlock?.votes, 5, '处决台按不含管家的票数');

  // 主人没表决，说书人强制结束投票：管家弃票。
  const c = butlerRoom('BUTL03');
  nominateWithYesBots(c);
  for (const i of [0, 2, 3]) applyAction(c, 'vote', { yes: true }, tok(i));
  applyAction(c, 'advance', { force: true }, ST);
  assert.deepEqual(lastVote(c).voters, [0, 2, 3, 5, 6]);
  assert.equal(c.pendingBotVotes, null);

  // 死去的管家失去能力：亡灵票不受主人限制，立即按意向投出并消耗。
  const d = butlerRoom('BUTL04');
  applyAction(d, 'st_tool', { tool: 'kill', seat: 4 }, ST);
  assert.deepEqual([d.seats[4].alive, d.seats[4].ghostVote], [false, true]);
  nominateWithYesBots(d);
  assert.equal(d.voteState.votes[4], true, '死去的管家不等主人');
  applyAction(d, 'vote', { yes: false }, tok(1));
  for (const i of [0, 2, 3]) applyAction(d, 'vote', { yes: false }, tok(i));
  assert.deepEqual(lastVote(d).voters, [4, 5, 6]);
  assert.equal(d.seats[4].ghostVote, false, '亡灵票已用掉');
});
