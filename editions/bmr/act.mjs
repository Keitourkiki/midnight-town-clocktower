import { nightPrivate, onSeatDeath } from '../../rules/night.mjs';
import { roleName, roleTeam } from '../../rules/registry.mjs';
import { infoDecision, TAG_FALSE, TAG_TRUE_DROISONED } from '../../rules/info.mjs';
import { BMR_GROUPS } from './roles.mjs';
import { addReminder, clearReminders, drunkIn, reminderActive, reminders } from '../../rules/reminders.mjs';
import { alignOf } from '../../rules/seats.mjs';
import { isHealthy } from '../../rules/status.mjs';
import { bmrApparentAlive, bmrDiedToday, bmrLivingNeighbors, bmrPoChargeOf, bmrRecordPoChoice, bmrRevive } from './common.mjs';
import { bmrDeathOutcome } from './death.mjs';
import { bmrOnTargetedTonight } from './hooks.mjs';
import { bmrDemonChoice } from './meta.mjs';

export function bmrLunaticStep(room, i) {
  const role = room.bmrLunaticDemon;
  const choice = bmrDemonChoice(room, i, role);
  if (!choice) return;
  const targets = room.seats[i].nightTargets;
  if (targets.length !== choice.players && !(choice.optional && !targets.length)) return;
  if (role === 'po') bmrRecordPoChoice(room, i, targets);
  room.ledger.push({ t: 'bmr_lunatic', day: room.day, seat: i, targets: [...targets] });
  const demon = room.seats.findIndex(s => roleTeam(s.role) === 'demon');
  const action = targets.length ? '选择了' + targets.map(t => `${t + 1} 号`).join('、') : '没有选择玩家';
  if (demon >= 0) nightPrivate(room, `【疯子】${i + 1} 号今晚${action}。`, demon, 'lunatic');
}

export function bmrGodfatherInfo(room, i) {
  const pool = BMR_GROUPS.outsider;
  const truth = pool.filter(r => room.setupRoles.includes(r));
  const healthy = isHealthy(room, i);
  // 四种外来者共有 16 种组合。按角色表排序，避免从提示顺序推知座位。
  const lists = healthy ? [truth] : Array.from({ length: 1 << pool.length }, (_, mask) =>
    pool.filter((_, j) => mask & (1 << j)));
  const candidates = lists.map(roles => {
    const truthful = roles.length === truth.length && roles.every(r => truth.includes(r));
    const msg = roles.length ? `在场的外来者有：${roles.map(roleName).join('、')}。` : '没有外来者在场。';
    return { key: 'outsiders_' + roles.join('_'), label: msg, msg, truthful,
      tag: healthy ? '' : truthful ? TAG_TRUE_DROISONED : TAG_FALSE };
  });
  const decision = infoDecision(room, i, '【教父】', candidates);
  decision.allowCustom = !healthy;
  return decision;
}

export function bmrGodfatherStep(room, i) {
  if (room.day === 1) return bmrGodfatherInfo(room, i);
  const info = room.night?.revived?.includes(i) ? bmrGodfatherInfo(room, i) : undefined;
  const [target] = room.seats[i].nightTargets;
  if (target != null && bmrDiedToday(room, s => roleTeam(s.role) === 'outsider') && isHealthy(room, i)) {
    bmrResolveDeath(room, target, { by: i });
  }
  return info;
}

export function bmrDevilsAdvocateStep(room, i) {
  const s = room.seats[i];
  const [target] = s.nightTargets;
  if (target == null) return;
  s.lastDevilsAdvocate = target;
  const healthy = isHealthy(room, i);
  room.ledger.push({ t: 'bmr_da', day: room.day, seat: i, target, healthy });
}

export function bmrAssassinStep(room, i) {
  const s = room.seats[i];
  const [target] = s.nightTargets;
  if (room.day === 1 || target == null || s.bmrOncePer?.assassin) return;
  (s.bmrOncePer ??= {}).assassin = true;
  addReminder(room, { key: 'used', seat: i, by: i, source: 'assassin', while: 'always' });
  room.ledger.push({ t: 'bmr_assassin', day: room.day, seat: i, target });
  // 刺客只穿透本次命中莽夫造成的醉酒，原有醉毒仍阻止击杀。
  const healthy = isHealthy(room, i);
  bmrOnTargetedTonight(room, i, target);
  if (healthy) bmrResolveDeath(room, target, { by: i, assassin: true });
}

