// 梦殒春宵的规则钩子：死亡（心上人、理发师、呆瓜、贤者）、提名（女巫、城镇公告员）、投票（卖花女孩）、
// 处决（镜像双子）、黄昏（涡流）、胜负（镜像双子）、信息异常（数学家）。

import { addLog } from '../../rules/log.mjs';
import { onSeatDeath } from '../../rules/night.mjs';
import { roleTeam } from '../../rules/registry.mjs';
import { reminders } from '../../rules/reminders.mjs';
import { abilityOf, hasAbility } from '../../rules/seats.mjs';
import { checkWin } from '../../rules/win.mjs';
import { isHealthy } from '../../rules/status.mjs';
import { pairNewTwin } from './act.mjs';
import { isDemonRole, markAbnormal, twinActive, twinPair, vortoxActive } from './common.mjs';

/** 亡骨魔不在场（死亡、被换掉角色）时，被它杀死的爪牙失去保留的能力。 */
export function refreshVigor(room) {
  if (room.seats.some(s => s.alive && s.role === 'vigormortis')) return;
  for (const s of room.seats) if (s.keepsAbility) s.keepsAbility = false;
}

/** 角色变化之后：亡骨魔的余波；新成为镜像双子的人（麻脸巫婆、理发师）配一名对立阵营的双子。 */
export function snvOnRoleChange(room, i) {
  refreshVigor(room);
  if (i != null && room.seats[i]?.role === 'eviltwin' && twinPair(room)?.holder !== i) pairNewTwin(room, i);
}

// 递归保护：判断"哲学家是否健康"时会再查到别的提醒标记（诺-达鲺的毒要看诺-达鲺是否健康），同一座位重入时按健康处理。
const checking = new Set();
function sourceHealthy(room, i) {
  if (checking.has(i)) return true;
  checking.add(i);
  try { return isHealthy(room, i); } finally { checking.delete(i); }
}

/**
 * 提醒标记的生效条件（rules/reminders.mjs 的 reminderActive 按 while 调用）：
 *   philosopher：哲学家获得的能力让在场的同名角色醉酒——哲学家存活、仍持有这个能力、自己没有醉/毒（官方百科）。
 *   vigor：亡骨魔杀死的爪牙让一名镇民邻座中毒——亡骨魔存活、仍是亡骨魔且没有醉/毒，那名爪牙仍保留能力。
 */
export const SNV_REMINDER_WHILE = {
  philosopher: (room, r) => {
    const p = room.seats[r.by];
    return Boolean(p?.alive && p.ability === r.source && sourceHealthy(room, r.by));
  },
  vigor: (room, r) => {
    const v = room.seats[r.by];
    const m = room.seats[r.minion];
    // 亡骨魔醉酒或中毒时失去能力，被杀爪牙带来的毒也随之解除（官方百科：Vigormortis）。
    return Boolean(v?.alive && v.role === 'vigormortis' && m && !m.alive && m.keepsAbility && roleTeam(m.role) === 'minion' && sourceHealthy(room, r.by));
  }
};

export function snvOnDeath(room, i, cause, by) {
  const s = room.seats[i];
  // 哲学家获得的外来者、贤者能力在他死亡时同样触发（官方百科：Philosopher）。
  const ab = abilityOf(s);
  if (s.role === 'vigormortis') refreshVigor(room);
  if (ab === 'sweetheart' && isHealthy(room, i) && !room.sweetheartDied) {
    room.sweetheartDied = true;
    room.sweetheartSeat = i;
  }
  if (ab === 'barber' && isHealthy(room, i)) {
    room.barberPending = { seat: i, day: room.day };
  }
  if (ab === 'klutz') room.klutzPending = { seat: i, day: room.day, cause, healthy: isHealthy(room, i) };
  // 贤者被恶魔杀死：当晚的贤者步骤里得知两名玩家。
  if (ab === 'sage' && cause === 'night' && by != null && isDemonRole(room.seats[by]?.role) && room.night) {
    room.night.sageKilled = { ...(room.night.sageKilled || {}), [i]: by };
  }
}

/** 提名：记下提名者是否爪牙（城镇公告员）；被女巫诅咒的提名者死亡。返回 true 表示对局已结束。 */
export function snvOnNominate(room, from, target) {
  room.ledger.push({ t: 'snv_nom', day: room.day, from, minion: roleTeam(room.seats[from]?.role) === 'minion' });
  const curse = reminders(room).find(r => r.key === 'cursed' && r.seat === from);
  if (!curse) return false;
  const witch = room.seats[curse.by];
  const alive = room.seats.filter(s => s.alive).length;
  // 官方百科（状态）：女巫醉/毒时诅咒不生效，清醒后又生效。诅咒因此没有生效时，算数学家要数的一次能力异常。
  const holds = Boolean(witch && hasAbility(witch) && witch.role === 'witch');
  if (!holds || alive <= 3) return false;
  if (!isHealthy(room, curse.by)) {
    markAbnormal(room, curse.by, 'witch');
    return false;
  }
  const s = room.seats[from];
  if (!s.alive) return false;
  s.alive = false;
  room.ledger.push({ t: 'death', day: room.day, seat: from, cause: 'witch' });
  addLog(room, `🧹 ${from + 1} 号「${s.name}」发起提名后当场倒地身亡！`, { cue: 'witch' });
  onSeatDeath(room, from, 'witch', curse.by);
  return checkWin(room);
}

/** 投票结束：记下是否有恶魔投了赞成（卖花女孩）。 */
export function snvOnVotesDone(room, target, voters) {
  room.ledger.push({ t: 'snv_vote', day: room.day, demonVoted: voters.some(v => isDemonRole(room.seats[v]?.role)) });
}

/** 处决：善良的那位双子被处决，邪恶获胜。 */
export function snvOnExecute(room, i) {
  const p = twinPair(room);
  if (p && p.good === i && twinActive(room)) room.winner = '邪恶阵营获胜（善良的双子被处决）';
}

/** 黄昏无人被处决：涡流在场时邪恶获胜。 */
export function snvOnDusk(room, { executed }) {
  if (!executed && !room.winner && vortoxActive(room)) room.winner = '邪恶阵营获胜（涡流：今天无人被处决）';
}

/** 镜像双子都存活（且镜像双子的能力生效）时，善良无法获胜。 */
export function snvBlocksGoodWin(room) {
  const p = twinPair(room);
  return Boolean(p && room.seats[p.holder]?.alive && room.seats[p.other]?.alive && twinActive(room));
}

/** 数学家：说书人给出的信息与魔典不符，记为一次异常。 */
export function snvOnInfoGiven(room, p, cand) {
  if (cand && cand.truthful === false) markAbnormal(room, p.seat, 'info');
}
