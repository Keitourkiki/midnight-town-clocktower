import { winGroupOf } from '../../ai/winmodel.mjs';
import { alignOf } from '../../rules/seats.mjs';
import { isHealthy } from '../../rules/status.mjs';
import { reminders, reminderActive } from '../../rules/reminders.mjs';
import { bmrAdvocateProtection } from './hooks.mjs';

// 正值代表有利于善良。按整局分折拟合，种子 bmr39-d。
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
  small: [-0.24, 0.81, -0.02, 0.48, -0.04, -0.2, 0.32, 0.06, -0.38, 0.69, 0.18, 0.12, -0.1, -0.35, 0.19, -0.21, -0.02, 0.06, 0, 0],
  mid: [-0.17, 0.73, -0.09, 0.4, -0.05, -0.04, 0.36, 0.06, -0.19, 0.5, 0.18, 0.02, -0.15, -0.42, 0.18, -0.13, 0, 0.09, 0.02, 0],
  big: [-0.28, 0.93, -0.18, 0.48, -0.01, -0.01, 0.34, 0.06, -0.18, 0.64, 0.27, -0.05, 0, -0.32, 0.17, -0.19, -0.07, 0.14, 0, -0.13]
};
// 首日人数偏移仅用于第一天，后续局势仍使用分组模型。
const BMR_DAY_ONE_SHIFT = { 5: -0.02, 6: -0.06, 7: 0.06, 8: -0.2, 9: -0.27, 10: 0.06, 11: -0.13, 12: -0.18, 13: 0.08, 14: -0.19, 15: -0.31 };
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
  ], shift: room.day === 1 ? BMR_DAY_ONE_SHIFT[roles.length] ?? 0 : 0 };
}
