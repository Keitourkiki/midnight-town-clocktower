import { infoDecision, TAG_FALSE, TAG_TRUE_DROISONED } from '../../rules/info.mjs';
import { roleName, roleTeam } from '../../rules/registry.mjs';
import { addReminder, reminderActive, reminders } from '../../rules/reminders.mjs';
import { isHealthy } from '../../rules/status.mjs';
import { bmrResolveDeath } from './act.mjs';
import { bmrRevive } from './common.mjs';

export function bmrProfessorStep(room, i) {
  const s = room.seats[i];
  const [target] = s.nightTargets;
  if (room.day === 1 || target == null || s.bmrOncePer?.professor) return;
  bmrSpendOnce(room, i, 'professor');
  if (isHealthy(room, i) && roleTeam(room.seats[target].role) === 'townsfolk') bmrRevive(room, target, i);
}

export function bmrUntilDusk(room, mark, roles) {
  const s = room.seats[mark.by];
  return Boolean(s?.alive && (roles ? roles[mark.by] : s.role) === mark.source && room.day <= mark.expireAtDusk);
}

export function bmrCourtierActive(room, mark, roles) {
  const i = mark.by;
  const s = room.seats[i];
  if (!s?.alive || (roles ? roles[i] : s.role) !== 'courtier' || room.day >= mark.untilDay) return false;
  // 自选时不以自己的标记否定自己。普卡已被侍臣灌醉时，其毒也不能反过来暂停此标记。
  return !reminders(room).some(r => r !== mark && r.seat === i && (r.key === 'drunk' || r.key === 'poisoned')
    && !(r.source === 'pukka' && r.by === mark.seat) && reminderActive(room, r, roles));
}

function bmrSpendOnce(room, i, source) {
  const s = room.seats[i];
  (s.bmrOncePer ??= {})[source] = true;
  addReminder(room, { key: 'used', seat: i, by: i, source, while: 'always' });
}

export function bmrCourtierStep(room, i) {
  const s = room.seats[i];
  const [role] = s.nightChars;
  if (!role || s.bmrOncePer?.courtier) return;
  bmrSpendOnce(room, i, 'courtier');
  const seat = room.seats.findIndex(t => t.role === role);
  if (seat >= 0 && isHealthy(room, i)) {
    addReminder(room, { key: 'drunk', seat, by: i, source: 'courtier', while: 'courtier', untilDay: room.day + 3 });
  }
}

function bmrDrunkDecision(room, i, targets) {
  return {
    kind: 'bmr_drunk', seat: i, title: roleName(room.seats[i].role) + ' · 谁醉酒到下个黄昏？',
    candidates: targets.map(seat => ({
      key: 'drunk' + seat, label: `${seat + 1} 号「${room.seats[seat].name}」醉酒`,
      truthful: true, sick: [seat], effect: { seat }
    }))
  };
}

export function bmrSailorStep(room, i) {
  const [target] = room.seats[i].nightTargets;
  if (target == null || !isHealthy(room, i)) return;
  return bmrDrunkDecision(room, i, target === i ? [i] : [i, target]);
}

export function bmrInnkeeperStep(room, i) {
  const targets = room.seats[i].nightTargets;
  if (room.day === 1 || targets.length !== 2 || !isHealthy(room, i)) return;
  for (const seat of targets) {
    addReminder(room, { key: 'protected', seat, source: 'innkeeper', by: i, day: room.day, until: 'night' });
  }
  return bmrDrunkDecision(room, i, targets);
}

export function bmrGamblerStep(room, i) {
  const { nightTargets: [target], nightChars: [guess] } = room.seats[i];
  if (room.day > 1 && target != null && guess && isHealthy(room, i) && room.seats[target].role !== guess) {
    bmrResolveDeath(room, i, { by: i });
  }
}

function bmrPrivateInfo(room, i, options) {
  const healthy = isHealthy(room, i);
  const candidates = options.filter(c => !healthy || c.truthful).map(c => ({
    ...c, label: c.msg, tag: healthy ? '' : c.truthful ? TAG_TRUE_DROISONED : TAG_FALSE
  }));
  const decision = infoDecision(room, i, '【' + roleName(room.seats[i].role) + '】', candidates);
  decision.allowCustom = !healthy;
  return decision;
}

export function bmrGrandmotherStep(room, i) {
  const child = reminders(room).find(r => r.key === 'grandchild' && r.by === i)?.seat;
  if (child == null) return;
  let info;
  if (room.day === 1 || room.night?.revived?.includes(i)) {
    info = bmrPrivateInfo(room, i, room.seats.flatMap((s, j) => j === i ? [] : [{
      evidence: { k: 'bmr_grandmother', child: j, role: s.role },
      key: 'child' + j, msg: `你的孙子是 ${j + 1} 号【${roleName(s.role)}】。`, truthful: j === child
    }]));
  }
  if (isHealthy(room, i) && room.ledger.some(e => e.t === 'death' && e.day === room.day &&
    e.cause === 'night' && e.seat === child && e.by != null && roleTeam(room.seats[e.by].role) === 'demon')) {
    bmrResolveDeath(room, i, { by: i });
  }
  return info;
}

export function bmrChambermaidStep(room, i) {
  const pair = room.seats[i].nightTargets;
  if (pair.length !== 2) return;
  const count = pair.filter(j => room.ledger.some(e => e.t === 'bmr_woke' && e.day === room.day && e.seat === j)).length;
  return bmrPrivateInfo(room, i, [0, 1, 2].map(n => ({
    evidence: { k: 'bmr_chambermaid', pair: [...pair], count: n },
    key: 'woke' + n, msg: `你选择的玩家中有 ${n} 人今晚因自身能力被唤醒。`, truthful: n === count
  })));
}
