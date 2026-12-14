// 座位相关的小工具：表面角色、持有的能力、阵营、显示名、存活邻座、编号文字。

import { editionOf, roleAlign, roleDef } from './registry.mjs';

export const trulyAlive = (room, i) => room.seats[i].alive;

// 公开投票资格与显示状态一致，胜负判定仍读取真实存活状态。
export const apparentAlive = (room, i) => editionOf(room).apparentAlive?.(room, i) ?? trulyAlive(room, i);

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

/**
 * 改变座位的角色（麻脸巫婆、理发师、舞蛇人、方古跳跃等）：同时清掉获得的能力，记下"从今晚起持有"，写入账本。
 * align 不给时阵营不变（官方规则：变成别的角色不改变阵营，除非能力另有说明）。
 */
export function setCharacter(room, i, role, { align } = {}) {
  const s = room.seats[i];
  s.role = role;
  s.drunkAs = null;
  s.ability = null;
  s.abilityFrom = room.day;
  s.keepsAbility = false;
  if (align) s.align = align;
  room.ledger.push({ t: 'role', day: room.day, seat: i, role, align: s.align });
  editionOf(room).onRoleChange?.(room, i);
}

/** 座位是否还持有能力：存活，或死后仍保留能力（被亡骨魔杀死的爪牙）。 */
export const hasAbility = seat => Boolean(seat && (seat.alive || seat.keepsAbility));

/** 座位的实际阵营。开局按角色的默认阵营写入 seat.align；旧版本房间没有这个字段时按角色推出。 */
export function alignOf(room, i) {
  const s = room.seats[i];
  return s?.align ?? roleAlign(s?.role);
}

export function getTrueRoleDisplayName(seat, room = null) {
  if (!seat || !seat.role || !roleDef(seat.role)) return '未知';
  if (seat.role === 'drunk' && seat.drunkAs && roleDef(seat.drunkAs)) {
    return `酒鬼(以为是${roleDef(seat.drunkAs).name})`;
  }
  const mask = room && editionOf(room).selfIdentity?.(room, seat.index);
  const name = roleDef(seat.role).name;
  return mask ? `${name}(以为是${roleDef(mask.role).name})` : name;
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
