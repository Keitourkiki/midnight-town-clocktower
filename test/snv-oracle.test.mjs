// 梦殒春宵的独立合法性检查（scripts/lib/oracle-snv.mjs）：① 自对局（AI 说书人与真人说书人、5–15 人）零违规、没有卡死；
// ② 检查器本身的灵敏度：把账本里合法的记录改成不合法（信息内容、健康标记、角色变化、死亡、疯狂处决、胜负、涡流日的处决），它要报出来。
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSnvRoom } from '../scripts/lib/oracle-snv.mjs';
import { playGame, seedGame, unseedGame, warmSetupBaselines } from '../scripts/simulate.mjs';
import { roleTeam } from '../core.mjs';
import { snvRoom, cleanup, dawn, execute } from './lib/snv.mjs';

function simRooms(n, prefix, { storyteller = false } = {}) {
  warmSetupBaselines();
  const rooms = [];
  let stalls = 0;
  for (let g = 0; g < n; g++) {
    seedGame(`${prefix}:${g}`);
    try {
      rooms.push(playGame({ players: 5 + (g % 11), mode: ['balanced', 'random', 'newbie', 'hard'][g % 4], edition: 'snv', storyteller }).room);
    } catch (e) {
      if (!e.stalled) throw e;
      stalls++;
    } finally {
      unseedGame();
    }
  }
  return { rooms, stalls };
}

const AI = simRooms(132, 'snv-oracle-ai');
const HUMAN = simRooms(44, 'snv-oracle-st', { storyteller: true });

test('麻脸巫婆造出哲学家选过的呆瓜，理发师交换后账本与独立检查一致', () => {
  seedGame('m17holdout:15:445');
  try {
    const { room } = playGame({ players: 15, mode: 'balanced', edition: 'snv', intensity: 0.7 });
    const audit = checkSnvRoom(room);
    assert.equal(audit.skipped, null);
    assert.deepEqual(audit.violations, []);
    const pick = room.ledger.findIndex(e => e.t === 'klutz' && e.seat === 3 && e.x === 1);
    assert.ok(pick >= 0);
    assert.doesNotMatch(room.winner, /呆瓜/);
    const wrong = { ...room, ledger: room.ledger.slice(0, pick + 1), winner: '善良阵营获胜（邪恶的呆瓜选中了邪恶玩家）' };
    assert.ok(checkSnvRoom(wrong).violations.some(v => v.kind === 'win'), '醉酒的呆瓜不能触发胜负');
  } finally {
    unseedGame();
  }
});

test('自对局零违规：AI 说书人与真人说书人（全部采纳推荐）、5–15 人、四种风格；卡死局不超过 1%', () => {
  let checked = 0;
  const stalls = AI.stalls + HUMAN.stalls;
  assert.ok(stalls <= Math.floor(0.01 * (132 + 44)), `卡死 ${stalls} 局`);
  for (const { rooms } of [AI, HUMAN]) {
    for (const room of rooms) {
      const a = checkSnvRoom(room);
      assert.equal(a.skipped, null);
      checked += a.checked;
      assert.deepEqual(a.violations, [], `${room.seats.length} 人局 ${room.setupRoles.join(',')}：${JSON.stringify(a.violations.slice(0, 2))}`);
    }
  }
  assert.ok(checked > 800, `只核对了 ${checked} 条信息`);
});

// ── 灵敏度：把一条健康、真实的信息改成与魔典不符 ──
const MUTATE = {
  clock: (ev, room) => { ev.n = ev.n + 1 <= Math.floor(room.seats.length / 2) ? ev.n + 1 : ev.n - 1; },
  // 真实角色是原来两个之一：两个都换成别的（善良换善良、邪恶换邪恶），就都不是他的角色了。
  dream: ev => {
    ev.good = ['clockmaker', 'oracle'].find(r => r !== ev.good);
    ev.evil = ['witch', 'pithag'].find(r => r !== ev.evil);
  },
  math: (ev, room) => { ev.n = room.seats.length + 1; },
  flower: ev => { ev.yes = !ev.yes; },
  crier: ev => { ev.yes = !ev.yes; },
  oracle: ev => { ev.n += 1; },
  same: ev => { ev.yes = !ev.yes; },
  juggle: ev => { ev.n = ev.n + 1 <= ev.guesses.length ? ev.n + 1 : ev.n - 1; },
  artist: ev => { ev.yes = !ev.yes; },
  savant: ev => { ev.b = structuredClone(ev.a); },
  // 健康的贤者：凶手在原来的两人之中；换成另外两人（不含自己）就都不是凶手了。
  sage: (ev, room, e) => {
    const others = room.seats.map(s => s.index).filter(i => i !== ev.a && i !== ev.b && i !== e.seat);
    [ev.a, ev.b] = others;
  }
};

