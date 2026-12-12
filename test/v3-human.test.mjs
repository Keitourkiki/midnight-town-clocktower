import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomState, applyAction, buildGameRecord } from '../engine.mjs';
import { gameTarget, rankCandidates } from '../ai/policy.mjs';
import { evilKnows, playGame, seedGame, unseedGame } from '../scripts/simulate.mjs';
import { snvAssignRoles, snvRoleStrength, snvSetupScore, snvSetupChance } from '../editions/snv/setup.mjs';
import { SNV_ROLE_STRENGTH, SNV_ROLE_STRENGTH_BY_SIZE, SNV_ROLE_ACTIVITY, SNV_SETUP_BIAS } from '../editions/snv/knowledge.mjs';
import { SNV_WIN_FEATURES } from '../editions/snv/winmodel.mjs';

const tok = i => `p_v3test${String(i).padStart(3, '0')}`;
const ST = 'p_v3_storyteller';

test('模拟玩家遵守小局邪恶互不认识：5–6 人局不按真实阵营作弊', () => {
  const seats = [
    { role: 'imp', align: 'evil' },
    { role: 'poisoner', align: 'evil' },
    { role: 'washerwoman', align: 'good' },
    { role: 'chef', align: 'good' },
    { role: 'empath', align: 'good' },
    { role: 'monk', align: 'good' },
    { role: 'mayor', align: 'good' }
  ];
  assert.equal(evilKnows({ seats: seats.slice(0, 5) }, 0, 1), false, '5 人局恶魔不知道爪牙');
  assert.equal(evilKnows({ seats: seats.slice(0, 6) }, 0, 1), false, '6 人局恶魔不知道爪牙');
  assert.equal(evilKnows({ seats }, 0, 1), true, '7 人局恶魔认识爪牙');
  assert.equal(evilKnows({ seats: seats.slice(0, 5) }, 0, 0), true, '任何人数都知道自己是邪恶');
});

test('SNV 开局缩放只作用于角色强度总和，人数偏置单独相加', () => {
  for (const [n, scale] of [[5, 0.93], [7, 0.93], [8, 1.17], [11, 1.17], [12, 1.01], [15, 1.01]]) {
    const roles = Object.keys(SNV_ROLE_STRENGTH).slice(0, n);
    const score = roles.reduce((s, role) => s + snvRoleStrength(role, n), 0) * scale;
    assert.ok(Math.abs(snvSetupScore(roles) - score) < 1e-10, `${n} 人强度`);
    const p = 1 / (1 + Math.exp(-(SNV_SETUP_BIAS[n] + score)));
    assert.ok(Math.abs(snvSetupChance(roles) - p) < 1e-10, `${n} 人胜率`);
  }
});

test('SNV 配板强度按人数分段读取，缺项回退到全局校准值', () => {
  const original = SNV_ROLE_STRENGTH_BY_SIZE.small.vortox;
  try {
    assert.equal(snvRoleStrength('vortox', 7), SNV_ROLE_STRENGTH.vortox);
    SNV_ROLE_STRENGTH_BY_SIZE.small.vortox = -0.91;
    assert.equal(snvRoleStrength('vortox', 7), -0.91);
    assert.equal(snvRoleStrength('vortox', 10), SNV_ROLE_STRENGTH_BY_SIZE.mid.vortox ?? SNV_ROLE_STRENGTH.vortox);
  } finally {
    if (original === undefined) delete SNV_ROLE_STRENGTH_BY_SIZE.small.vortox;
    else SNV_ROLE_STRENGTH_BY_SIZE.small.vortox = original;
  }
});

function stRoom(players, code = 'V3TEST') {
  const room = createRoomState({ code, hostName: 'p0', hostToken: tok(0), fillBots: false, seatCount: players });
  for (let i = 1; i < players; i++) applyAction(room, 'join', { name: `p${i}`, preferredSeat: i }, tok(i));
  applyAction(room, 'claim_storyteller', { name: 'ST' }, ST);
  applyAction(room, 'start', {}, tok(0));
  return room;
}

