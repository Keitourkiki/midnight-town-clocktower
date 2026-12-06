// 公屏/私密日志与说书人记录。

import { clockNow } from '../core/clock.mjs';
import { randomCode } from './random.mjs';

function nowTime() {
  const d = new Date(clockNow());
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function addLog(room, text, opts = {}) {
  room.logs.push({
    id: randomCode(10),
    at: clockNow(),
    day: room.day || 0,
    phase: room.phase,
    text: String(text).slice(0, 350),
    kind: opts.kind || (opts.seat != null ? 'private' : 'system'),
    seat: opts.seat ?? null,
    fromSeat: opts.fromSeat ?? null,
    toSeat: opts.toSeat ?? null,
    fromToken: opts.fromToken || null,
    toToken: opts.toToken || null,
    senderName: opts.senderName || null,
    time: nowTime()
  });
  if (room.logs.length > 260) {
    room.logs = room.logs.slice(-260);
  }
  room.updatedAt = clockNow();
}

export function pushStLog(room, entry) {
  room.stLog.push({ day: room.day || 0, phase: room.phase, ...entry });
  if (room.stLog.length > 200) room.stLog = room.stLog.slice(-200);
}