test('检查器的灵敏度：健康玩家的真实信息被改成与魔典不符时报出违规（每种信息分别统计）', () => {
  const tried = {};
  const caught = {};
  for (const room of [...AI.rooms, ...HUMAN.rooms]) {
    room.ledger.forEach((e, k) => {
      if (e.t !== 'info' || !e.ev || e.custom || e.healthy !== true || e.truthful !== true || !MUTATE[e.ev.k]) return;
      const r = structuredClone(room);
      MUTATE[e.ev.k](r.ledger[k].ev, r, e);
      const a = checkSnvRoom(r);
      if (a.skipped) return;
      tried[e.ev.k] = (tried[e.ev.k] || 0) + 1;
      if (a.violations.length) caught[e.ev.k] = (caught[e.ev.k] || 0) + 1;
    });
  }
  const kinds = Object.keys(tried).filter(k => tried[k] >= 3);
  assert.ok(kinds.length >= 8, `够样本的信息种类太少：${JSON.stringify(tried)}`);
  for (const k of kinds) {
    const rate = (caught[k] || 0) / tried[k];
    // 数学家的真实答案在"可能异常"较多时是一个区间，改成超出人数的数字一定越界；其余种类每一处篡改都必须报出。
    assert.ok(rate >= 0.95, `${k}：篡改 ${tried[k]} 次只报出 ${caught[k] || 0} 次`);
  }
});

function firstRoom(pred) {
  return [...AI.rooms, ...HUMAN.rooms].find(pred);
}

test('检查器的灵敏度：健康标记、无法解释的角色变化、重复死亡、冤枉的疯狂处决、改过的胜负、涡流日不处决，都会报出', () => {
  const v = r => checkSnvRoom(r).violations.map(x => x.kind);

  const h = firstRoom(r => r.ledger.some(e => e.t === 'info' && e.healthy === true && !e.custom));
  const r1 = structuredClone(h);
  r1.ledger.find(e => e.t === 'info' && e.healthy === true && !e.custom).healthy = false;
  assert.ok(v(r1).includes('health'), '健康标记被改');

  const r2 = structuredClone(firstRoom(r => r.ledger.filter(e => e.t === 'phase').length >= 2));
  const at = r2.ledger.findIndex(e => e.t === 'phase');
  r2.ledger.splice(at + 1, 0, { t: 'role', day: r2.ledger[at].day, seat: 0, role: 'sage', align: 'good' });
  assert.ok(v(r2).includes('role'), '凭空出现的角色变化');

  const d = firstRoom(r => r.ledger.some(e => e.t === 'death' && e.cause === 'night'));
  const r3 = structuredClone(d);
  const di = r3.ledger.findIndex(e => e.t === 'death' && e.cause === 'night');
  r3.ledger.splice(di + 1, 0, { ...r3.ledger[di] });
  assert.ok(v(r3).includes('death'), '同一人死了两次');

  // 把一次普通处决标成"违反疯狂"：被处决的人那天没有被要求疯狂。
  const m = firstRoom(r => r.ledger.some(e => e.t === 'death' && e.cause === 'exec' && !e.mad && roleTeam(r.setupRoles[e.seat]) !== 'outsider'
    && !r.ledger.some(x => x.t === 'act' && x.role === 'cerenovus' && x.targets?.[0] === e.seat)));
  const r4 = structuredClone(m);
  r4.ledger.find(e => e.t === 'death' && e.cause === 'exec' && !e.mad && roleTeam(r4.setupRoles[e.seat]) !== 'outsider'
    && !r4.ledger.some(x => x.t === 'act' && x.role === 'cerenovus' && x.targets?.[0] === e.seat)).mad = true;
  assert.ok(v(r4).includes('mad'), '冤枉的疯狂处决');

  const w = firstRoom(r => r.phase === 'end' && /恶魔已伏诛|恶魔屠城/.test(r.winner));
  const r5 = structuredClone(w);
  r5.winner = r5.winner.startsWith('善良') ? '邪恶阵营获胜（恶魔屠城）' : '善良阵营获胜（恶魔已伏诛）';
  assert.ok(v(r5).includes('win'), '改过的胜负');

  // 涡流存活的一天处决了人：删掉这次处决，检查器应当指出"涡流在场、无人被处决，邪恶本应在黄昏获胜"。
  try {
    const x = snvRoom(['clockmaker', 'dreamer', 'vortox', 'witch', 'oracle', 'mathematician', 'seamstress']);
    dawn(x, { 1: [2], 3: [5] });
    execute(x, 6);
    dawn(x, { 2: [0], 1: [2], 3: [5] });
    assert.deepEqual(v(x), [], '原局合法');
    const r6 = structuredClone(x);
    r6.ledger.splice(r6.ledger.findIndex(e => e.t === 'death' && e.cause === 'exec'), 1);
    assert.ok(v(r6).includes('vortox'), '删掉涡流日的处决');
  } finally {
    cleanup();
  }
});
