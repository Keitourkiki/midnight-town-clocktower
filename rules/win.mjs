// 胜负判定。

import { clockNow } from '../core/clock.mjs';
import { recordAssignmentHistory, recordResults } from './history.mjs';
import { addLog } from './log.mjs';
import { randomCode } from './random.mjs';
import { editionOf, roleTeam } from './registry.mjs';
import { buildGameReview } from './review.mjs';
import { getTrueRoleDisplayName } from './seats.mjs';

/**
 * 终局判词的胜方阵营。判词都以"善良阵营获胜"或"邪恶阵营获胜"开头，括号里的说明可能提到另一方
 * （"邪恶阵营获胜（善良的双子被处决）"、"善良阵营获胜（邪恶的呆瓜选中了邪恶玩家）"），所以按开头判断，
 * 不能看判词里有没有"善良"/"邪恶"。复盘、玩家历史、对局记录、自对局统计都用它。
 */
export function winAlignOf(winner) {
  const s = String(winner || '');
  if (s.startsWith('善良')) return 'good';
  if (s.startsWith('邪恶')) return 'evil';
  return s.includes('邪恶') ? 'evil' : 'good';
}

export function checkWin(room) {
  if (room.phase === 'end') return true;
  const impAlive = room.seats.some(s => s.alive && roleTeam(s.role) === 'demon');
  const aliveCount = room.seats.filter(s => s.alive).length;

  // 剧本可以阻止善良获胜（镜像双子：双子都存活时善良无法获胜）。这时只剩两人存活，同样是邪恶获胜（官方规则："If just two players are left alive, evil wins."）。
  const blocked = !impAlive && Boolean(editionOf(room).blocksGoodWin?.(room));
  if (!impAlive && !room.winner && !blocked) {
    if (editionOf(room).onDemonDown?.(room)) return false;
    room.winner = '善良阵营获胜（恶魔已伏诛）';
  } else if (aliveCount <= 2 && (impAlive || blocked) && !room.winner) {
    room.winner = impAlive ? '邪恶阵营获胜（恶魔屠城）' : '邪恶阵营获胜（只剩两名玩家存活）';
  }

  if (room.winner) {
    room.phase = 'end';
    // 终局时刻只记一次：对局记录的结束时间与时长以它为准（服务端重启后补写记录也不会把停机时间算进时长）。
    room.endedAt = room.endedAt || clockNow();
    room.night = null;
    room.stPending = null;
    room.voteState = null;
    room.recordId = room.recordId || randomCode(12);
    recordAssignmentHistory(room);
    recordResults(room);
    const revealSummary = room.seats
      .map((s, i) => `${i + 1}号「${s.name}」:${getTrueRoleDisplayName(s, room)}`)
      .join(' ｜ ');
    addLog(room, `🏆 终局揭晓：【${room.winner}】！全员真实身份：${revealSummary}`, { cue: 'end' });
    room.review = buildGameReview(room);
    room.updatedAt = clockNow();
    return true;
  }
  return false;
}
