import { clockNow } from '../../core/clock.mjs';
import { miscRand, pick } from '../../core/random.mjs';
import { addLog } from '../../rules/log.mjs';
import { WAKE_MS, checkNightComplete } from '../../rules/night.mjs';
import { alignOf } from '../../rules/seats.mjs';
import { isHealthy } from '../../rules/status.mjs';
import { bmrResolveDeath } from './act.mjs';

function bmrRequestMoonchild(room, seat, dusk) {
  if (room.seats[seat].role !== 'moonchild') return;
  room.bmrMoonchildPending = { seat, day: room.day, healthy: isHealthy(room, seat), dusk,
    deadline: clockNow() + WAKE_MS };
  if (room.seats[seat].occupantType !== 'human') bmrAutoMoonchild(room);
}

export function bmrMoonchildDeath(room, i, cause) {
  if (cause !== 'night') bmrRequestMoonchild(room, i, cause === 'exec');
}

export function bmrMoonchildDawn(room) {
  const death = room.ledger.find(e => e.day === room.day && e.cause === 'night' &&
    (e.t === 'death' || e.t === 'bmr_feign') && room.seats[e.seat].role === 'moonchild');
  if (death) bmrRequestMoonchild(room, death.seat, false);
}

function bmrChooseMoonchild(room, p, target) {
  delete room.bmrMoonchildPending;
  addLog(room, `月之子 ${p.seat + 1} 号公开选择了 ${target + 1} 号「${room.seats[target].name}」。`, { cue: 'moonchild' });
  room.ledger.push({ t: 'bmr_moonchild', day: p.day, seat: p.seat, target, good: alignOf(room, target) === 'good' });
  if (p.dusk && room.phase === 'night') checkNightComplete(room);
}

export function bmrMoonchildChoose(room, i, { targetSeat }) {
  const p = room.bmrMoonchildPending;
  if (!p || p.seat !== i || clockNow() >= p.deadline) throw new Error('现在不需要你做这个选择');
  if (!Number.isInteger(targetSeat) || !room.seats[targetSeat]?.alive || targetSeat === i) {
    throw new Error('请选择一名存活的其他玩家');
  }
  bmrChooseMoonchild(room, p, targetSeat);
}

export function bmrAutoMoonchild(room) {
  const p = room.bmrMoonchildPending;
  if (!p) return;
  const alive = room.seats.filter(s => s.alive && s.index !== p.seat).map(s => s.index);
  if (!alive.length) { delete room.bmrMoonchildPending; return; }
  bmrChooseMoonchild(room, p, pick(alive, miscRand));
}

export function bmrMoonchildTimer(room) {
  if (!room.bmrMoonchildPending || clockNow() < room.bmrMoonchildPending.deadline) return false;
  bmrAutoMoonchild(room);
  return true;
}

export function bmrMoonchildSeats(room) {
  return [...new Set(room.ledger.filter(e => e.t === 'bmr_moonchild' && e.day === room.day - 1).map(e => e.seat))];
}

export function bmrMoonchildStep(room, i) {
  for (const e of room.ledger.filter(e => e.t === 'bmr_moonchild' && e.seat === i && e.day === room.day - 1)) {
    if (e.good && isHealthy(room, i)) bmrResolveDeath(room, e.target, { by: i });
  }
}
