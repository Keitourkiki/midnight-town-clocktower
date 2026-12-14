import { bmrDemonChoice } from './meta.mjs';
import { bmrAdvocateProtection } from './hooks.mjs';
import { roleName } from '../../rules/registry.mjs';
import { reminders, reminderActive } from '../../rules/reminders.mjs';
import { bmrDeathState } from './act.mjs';
import { bmrDeclaredToday, bmrDeclaring } from './day.mjs';

export function bmrSelfIdentity(room, i) {
  if (room.seats[i]?.role === 'lunatic' && room.bmrLunaticDemon) {
    return { role: room.bmrLunaticDemon, align: 'evil' };
  }
}

// 复活可能恢复票权、清空目标和一次性能力。非说书人的公开票权和私有字段一同冻结。
export function bmrFreezeNight(room) {
  room.seats.forEach((s, i) => {
    Object.assign(room.night.seatAtStart[i], {
      used: Boolean(s.bmrOncePer?.[s.role]), ghostVote: s.ghostVote,
      nightDone: s.nightDone, nightTargets: [...s.nightTargets]
    });
  });
}

export function bmrNightPrompt(room, i, choice) {
  const role = bmrSelfIdentity(room, i)?.role ?? room.seats[i].role;
  const parts = [];
  if (choice.players) parts.push(`${choice.players} 名${choice.deadOnly ? '死亡' : choice.aliveOnly ? '存活' : ''}玩家`);
  if (choice.characters) parts.push('一个角色');
  return `【${roleName(role)}】请选择${parts.join('和')}${choice.optional ? '，也可不选' : ''}。`;
}

export function bmrViewerExtras(room, i, frozen) {
  if (room.phase === 'end') return;
  const s = room.seats[i];
  const mask = frozen ? null : bmrSelfIdentity(room, i);
  const pending = room.bmrMoonchildPending;
  const result = {
    role: frozen?.role ?? mask?.role ?? s.role, abilityUsed: frozen?.used ?? Boolean(s.bmrOncePer?.[s.role]),
    declaredToday: bmrDeclaredToday(room, i), declarationPending: Boolean(bmrDeclaring(room, i)),
    freeDeclaration: Boolean(room.storyteller || room.advisor === 'llm'),
    moonchild: pending?.seat === i ? { deadline: pending.deadline } : null
  };
  if (mask) result.align = mask.align;
  if (mask && room.phase === 'night' && !room.night && s.alive && !s.nightDone) {
    // 没有选择时引擎的通用提示使用真实能力名，要覆盖为所见身份。
    if (!bmrDemonChoice(room, i, mask.role)) {
      result.nightPrompt = `【${roleName(mask.role)}】今夜无需手动选人，请点击「确认闭眼」以同步推进到黎明。`;
    }
  }
  return result;
}

export function bmrStView(room) {
  const today = (room.ledger || []).filter(e => e.day === room.day);
  const marks = reminders(room);
  const charges = role => room.seats.find(s => s.role === role);
  const exorcist = today.find(e => e.t === 'bmr_exorcist');
  const protection = [];
  const da = bmrAdvocateProtection(room);
  if (da && room.seats[da.target]?.alive) protection.push({ seat: da.target, source: 'devilsadvocate' });
  room.seats.forEach((s, i) => {
    if (!s.alive || s.feigned) return;
    const state = bmrDeathState(room, i, room.phase);
    if (state.sailorSelfHealthy) protection.push({ seat: i, source: 'sailor' });
    if (state.protectedByTeaLady) protection.push({ seat: i, source: 'tealady' });
    if (state.protectedByInnkeeper) protection.push({ seat: i, source: 'innkeeper' });
    if (state.foolHealthyUnused) protection.push({ seat: i, source: 'fool' });
  });
  return {
    feigning: room.seats.filter(s => s.alive && s.feigned).map(s => s.index),
    mastermind: room.bmrMastermind ?? null,
    grandchild: marks.find(r => r.key === 'grandchild')?.seat ?? null,
    exorcistTarget: exorcist?.target ?? null, exorcisedSeat: exorcist?.blocked ? exorcist.target : null,
    devilsAdvocateSeat: today.find(e => e.t === 'bmr_da')?.target ?? null,
    pukkaTarget: marks.find(r => r.source === 'pukka' && r.key === 'poisoned')?.seat ?? null,
    pukkaCharge: Boolean(charges('pukka')?.pukkaCharge), poCharge: Boolean(charges('po')?.poCharge),
    protection,
    drunkenness: marks.filter(r => r.key === 'drunk' && (r.expireAtDusk == null || r.expireAtDusk >= room.day)
      && (r.untilDay == null || r.untilDay > room.day)).map(r => ({
      seat: r.seat, by: r.by, source: r.source, active: reminderActive(room, r),
      expireAtDusk: r.expireAtDusk ?? null, untilDay: r.untilDay ?? null
    })),
    gossipToday: today.filter(e => e.t === 'bmr_gossip'),
    moonchildPending: room.bmrMoonchildPending ?? null
  };
}
