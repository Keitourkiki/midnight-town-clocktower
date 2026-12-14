// 剧本登记表：暗流涌动迁移到登记表后，角色信息、夜晚顺序与每晚目标数与 v1 的硬编码完全一致。
import test from 'node:test';
import assert from 'node:assert/strict';
import { ROLES, ROLE_GROUPS, roleTeam, roleAlign, roleName, setRandomStreams, seededRandom, setClock } from '../core.mjs';
import {
  getNightRequiredCount, roleDef, editionOf, scriptRoles, scriptGroups, DEFAULT_EDITION, createRoomState,
  allEditions, applyAction, sanitizeRoomForViewer, nightChoiceFor, hasAbility, nextTimerAt, runTimers
} from '../engine.mjs';
import { ensureCloudKeys, createCloudSnapshot, decodeCloudSnapshotForViewer, cloudCryptoAvailable } from '../cloud.mjs';
import { nightOrder, roleKeyByName } from '../rules/registry.mjs';

// v1 engine.mjs 里的写法，原样抄在这里作为对照。P2 唯一有意的改动：守鸦人改为官方流程（夜里死亡后被唤醒再选），
// 夜晚行动阶段不再预选目标。
const V1_FIRST = ['poisoner', 'washerwoman', 'librarian', 'investigator', 'chef', 'empath', 'fortune', 'butler', 'spy'];
const V1_OTHER = ['poisoner', 'monk', 'imp', 'ravenkeeper', 'empath', 'fortune', 'undertaker', 'butler', 'spy'];
function v1Required(role, day) {
  if (role === 'fortune') return 2;
  if (role === 'poisoner') return 1;
  if (role === 'butler') return 1;
  if (role === 'monk' && day >= 2) return 1;
  if (role === 'imp' && day >= 2) return 1;
  return 0;
}

test('登记表：暗流涌动的夜晚顺序、每晚目标数与 v1 一致（守鸦人除外）', () => {
  const room = createRoomState({ code: 'REG001', hostName: 'h', hostToken: 'p_reg_host', seatCount: 7 });
  assert.equal(room.edition, DEFAULT_EDITION);
  assert.deepEqual(nightOrder({ ...room, day: 1 }), V1_FIRST);
  for (const day of [2, 3, 7]) assert.deepEqual(nightOrder({ ...room, day }), V1_OTHER);
  for (const role of Object.keys(ROLES)) for (const day of [1, 2, 5]) {
    assert.equal(getNightRequiredCount(role, day), v1Required(role, day), `${role} 第 ${day} 夜`);
  }
  assert.equal(getNightRequiredCount('unknown', 2), 0);
});

test('登记表：角色信息与 ROLES / ROLE_GROUPS 一致，房间剧本缺省为暗流涌动', () => {
  for (const [team, keys] of Object.entries(ROLE_GROUPS)) {
    for (const k of keys) {
      const [name, teamName, ability, icon, align] = ROLES[k];
      assert.deepEqual(
        { key: k, edition: 'tb', team, name, teamName, ability, icon, align },
        (({ night, ...rest }) => rest)(roleDef(k))
      );
      assert.equal(roleTeam(k), team);
      assert.equal(roleAlign(k), align);
      assert.equal(roleName(k), name);
    }
  }
  assert.equal(roleDef('nobody'), null);
  assert.equal(roleName('nobody'), '未知');
  assert.equal(editionOf({}).id, 'tb');
  assert.equal(editionOf({ edition: 'unknown' }).id, 'tb');
  assert.equal(scriptRoles({}), ROLES);
  assert.equal(scriptGroups({}), ROLE_GROUPS);
});

test('登记表：暗流涌动的证据种类都已登记（"没有外来者"与任何世界相容，不登记）', async () => {
  const { infoEvidence, publicEvidence } = await import('../rules/registry.mjs');
  for (const k of ['pair_tf', 'pair_out', 'pair_min', 'chef', 'empath', 'ft', 'reveal']) assert.equal(typeof infoEvidence(k)?.holds, 'function', k);
  assert.equal(infoEvidence('no_out'), null);
  assert.equal(infoEvidence('ft').timed, true);
  for (const k of ['nightdeath', 'slayer_miss', 'virgin']) assert.equal(typeof publicEvidence(k), 'function', k);
  assert.equal(publicEvidence('unknown'), null);
});
// ───────────────────────── 全剧本通用契约（每个已登记的剧本都要满足；新剧本接入时自动覆盖） ─────────────────────────

