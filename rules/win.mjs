// 胜负判定。

import { clockNow } from '../core/clock.mjs';
import { recordAssignmentHistory, recordResults } from './history.mjs';
import { addLog } from './log.mjs';
import { randomCode } from './random.mjs';
import { editionOf, roleTeam } from './registry.mjs';
import { buildGameReview } from './review.mjs';
import { getTrueRoleDisplayName } from './seats.mjs';

export function checkWin(room) {
  if (room.phase === 'end') return true;
  const impAlive = room.seats.some(s => s.alive && roleTeam(s.role) === 'demon');
  const aliveCount = room.seats.filter(s => s.alive).length;

  // 剧本可以阻止善良获胜（镜像双子：双子都存活时善良无法获胜）。
  if (!impAlive && !room.winner && !editionOf(room).blocksGoodWin?.(room)) {
    room.winner = '善良阵营获胜（恶魔已伏诛）';
  } else if (aliveCount <= 2 && impAlive && !room.winner) {
    room.winner = '邪恶阵营获胜（恶魔屠城）';
  }

  if (room.winner) {
    room.phase = 'end';
    room.night = null;
    room.stPending = null;
    room.voteState = null;
    room.recordId = room.recordId || randomCode(12);
    recordAssignmentHistory(room);
    recordResults(room);
    const revealSummary = room.seats
      .map((s, i) => `${i + 1}号「${s.name}」:${getTrueRoleDisplayName(s)}`)
      .join(' ｜ ');
    addLog(room, `🏆 终局揭晓：【${room.winner}】！全员真实身份：${revealSummary}`, { cue: 'end' });
    room.review = buildGameReview(room);
    room.updatedAt = clockNow();
    return true;
  }
  return false;
}
