import { onSeatDeath } from '../../rules/night.mjs';
import { addReminder, reminders } from '../../rules/reminders.mjs';
import { alignOf } from '../../rules/seats.mjs';
import { isHealthy } from '../../rules/status.mjs';
import { bmrApparentAlive, bmrLivingNeighbors } from './common.mjs';
import { bmrDeathOutcome } from './death.mjs';

function bmrTeaLadyProtects(room, target) {
  return room.seats.some((s, i) => {
    if (s.role !== 'tealady' || !bmrApparentAlive(room, i) || !isHealthy(room, i)) return false;
    const pair = bmrLivingNeighbors(room, i);
    return pair.length === 2 && pair.includes(target) && pair.every(j => alignOf(room, j) === 'good');
  });
}

export function bmrResolveDeath(room, target, { by = null, assassin = false, cause = room.phase === 'night' ? 'night' : 'day' } = {}) {
  const s = room.seats[target];
  const healthy = s.alive && isHealthy(room, target);
  const state = {
    trulyDead: !s.alive,
    feigning: s.feigned,
    sailorSelfHealthy: healthy && s.role === 'sailor',
    protectedByTeaLady: s.alive && bmrTeaLadyProtects(room, target),
    protectedByInnkeeper: cause === 'night' && reminders(room).some(r =>
      r.key === 'protected' && r.source === 'innkeeper' && r.seat === target && r.day === room.day),
    zombuulHealthyUnfed: healthy && s.role === 'zombuul' && !s.feigned,
    foolHealthyUnused: healthy && s.role === 'fool' && !s.bmrOncePer?.fool
  };
  const result = bmrDeathOutcome(state, { assassin });
  if (result.outcome === 'none') return result;
  const event = { day: room.day, seat: target };
  if (result.outcome === 'saved') {
    if (result.consumedFoolAbility) {
      (s.bmrOncePer ??= {}).fool = true;
      addReminder(room, { key: 'used', seat: target, by: target, source: 'fool', while: 'always' });
    }
    const source = state.sailorSelfHealthy ? 'sailor' : state.protectedByTeaLady ? 'tealady'
      : state.protectedByInnkeeper ? 'innkeeper' : 'fool';
    room.ledger.push({ t: 'bmr_saved', ...event, by: source });
    return result;
  }
  // 已经在公开视角死亡的玩家不能在黎明再次被宣布死亡。
  if (cause === 'night' && room.night && !s.feigned) room.night.deaths.push(target);
  if (result.outcome === 'feign') {
    s.feigned = true;
    s.keepsAbility = true;
    room.ledger.push({ t: 'bmr_feign', ...event, cause, by });
  } else {
    s.alive = false;
    s.feigned = false;
    s.keepsAbility = false;
    room.ledger.push({ t: 'death', ...event, cause, by });
    onSeatDeath(room, target, cause, by);
  }
  return result;
}
