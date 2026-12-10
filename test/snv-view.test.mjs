// 梦殒春宵 · 视角防泄露：玩家视图只含本人的身份与能力；举报回执中性；疯狂提示不随洗脑师生死变化；交换角色只告诉当事人；
// 死后保留能力的爪牙不在待行动人数里暴露；AI 说书人的夜晚与白天回复节奏统一；云同步快照只有本人能解开自己的部分。
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction } from '../engine.mjs';
import { ensureCloudKeys, createCloudSnapshot, decodeCloudSnapshotForViewer, cloudCryptoAvailable, signCloudPayload } from '../cloud.mjs';
import { snvRoom, cleanup, dawn, dusk, execute, settle, untilPending, privateOf, tok, ST, night, viewOf, choose, fastForward } from './lib/snv.mjs';

test.afterEach(cleanup);

const SECRET_SEAT_KEYS = ['ability', 'nightChars', 'keepsAbility'];

/** 玩家 me 的视图里看不到别人的身份、阵营、能力、夜间选择，也没有魔典、提醒标记、疯狂与举报。 */
function assertPrivate(room, me, where) {
  const v = viewOf(room, me);
  assert.equal(v.grimoire, null, `${where}：${me} 号看到了魔典`);
  assert.equal(v.storytellerView, null);
  for (const s of v.seats) {
    if (s.index === me || room.phase === 'end') continue;
    assert.deepEqual([s.role, s.roleName, s.roleAlign, s.roleTeam], [null, null, null, null], `${where}：${me} 号看到了 ${s.index} 号的身份`);
    assert.deepEqual(s.nightTargets, []);
    for (const k of SECRET_SEAT_KEYS) assert.equal(k in s, false, `${where}：${me} 号看到了 ${s.index} 号的 ${k}`);
    if (room.phase === 'night') assert.equal(s.nightDone, null, `${where}：夜里看得到 ${s.index} 号是否行动完`);
  }
  const text = JSON.stringify(v.viewer);
  for (const k of ['madness', 'reports', 'reminders', 'ledger', 'stLog']) assert.ok(!text.includes(`"${k}"`), `${where}：viewer 里出现了 ${k}`);
  for (const l of v.logs) if (l.kind === 'private') assert.equal(l.seat, me, `${where}：看到了别人的私密消息`);
  return v;
}

test('玩家视图只含本人的身份与能力：开局、夜里、结算中、白天、换角色之后都如此；说书人看得到全部', () => {
  const roles = ['philosopher', 'snakecharmer', 'cerenovus', 'vigormortis', 'dreamer', 'savant', 'oracle', 'witch', 'clockmaker', 'mathematician'];
  const room = snvRoom(roles);
  const all = where => room.seats.forEach(s => assertPrivate(room, s.index, where));
  all('首夜行动前');
  night(room, { 0: { characters: ['dreamer'] }, 1: [5], 2: { targets: [5], characters: ['juggler'] }, 4: [3], 7: [6] });
  all('首夜结算中');
  settle(room, () => null, () => [3]);
  all('第一天');
  const st = viewOf(room, 'st');
  assert.equal(st.seats[0].ability, 'dreamer');
  assert.ok(st.storytellerView.reminders.some(r => r.key === 'drunk' && r.seat === 4), '说书人看到筑梦师醉酒');
  assert.ok(st.storytellerView.edition.madness.mad.some(m => m.seat === 5));
  assert.equal(viewOf(room, 0).viewer.ability, 'dreamer', '本人看到自己获得的能力');
  dusk(room);
  dawn(room, { 3: [2], 1: [3], 2: { targets: [6], characters: ['sage'] }, 4: [3], 7: [6] }, (p, cs) => cs[0], () => [2]);
  all('舞蛇人换走亡骨魔、亡骨魔杀死洗脑师之后');
});

test('举报回执是中性的：举报被要求疯狂的人与举报普通玩家，举报者收到同样的回执；被举报的人什么也看不到', () => {
  const roles = ['cerenovus', 'clockmaker', 'dreamer', 'nodashii', 'oracle', 'savant', 'mathematician'];
  const receipt = target => {
    const room = snvRoom(roles);
    dawn(room, { 0: { targets: [1], characters: ['savant'] }, 2: [1] });
    const before = viewOf(room, target).logs.length;
    applyAction(room, 'report', { targetSeat: target }, tok(4));
    assert.equal(viewOf(room, target).logs.length, before, '被举报的人没有任何提示');
    assert.ok(!room.logs.some(l => l.kind !== 'private' && l.text.includes('举报')), '公屏没有举报记录');
    return privateOf(room, 4).at(-1).replace(/\d+ 号/, 'N 号');
  };
  assert.equal(receipt(1), receipt(6));
});

