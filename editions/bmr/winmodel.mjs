import { winGroupOf } from '../../ai/winmodel.mjs';
import { alignOf } from '../../rules/seats.mjs';
import { isHealthy } from '../../rules/status.mjs';
import { reminders, reminderActive } from '../../rules/reminders.mjs';
import { bmrAdvocateProtection } from './hooks.mjs';

// 正值代表有利于善良。暂用先验，校准脚本输出按人数段的替换值。
export const BMR_WIN_FEATURES = [
  'bias', 'belief', 'aliveCount', 'goodMargin', 'seats', 'day', 'setupZ', 'pendingInfo',
  'zombuulLife', 'feigned', 'zombuulP', 'mastermindDay', 'pukkaPoison', 'poCharge',
  'protectedGood', 'protectedDemon', 'sickGood', 'sickEvil', 'professorReady', 'assassinReady'
];
export const BMR_WIN_SIGN = {
  belief: 1, goodMargin: 1, setupZ: 1, pendingInfo: 1, zombuulLife: -1, pukkaPoison: -1,
  poCharge: -1, protectedGood: 1, protectedDemon: -1, sickGood: -1, sickEvil: 1,
  professorReady: 1, assassinReady: -1
};
const BMR_BASE_COEF = [
  -.15, .65, -.11, .28, -.035, .02, .24, .06,
  -.35, -.14, .1, -.25, -.16, -.38,
  .12, -.25, -.12, .2, .12, -.22
];
export const BMR_WIN_COEF = {
  small: [...BMR_BASE_COEF], mid: [...BMR_BASE_COEF], big: [...BMR_BASE_COEF]
};
export const bmrWinCoefFor = n => BMR_WIN_COEF[winGroupOf(n)];

export function bmrStateFeatures(room, roles, alive, demon, pTrue, pending, extra) {
  const living = roles.flatMap((_, i) => alive[i] ? [i] : []);
  const n = living.length;
  if (!room.bmrMastermind) {
    if (demon < 0) return { terminal: .98 };
    if (n <= 2) return { terminal: .02 };
  }
  const good = living.filter(i => alignOf(room, i) === 'good');
  const sick = i => extra?.sick?.includes(i) || !isHealthy(room, i);
  const ready = role => Number(living.some(i => roles[i] === role && !room.seats[i].bmrOncePer?.[role] && !sick(i)));
  const active = reminders(room).filter(r => alive[r.by] && !sick(r.by) && reminderActive(room, r));
  const da = bmrAdvocateProtection(room);
  const protectedSeats = new Set(active.filter(r => r.key === 'protected' && r.day === room.day).map(r => r.seat));
  if (da && alive[da.seat] && !sick(da.seat)) protectedSeats.add(da.target);
  const tea = living.find(i => roles[i] === 'tealady' && !sick(i));
  if (tea != null) {
    const visible = living.filter(i => !room.seats[i].feigned);
    const j = visible.indexOf(tea);
    const pair = [visible.at(j - 1), visible[(j + 1) % visible.length]];
    if (pair[0] !== pair[1] && pair.every(i => good.includes(i))) pair.forEach(i => protectedSeats.add(i));
  }
  const p = Math.max(.01, Math.min(.99, pTrue));
  const feigned = !!room.seats[demon]?.feigned;
  const sickGood = good.filter(sick).length;
  return { x: [
    1, demon < 0 ? 0 : Math.log(p * Math.max(1, n - 1) / (1 - p)), n, 2 * good.length - n,
    roles.length, room.day || 0, room.setupZ || 0, pending,
    Number(roles[demon] === 'zombuul' && !feigned && !sick(demon)), Number(feigned),
    extra?.typedP ?? .25, Number(!!room.bmrMastermind),
    Number(active.some(r => r.source === 'pukka' && r.key === 'poisoned' && alive[r.seat])),
    Number(roles[demon] === 'po' && !!room.seats[demon].poCharge),
    good.filter(i => protectedSeats.has(i)).length, Number(protectedSeats.has(demon)),
    sickGood, living.filter(sick).length - sickGood, ready('professor'), ready('assassin')
  ], shift: 0 };
}
