import { roleTeam } from '../../rules/registry.mjs';
import { alignOf } from '../../rules/seats.mjs';
import { isHealthy } from '../../rules/status.mjs';
import { bmrDeathAttempt } from './act.mjs';

// checkWin 在最后一个恶魔真正死亡后调用。延长期内不复查主谋的生死或醉毒。
export function bmrOnDemonDown(room) {
  if (room.bmrMastermind) return true;
  const seat = room.lastExecutedSeat;
  if (seat == null || room.seats[seat].alive || roleTeam(room.seats[seat].role) !== 'demon') return false;
  if (!room.ledger.some(e => e.t === 'death' && e.day === room.day && e.seat === seat && e.cause === 'exec')) return false;
  if (!room.seats.some((s, i) => s.role === 'mastermind' && s.alive && isHealthy(room, i))) return false;
  room.bmrMastermind = { day: room.day, extraExecuted: false };
  return true;
}

// endDay 已经把今天的处决写入 lastExecutedSeat。不能用死亡记录替代处决结果。
export function bmrSettleMastermindDay(room) {
  const extension = room.bmrMastermind;
  if (!extension || room.day !== extension.day + 1 || room.phase !== 'day' || room.winner) return;
  const seat = room.lastExecutedSeat;
  extension.extraExecuted = seat != null;
  const loser = seat == null ? null : alignOf(room, seat);
  const winner = loser === 'good' ? 'evil' : 'good';
  room.winner = seat == null ? '善良阵营获胜（主谋的额外一天无人被处决）'
    : `${winner === 'good' ? '善良' : '邪恶'}阵营获胜（主谋的额外一天，${seat + 1} 号被处决）`;
  room.ledger.push({ t: 'bmr_mastermind_day', day: room.day, seat, loser, winner });
}

// 处决中的免死与假死在这里生效。真死交给 endDay 统一记账和通知死亡钩子。
export function bmrResolveExecution(room, seat) {
  const { outcome } = bmrDeathAttempt(room, seat, { cause: 'exec' });
  return { died: outcome === 'death', feigned: outcome === 'feign' };
}