test('疯狂提示按夜里收到的通知显示：洗脑师白天死了，被选中的人仍看到要求（不能从提示消失推出谁是洗脑师）', () => {
  const room = snvRoom(['cerenovus', 'clockmaker', 'dreamer', 'nodashii', 'oracle', 'savant', 'mathematician']);
  dawn(room, { 0: { targets: [1], characters: ['savant'] }, 2: [1] });
  applyAction(room, 'st_tool', { tool: 'kill', seat: 0 }, ST);
  assert.deepEqual(viewOf(room, 1).viewer.mad, { role: 'savant' });
  assert.equal(viewOf(room, 'st').storytellerView.edition.madness.mad.length, 0, '说书人那边：洗脑师死了，要求不再生效');
});

test('舞蛇人交换角色只告诉两名当事人；公屏不出现任何提示', () => {
  const room = snvRoom(['snakecharmer', 'clockmaker', 'dreamer', 'fanggu', 'oracle', 'witch', 'mathematician']);
  const publicBefore = room.logs.filter(l => l.kind !== 'private').length;
  dawn(room, { 0: [3], 2: [1], 5: [6] });
  assert.equal(room.seats[0].role, 'fanggu');
  const pub = room.logs.filter(l => l.kind !== 'private').slice(publicBefore).map(l => l.text).join('\n');
  assert.ok(!/舞蛇人|蛇笛|交换|方古/.test(pub), pub);
  for (const i of [1, 2, 4, 5, 6]) assert.ok(!privateOf(room, i).some(t => t.includes('角色变了')));
  for (let i = 0; i < 7; i++) assertPrivate(room, i, '交换之后');
});

test('死后保留能力的爪牙夜里行动时，其他玩家看到的待行动人数与提示和平时一样', () => {
  const room = snvRoom(['vigormortis', 'clockmaker', 'witch', 'dreamer', 'oracle', 'savant', 'mathematician']);
  dawn(room, { 2: [4], 3: [1] });
  dusk(room);
  dawn(room, { 0: [2], 2: [4], 3: [1] }, (p, cs) => cs[0]);
  dusk(room);
  for (const s of room.seats) if (s.alive) applyAction(room, 'night_action', s.index === 0 ? { targets: [4] } : s.index === 3 ? { targets: [1] } : { targets: [] }, tok(s.index));
  assert.equal(room.night, null, '还在等死去的女巫');
  const v = viewOf(room, 1);
  assert.equal(v.viewer.nightPending, 0, '玩家看不到"还差一人"');
  assert.equal(v.viewer.nightPrompt, '你已闭眼，等待天亮…');
  assert.equal(viewOf(room, 'st').viewer.nightPending, 1, '说书人看得到');
  assert.equal(viewOf(room, 2).viewer.keepsAbility, true, '本人知道自己仍要行动');
  applyAction(room, 'night_action', { targets: [5] }, tok(2));
  assert.equal(viewOf(room, 1).viewer.nightPrompt, '你已闭眼，等待天亮…', '结算中看到同一句话');
  settle(room);
});

test('AI 说书人的节奏：每晚（含首夜）结算至少 15 秒加 0–5 秒随机；白天的私下请求统一 4–8 秒后回复', () => {
  const room = snvRoom(['artist', 'clockmaker', 'dreamer', 'vortox', 'oracle', 'witch', 'mathematician'], { aiSt: true });
  night(room, { 2: [1], 5: [6] });
  const n1 = room.night;
  assert.equal(n1.awaitDawn, true);
  const wait = n1.holdUntil - n1.startedAt;
  assert.ok(wait >= 15000 && wait <= 20000, `首夜等待 ${wait} 毫秒`);
  fastForward(room);
  applyAction(room, 'day_ability', { ability: 'artist', question: { k: 'demon_is_role', role: 'vortox' } }, tok(0));
  const d = room.stPending.readyAt - Date.now();
  assert.ok(d > 3000 && d <= 8100, `艺术家回复延迟 ${d} 毫秒`);
  fastForward(room);
  execute(room, 6);
  night(room, { 3: [4], 2: [1], 5: [6] });
  const w2 = room.night.holdUntil - room.night.startedAt;
  assert.ok(w2 >= 15000 && w2 <= 20000, `第二夜等待 ${w2} 毫秒`);
});