export function bmrExorcistStep(room, i) {
  const s = room.seats[i];
  const [target] = s.nightTargets;
  if (room.day === 1 || target == null) return;
  s.lastExorcist = target;
  const demon = room.seats[target];
  const blocked = isHealthy(room, i) && demon.alive && roleTeam(demon.role) === 'demon';
  room.ledger.push({ t: 'bmr_exorcist', day: room.day, seat: i, target, blocked });
  if (!blocked) return;
  room.night.exorcised = target;
  nightPrivate(room, `【驱魔人】${i + 1} 号是驱魔人，今晚选中了你（${target + 1} 号），你不会因自身能力被唤醒。`, target, 'exorcist');
  // 本剧本只有一个恶魔。驱魔人和恶魔之间没有其他行动，直接处理上夜遗留效果，
  // 随后 wakeSeats 跳过恶魔本人的选择，不能把预提交当作唤醒或蓄力。
  if (demon.role === 'pukka') return bmrPukkaStep(room, target);
  if (demon.role === 'shabaloth') return bmrShabalothStep(room, target);
}

function bmrAttackInOrder(room, i, targets) {
  for (const target of targets) {
    if (bmrOnTargetedTonight(room, i, target)) break;
    if (isHealthy(room, i)) bmrResolveDeath(room, target, { by: i });
  }
}

function bmrShabalothAttack(room, i) {
  if (room.night?.exorcised === i) return;
  const targets = room.seats[i].nightTargets;
  if (targets.length !== 2) return;
  if (isHealthy(room, i)) room.ledger.push({ t: 'bmr_shabaloth', day: room.day, seat: i, targets: [...targets] });
  bmrAttackInOrder(room, i, targets);
}

export function bmrShabalothStep(room, i) {
  if (room.day === 1) return;
  if (!isHealthy(room, i)) return bmrShabalothAttack(room, i);
  const last = room.ledger.find(e => e.t === 'bmr_shabaloth' && e.day === room.day - 1 && e.seat === i);
  const dead = last?.targets.filter(t => !room.seats[t].alive) || [];
  if (!dead.length) return bmrShabalothAttack(room, i);
  return {
    kind: 'bmr_regurgitate', seat: i, title: '沙巴洛斯 · 是否反刍上夜的目标？',
    candidates: [null, ...dead].map(seat => ({
      key: seat == null ? 'none' : 'revive' + seat,
      label: seat == null ? '不反刍' : `复活 ${seat + 1} 号「${room.seats[seat].name}」`,
      truthful: true, revives: seat == null ? [] : [seat], effect: { revive: seat }
    }))
  };
}

export function bmrApplyDecision(room, pending, candidate) {
  if (pending.kind === 'bmr_drunk') {
    const by = pending.seat;
    const source = room.seats[by].role;
    room.ledger.push({ t: 'bmr_drunk', day: room.day, by, seat: candidate.effect.seat });
    addReminder(room, { key: 'drunk', seat: candidate.effect.seat, by, source, while: source,
      expireAtDusk: room.day, until: 'night' });
  }
  if (pending.kind === 'bmr_regurgitate') {
    const target = candidate.effect.revive;
    room.ledger.push({ t: 'bmr_regurgitate', day: room.day, seat: pending.seat, target });
    if (target != null) bmrRevive(room, target, pending.seat);
    bmrShabalothAttack(room, pending.seat);
  }
}

export function bmrPoStep(room, i) {
  if (room.day === 1 || room.night?.exorcised === i) return;
  const targets = room.seats[i].nightTargets;
  const count = bmrPoChargeOf(room, i);
  if (targets.length !== count && !(count === 1 && !targets.length)) return;
  bmrRecordPoChoice(room, i, targets);
  bmrAttackInOrder(room, i, targets);
}

// 不对普卡自己的标记递归调用 isHealthy。其他来源的醉毒会暂停而非移除该标记。
export function bmrPukkaActive(room, mark, roles) {
  const i = mark.by;
  const s = room.seats[i];
  return Boolean(s?.alive && (roles ? roles[i] : s.role) === 'pukka' && !drunkIn(room, i, roles)
    && !reminders(room).some(r => r.key === 'poisoned' && r.seat === i && r.source !== 'pukka' && reminderActive(room, r, roles)));
}

