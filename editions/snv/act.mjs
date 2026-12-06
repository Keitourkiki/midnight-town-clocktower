// 梦殒春宵的夜间行动：哲学家、舞蛇人、镜像双子、女巫、洗脑师、麻脸巫婆、四个恶魔、理发师、心上人。

import { miscRand, pick, shuffle } from '../../core/random.mjs';
import { killAtNight, nightPrivate, wakeChoiceOf } from '../../rules/night.mjs';
import { roleName, roleTeam } from '../../rules/registry.mjs';
import { addReminder, clearReminders, reminders } from '../../rules/reminders.mjs';
import { abilityOf, alignOf, setCharacter } from '../../rules/seats.mjs';
import { isHealthy } from '../../rules/status.mjs';
import { abilityUsed, isDemonRole, markAbnormal, markUsed, seatName, stepTargets, townsfolkNeighbors, twinPair } from './common.mjs';

const tellRole = (room, i, extra = '') =>
  nightPrivate(room, `🎭 【你的角色变了】你现在是【${roleName(room.seats[i].role)}】（${alignOf(room, i) === 'evil' ? '邪恶阵营' : '善良阵营'}）${extra}。`, i, `reveal:${room.seats[i].role}`);

/** 本座位今晚提交行动时持有的能力是否就是这个角色（被麻脸巫婆、理发师中途改了角色的人，不用旧目标行动）。 */
const actedAs = (s, role) => (s.nightRole ?? abilityOf(s)) === role;

export function philosopherStep(room, idx) {
  const s = room.seats[idx];
  const c = s.nightChars?.[0];
  if (!c || abilityUsed(room, idx, 'philosopher') || !actedAs(s, 'philosopher')) return null;
  markUsed(room, idx, 'philosopher');
  s.ability = c;
  s.abilityFrom = room.day;
  room.ledger.push({ t: 'ability', day: room.day, seat: idx, role: c });
  if (!isHealthy(room, idx)) {
    // 醉/毒的哲学家：以为获得了能力，说书人照常唤醒他，但能力一直无效。
    addReminder(room, { key: 'drunk', seat: idx, source: 'philosopher-fail', while: 'always' });
    markAbnormal(room, idx, 'philosopher');
    return null;
  }
  for (const t of room.seats) {
    if (t.index !== idx && t.role === c) {
      addReminder(room, { key: 'drunk', seat: t.index, by: idx, source: c });
      markAbnormal(room, t.index, 'philosopher');
    }
  }
  return null;
}

export function snakecharmerStep(room, idx) {
  const s = room.seats[idx];
  const tg = stepTargets(room, idx, 'snakecharmer', 1, { aliveOnly: true });
  if (!Array.isArray(tg)) return tg;
  const t = tg[0];
  if (t == null) return null;
  const target = room.seats[t];
  if (!isDemonRole(target.role) || t === idx) return null;
  if (!isHealthy(room, idx)) {
    markAbnormal(room, idx, 'snakecharmer');
    return null;
  }
  // 交换角色与阵营（哲学家持有舞蛇人能力时，恶魔变成中毒的哲学家），原恶魔从此中毒。
  const mine = { role: s.role, ability: s.ability, align: alignOf(room, idx) };
  const theirs = { role: target.role, align: alignOf(room, t) };
  setCharacter(room, idx, theirs.role, { align: theirs.align });
  setCharacter(room, t, mine.role, { align: mine.align });
  if (mine.ability) target.ability = mine.ability;
  addReminder(room, { key: 'poisoned', seat: t, source: 'snakecharmer', while: 'always' });
  room.ledger.push({ t: 'charm', day: room.day, seat: idx, demon: t });
  tellRole(room, idx, '：你的蛇笛驯服了恶魔');
  tellRole(room, t, '：舞蛇人驯服了你');
  return null;
}

/** 镜像双子：首夜（或中途成为镜像双子的当晚）两人互相得知对方的角色。 */
export function eviltwinStep(room, idx) {
  const p = twinPair(room);
  if (!p || p.evil !== idx) return null;
  const e = room.seats[p.evil];
  const g = room.seats[p.good];
  nightPrivate(room, `👥 【镜像双子】你的对立双子是 ${seatName(room, p.good)}，他是【${roleName(g.role)}】。`, p.evil, 'eviltwin');
  nightPrivate(room, `👥 【镜像双子】${seatName(room, p.evil)}是你的对立双子，他是【${roleName(e.role)}】（邪恶）。`, p.good, 'eviltwin');
  return null;
}

export function witchStep(room, idx) {
  const s = room.seats[idx];
  const t = s.nightTargets?.[0];
  if (t == null || !actedAs(s, 'witch')) return null;
  clearReminders(room, r => r.key === 'cursed' && r.by === idx);
  if (!isHealthy(room, idx)) {
    markAbnormal(room, idx, 'witch');
    return null;
  }
  if (room.seats.filter(x => x.alive).length <= 3) return null;
  addReminder(room, { key: 'cursed', seat: t, by: idx, source: 'witch', until: 'night' });
  return null;
}