const C_ST = 'p_contract_st';
const cTok = i => `p_contract_${i}`;
const C_SPECTATOR = 'p_contract_spectator';
const isEmpty = v => v == null || v === false || v === 0 || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);

/** 所有还没行动的真人提交夜间行动：今夜不用选或可以不选的不选，其余选前几名合法的其他玩家（角色选池里的第一个）。 */
function contractNight(room) {
  for (const s of room.seats) {
    if (room.phase !== 'night' || room.night) break;
    if (s.occupantType !== 'human' || !hasAbility(s) || s.nightDone) continue;
    const c = nightChoiceFor(room, s.index);
    if (!c || c.optional) { applyAction(room, 'night_action', { targets: [], characters: [] }, s.playerToken); continue; }
    const legal = room.seats.map(x => x.index).filter(x => x !== s.index && !(c.aliveOnly && !room.seats[x].alive));
    applyAction(room, 'night_action', { targets: legal.slice(0, c.players || 0), characters: c.characters ? [c.characters.pool[0]] : [] }, s.playerToken);
  }
}

/** 处理被单独唤醒的玩家与说书人的裁量点（采纳推荐），再把到点的定时事项推进完。 */
function contractSettle(room) {
  for (let guard = 0; guard < 120; guard++) {
    const w = room.night?.wake;
    if (w) {
      const legal = room.seats.map(s => s.index).filter(i => i !== w.seat && !(w.aliveOnly && !room.seats[i].alive) && !(w.exclude || []).includes(i));
      applyAction(room, 'night_wake', { targets: w.optional ? [] : legal.slice(0, w.count) }, room.seats[w.seat].playerToken);
      continue;
    }
    if (room.stPending) { applyAction(room, 'st_decide', { pendingId: room.stPending.id, key: room.stPending.recommended }, C_ST); continue; }
    const at = nextTimerAt(room);
    if (at == null) return;
    const t = Math.max(at, Date.now());
    setClock(() => t);
    try { if (!runTimers(room)) return; } finally { setClock(null); }
  }
  throw new Error('裁量点或定时事项没有处理完');
}

/** 说书人确认 AI 配板后开局，停在首夜行动前。 */
function contractStart(room) {
  applyAction(room, 'start', {}, cTok(0));
  assert.equal(room.phase, 'setup');
  applyAction(room, 'st_setup', { op: 'confirm' }, C_ST);
  assert.equal(room.phase, 'night');
}

/** 服务端视图与云快照解码的关键字段一致；非说书人在终局前看不到别人的身份、阵营与私密信息。 */
async function contractViews(room, where) {
  const snap = await createCloudSnapshot(room);
  const tokens = [...room.seats.map(s => s.playerToken), C_ST, C_SPECTATOR];
  const pickSeat = s => ({ index: s.index, alive: s.alive, role: s.role, roleName: s.roleName, roleAlign: s.roleAlign, nightTargets: s.nightTargets || [] });
  const pick = v => ({
    phase: v.phase, day: v.day, seats: v.seats.map(pickSeat),
    viewer: { seat: v.viewer.seat, isHost: v.viewer.isHost, isStoryteller: v.viewer.isStoryteller, align: v.viewer.align ?? null, ability: v.viewer.ability ?? null, keepsAbility: Boolean(v.viewer.keepsAbility) },
    grimoire: Boolean(v.grimoire), storytellerView: Boolean(v.storytellerView)
  });
  for (const t of tokens) {
    const a = sanitizeRoomForViewer(room, t);
    const b = await decodeCloudSnapshotForViewer(snap, t);
    assert.deepEqual(pick(b), pick(a), `${where} · 视角 ${t}：云快照与服务端视图不一致`);
    if (t === C_ST || room.phase === 'end') continue;
    for (const v of [a, b]) {
      assert.equal(v.grimoire, null, `${where} · ${t} 看到了魔典`);
      assert.equal(v.storytellerView, null);
      for (const s of v.seats) {
        if (s.index === v.viewer.seat) continue;
        assert.deepEqual([s.role, s.roleName, s.roleAlign], [null, null, null], `${where} · ${t} 看到了 ${s.index} 号的身份`);
      }
      for (const l of v.logs) if (l.kind === 'private') assert.equal(l.seat, v.viewer.seat, `${where} · ${t} 看到了别人的私密信息`);
    }
  }
}

