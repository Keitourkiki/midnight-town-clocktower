import { clockNow } from '../../core/clock.mjs';
import { idRand, miscRand, pick } from '../../core/random.mjs';
import { settleDecision } from '../../rules/decision.mjs';
import { findSeatByToken } from '../../rules/room.mjs';
import { normalizeStatement, statementText, statementTrue } from '../../rules/statements.mjs';
import { addLog } from '../../rules/log.mjs';
import { WAKE_MS, checkNightComplete } from '../../rules/night.mjs';
import { alignOf, apparentAlive } from '../../rules/seats.mjs';
import { isHealthy } from '../../rules/status.mjs';
import { bmrCanDieTonight, bmrResolveDeath } from './act.mjs';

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

// 公开发言立即展示。只有完成判断的声明占用当日机会，等待期间不能重复发送。
export function bmrDeclaredToday(room, seat) {
  return room.ledger.some(e => e.t === 'bmr_gossip' && e.seat === seat && e.day === room.day);
}

export function bmrDeclaring(room, seat) {
  return room.llmTasks?.some(t => t.kind === 'bmr_gossip' && t.seat === seat)
    || [room.stPending, ...(room.decisionQueue || [])].some(p => p?.kind === 'bmr_gossip_truth' && p.seat === seat);
}

function bmrRecordGossip(room, seat, statement, text, truth) {
  room.ledger.push({ t: 'bmr_gossip', day: room.day, seat, statement, text, truth,
    gossip: room.seats[seat].role === 'gossip' });
}

function bmrRejectGossip(room, seat) {
  addLog(room, '无法判断这条公开声明，未占用今天的机会。请换个说法或使用结构化声明。', { seat });
}

export function bmrPublicDeclare(room, { playerToken, statement, text }) {
  if (room.phase !== 'day') throw new Error('只有白天讨论阶段可以公开声明');
  const seat = findSeatByToken(room, playerToken);
  if (seat < 0 || !apparentAlive(room, seat)) throw new Error('只有存活玩家可以公开声明');
  if (bmrDeclaredToday(room, seat)) throw new Error('今天已发表过公开声明');
  if (bmrDeclaring(room, seat)) throw new Error('正在等待判断，请勿重复声明');
  const q = normalizeStatement(room, statement);
  if (statement != null && !q) throw new Error('结构化声明无效');
  const line = q ? statementText(q) : String(text ?? '').trim();
  if (!line || line.length > 200) throw new Error('请填写 1 至 200 字的公开声明');
  if (!q && !room.storyteller && room.advisor !== 'llm') throw new Error('没有真人说书人或大模型，请改用结构化声明');
  room.updatedAt = clockNow();
  addLog(room, `${seat + 1} 号公开声明：“${line}”`, { cue: 'gossip' });
  if (q || room.seats[seat].role !== 'gossip') {
    bmrRecordGossip(room, seat, q, line, q ? statementTrue(room, q) : null);
  } else if (room.storyteller) {
    settleDecision(room, {
      kind: 'bmr_gossip_truth', seat, title: `造谣者 · ${seat + 1} 号的声明是否为真？`, desc: line,
      manualFallback: 'unknown',
      candidates: [
        { key: 'true', label: '真', truthful: true }, { key: 'false', label: '假', truthful: true },
        { key: 'unknown', label: '无法判断，不计入', truthful: true }
      ]
    });
  } else {
    const id = `${room.day}-bmr_gossip-${seat}-${Math.floor(idRand() * 1e9)}`;
    (room.llmTasks ??= []).push({ id, day: room.day, kind: 'bmr_gossip', seat, text: line, deadline: clockNow() + 8000 });
  }
}

export function bmrApplyGossip(room, pending, candidate) {
  if (pending.kind === 'bmr_gossip_truth') {
    if (candidate.key === 'unknown') return bmrRejectGossip(room, pending.seat);
    bmrRecordGossip(room, pending.seat, null, pending.desc, candidate.key === 'true');
  } else {
    room.ledger.push({ t: 'bmr_gossip_death', day: room.day, seat: pending.seat, target: candidate.effect.target });
    if (candidate.effect.target != null) bmrResolveDeath(room, candidate.effect.target, { by: pending.seat });
  }
}

export function bmrApplyLlmTask(room, task, result, error) {
  if (task.kind !== 'bmr_gossip' || task.day !== room.day || !['day', 'vote'].includes(room.phase)) return;
  const q = !error && normalizeStatement(room, result?.statement);
  if (!q) return bmrRejectGossip(room, task.seat);
  bmrRecordGossip(room, task.seat, q, task.text, statementTrue(room, q));
}

export function bmrExpireTasks(room, flush = false) {
  const due = (room.llmTasks || []).filter(t => t.kind === 'bmr_gossip' && (flush || clockNow() >= t.deadline));
  if (!due.length) return false;
  room.llmTasks = room.llmTasks.filter(t => !due.includes(t));
  for (const t of due) bmrRejectGossip(room, t.seat);
  return true;
}

export function bmrTimerAt(room) {
  const times = [room.bmrMoonchildPending?.deadline, ...(room.llmTasks || []).map(t => t.deadline)].filter(Number.isFinite);
  return times.length ? Math.min(...times) : null;
}

export function bmrGossipStep(room, i) {
  if (!room.seats[i].alive || !isHealthy(room, i)) return;
  if (!room.ledger.some(e => e.t === 'bmr_gossip' && e.day === room.day - 1 && e.seat === i && e.gossip && e.truth === true)) return;
  const candidates = [{ key: 'none', label: '不致死', truthful: true, effect: { target: null } }];
  room.seats.forEach((s, target) => {
    if (!s.alive || !bmrCanDieTonight(room, target)) return;
    candidates.push({ key: 'kill' + target, label: `${target + 1} 号「${s.name}」`, kills: [target],
      truthful: true, effect: { target } });
  });
  if (candidates.length > 1) return { kind: 'bmr_gossip_death', seat: i, title: '造谣者 · 声明为真，选择死亡玩家', candidates };
}
