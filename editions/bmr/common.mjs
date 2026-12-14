import { clearReminders } from '../../rules/reminders.mjs';
import { editionOf } from '../../rules/registry.mjs';

export function bmrDiedToday(room, match = () => true) {
  return room.ledger.some(e => e.day === room.day - 1 && e.cause !== 'night'
    && (e.t === 'death' || e.t === 'bmr_feign') && match(room.seats[e.seat]));
}

// 只在实际唤醒结算时更新，不能因预提交、重复查看规格或被驱魔而改变。
export function bmrPoChargeOf(room, seat) {
  return room.seats[seat].poCharge ? 3 : 1;
}

export function bmrRecordPoChoice(room, seat, targets) {
  room.seats[seat].poCharge = targets.length === 0;
}

export function bmrApparentAlive(room, i) {
  const seat = room.seats[i];
  return seat.alive && !seat.feigned;
}

export function bmrLivingNeighbors(room, i) {
  const n = room.seats.length;
  const neighbors = [];
  for (const dir of [-1, 1]) {
    for (let d = 1; d < n; d++) {
      const j = (i + dir * d + n) % n;
      if (!bmrApparentAlive(room, j)) continue;
      if (!neighbors.includes(j)) neighbors.push(j);
      break;
    }
  }
  return neighbors;
}

export function bmrRevive(room, seat, by) {
  const s = room.seats[seat];
  if (!s || s.alive) return false;
  Object.assign(s, {
    alive: true, ghostVote: true, feigned: false, keepsAbility: false, bmrOncePer: {},
    nightDone: false, nightTargets: [], nightChars: [], nightRole: null
  });
  clearReminders(room, r => r.key === 'used' && r.seat === seat);
  room.ledger.push({ t: 'bmr_revive', day: room.day, seat, by });
  editionOf(room).onRevive?.(room, seat, by);
  return true;
}