export function bmrPukkaStep(room, i) {
  const previous = reminders(room).find(r => r.key === 'poisoned' && r.source === 'pukka' && r.by === i);
  if (previous && isHealthy(room, i)) {
    bmrResolveDeath(room, previous.seat, { by: i });
    clearReminders(room, r => r === previous);
  }
  if (room.night?.exorcised === i || !room.seats[i].alive) return;
  const [seat] = room.seats[i].nightTargets;
  if (seat == null || bmrOnTargetedTonight(room, i, seat) || !isHealthy(room, i)) return;
  addReminder(room, { key: 'poisoned', source: 'pukka', seat, by: i, while: 'pukka' });
}

export function bmrZombuulStep(room, i) {
  if (room.day === 1 || bmrDiedToday(room) || !isHealthy(room, i)) return;
  const [target] = room.seats[i].nightTargets;
  if (target == null) return;
  bmrResolveDeath(room, target, { by: i });
}

function bmrTeaLadyProtects(room, target) {
  return room.seats.some((s, i) => {
    if (s.role !== 'tealady' || !bmrApparentAlive(room, i) || !isHealthy(room, i)) return false;
    const pair = bmrLivingNeighbors(room, i);
    return pair.length === 2 && pair.includes(target) && pair.every(j => alignOf(room, j) === 'good');
  });
}

export function bmrDeathState(room, target, cause) {
  const s = room.seats[target];
  const healthy = s.alive && isHealthy(room, target);
  return {
    trulyDead: !s.alive,
    feigning: s.feigned,
    sailorSelfHealthy: healthy && s.role === 'sailor',
    protectedByTeaLady: s.alive && bmrTeaLadyProtects(room, target),
    protectedByInnkeeper: cause === 'night' && reminders(room).some(r =>
      r.key === 'protected' && r.source === 'innkeeper' && r.seat === target && r.day === room.day && reminderActive(room, r)),
    zombuulHealthyUnfed: healthy && s.role === 'zombuul' && !s.feigned,
    foolHealthyUnused: healthy && s.role === 'fool' && !s.bmrOncePer?.fool
  };
}

export function bmrCanDieTonight(room, target) {
  const { outcome } = bmrDeathOutcome(bmrDeathState(room, target, 'night'));
  return outcome === 'death' || outcome === 'feign';
}

export function bmrDeathAttempt(room, target, { by = null, assassin = false, cause }) {
  const s = room.seats[target];
  const state = bmrDeathState(room, target, cause);
  const result = bmrDeathOutcome(state, { assassin });
  if (result.outcome === 'none') return result;
  const event = { day: room.day, seat: target };
  if (result.outcome === 'saved') {
    if (result.consumedFoolAbility) {
      (s.bmrOncePer ??= {}).fool = true;
      addReminder(room, { key: 'used', seat: target, by: target, source: 'fool', while: 'always' });
    }
    const source = state.sailorSelfHealthy ? 'sailor' : state.protectedByTeaLady ? 'tealady'
      : state.protectedByInnkeeper ? 'innkeeper' : 'fool';
    room.ledger.push({ t: 'bmr_saved', ...event, by: source });
    return result;
  }
  // 已经在公开视角死亡的玩家不能在黎明再次被宣布死亡。
  if (cause === 'night' && room.night && !s.feigned) room.night.deaths.push(target);
  if (result.outcome === 'feign') {
    s.feigned = true;
    s.keepsAbility = true;
    room.ledger.push({ t: 'bmr_feign', ...event, cause, by });
  } else {
    s.feigned = false;
    s.keepsAbility = false;
  }
  return result;
}

export function bmrResolveDeath(room, target, { by = null, assassin = false, cause = room.phase === 'night' ? 'night' : 'day' } = {}) {
  const result = bmrDeathAttempt(room, target, { by, assassin, cause });
  if (result.outcome === 'death') {
    room.seats[target].alive = false;
    room.ledger.push({ t: 'death', day: room.day, seat: target, cause, by });
    onSeatDeath(room, target, cause, by);
  }
  return result;
}
