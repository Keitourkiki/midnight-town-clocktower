// 座位相关的小工具：表面角色、显示名、存活邻座、编号文字。

import { ROLES } from '../editions/tb/roles.mjs';

export function getApparentRole(seat) {
  if (!seat) return null;
  if (seat.role === 'drunk' && seat.drunkAs) return seat.drunkAs;
  return seat.role;
}

export function getTrueRoleDisplayName(seat) {
  if (!seat || !seat.role || !ROLES[seat.role]) return '未知';
  if (seat.role === 'drunk' && seat.drunkAs && ROLES[seat.drunkAs]) {
    return `酒鬼(以为是${ROLES[seat.drunkAs][0]})`;
  }
  return ROLES[seat.role][0];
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
