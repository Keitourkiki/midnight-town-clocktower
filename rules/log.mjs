// 公屏/私密日志与说书人记录。

import { clockNow } from '../core/clock.mjs';
import { cueFromText } from './cues.mjs';
import { randomCode } from './random.mjs';

function nowTime() {
  const d = new Date(clockNow());
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** opts.cue 为过场动画标记（见 rules/cues.mjs）；不给时由文字推出。 */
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
    cue: opts.cue !== undefined ? opts.cue : cueFromText(clean, kind),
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
