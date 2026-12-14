import { winGroupOf } from '../../ai/winmodel.mjs';
import { alignOf } from '../../rules/seats.mjs';
import { isHealthy } from '../../rules/status.mjs';
import { reminders, reminderActive } from '../../rules/reminders.mjs';
import { bmrAdvocateProtection } from './hooks.mjs';

// 正值代表有利于善良。按整局分折拟合，种子 bmr39-c。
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
export const BMR_WIN_COEF = {
  small: [-0.04, 0.71, 0.13, 0.39, -0.25, -0.09, 0.17, 0.06, -0.64, 0.44, 0.22, -0.09, 0, -0.5, 0.37, -0.16, -0.03, 0, 0, 0],
  mid: [0.12, 0.85, -0.12, 0.43, -0.07, -0.04, 0.14, 0.06, -0.56, 0.46, 0.17, -0.22, -0.01, -0.46, 0.2, -0.11, -0.08, 0.03, 0, -0.01],
  big: [0.14, 0.76, -0.21, 0.49, -0.01, -0.03, 0.02, 0.06, -0.46, 0.36, 0.43, -0.19, -0.01, -0.31, 0.16, -0.11, -0.04, 0.04, 0, -0.05]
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
