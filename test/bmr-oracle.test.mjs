import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBmrRoom } from '../scripts/lib/oracle-bmr.mjs';
import { playGame, seedGame, unseedGame } from '../scripts/simulate.mjs';
import { bmrTestRoom } from './lib/bmr.mjs';
import { applyAction } from '../engine.mjs';

function simulate(seed, opts) {
  seedGame(seed);
  try {
    const { room } = playGame({ edition: 'bmr', ...opts });
    return room;
  } finally { unseedGame(); }
}

test('独立重放 · 四种风格、两种主持、逐人数零违规，覆盖假死复查与声明', t => {
  const seen = new Set();
  let checked = 0;
  for (const storyteller of [false, true]) for (const mode of ['balanced', 'random', 'newbie', 'hard']) {
    for (let players = 5; players <= 15; players++) {
      const seed = ['bmr-replay', players, mode, storyteller].join('-');
      const room = simulate(seed, { storyteller, mode, players });
      const result = checkBmrRoom({ edition: 'bmr', setupRoles: room.setupRoles, ledger: room.ledger, winner: room.winner });
      assert.equal(result.skipped, undefined);
      assert.deepEqual(result.violations, [], seed + ' ' + JSON.stringify(result.violations[0]));
      checked += result.checked;
      const dead = new Set();
      for (const e of room.ledger) {
        seen.add(e.t);
        if (e.t === 'act' && ['shabaloth', 'po', 'pukka', 'zombuul', 'assassin', 'godfather'].includes(e.role)) {
          assert.ok(!e.targets.includes(e.seat), seed + ' 模拟玩家不应随机选中自己');
        }
        if (e.t === 'bmr_revive') dead.delete(e.seat);
        if (e.t === 'death' || e.t === 'bmr_feign') dead.add(e.seat);
        if (e.t === 'nom' && dead.has(e.x)) seen.add('deadNom');
      }
    }
  }
  for (const kind of ['bmr_gossip', 'bmr_moonchild', 'deadNom', 'bmr_feign', 'bmr_revive', 'bmr_goon']) assert.ok(seen.has(kind), kind);
  t.diagnostic('重放 88 局，共核对 ' + checked + ' 项');
});

test('Property 14 · 健康信息逐条篡改分种类统计，并核对遗漏及非法生死、阵营、处决和胜负', t => {
  const counts = new Map();
  const kinds = new Set(['bmr_goon', 'execution', 'death', 'bmr_revive', 'bmr_feign', 'bmr_mastermind_day']);
  for (let j = 0; j < 160; j++) {
    const seed = 'bmr-tamper-' + j;
    const room = simulate(seed, { players: 7 + j % 5, mode: 'random', storyteller: j % 2 === 0 });
    const result = checkBmrRoom(room);
    assert.deepEqual(result.violations, [], seed + ' ' + JSON.stringify(result.violations[0]));
    const ledger = room.ledger;
    const caught = entries => checkBmrRoom({ ...room, ledger: entries }).violations.length > 0;
    for (const k of result.healthyInfo) {
      const e = ledger[k];
      const altered = [...ledger];
      altered[k] = { ...e, truthful: !e.truthful };
      assert.equal(caught(altered), false, '不得依赖候选真假标签');
      altered[k] = { ...e, text: e.text + '（错误）' };
      const row = counts.get(e.role) ?? { total: 0, caught: 0 };
      row.total++;
      if (caught(altered)) row.caught++;
      counts.set(e.role, row);
      if (e.ev) {
        altered[k] = { ...e, ev: { ...e.ev, ...(e.ev.pair ? { count: (e.ev.count + 1) % 3 } : { child: e.seat }) } };
        assert.ok(caught(altered));
      }
    }
    for (const kind of kinds) {
      const k = ledger.findIndex(e => e.t === kind);
      if (k < 0) continue;
      const e = ledger[k];
      const bad = { ...e, seat: -1, align: 'invalid', by: -1, died: !e.died, winner: 'invalid' };
      assert.ok(caught(ledger.map(x => x === e ? bad : x)), kind);
      assert.ok(caught(ledger.filter(x => x !== e)), '漏记 ' + kind);
      kinds.delete(kind);
    }
    assert.ok(checkBmrRoom({ ...room, winner: room.winner.startsWith('善良') ? '邪恶阵营获胜' : '善良阵营获胜' }).violations.length);
  }
  assert.deepEqual(kinds, new Set());
  assert.deepEqual(new Set(counts.keys()), new Set(['grandmother', 'godfather', 'chambermaid']));
  for (const [role, row] of counts) {
    assert.ok(row.caught / row.total >= .95);
    t.diagnostic(role + ' ' + row.caught + '/' + row.total);
  }
});

test('真人魔典改动留有可独立识别的跳过原因', () => {
  for (const tool of ['role', 'poison', 'kill', 'revive']) {
    // 直接准备可复活的座位，避免首日即分胜负时没有机会验证复活工具。
    const room = bmrTestRoom(['sailor', 'fool', 'gossip', 'assassin', 'po']);
    Object.assign(room, { phase: 'day', night: null, storyteller: { name: '主持', playerToken: 'sim_st' } });
    room.seats[0].alive = tool !== 'revive';
    applyAction(room, 'st_tool', { tool, seat: 0, role: 'professor' }, 'sim_st');
    assert.match(checkBmrRoom(room).skipped, /魔典工具/);
  }
});
