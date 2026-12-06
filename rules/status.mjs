// 座位状态：中毒、健康（未醉未毒）。

/**
 * 投毒者的毒当前落在哪个座位。投毒者死亡或不再是投毒者（例如自刀传位后成了小恶魔）时，毒立即解除。
 * （旧版本房间里 poisonedBy 为空的手动中毒也按此返回；新版本的手动中毒存放在 room.stPoison。）
 */
export function poisonedSeat(room) {
  if (room.poisoned == null) return null;
  const p = room.poisonedBy;
  if (p != null && !(room.seats[p]?.alive && room.seats[p].role === 'poisoner')) return null;
  return room.poisoned;
}

/** 某座位此刻是否中毒：投毒者的毒（随投毒者失效）或说书人手动设置的毒（room.stPoison，直到说书人清除）。 */
export function isPoisoned(room, i) {
  return poisonedSeat(room) === i || (room.stPoison != null && room.stPoison === i);
}

export function isHealthy(room, idx) {
  const s = room.seats[idx];
  return Boolean(s && s.role !== 'drunk' && !isPoisoned(room, idx));
}
