// 座位状态：中毒、健康（未醉未毒）。中毒本身存放在提醒标记里（rules/reminders.mjs）。

import { poisonedIn } from './reminders.mjs';

/** 某座位此刻是否中毒：投毒者的毒（随投毒者失效）或说书人手动设置的毒（直到说书人清除）。 */
export function isPoisoned(room, i) {
  return poisonedIn(room, i);
}

export function isHealthy(room, idx) {
  const s = room.seats[idx];
  return Boolean(s && s.role !== 'drunk' && !isPoisoned(room, idx));
}
