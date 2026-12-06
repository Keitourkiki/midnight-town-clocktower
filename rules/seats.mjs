// 座位相关的小工具：表面角色、持有的能力、阵营、显示名、存活邻座、编号文字。

import { roleAlign, roleDef } from './registry.mjs';

export function getApparentRole(seat) {
  if (!seat) return null;
  if (seat.role === 'drunk' && seat.drunkAs) return seat.drunkAs;
  return seat.role;
}

/**
 * 座位实际持有的能力（按哪个角色唤醒、需要选几个目标）。酒鬼持有他以为的那个角色的能力，只是能力无效；
 * 以后获得别的角色能力的玩家（例如哲学家）记在 seat.ability。
 */
export function abilityOf(seat) {
  if (!seat) return null;
  return seat.ability ?? getApparentRole(seat);
}

/** 座位的实际阵营。开局按角色的默认阵营写入 seat.align；旧版本房间没有这个字段时按角色推出。 */
export function alignOf(room, i) {
  const s = room.seats[i];
  return s?.align ?? roleAlign(s?.role);
}

export function getTrueRoleDisplayName(seat) {
  if (!seat || !seat.role || !roleDef(seat.role)) return '未知';
  if (seat.role === 'drunk' && seat.drunkAs && roleDef(seat.drunkAs)) {
    return `酒鬼(以为是${roleDef(seat.drunkAs).name})`;
  }
  return roleDef(seat.role).name;
}

export function livingNeighbors(room, idx) {
  const N = room.seats.length;
  const find = dir => {
    for (let step = 1; step < N; step++) {
      const cand = (idx + dir * step + N * N) % N;
      if (room.seats[cand].alive) return cand;
    }
    return -1;
  };
  return [...new Set([find(-1), find(1)].filter(x => x !== -1 && x !== idx))];
}

export const seatLabel = (room, i) => `${i + 1} 号「${room.seats[i].name}」`;
export const othersOf = (room, idx) => room.seats.map((_, i) => i).filter(i => i !== idx);