/** 开新局后：座位与房间上不该有上一局留下的非空字段（只认第一局开局时就存在的字段），已知的单局字段回到初始值。 */
function contractNoResidue(room, fresh, where) {
  for (const s of room.seats) {
    for (const [k, v] of Object.entries(s)) if (!fresh.seat.has(k)) assert.ok(isEmpty(v), `${where}：${s.index} 号座位留着上一局的 ${k}=${JSON.stringify(v)}`);
    assert.equal(s.artistFreeFails, 0, `${where}：艺术家自由提问退回次数未重置`);
    assert.deepEqual([s.ability ?? null, Boolean(s.keepsAbility), s.juggle ?? null, s.savantDay ?? null, s.nightRole ?? null], [null, false, null, null, null], `${where}：${s.index} 号`);
  }
  for (const [k, v] of Object.entries(room)) if (!fresh.room.has(k) && !CROSS_GAME_KEYS.has(k)) assert.ok(isEmpty(v), `${where}：房间留着上一局的 ${k}`);
  assert.deepEqual(
    [room.winner, room.review, room.endedAt, room.recordWritten, room.onTheBlock, room.voteState, room.klutzPending ?? null, room.barberPending ?? null, room.pendingBotVotes ?? null, room.decisionQueue, room.llmTasks],
    [null, null, null, false, null, null, null, null, null, [], []],
    `${where}：房间的单局字段`
  );
}
// 有意跨局保留的房间字段：玩家历史（身份轮换、胜场）。
const CROSS_GAME_KEYS = new Set(['playerHistory']);
// 每个种子是一局 AI 配板的 7–10 人局（7 人局没有外来者）：种子与人数多一些，才更可能碰到酒鬼、首夜换身份这类视角差异。
const CONTRACT_SEEDS = 8;

test('登记表：黯月初升排在两个已有剧本之后，按编号能取回同一份定义', () => {
  const editions = allEditions();
  assert.deepEqual(editions.slice(0, 3).map(ed => ed.id), ['tb', 'snv', 'bmr']);
  assert.equal(editions[2].name, '黯月初升');
  assert.equal(editionOf({ edition: 'bmr' }), editions[2]);
  assert.deepEqual(allEditions({ playableOnly: true }).map(ed => ed.id), ['tb', 'snv', 'bmr']);
});

test('黯月初升：四组按 13/4/4/4 分配，图标互异且阵营与分组一致', () => {
  const { roles, groups } = editionOf({ edition: 'bmr' });
  const counts = { townsfolk: 13, outsider: 4, minion: 4, demon: 4 };
  for (const [team, n] of Object.entries(counts)) {
    assert.equal(groups[team].length, n, team);
    for (const key of groups[team]) {
      assert.equal(roleAlign(key), ['minion', 'demon'].includes(team) ? 'evil' : 'good');
    }
  }
  assert.equal(new Set(Object.values(roles).map(r => r[3])).size, 25);
});

test('登记表：所有剧本的角色键与中文名唯一，角色资料完整且可按名称反查', () => {
  const keys = new Set();
  const names = new Set();
  for (const ed of allEditions()) {
    for (const [key, [name, , ability, icon, align]] of Object.entries(ed.roles)) {
      assert.ok(key.trim() && !keys.has(key), `${ed.id} 角色键无效或重复：${key}`);
      assert.ok(name.trim() && !names.has(name), `${ed.id} 角色名无效或重复：${name}`);
      keys.add(key);
      names.add(name);
      assert.ok(ability.trim() && icon.trim(), `${key} 缺少能力文字或图标`);
      assert.ok(['good', 'evil'].includes(align), `${key} 默认阵营无效`);
      assert.equal(roleKeyByName(name), key);
    }
  }
});