export function cerenovusStep(room, idx) {
  const s = room.seats[idx];
  const t = s.nightTargets?.[0];
  const c = s.nightChars?.[0];
  if (t == null || !c || !actedAs(s, 'cerenovus')) return null;
  clearReminders(room, r => r.key === 'mad' && r.source === 'cerenovus' && r.by === idx);
  if (!isHealthy(room, idx)) {
    markAbnormal(room, idx, 'cerenovus');
    return null;
  }
  // 夜晚 N 之后的白天也是第 N 天（room.day 在黄昏时才加一）。
  addReminder(room, { key: 'mad', seat: t, by: idx, source: 'cerenovus', role: c, day: room.day, until: 'night' });
  nightPrivate(room, `🌀 【洗脑师】洗脑师的能力对你生效：明天你要"疯狂"地证明自己是【${roleName(c)}】，否则可能被处决。（请在白天用"公开声明身份"按钮声明）`, t, 'cerenovus');
  return null;
}

export function pithagStep(room, idx) {
  const s = room.seats[idx];
  const t = s.nightTargets?.[0];
  const c = s.nightChars?.[0];
  if (t == null || !c || !actedAs(s, 'pithag')) return null;
  if (room.seats.some(x => x.role === c)) return null; // 该角色在场：无事发生
  if (!isHealthy(room, idx)) {
    markAbnormal(room, idx, 'pithag');
    return null;
  }
  const wasDemon = isDemonRole(room.seats[t].role);
  setCharacter(room, t, c);
  if (room.seats[t].role === 'eviltwin') pairNewTwin(room, t);
  tellRole(room, t, '：麻脸巫婆改变了你');
  room.ledger.push({ t: 'pithag', day: room.day, seat: idx, x: t, role: c });
  if (isDemonRole(c) && !wasDemon) {
    room.night.arbitrary = true;
    return arbitraryDeathsDecision(room, idx, t);
  }
  return null;
}

/** 麻脸巫婆造出了新的恶魔：当晚的死亡由说书人决定（这里给出"再死一名玩家"或"不额外死人"的候选）。 */
function arbitraryDeathsDecision(room, hag, newDemon) {
  const cands = [{ key: 'none', label: '不额外死人', tag: '', truthful: true, effect: { victim: null } }];
  for (const s of room.seats) {
    if (!s.alive) continue;
    cands.push({ key: `x${s.index}`, label: `${seatName(room, s.index)}死亡`, tag: '说书人决定的死亡', truthful: true, kills: [s.index], publicEvidence: [{ k: 'nightdeath', x: s.index }], effect: { victim: s.index } });
  }
  return { kind: 'snv_kill', seat: newDemon, meta: { highLeverage: true }, title: `第 ${room.day} 夜 · 麻脸巫婆造出了新的恶魔（${newDemon + 1}号【${roleName(room.seats[newDemon].role)}】）：当晚的死亡由你决定`, candidates: cands };
}

/** 中途成为镜像双子的人：选一名善良玩家作为对立双子，两人当晚互相得知。 */
export function pairNewTwin(room, evilSeat) {
  clearReminders(room, r => r.key === 'twin');
  const goods = room.seats.filter(x => x.index !== evilSeat && alignOf(room, x.index) === 'good').map(x => x.index);
  const g = pick(goods, miscRand);
  if (g == null) return;
  addReminder(room, { key: 'twin', seat: g, by: evilSeat, source: 'eviltwin', while: 'always' });
}

// ── 恶魔 ──

function demonCanKill(room, idx, role) {
  const s = room.seats[idx];
  if (!s.alive || s.role !== role || !actedAs(s, role)) return null;
  const t = s.nightTargets?.[0];
  if (t == null || !room.seats[t]) return null;
  if (!isHealthy(room, idx)) {
    markAbnormal(room, idx, role);
    return null;
  }
  return t;
}

function demonKill(room, idx, t) {
  if (!room.seats[t].alive) return;
  killAtNight(room, t, idx);
}

export function fangguStep(room, idx) {
  const t = demonCanKill(room, idx, 'fanggu');
  if (t == null || !room.seats[t].alive) return null;
  if (roleTeam(room.seats[t].role) === 'outsider' && !room.fangguJumped && t !== idx) {
    room.fangguJumped = true;
    setCharacter(room, t, 'fanggu', { align: 'evil' });
    room.ledger.push({ t: 'jump', day: room.day, from: idx, to: t });
    tellRole(room, t, '：方古跳到了你身上，你的阵营变为邪恶');
    killAtNight(room, idx, idx);
    return null;
  }
  demonKill(room, idx, t);
  return null;
}

