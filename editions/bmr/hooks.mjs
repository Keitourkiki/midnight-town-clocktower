import { roleTeam } from '../../rules/registry.mjs';
import { addLog } from '../../rules/log.mjs';
import { instantRuling } from '../../rules/decision.mjs';
import { nightChoiceFor, wakeChoiceOf } from '../../rules/night.mjs';
import { alignOf } from '../../rules/seats.mjs';
import { isHealthy } from '../../rules/status.mjs';
import { addReminder, clearReminders, reminderActive, reminders } from '../../rules/reminders.mjs';
import { bmrDeathAttempt } from './act.mjs';
import { BMR_NIGHT } from './meta.mjs';

export function bmrOnTargetedTonight(room, by, target) {
  const goon = room.seats[target];
  if (goon?.role !== 'goon' || !goon.alive || !isHealthy(room, target)) return false;
  if (room.ledger.some(e => e.t === 'bmr_goon' && e.day === room.day && e.target === target)) return false;
  goon.align = alignOf(room, by);
  addReminder(room, { key: 'drunk', seat: by, by: target, source: 'goon', while: 'goon',
    expireAtDusk: room.day, until: 'night' });
  room.ledger.push({ t: 'bmr_goon', day: room.day, by, target, align: goon.align });
  return true;
}

export function bmrOnRevive(room, seat, by) {
  if (!room.night) return;
  (room.night.revived ??= []).push(seat);
  // 真人裁定或单独唤醒后会从夜序开头续跑，不能补做已经过去的步骤。
  const role = room.seats[seat].role;
  const order = BMR_NIGHT[role]?.order[1];
  const current = BMR_NIGHT[room.seats[by]?.role]?.order[1];
  const key = role + ':' + seat;
  if (order && order < current && room.night.done && !room.night.done.includes(key)) room.night.done.push(key);
}

// 只有复活发生在本人步骤之前，才会走到这里。复用引擎的单独唤醒与超时处理。
export function bmrRevivedChoice(room, i, role) {
  if (!room.night?.revived?.includes(i)) return;
  const choice = nightChoiceFor(room, i);
  if (!choice?.players) return;
  const targets = wakeChoiceOf(room, i, role);
  if (targets) {
    room.seats[i].nightTargets = targets;
    return;
  }
  return {
    kind: 'wake', seat: i, role, count: choice.players, optional: choice.optional,
    notSelf: choice.notSelf, aliveOnly: choice.aliveOnly, selfOk: !choice.notSelf,
    exclude: room.seats.flatMap((s, j) => (choice.deadOnly && s.alive) || (choice.aliveOnly && s.feigned) ? [j] : [])
  };
}

export function bmrOnDawn(room) {
  const revived = room.ledger.filter(e => e.t === 'bmr_revive' && e.day === room.day && room.seats[e.seat].alive);
  if (revived.length) {
    for (const { seat } of revived) room.ledger.push({ t: 'bmr_returned', day: room.day, seat });
    const names = revived.map(e => `${e.seat + 1} 号「${room.seats[e.seat].name}」`);
    addLog(room, `昨夜 ${names.join('、')} 复活了。`, { cue: 'revive' });
  }
}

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

export function bmrAdvocateProtection(room) {
  return (room.ledger || []).find(e => e.t === 'bmr_da' && e.day === room.day && e.healthy
    && room.seats[e.seat]?.role === 'devilsadvocate' && room.seats[e.seat].alive && isHealthy(room, e.seat));
}

// 处决中的免死与假死在这里生效。真死交给 endDay 统一记账和通知死亡钩子。
export function bmrResolveExecution(room, seat) {
  if (!room.seats[seat].alive) return { died: false };
  const da = bmrAdvocateProtection(room);
  if (da?.target === seat) {
    room.ledger.push({ t: 'bmr_da_saved', day: room.day, seat, by: da.seat });
    return { died: false };
  }
  if (alignOf(room, seat) === 'good' && room.seats.some((s, i) => s.role === 'pacifist' && s.alive && isHealthy(room, i))) {
    const save = instantRuling(room, 'pacifist', `和平主义者 · 是否让 ${seat + 1} 号免于处决死亡？`, [
      { key: 'yes', label: '保住该玩家' },
      { key: 'no', label: '照常结算处决', kills: [seat] }
    ]);
    room.ledger.push({ t: 'bmr_pacifist', day: room.day, seat, save: Boolean(save) });
    if (save) {
      room.ledger.push({ t: 'bmr_saved', day: room.day, seat, by: 'pacifist' });
      return { died: false };
    }
  }
  const { outcome } = bmrDeathAttempt(room, seat, { cause: 'exec' });
  return { died: outcome === 'death', feigned: outcome === 'feign' };
}

// 仅真死时由 endDay 调用，未死（包括假死）由共享流程记录。
export function bmrOnExecute(room, seat) {
  room.ledger.push({ t: 'execution', day: room.day, seat, died: true });
  if (roleTeam(room.seats[seat].role) !== 'minion') return;
  room.ledger.push({ t: 'bmr_minion_executed', day: room.day, seat });
  const by = room.seats.findIndex((s, i) => s.alive && s.role === 'minstrel' && isHealthy(room, i));
  if (by < 0) return;
  clearReminders(room, r => r.source === 'minstrel' && r.key === 'drunk');
  room.seats.forEach((_, i) => {
    if (i !== by) addReminder(room, { key: 'drunk', seat: i, by, source: 'minstrel', while: 'minstrel', expireAtDusk: room.day + 1 });
  });
}

export function bmrMinstrelActive(room, mark, roles) {
  const i = mark.by;
  const s = room.seats[i];
  if (!s?.alive || (roles ? roles[i] : s.role) !== 'minstrel' || room.day > mark.expireAtDusk) return false;
  // 判断来源健康时剔除自己的醉酒效果，避免与普卡、侍臣的持续效果循环求值。
  return !reminders(room).some(r => r.seat === i && (r.key === 'drunk' || r.key === 'poisoned')
    && r.source !== 'minstrel' && reminderActive({
      ...room, reminders: reminders(room).filter(x => x.source !== 'minstrel')
    }, r, roles));
}