for (const ed of allEditions()) {
  test(`剧本契约（${ed.id}）：角色表、四个阵营分组与新手提示一一对应，每个角色都登记在本剧本下`, () => {
    const roles = Object.keys(ed.roles);
    const grouped = Object.values(ed.groups).flat();
    assert.deepEqual(Object.keys(ed.groups).sort(), ['demon', 'minion', 'outsider', 'townsfolk']);
    assert.equal(new Set(grouped).size, grouped.length, '同一角色不能出现在两个分组');
    assert.deepEqual([...grouped].sort(), [...roles].sort(), '分组与角色表不一致');
    assert.deepEqual(Object.keys(ed.guide?.tips || {}).sort(), [...roles].sort(), '新手提示与角色表不一致');
    for (const [team, keys] of Object.entries(ed.groups)) {
      for (const k of keys) {
        const d = roleDef(k);
        assert.deepEqual([d?.edition, d?.team], [ed.id, team], k);
        assert.ok(d.name && d.ability && d.icon && (d.align === 'good' || d.align === 'evil'), `${k} 的名称、能力、图标、默认阵营`);
      }
    }
  });

  if (ed.preview) {
    test(`剧本契约（${ed.id}）：未开放的剧本不能切换或从存档直接开局`, () => {
      const room = createRoomState({ code: 'REG002', hostName: 'h', hostToken: cTok(0), seatCount: 7 });
      for (const phase of ['lobby', 'end']) {
        room.phase = phase;
        assert.throws(() => applyAction(room, 'set_edition', { edition: ed.id }, cTok(0)), /尚未开放/);
        assert.equal(room.edition, DEFAULT_EDITION);
      }
      room.phase = 'lobby';
      room.edition = ed.id;
      const seats = structuredClone(room.seats);
      assert.throws(() => applyAction(room, 'start', {}, cTok(0)), /尚未开放/);
      assert.equal(room.phase, 'lobby');
      assert.deepEqual(room.seats, seats);
    });
  }

  test(`剧本契约（${ed.id}）：开局、首夜结算中、首日、终局四个时点云快照与服务端视图一致且不越权；同房再开一局（${ed.id === DEFAULT_EDITION ? '' : '再切回暗流涌动，'}JSON 往返）没有残留的单局字段（${CONTRACT_SEEDS} 个种子）`, { skip: !cloudCryptoAvailable() && '当前环境没有 WebCrypto' }, async () => {
    // 预览剧本也跑同一套契约。开关仅在独立测试进程中临时放开，保留上面的大厅限制断言。
    const preview = ed.preview;
    try {
      if (preview) ed.preview = false;
      for (let k = 0; k < CONTRACT_SEEDS; k++) await contractGame(ed, `contract-${ed.id}-${k}`, 7 + (k % 4));
    } finally {
      if (preview) ed.preview = preview;
    }
  });
}

async function contractGame(ed, seed, players) {
  setRandomStreams({ setup: seededRandom(`${seed}:setup`), rule: seededRandom(`${seed}:rule`), misc: seededRandom(`${seed}:misc`), id: seededRandom(`${seed}:id`) });
  try {
    let room = createRoomState({ code: `CT${ed.id.toUpperCase()}`.slice(0, 10), hostName: 'p0', hostToken: cTok(0), fillBots: false, seatCount: players });
    for (let i = 1; i < players; i++) applyAction(room, 'join', { name: `p${i}`, preferredSeat: i }, cTok(i));
    if (ed.id !== DEFAULT_EDITION) applyAction(room, 'set_edition', { edition: ed.id }, cTok(0));
    applyAction(room, 'claim_storyteller', { name: 'ST' }, C_ST);
    room.nightMinMs = 60000; // 结算完停在黎明前，保证"首夜结算中"有一个时点
    await ensureCloudKeys(room);
    contractStart(room);
    const fresh = { seat: new Set(room.seats.flatMap(s => Object.keys(s))), room: new Set(Object.keys(room)) };
    await contractViews(room, '开局');
    contractNight(room);
    assert.ok(room.night, '首夜进入结算');
    await contractViews(room, '首夜结算中');
    contractSettle(room);
    assert.equal(room.phase, 'day');
    await contractViews(room, '首日');
    applyAction(room, 'st_tool', { tool: 'end', align: 'good' }, C_ST);
    assert.equal(room.phase, 'end');
    await contractViews(room, '终局');

    room.seats[0].artistFreeFails = 3;
    room = JSON.parse(JSON.stringify(room)); // 服务端重启
    contractStart(room);
    contractNoResidue(room, fresh, '同房第二局');
    await contractViews(room, '第二局开局');

    if (ed.id !== DEFAULT_EDITION) {
      applyAction(room, 'st_tool', { tool: 'end', align: 'evil' }, C_ST);
      applyAction(room, 'set_edition', { edition: DEFAULT_EDITION }, cTok(0));
      contractStart(room);
      contractNoResidue(room, fresh, '切回暗流涌动');
      for (const t of room.seats.map(s => s.playerToken)) assert.equal(sanitizeRoomForViewer(room, t).edition, undefined, '暗流涌动的视图没有剧本字段');
      await contractViews(room, '暗流涌动开局');
    }
  } finally {
    setRandomStreams(null);
    setClock(null);
  }
}
