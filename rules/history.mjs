// 玩家历史与对局记录：身份轮换参考、实时局势记录、终局记录与问卷。

import { currentFeatures } from '../ai/evaluate.mjs';
import { analyzeRoom } from '../ai/policy.mjs';
import { winFeaturesOf } from '../ai/winmodel.mjs';
import { clockNow } from '../core/clock.mjs';
import { KNOWLEDGE } from '../editions/tb/knowledge.mjs';
import { editionOf, roleAlign, roleDef, roleTeam } from './registry.mjs';
import { redHerringSeat } from './reminders.mjs';
import { findSeatByToken, isStorytellerToken } from './room.mjs';
import { alignOf } from './seats.mjs';
import { getBaseSetup } from './setup-counts.mjs';

// ───────────────────────── 开局：配板与发身份 ─────────────────────────

// 有长期档案号时按档案统计（服务端会跨房间累积），否则退回本次会话令牌。
export const historyKey = (room, i) => {
  const s = room.seats[i];
  if (s.occupantType === 'human' && s.profileId) return `pf_${s.profileId}`;
  return s.playerToken || `seat_${i}`;
};

export function seatInfoOf(room) {
  return room.seats.map((s, i) => ({ human: s.occupantType === 'human', hist: room.playerHistory?.[historyKey(room, i)] || null }));
}

// 客户端只能上传自己的历史记录，数值做范围校验；服务端已有档案时以服务端为准。
export function mergeClientHistory(room, clientHistory, playerToken) {
  room.playerHistory = room.playerHistory || {};
  const v = clientHistory && typeof clientHistory === 'object' ? clientHistory[playerToken] : null;
  const seat = findSeatByToken(room, playerToken);
  const key = seat !== -1 ? historyKey(room, seat) : playerToken;
  if (!playerToken || !v || typeof v !== 'object' || room.playerHistory[key]) return;
  const num = x => Math.max(0, Math.min(999, Math.floor(Number(x) || 0)));
  const roles = {};
  for (const [r, c] of Object.entries(v.roles || {})) if (roleDef(r)) roles[r] = num(c);
  const games = num(v.games);
  room.playerHistory[key] = {
    roles,
    lastRole: roleDef(v.lastRole) ? v.lastRole : null,
    lastAlign: v.lastAlign === 'good' || v.lastAlign === 'evil' ? v.lastAlign : null,
    alignStreak: num(v.alignStreak),
    games,
    wins: Math.min(num(v.wins), games)
  };
}

export function recordAssignmentHistory(room) {
  room.playerHistory = room.playerHistory || {};
  room.seats.forEach((s, i) => {
    const key = historyKey(room, i);
    const role = room.setupRoles?.[i] || s.role;
    const align = roleAlign(role) || 'good';
    const h = room.playerHistory[key] || (room.playerHistory[key] = { roles: {}, lastRole: null, lastAlign: null, alignStreak: 0, games: 0, wins: 0 });
    h.roles = h.roles || {};
    h.roles[role] = (h.roles[role] || 0) + 1;
    h.alignStreak = h.lastAlign === align ? (h.alignStreak || 1) + 1 : 1;
    h.lastRole = role;
    h.lastAlign = align;
  });
}

export function recordResults(room) {
  const winAlign = String(room.winner || '').includes('邪恶') ? 'evil' : 'good';
  room.seats.forEach((s, i) => {
    if (s.occupantType !== 'human') return;
    const h = room.playerHistory?.[historyKey(room, i)];
    if (!h) return;
    h.games = (h.games || 0) + 1;
    if (alignOf(room, i) === winAlign) h.wins = (h.wins || 0) + 1;
  });
}

// 每天开始与结束时记录一次实时局势估算与特征，供真实数据校准。
export function recordForecast(room, when) {
  if (!room.seats.some(s => s.role)) return;
  const a = analyzeRoom(room);
  const f = currentFeatures(room);
  room.forecasts.push({ day: room.day, when, p: a?.pGood ?? null, x: f.x ? f.x.map(v => Math.round(v * 1000) / 1000) : null });
}

/** 去掉所有「昵称」：记录与发给大模型的文本里只保留座位号。 */
export function scrubNames(value) {
  if (typeof value === 'string') return value.replace(/「[^」]*」/g, '');
  if (Array.isArray(value)) return value.map(scrubNames);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubNames(v)]));
  return value;
}

