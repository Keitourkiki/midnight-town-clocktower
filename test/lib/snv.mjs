// 梦殒春宵测试的共用工具：按指定身份开局（真人说书人发牌，可选交给 AI 说书人）、提交夜间行动、处理裁量点、推进阶段。
import assert from 'node:assert/strict';
import { createRoomState, applyAction, nightChoiceFor, nextTimerAt, runTimers, sanitizeRoomForViewer, hasAbility } from '../../engine.mjs';
import { clockNow, setClock, setRandomStreams, seededRandom } from '../../core.mjs';

export const tok = i => `p_snv_${String(i).padStart(3, '0')}`;
export const ST = 'p_snv_storyteller';

/**
 * 开一局梦殒春宵：roles[i] 是 i 号座位的角色。twin 为镜像双子的对立双子座位；bots 列出由 AI 补位的座位；
 * aiSt 为 true 时发完身份真人说书人离席，由 AI 说书人接手（夜里的裁量点自动处理）。seed 固定四条随机流。
 */
export function snvRoom(roles, { twin = null, bluffKeys = [], aiSt = false, code = 'SNVT', bots = [], seed = 'snv-test' } = {}) {
  setRandomStreams({ setup: seededRandom(`${seed}:setup`), rule: seededRandom(`${seed}:rule`), misc: seededRandom(`${seed}:misc`), id: seededRandom(`${seed}:id`) });
  const N = roles.length;
  const room = createRoomState({ code, hostName: 'p0', hostToken: tok(0), fillBots: false, seatCount: N });
  for (let i = 1; i < N; i++) if (!bots.includes(i)) applyAction(room, 'join', { name: `p${i}`, preferredSeat: i }, tok(i));
  applyAction(room, 'set_edition', { edition: 'snv' }, tok(0));
  applyAction(room, 'claim_storyteller', { name: 'ST' }, ST);
  applyAction(room, 'start', {}, tok(0));
  applyAction(room, 'st_setup', { op: 'update', roles, twin, bluffKeys }, ST);
  applyAction(room, 'st_setup', { op: 'confirm' }, ST);
  if (aiSt) applyAction(room, 'claim_storyteller', { leave: true }, ST);
  return room;
}

/** 测试结束时恢复加密随机数与真实时钟。 */
export function cleanup() {
  setRandomStreams(null);
  setClock(null);
}

/** 某座位提交夜间行动：targets 为座位、characters 为角色键。 */
export function act(room, seat, targets = [], characters = []) {
  applyAction(room, 'night_action', { targets, characters }, tok(seat));
}

/**
 * 所有还没行动的真人提交夜间行动：acts[座位] = [目标...] 或 { targets, characters }；
 * 没写的：今夜不需要选择的直接确认，可以不选的不选，其余选前几名合法的其他玩家（角色选池里的第一个）。
 */
export function night(room, acts = {}) {
  assert.equal(room.phase, 'night', '现在不是夜晚');
  for (const s of room.seats) {
    if (room.phase !== 'night' || room.night) break;
    if (s.occupantType !== 'human' || !hasAbility(s) || s.nightDone) continue;
    const a = acts[s.index];
    if (a) {
      const { targets = [], characters = [] } = Array.isArray(a) ? { targets: a } : a;
      act(room, s.index, targets, characters);
      continue;
    }
    const c = nightChoiceFor(room, s.index);
    if (!c || c.optional) { act(room, s.index, []); continue; }
    const legal = room.seats.map(x => x.index).filter(x => x !== s.index && !(c.aliveOnly && !room.seats[x].alive));
    act(room, s.index, legal.slice(0, c.players || 0), c.characters ? [c.characters.pool[0]] : []);
  }
}

/** 挂起裁量点的全部候选（控制台里展示的 + 折叠的）。 */
export const allCands = p => [...(p?.candidates || []), ...(p?.more || [])];

/**
 * 处理所有挂起的裁量点。pick(p, cands) 返回要选的 key（或候选对象）；返回 null/undefined 时选第一个真实的候选（没有就选推荐）。
 * 夜里被单独唤醒的真人由 wake(w) 给出选择（缺省：可以不选的不选，否则选前几名合法玩家）。
 */
