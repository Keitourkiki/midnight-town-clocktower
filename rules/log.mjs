// 公屏/私密日志与说书人记录。

import { clockNow } from '../core/clock.mjs';
import { randomCode } from './random.mjs';

function nowTime() {
  const d = new Date(clockNow());
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** opts.cue 为过场动画标记（取值见 rules/cues.mjs），不给时不播放过场动画。 */
export function addLog(room, text, opts = {}) {
  const clean = String(text).slice(0, 350);
  const kind = opts.kind || (opts.seat != null ? 'private' : 'system');
  room.logs.push({
    id: randomCode(10),
    at: clockNow(),
    day: room.day || 0,
    phase: room.phase,
    text: clean,
    kind,
    cue: opts.cue ?? null,
    seat: opts.seat ?? null,
    fromSeat: opts.fromSeat ?? null,
    toSeat: opts.toSeat ?? null,
    fromToken: opts.fromToken || null,
    toToken: opts.toToken || null,
    senderName: opts.senderName || null,
    time: nowTime()
  });
  trimLogs(room);
  room.updatedAt = clockNow();
}

// 公屏、聊天、私聊、旧局的私密信息合计最多保留 LOG_CAP 条；本局发给玩家的私密信息（身份、夜间信息）整局都不删，
// 否则大局打到后半程，玩家会看不到自己最早拿到的身份和信息（v1 按总数截断，15 人局第 7–9 天就会出现）。
const LOG_CAP = 260;
const LOG_HARD_CAP = 1500;
/** 是否为本局的私密信息（整局保留）。 */
export function isGamePrivateLog(room, l) {
  return l.kind === 'private' && room.startedAt != null && (l.at ?? 0) >= room.startedAt;
}

function trimLogs(room) {
  const others = room.logs.reduce((n, l) => n + (isGamePrivateLog(room, l) ? 0 : 1), 0);
  let drop = others - LOG_CAP;
  if (drop > 0) room.logs = room.logs.filter(l => isGamePrivateLog(room, l) || drop-- <= 0);
  if (room.logs.length > LOG_HARD_CAP) room.logs = room.logs.slice(-LOG_HARD_CAP);
}

export function pushStLog(room, entry) {
  room.stLog.push({ day: room.day || 0, phase: room.phase, ...entry });
  if (room.stLog.length > 200) room.stLog = room.stLog.slice(-200);
}
