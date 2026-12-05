import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomState, applyAction, buildGameRecord, getApparentRole, getNightRequiredCount } from '../engine.mjs';
import { evaluateSetup, roleStrength, WIN_FEATURES } from '../storyteller.mjs';
import { KNOWLEDGE, knowledgeStrength } from '../knowledge.mjs';
import { ROLE_GROUPS } from '../core.mjs';
import { playGame } from '../scripts/simulate.mjs';

const tok = i => `p_sttest${String(i).padStart(3, '0')}`;
const ST = 'p_storyteller_test';

test('社区经验：按人数分段的角色强度线性插值', () => {
  assert.equal(knowledgeStrength('fortune', 5).value, 6.5);
  assert.equal(knowledgeStrength('fortune', 13).value, 5.5);
  assert.equal(knowledgeStrength('fortune', 15).value, 5.5);
  const mid = knowledgeStrength('slayer', 6).value;
  assert.ok(mid < 6 && mid > 5.5);
  // 单个数值时外来者随人数放大
  assert.ok(Math.abs(roleStrength('drunk', 5)) > Math.abs(roleStrength('drunk', 13)));
});

test('社区经验：角色组合修正会计入配板评估', () => {
  const base = ['imp', 'poisoner', 'washerwoman', 'chef', 'monk', 'soldier', 'mayor'];
  const withFt = ['imp', 'poisoner', 'washerwoman', 'chef', 'monk', 'soldier', 'fortune'];
  const syn = KNOWLEDGE.synergy.find(s => s.roles.includes('poisoner') && s.roles.includes('fortune'));
  const a = evaluateSetup({ roles: base });
  const b = evaluateSetup({ roles: withFt });
  const strengthOnly = roleStrength('fortune', 7) - roleStrength('mayor', 7);
  // 去掉边际递减的影响后，差值里应包含组合修正（负数）
  assert.ok(b.good - a.good < strengthOnly, '投毒者+占卜师 的负向修正生效');
  assert.ok(syn.value < 0);
});

function stRoom(players, code = 'STTEST') {
  const room = createRoomState({ code, hostName: 'p0', hostToken: tok(0), fillBots: false, seatCount: players });
  for (let i = 1; i < players; i++) applyAction(room, 'join', { name: `p${i}`, preferredSeat: i }, tok(i));
  applyAction(room, 'claim_storyteller', { name: 'ST' }, ST);
  return room;
}

function finishNightActions(room) {
  for (const s of room.seats) {
    if (!s.alive || s.nightDone || room.phase !== 'night' || room.night) continue;
    const need = getNightRequiredCount(getApparentRole(s), room.day);
    applyAction(room, 'night_action', { targets: room.seats.map(x => x.index).filter(x => x !== s.index).slice(0, need) }, tok(s.index));
  }
}

test('醉酒玩家的假信息提供"掩护世界"一致的选项，且跨夜沿用同一套掩护世界', () => {
  const room = stRoom(8);
  applyAction(room, 'start', {}, tok(0));
  const d = room.setupDraft;
  // 0 号位设为酒鬼（以为自己是共情者），其余座位重新排布并保持角色唯一
  const others = [...ROLE_GROUPS.townsfolk.filter(r => r !== 'empath').slice(0, 5), 'poisoner', 'imp'];
  applyAction(room, 'st_setup', { op: 'update', roles: ['drunk', ...others], drunkAs: 'empath', redHerring: 1, bluffKeys: d.bluffKeys }, ST);
  applyAction(room, 'st_setup', { op: 'confirm' }, ST);
  assert.equal(room.seats[0].drunkAs, 'empath');

  const seen = [];
  for (let night = 0; night < 2 && room.phase !== 'end'; night++) {
    finishNightActions(room);
    let guard = 0;
    while (room.stPending && guard++ < 20) {
      const p = room.stPending;
      if (p.seat === 0) {
        const cover = p.candidates.filter(c => c.cover);
        assert.equal(cover.length, 1, '恰好一个与掩护世界一致的数字');
        for (const c of p.candidates) {
          assert.ok(typeof c.surprise === 'number' && c.surprise >= 0);
          if (c.truthful) assert.equal(c.surprise, 0, '真信息不计意外程度');
        }
        seen.push(structuredClone(room.coverWorld));
        applyAction(room, 'st_decide', { pendingId: p.id, key: cover[0].key }, ST);
      } else {
        applyAction(room, 'st_decide', { pendingId: p.id, key: p.recommended }, ST);
      }
    }
    if (room.phase === 'day') applyAction(room, 'advance', {}, ST);
  }
  assert.ok(seen.length >= 1);
  if (seen.length === 2 && room.seats[seen[0].demon].alive) assert.deepEqual(seen[0], seen[1], '掩护世界跨夜保持不变');
  const info = room.ledger.filter(e => e.t === 'info' && e.seat === 0);
  assert.ok(info.every(e => e.cover === true && e.healthy === false && typeof e.text === 'string'));
});

test('对局记录包含配板、信息账本、每日预测特征与结果；终局可提交评价', () => {
  const { room } = playGame({ players: 9, mode: 'balanced' });
  const rec = buildGameRecord(room);
  assert.equal(rec.type, 'game');
  assert.ok(rec.id && rec.id === room.recordId);
  assert.equal(rec.seats.length, 9);
  assert.ok(rec.setup.roles.length === 9 && rec.setup.pGood > 0);
  assert.ok(rec.forecasts.length >= 1);
  for (const f of rec.forecasts) if (f.x) assert.equal(f.x.length, WIN_FEATURES.length);
  assert.ok(['good', 'evil'].includes(rec.outcome.winAlign));
  assert.ok(!JSON.stringify(rec).includes('sim_'), '记录里不含令牌');

  applyAction(room, 'feedback', { balance: 1, fun: 4 }, 'sim_3');
  assert.deepEqual([room.feedback.s3.balance, room.feedback.s3.fun], [1, 4]);
  assert.throws(() => applyAction(room, 'feedback', { balance: 9 }, 'sim_3'), /评价选项无效/);
  assert.throws(() => applyAction(room, 'feedback', {}, 'sim_3'), /至少选择一项/);
  applyAction(room, 'feedback', { suspense: 2, agency: 1, natural: 2, shared: 0 }, 'sim_3');
  assert.equal(room.feedback.s3.fun, 4, '分题提交时保留之前的答案');
  assert.equal(room.feedback.s3.suspense, 2);
  assert.throws(() => applyAction(room, 'feedback', { balance: 0 }, 'stranger'), /本局玩家/);
});
