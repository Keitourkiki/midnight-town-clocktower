// 梦殒春宵的规则钩子：死亡（心上人、理发师、呆瓜、贤者）、提名（女巫、城镇公告员）、投票（卖花女孩）、
// 处决（镜像双子）、黄昏（涡流）、胜负（镜像双子）、信息异常（数学家）。

import { addLog } from '../../rules/log.mjs';
import { onSeatDeath } from '../../rules/night.mjs';
import { roleTeam } from '../../rules/registry.mjs';
import { reminders } from '../../rules/reminders.mjs';
import { hasAbility } from '../../rules/seats.mjs';
import { checkWin } from '../../rules/win.mjs';
import { isHealthy } from '../../rules/status.mjs';
import { isDemonRole, markAbnormal, twinActive, twinPair, vortoxActive } from './common.mjs';

/** 亡骨魔不在场（死亡、被换掉角色）时，被它杀死的爪牙失去保留的能力。 */
export function refreshVigor(room) {
  if (room.seats.some(s => s.alive && s.role === 'vigormortis')) return;
  for (const s of room.seats) if (s.keepsAbility) s.keepsAbility = false;
}

export function snvOnDeath(room, i, cause, by) {
  const s = room.seats[i];
  if (s.role === 'vigormortis') refreshVigor(room);
  if (s.role === 'sweetheart' && isHealthy(room, i)) room.sweetheartDied = true;
  if (s.role === 'barber' && isHealthy(room, i)) room.barberDied = room.day;
  if (s.role === 'klutz') room.klutzPending = { seat: i, day: room.day, cause, healthy: isHealthy(room, i) };
  // 贤者被恶魔杀死：当晚的贤者步骤里得知两名玩家。
  if (s.role === 'sage' && cause === 'night' && by != null && isDemonRole(room.seats[by]?.role) && room.night) {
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
  if (!(witch && hasAbility(witch) && witch.role === 'witch') || alive <= 3) return false;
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

/** 镜像双子都存活（且邪恶双子的能力生效）时，善良无法获胜。 */
export function snvBlocksGoodWin(room) {
  const p = twinPair(room);
  return Boolean(p && room.seats[p.good]?.alive && room.seats[p.evil]?.alive && twinActive(room));
}

/** 数学家：说书人给出的信息与魔典不符，记为一次异常。 */
export function snvOnInfoGiven(room, p, cand) {
  if (cand && cand.truthful === false) markAbnormal(room, p.seat, 'info');
}