export function nodashiiStep(room, idx) {
  const t = demonCanKill(room, idx, 'nodashii');
  if (t != null) demonKill(room, idx, t);
  return null;
}

export function vortoxStep(room, idx) {
  const t = demonCanKill(room, idx, 'vortox');
  if (t != null) demonKill(room, idx, t);
  return null;
}

export function vigormortisStep(room, idx) {
  const t = demonCanKill(room, idx, 'vigormortis');
  if (t == null || !room.seats[t].alive) return null;
  demonKill(room, idx, t);
  if (roleTeam(room.seats[t].role) !== 'minion') return null;
  room.seats[t].keepsAbility = true;
  const tf = townsfolkNeighbors(room, t);
  if (!tf.length) return null;
  return {
    kind: 'snv_vigor', seat: t, meta: {},
    title: `第 ${room.day} 夜 · 亡骨魔杀死了爪牙 ${t + 1}号：选择他的一名镇民邻座中毒`,
    candidates: tf.map(x => ({ key: `vp${x}`, label: `${seatName(room, x)}【${roleName(room.seats[x].role)}】中毒`, tag: '', truthful: true, effect: { poison: x, by: idx } }))
  };
}

// ── 外来者的后续 ──

/** 理发师今天白天或今晚死亡：唤醒恶魔，他可以选两名玩家交换角色（也可以不选）。idx 为死去的理发师。 */
export function barberStep(room, idx) {
  const demon = room.seats.findIndex(s => s.alive && isDemonRole(s.role));
  if (demon === -1) return null;
  const choice = wakeChoiceOf(room, demon, 'barber');
  // 可以选任意两名玩家（含自己、含死者），但不能选另一个恶魔。
  const otherDemons = room.seats.filter(s => s.index !== demon && isDemonRole(s.role)).map(s => s.index);
  if (!choice) return { kind: 'wake', seat: demon, role: 'barber', count: 2, optional: true, selfOk: true, exclude: otherDemons };
  room.barberHandled = room.barberDied;
  applyBarberSwap(room, demon, choice);
  return null;
}

/** 今晚要处理的理发师（今天白天或今晚死亡、还没处理过）。 */
export const barberSeats = room => (room.barberDied != null && room.barberDied >= room.day - 1 && room.barberHandled !== room.barberDied
  ? room.seats.filter(s => s.role === 'barber' && !s.alive).map(s => s.index).slice(0, 1) : []);

/** 恶魔用理发师的能力交换两名玩家的角色（不能选另一个恶魔；可以不选）。 */
export function applyBarberSwap(room, demon, targets) {
  if (targets.length !== 2) return;
  const [a, b] = targets;
  if ([a, b].some(x => x !== demon && isDemonRole(room.seats[x].role))) return;
  const ra = room.seats[a].role;
  const rb = room.seats[b].role;
  setCharacter(room, a, rb);
  setCharacter(room, b, ra);
  room.ledger.push({ t: 'barber', day: room.day, a, b });
  tellRole(room, a, '：理发师的能力让你与别人交换了角色');
  tellRole(room, b, '：理发师的能力让你与别人交换了角色');
}

/** 今晚要处理的心上人（已死亡、还没让人醉酒）。 */
export const sweetheartSeats = room => (room.sweetheartDied && !room.sweetheartHandled ? room.seats.filter(s => s.role === 'sweetheart' && !s.alive).map(s => s.index).slice(0, 1) : []);

export function sweetheartStep(room, idx) {
  if (!room.sweetheartDied || room.sweetheartHandled) return null;
  room.sweetheartHandled = true;
  const cands = room.seats.map(s => ({ key: `sw${s.index}`, label: `${seatName(room, s.index)}【${roleName(s.role)}】从此醉酒`, tag: '', truthful: true, effect: { drunk: s.index } }));
  return { kind: 'snv_drunk', seat: null, meta: {}, title: `第 ${room.day} 夜 · 心上人死亡：选择一名玩家从此醉酒`, candidates: cands };
}

/** 剧本自定义的裁量点生效（rules/decision.mjs 的 applyDecision 调用）。 */
export function snvApplyDecision(room, p, cand) {
  if (!cand) return;
  if (p.kind === 'snv_kill' && cand.effect.victim != null) killAtNight(room, cand.effect.victim, p.seat);
  if (p.kind === 'snv_vigor') addReminder(room, { key: 'poisoned', seat: cand.effect.poison, by: cand.effect.by, source: 'vigormortis' });
  if (p.kind === 'snv_drunk') {
    addReminder(room, { key: 'drunk', seat: cand.effect.drunk, source: 'sweetheart', while: 'always' });
    markAbnormal(room, cand.effect.drunk, 'sweetheart');
  }
}

