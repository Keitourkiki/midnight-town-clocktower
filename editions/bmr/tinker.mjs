import { addLog } from '../../rules/log.mjs';
import { isHealthy } from '../../rules/status.mjs';
import { roleTeam } from '../../rules/registry.mjs';
import { checkWin } from '../../rules/win.mjs';
import { bmrResolveDeath } from './act.mjs';

export function bmrTinkerTool(room, i) {
  const s = room.seats[i];
  if (room.phase === 'end') throw new Error('对局已结束');
  if (!s) throw new Error('请选择一名玩家');
  if (!s.alive || s.feigned) throw new Error('该玩家已经死亡');
  if (s.role !== 'tinker') throw new Error('请选择修补匠');
  if (!isHealthy(room, i)) throw new Error('修补匠醉酒或中毒，无法发动能力');
  // 尚在收取夜间选择时，先排入今晚，等存活视图冻结后再执行。
  if (room.phase === 'night' && !room.night) {
    if (bmrQueuedTinker(room)) throw new Error('今晚已安排修补匠死亡');
    room.ledger.push({ t: 'bmr_tinker_pending', day: room.day, seat: i });
    return '将在夜晚结算开始时处理修补匠死亡';
  }
  room.ledger.push({ t: 'bmr_tinker', day: room.day, seat: i, manual: true });
  const result = bmrResolveDeath(room, i, { by: i });
  const label = `修补匠 ${i + 1} 号`;
  if (result.outcome === 'saved') return label + '被挡下，没有死亡';
  if (room.phase !== 'night') {
    addLog(room, `${i + 1} 号「${s.name}」死亡。`, { cue: 'death' });
    checkWin(room);
  }
  return label + '死亡';
}

export function bmrTinkerDecision(room) {
  const i = room.seats.findIndex(s => s.alive && !s.feigned && s.role === 'tinker');
  if (i < 0 || !isHealthy(room, i)) return;
  // 预判不调用有副作用的 checkWin。修补匠不可能是恶魔，主谋延长期内不因人数判胜。
  const alive = room.seats.filter(s => s.alive);
  if (!room.bmrMastermind && (alive.length <= 3 || !alive.some(s => roleTeam(s.role) === 'demon'))) return;
  return {
    kind: 'bmr_tinker', seat: i, title: `修补匠 · ${i + 1} 号今晚是否死亡？`,
    candidates: [
      { key: 'no', label: '不发动', truthful: true },
      { key: 'yes', label: '尝试让修补匠死亡', truthful: true }
    ]
  };
}
function bmrQueuedTinker(room) {
  return room.ledger.find(e => e.t === 'bmr_tinker_pending' && e.day === room.day);
}

export function bmrStartNight(room) {
  const queued = bmrQueuedTinker(room);
  if (queued && room.seats[queued.seat].role === 'tinker' && isHealthy(room, queued.seat)) {
    bmrResolveDeath(room, queued.seat, { by: queued.seat });
  }
}

export function bmrApplyTinker(room, pending, candidate) {
  if (candidate.key === 'yes' && room.seats[pending.seat].alive && isHealthy(room, pending.seat)) {
    room.ledger.push({ t: 'bmr_tinker', day: room.day, seat: pending.seat });
    bmrResolveDeath(room, pending.seat, { by: pending.seat });
  }
}