test('云同步快照（梦殒春宵）：公开部分没有身份与阵营；每人只能解开自己的身份，说书人解开魔典', { skip: !cloudCryptoAvailable() && '当前环境没有 WebCrypto' }, async () => {
  const roles = ['philosopher', 'snakecharmer', 'cerenovus', 'vigormortis', 'dreamer', 'savant', 'oracle'];
  const room = snvRoom(roles);
  dawn(room, { 0: { characters: ['dreamer'] }, 1: [5], 2: { targets: [5], characters: ['juggler'] }, 4: [3] }, () => null, () => [3]);
  await ensureCloudKeys(room);
  const snap = await createCloudSnapshot(room);
  for (const s of snap.seats) {
    assert.equal(s.publicRole, null);
    for (const k of ['role', 'align', 'ability', 'nightChars']) assert.equal(k in s, false);
  }
  const me = await decodeCloudSnapshotForViewer(snap, tok(5));
  assert.equal(me.seats[5].role, 'savant');
  assert.deepEqual(me.viewer.mad, { role: 'juggler' });
  for (const s of me.seats) if (s.index !== 5) assert.equal(s.role, null);
  const st = await decodeCloudSnapshotForViewer(snap, ST);
  assert.equal(st.seats[3].role, 'vigormortis');
  assert.equal(st.seats[0].ability, 'dreamer');
  assert.ok(st.grimoire.reminders.length > 0);
});

test('云快照解码：签名有效、但数值、座位号、角色键被塞进 HTML 的快照，解码后都收敛成无害的值；正常终局的复盘原样保留', { skip: !cloudCryptoAvailable() && '当前环境没有 WebCrypto' }, async () => {
  const room = snvRoom(['philosopher', 'snakecharmer', 'cerenovus', 'vigormortis', 'dreamer', 'savant', 'oracle']);
  dawn(room, { 0: { characters: ['dreamer'] }, 1: [5], 2: { targets: [5], characters: ['juggler'] }, 4: [3] }, () => null, () => [3]);
  applyAction(room, 'st_tool', { tool: 'end', align: 'good' }, ST);
  assert.equal(room.phase, 'end');
  await ensureCloudKeys(room);
  const snap = await createCloudSnapshot(room);
  const ok = await decodeCloudSnapshotForViewer(snap, tok(5));
  const plain = JSON.parse(JSON.stringify(room.review));
  assert.deepEqual(ok.review.roster, plain.roster, '正常的复盘名单解码后不变');
  assert.deepEqual(ok.review.mvp, plain.mvp);
  assert.deepEqual(ok.seats.map(s => s.role), room.seats.map(s => s.role));

  // 恶意房主：快照签名有效，但公开字段里塞了 HTML。
  const X = '<img src=x onerror=alert(1)>';
  const bad = { seat: X, name: X, role: X, roleName: X, roleSymbol: X, align: X, alive: X, score: X, title: X, highlights: X };
  const { sig: _sig, ...body } = snap;
  const forged = await signCloudPayload(room.cloudKeys.sign.priv, {
    ...body,
    presetLocks: X,
    onTheBlock: { seat: X, votes: X, tied: false, mad: true, why: X, replaced: X },
    review: { ...body.review, mvp: bad, roster: [bad, null, 'x'], timeline: [{ day: X, text: X }], decisions: [{ day: X, pAfter: X, title: X }] },
    seats: body.seats.map(s => ({ ...s, publicRole: X, publicDrunkAs: X }))
  });
  const v = await decodeCloudSnapshotForViewer(forged, tok(5), ok.hostKeyFp);
  assert.equal(v.presetLocks, 0);
  assert.deepEqual(v.onTheBlock, { seat: null, votes: 0, tied: false, mad: true, why: X, replaced: null });
  assert.equal(v.review.roster.length, 1, '不是对象的名单项被丢弃');
  for (const p of [v.review.mvp, v.review.roster[0]]) {
    assert.deepEqual([p.seat, p.role, p.roleSymbol, p.score, p.align, p.alive, p.highlights], [0, '', '✧', 0, 'good', true, []]);
  }
  assert.equal(v.review.timeline[0].day, 0);
  assert.deepEqual([v.review.decisions[0].day, v.review.decisions[0].pAfter], [0, 0]);
  for (const s of v.seats) {
    if (s.index === 5) assert.equal(s.role, 'savant', '本人的身份来自自己的加密包');
    else assert.deepEqual([s.role, s.roleName, s.roleSymbol, s.roleAlign], [null, null, null, null], '不认识的角色键按未知处理');
  }
  const numeric = [v.presetLocks, v.onTheBlock.seat, v.onTheBlock.votes, v.onTheBlock.replaced, v.review.timeline[0].day, v.review.decisions[0].day, v.review.decisions[0].pAfter,
    ...[v.review.mvp, v.review.roster[0]].flatMap(p => [p.seat, p.score, p.role, p.roleSymbol]), ...v.seats.flatMap(s => [s.role, s.roleSymbol, s.roleAlign])];
  assert.ok(!JSON.stringify(numeric).includes('<'), '数值、座位号、角色与图标字段里没有 HTML');
});