test('SNV 落座照顾真人参与度与身份轮换', () => {
  const bag = ['snakecharmer', 'sweetheart', 'clockmaker', 'sage', 'witch', 'vortox', 'mutant'];
  const oneHuman = [{ human: true, hist: null }, ...Array.from({ length: 6 }, () => ({ human: false, hist: null }))];
  const meanAct = bag.reduce((a, r) => a + (SNV_ROLE_ACTIVITY[r] ?? 0.6), 0) / bag.length;
  let gotAct = 0;
  for (let k = 0; k < 30; k++) {
    seedGame(`v3-seat-act:${k}`);
    try { gotAct += SNV_ROLE_ACTIVITY[snvAssignRoles(bag, oneHuman, { rotation: true })[0]] ?? 0.6; }
    finally { unseedGame(); }
  }
  assert.ok(gotAct / 30 > meanAct + 0.03, `真人平均参与度 ${gotAct / 30} 应高于随机落座均值 ${meanAct}`);

  const allHuman = Array.from({ length: 7 }, () => ({ human: true, hist: null }));
  allHuman[0].hist = { lastRole: 'sweetheart', roles: { sweetheart: 2 }, lastAlign: 'good', alignStreak: 2, games: 3, wins: 1 };
  let avoid = 0;
  for (let k = 0; k < 30; k++) {
    seedGame(`v3-seat-var:${k}`);
    try { if (snvAssignRoles(bag, allHuman, { rotation: true })[0] !== 'sweetheart') avoid++; }
    finally { unseedGame(); }
  }
  assert.ok(avoid >= 24, `有身份轮换历史时 30 次里 ${avoid} 次避开上一局的身份`);
});

test('人味裁定：静态假信息保持前后一致，连续被操纵的玩家偶尔得到喘息', () => {
  const room = stRoom(7);
  room.day = 2;
  const ev = { k: 'empath', nb: [1, 6], n: 0 };
  room.ledger.push({ t: 'info', day: 1, seat: 0, ev, truthful: false, healthy: false, text: '0 名邪恶' });
  const cands = [
    { key: 'repeat', label: '重复 0', truthful: false, evidence: ev },
    { key: 'newfalse', label: '改成 1', truthful: false, evidence: { ...ev, n: 1 } },
    { key: 'true', label: '真实信息', truthful: true, evidence: { ...ev, n: 2 } }
  ];
  rankCandidates(room, cands, { seat: 0, role: 'empath', droisoned: true });
  const byKey = Object.fromEntries(cands.map(c => [c.key, c]));
  assert.ok(byKey.repeat.parts.continuity > 0, '重复同一条静态假答案有一致性加分');
  assert.ok(byKey.repeat.parts.fatigue < 0, '连续假信息有疲劳惩罚');
  assert.equal(byKey.newfalse.parts.continuity, undefined, '不同的假答案没有一致性加分');
  assert.ok(byKey.true.parts.mercy > 0, '给已经吃假信息的人真信息有人味加分');
});

test('开局配板与夜间裁定使用同一个隐藏目标', () => {
  const room = stRoom(7);
  assert.equal(room.phase, 'setup');
  assert.equal(room.setupDraft.target, gameTarget(room), '配板目标包含本局隐藏偏移，不是入夜才突然换一个目标');
});

test('对局记录 v3 带剧本字段，并按剧本记录胜率特征', () => {
  const { room } = playGame({ players: 7, mode: 'balanced', edition: 'snv', gameSeed: 'v3-record' });
  const rec = buildGameRecord(room);
  assert.equal(rec.v, 3);
  assert.equal(rec.edition, 'snv');
  assert.deepEqual(rec.features, SNV_WIN_FEATURES);
  assert.ok(rec.forecasts.length >= 1);
  for (const f of rec.forecasts) if (f.x) assert.equal(f.x.length, SNV_WIN_FEATURES.length);
});

test('人味裁定：违反疯狂的处决带有规则威慑权重', () => {
  const room = stRoom(7);
  room.day = 2;
  const cands = [
    { key: 'exec', label: '处决', truthful: true, kills: [1] },
    { key: 'spare', label: '不处决', truthful: true }
  ];
  rankCandidates(room, cands, { kind: 'madness', seat: 1, highLeverage: true });
  assert.ok(cands[0].parts.rule > 0, '处决候选包含规则威慑项');
  assert.equal(cands[1].parts.rule, undefined, '放过候选没有威慑加分');
});