/** 当前配板是否符合官方配比（说书人手动改出的非标准配板不参与角色强度校准）。 */
export function isStandardSetup(roles, room = null) {
  const custom = room && editionOf(room).isStandardSetup;
  if (custom) return custom(roles);
  const N = roles.length;
  const base = getBaseSetup(N);
  const std = roles.includes('baron') ? { ...base, townsfolk: base.townsfolk - 2, outsider: base.outsider + 2 } : base;
  const count = team => roles.filter(r => roleTeam(r) === team).length;
  return count('townsfolk') === std.townsfolk && count('outsider') === Math.min(4, std.outsider) && count('minion') === std.minion && count('demon') === 1;
}

/**
 * 一局结束后的结构化记录（不含令牌与玩家昵称）。服务端负责追加到 .data/records/*.jsonl，
 * 并把 seats[].profileId 替换成不可逆的匿名编号。
 */
export function buildGameRecord(room) {
  const winAlign = String(room.winner || '').includes('邪恶') ? 'evil' : 'good';
  const roles = room.setupRoles || room.seats.map(s => s.role);
  // 结束时间取终局那一刻（checkWin 记下的 endedAt）；旧存档没有这个字段时退回当前时间。
  const endTs = room.endedAt || clockNow();
  return scrubNames({
    type: 'game',
    v: 3,
    id: room.recordId,
    edition: room.edition || 'tb',
    startedAt: room.startedAt ? new Date(room.startedAt).toISOString() : null,
    endedAt: new Date(endTs).toISOString(),
    durationMin: room.startedAt ? Math.round((endTs - room.startedAt) / 6000) / 10 : null,
    knowledge: KNOWLEDGE.version,
    features: winFeaturesOf(room),
    players: room.seats.length,
    humans: room.seats.filter(s => s.occupantType === 'human').length,
    config: room.stConfig,
    targetJitter: room.stTargetJitter ?? 0,
    humanStoryteller: Boolean(room.storyteller),
    advisor: room.advisor || null,
    presetLocks: room.presetLocks || 0,
    standardSetup: isStandardSetup(roles, room),
    seats: room.seats.map((s, i) => ({
      seat: i,
      human: s.occupantType === 'human',
      profileId: s.occupantType === 'human' ? s.profileId || null : null,
      role: roles[i],
      finalRole: s.role,
      drunkAs: s.drunkAs || null,
      align: roleAlign(roles[i]),
      alive: s.alive
    })),
    setup: {
      roles,
      redHerring: redHerringSeat(room),
      bluffKeys: room.bluffKeys,
      ...(room.setupSummary || {})
    },
    ledger: room.ledger,
    decisions: room.stLog,
    forecasts: room.forecasts,
    outcome: { winner: room.winner, winAlign, days: room.day }
  });
}

// 终局问卷。玩家亮完身份后对"哪方占优"的判断会被胜负污染，所以玩家主要回答体验类问题：
//   suspense 悬念：0 很早看穿 / 1 中盘分晓 / 2 胶着到最后
//   agency   能动感：0 没有 / 1 有一点 / 2 我的选择影响了结局
//   natural  我收到的信息：0 一眼看出不对劲 / 1 略怪 / 2 自然（没收到信息可不答）
//   shared   我在线下分享自己的信息：0 没分享 / 1 只告诉少数人 / 2 公开说过
//   fun 1–5；balance −2…2（邪恶明显占优…善良明显占优，主要请说书人回答，玩家可选）
const FEEDBACK_FIELDS = { suspense: [0, 2], agency: [0, 2], natural: [0, 2], shared: [0, 2], fun: [1, 5], balance: [-2, 2] };

export function submitFeedbackState(room, body) {
  const { playerToken } = body;
  if (room.phase !== 'end' || !room.recordId) throw new Error('对局结束后才能评价');
  const isSt = isStorytellerToken(room, playerToken);
  const seat = findSeatByToken(room, playerToken);
  if (!isSt && seat === -1) throw new Error('只有本局玩家或说书人可以评价');
  const key = isSt ? 'st' : `s${seat}`;
  const entry = { ...(room.feedback[key] || {}) };
  let any = false;
  for (const [f, [lo, hi]] of Object.entries(FEEDBACK_FIELDS)) {
    if (body[f] == null || body[f] === '') continue;
    const v = Math.round(Number(body[f]));
    if (!(v >= lo && v <= hi)) throw new Error('评价选项无效');
    entry[f] = v;
    any = true;
  }
  if (!any) throw new Error('请至少选择一项评价');
  Object.assign(entry, {
    seat: isSt ? null : seat,
    storyteller: isSt,
    align: isSt ? null : roleAlign(room.setupRoles?.[seat] || room.seats[seat].role),
    at: clockNow()
  });
  room.feedback[key] = entry;
  room.updatedAt = clockNow();
}
