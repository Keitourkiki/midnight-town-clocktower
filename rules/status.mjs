// 座位状态：中毒、醉酒、健康（未醉未毒）。中毒与醉酒存放在提醒标记里（rules/reminders.mjs）；
// 随座位变化的中毒（例如诺-达鲺的两名镇民邻座）由剧本的 extraPoisoned 钩子算出。

import { editionOf } from './registry.mjs';
import { drunkIn, poisonedIn } from './reminders.mjs';

/** 某座位此刻是否中毒：投毒者的毒（随投毒者失效）或说书人手动设置的毒（直到说书人清除）。 */
export function isPoisoned(room, i) {
  return poisonedIn(room, i) || Boolean(editionOf(room).extraPoisoned?.(room, i));
}

/** 是否醉酒：酒鬼本人，或被心上人、哲学家等弄醉。 */
export function isDrunk(room, i) {
  const s = room.seats[i];
  return Boolean(s && (s.role === 'drunk' || drunkIn(room, i)));
}

export function isHealthy(room, idx) {
  const s = room.seats[idx];
  return Boolean(s && !isDrunk(room, idx) && !isPoisoned(room, idx));
}
