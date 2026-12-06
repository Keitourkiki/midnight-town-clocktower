// 间谍看到的魔典（健康时为真实魔典，中毒时为打乱后的展示魔典）。

import { pick, ruleRand, shuffle } from '../../core/random.mjs';
import { roleAlign, roleName } from '../../rules/registry.mjs';
import { masterOf, protectedSeat, redHerringSeat, stPoisonSeat } from '../../rules/reminders.mjs';
import { alignOf, getApparentRole } from '../../rules/seats.mjs';
import { isPoisoned } from '../../rules/status.mjs';

// 间谍看到的魔典：全员角色（含酒鬼以为的身份）、生死、中毒、红鲱鱼、僧侣保护、管家主人与恶魔伪装。
export function grimoireView(room) {
  return {
    roles: room.seats.map(s => s.role),
    drunkAs: room.seats.map(s => s.drunkAs || null),
    poisoned: room.seats.map((_, i) => isPoisoned(room, i)),
    redHerring: redHerringSeat(room),
    monk: protectedSeat(room),
    masters: room.seats.filter(s => getApparentRole(s) === 'butler' && masterOf(room, s.index) != null).map(s => masterOf(room, s.index))
  };
}

/**
 * 中毒间谍看到的展示魔典：善良角色打乱（酒鬼"以为的身份"跟着角色走），所有提示标记都按打乱后的局面重新生成，
 * 所以本人的"毒"不会因为真的中毒而出现。邪恶阵营与生死保持真实（间谍认识队友，生死是公开的）。
 */
export function poisonedSpyView(room) {
  const real = grimoireView(room);
  const good = real.roles.map((_, i) => i).filter(i => alignOf(room, i) === 'good');
  const perm = shuffle(good, ruleRand);
  const roles = [...real.roles];
  const drunkAs = [...real.drunkAs];
  good.forEach((seat, k) => { roles[seat] = real.roles[perm[k]]; drunkAs[seat] = real.drunkAs[perm[k]]; });
  const alive = i => room.seats[i].alive;
  const aliveGood = good.filter(alive);
  const holder = r => roles.findIndex(x => x === r);
  const poisonerAlive = room.seats.some(s => s.alive && s.role === 'poisoner');
  const poisonedAt = poisonerAlive || stPoisonSeat(room) != null ? pick(aliveGood, ruleRand) : null;
  const monkSeat = holder('monk');
  const monk = room.day >= 2 && monkSeat !== -1 && alive(monkSeat) ? pick(room.seats.map(s => s.index).filter(i => i !== monkSeat && alive(i)), ruleRand) : null;
  const butlerSeat = roles.findIndex((r, i) => (r === 'butler' || (r === 'drunk' && drunkAs[i] === 'butler')));
  return {
    roles,
    drunkAs,
    poisoned: room.seats.map((_, i) => i === poisonedAt),
    redHerring: real.redHerring != null ? pick(good, ruleRand) : null,
    monk: monk ?? null,
    masters: butlerSeat !== -1 ? [pick(room.seats.map(s => s.index).filter(i => i !== butlerSeat), ruleRand)] : []
  };
}

export function grimoireText(room, view) {
  const marks = i => [
    !room.seats[i].alive && '亡',
    view.poisoned[i] && '毒',
    view.redHerring === i && '红鲱鱼',
    view.monk === i && '僧侣保护',
    view.masters.includes(i) && '管家主人'
  ].filter(Boolean);
  const name = (i, r) => (r === 'drunk' && view.drunkAs[i] ? `酒鬼(以为是${roleName(view.drunkAs[i])})` : roleName(r));
  const seats = view.roles.map((r, i) => `${i + 1}号:${name(i, r)}${marks(i).length ? `(${marks(i).join('/')})` : ''}`).join(' ｜ ');
  return `${seats}${room.bluffs?.length ? ` ｜ 恶魔伪装：${room.bluffs.join('、')}` : ''}`;
}