export function settle(room, pick = () => null, wake = null) {
  for (let guard = 0; guard < 80; guard++) {
    const w = room.night?.wake;
    if (w) {
      const legal = room.seats.map(s => s.index).filter(i => !(w.notSelf && i === w.seat) && !(w.aliveOnly && !room.seats[i].alive) && !(w.exclude || []).includes(i));
      const t = wake ? wake(w, legal) : w.optional ? [] : legal.filter(i => i !== w.seat).slice(0, w.count);
      applyAction(room, 'night_wake', { targets: t }, tok(w.seat));
      continue;
    }
    const p = room.stPending;
    if (!p) return;
    const cands = allCands(p);
    let k = pick(p, cands);
    if (k && typeof k === 'object') k = k.key;
    if (k == null) k = (cands.find(c => c.truthful) || cands.find(c => c.key === p.recommended) || cands[0]).key;
    applyAction(room, 'st_decide', { pendingId: p.id, key: k }, ST);
  }
  throw new Error('裁量点没有处理完');
}

/** 让到点的定时事项立即发生（假时钟跳到到点时刻）。 */
export function fastForward(room) {
  let moved = false;
  for (let guard = 0; guard < 10; guard++) {
    const at = nextTimerAt(room);
    if (at == null) return moved;
    const t = Math.max(at, clockNow());
    setClock(() => t);
    try {
      if (!runTimers(room)) return moved;
      moved = true;
    } finally {
      setClock(null);
    }
  }
  return moved;
}

/** 走完当前夜晚：提交行动、处理裁量点、跳过最短夜晚。 */
export function dawn(room, acts = {}, pick, wake) {
  night(room, acts);
  for (let k = 0; k < 6 && room.phase === 'night'; k++) {
    settle(room, pick, wake);
    if (room.phase === 'night') fastForward(room);
  }
  if (room.phase !== 'end') assert.equal(room.phase, 'day', `第 ${room.day} 夜没有走到天亮`);
}

/** 能直接推进阶段的人：真人说书人在场时是说书人，否则是房主（0 号）。 */
export const boss = room => (room.storyteller ? ST : tok(0));

/** 结束白天（说书人或房主直接推进）。 */
export function dusk(room, by = boss(room)) {
  applyAction(room, 'advance', {}, by);
}

/** 提名并按 yes 列表投票，然后结束这次投票。 */
export function nominate(room, from, target, yes = []) {
  applyAction(room, 'nominate', { targetSeat: target }, tok(from));
  if (room.phase !== 'vote') return;
  for (const s of room.seats) {
    if (room.phase !== 'vote') break;
    try { applyAction(room, 'vote', { yes: yes.includes(s.index) }, tok(s.index)); } catch {}
  }
  if (room.phase === 'vote') applyAction(room, 'advance', { force: true }, boss(room));
}

/** 处决某人：一人提名，全体存活玩家赞成，然后结束白天。 */
export function execute(room, target, from = null) {
  const by = from ?? room.seats.find(s => s.alive && s.index !== target && !room.nominators.includes(s.index)).index;
  nominate(room, by, target, room.seats.filter(s => s.alive).map(s => s.index));
  assert.equal(room.onTheBlock?.seat, target, `${target} 号没有站上处决台`);
  dusk(room);
}

/** 某座位收到的私密消息（文字）。 */
export const privateOf = (room, seat) => room.logs.filter(l => l.kind === 'private' && l.seat === seat).map(l => l.text);
/** 账本里某种记录。 */
export const ledgerOf = (room, t) => (room.ledger || []).filter(e => e.t === t);
/** 某座位最后一条信息记录。 */
export const lastInfo = (room, seat) => ledgerOf(room, 'info').filter(e => e.seat === seat).at(-1) || null;
/** 某座位的视图。 */
export const viewOf = (room, seat) => sanitizeRoomForViewer(room, seat === 'st' ? ST : tok(seat));

/** 一个裁量点里的所有候选是否都满足 f。 */
export function everyCand(p, f) {
  const cs = allCands(p);
  assert.ok(cs.length, '没有候选');
  return cs.every(f);
}

/** 处理裁量点直到出现标题匹配 re 的那一个（不处理它），返回它；其余按 pick 处理。 */
export function untilPending(room, re, pick = () => null) {
  for (let guard = 0; guard < 80; guard++) {
    const p = room.stPending;
    if (!p) return null;
    if (re.test(p.title)) return p;
    const cands = allCands(p);
    let k = pick(p, cands);
    if (k && typeof k === 'object') k = k.key;
    if (k == null) k = (cands.find(c => c.truthful) || cands[0]).key;
    applyAction(room, 'st_decide', { pendingId: p.id, key: k }, ST);
  }
  return null;
}

/** 选择某个裁量点的候选。 */
export function choose(room, key) {
  applyAction(room, 'st_decide', { pendingId: room.stPending.id, key: typeof key === 'object' ? key.key : key }, ST);
}
