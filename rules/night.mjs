// 夜晚：玩家提交行动、按夜晚顺序结算、黎明公布。

import { clockNow } from '../core/clock.mjs';
import { miscRand, pick, shuffle } from '../core/random.mjs';
import { settleDecision } from './decision.mjs';
import { recordForecast } from './history.mjs';
import { addLog } from './log.mjs';
import { editionOf, getNightRequiredCount, nightOrder, roleDef, roleName } from './registry.mjs';
import { expireReminders, setMaster } from './reminders.mjs';
import { findSeatByToken } from './room.mjs';
import { abilityOf } from './seats.mjs';
import { checkWin } from './win.mjs';

// ───────────────────────── 夜晚：玩家行动 ─────────────────────────

export function setupNight(room) {
  room.night = null;
  room.seats.forEach(s => {
    s.nightDone = !s.alive;
    s.nightTargets = [];
    s.dayEndReady = false;
  });
  room.seats.forEach((_, i) => botNightAct(room, i));
  checkNightComplete(room);
}

export function botNightAct(room, i) {
  const s = room.seats[i];
  if (!s.alive || s.occupantType !== 'bot' || s.nightDone) return;
  const role = abilityOf(s);
  const need = getNightRequiredCount(role, room.day);
  if (need === 0) {
    s.nightTargets = [];
  } else {
    const t = editionOf(room).botTargets?.(room, i, role);
    if (t) s.nightTargets = t;
  }
  s.nightDone = true;
}

export function submitNightActionState(room, { playerToken, targets = [] }) {
  if (room.phase !== 'night') {
    throw new Error('当前不是夜晚阶段');
  }
  if (room.night) throw new Error('今夜行动已截止，说书人正在结算');
  const idx = findSeatByToken(room, playerToken);
  if (idx === -1) throw new Error('你尚未入座');
  const s = room.seats[idx];
  if (!s.alive) {
    s.nightDone = true;
    checkNightComplete(room);
    return;
  }

  const N = room.seats.length;
  const role = abilityOf(s);
  const need = getNightRequiredCount(role, room.day);
  const cleanTargets = Array.isArray(targets)
    ? [...new Set(targets.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < N))]
    : [];

  if (cleanTargets.length !== need) {
    throw new Error(need === 0 ? '无需选择目标，直接确认即可' : `请先在圆桌上选择 ${need} 名玩家`);
  }
  if (roleDef(role)?.night?.notSelf && cleanTargets[0] === idx) {
    throw new Error(`【${roleName(role)}】必须选择除你自己以外的一名玩家`);
  }

  s.nightTargets = cleanTargets;
  s.nightDone = true;
  const ed = editionOf(room);
  ed.onSubmit?.(room, idx, role, cleanTargets);
  const note = ed.actionNote?.(room, idx, role, cleanTargets);
  addLog(room, note || `第 ${room.day} 夜：你已确认闭眼，静候黎明钟声。`, { seat: idx, cue: note ? role : null });

  room.updatedAt = clockNow();
  checkNightComplete(room);
}

export function checkNightComplete(room) {
  if (room.phase !== 'night' || room.night) return;
  const allDone = room.seats.every(s => !s.alive || s.occupantType !== 'human' || s.nightDone);
  if (allDone) beginNightResolution(room);
}

function beginNightResolution(room) {
  const ed = editionOf(room);
  const infoSteps = ed.infoRolesTonight?.(room) || [];
  const pendingInfo = room.seats.filter(s => s.alive && s.occupantType === 'human' && infoSteps.includes(abilityOf(s))).length;
  // 最短夜晚：服务端配置的 nightMinMs（大模型代为裁定时），与剧本规定的 AI 说书人局节奏，取较长者。
  const minMs = Number(room.nightMinMs) || 0;
  const pace = ed.nightPace;
  const paced = pace && !room.storyteller && room.day >= pace.fromNight && pace.minMs >= minMs;
  room.night = {
    day: room.day,
    done: [],
    deaths: [],
    autoRest: false,
    // 黎明前玩家看到的存活状态与私密信息都冻结在入夜时：死亡与信息在黎明统一公布，
    // 避免从"谁先收到信息/谁先变成死亡"推断夜里发生了什么。
    aliveAtStart: room.seats.map(s => s.alive),
    outbox: [],
    pendingInfo,
    startedAt: clockNow(),
    holdUntil: paced ? clockNow() + pace.minMs + Math.floor(miscRand() * pace.jitterMs)
      : minMs ? clockNow() + minMs + Math.floor(miscRand() * Math.min(4000, minMs)) : 0,
    awaitDawn: false
  };
  ed.onNightStart?.(room, room.night);
  for (const s of room.seats) {
    const app = abilityOf(s);
    if (s.alive && s.nightTargets?.length) room.ledger.push({ t: 'act', day: room.day, seat: s.index, role: app, targets: [...s.nightTargets] });
  }
  expireReminders(room, 'night'); // 上一夜投毒者的毒、僧侣的保护
  // 入夜时也记一次特征：只有这时"今夜待发的真人信息"不为 0，校准脚本才能学到这一项的系数。
  recordForecast(room, 'night');
  runNightQueue(room);
}

// 夜里的私密信息先放进待发箱，黎明时统一送达。
export function nightPrivate(room, text, seat, cue = null) {
  if (room.night) room.night.outbox.push({ text, seat, cue });
  else addLog(room, text, { seat, cue });
}

// 今夜按这一步唤醒的座位：默认是存活且持有该能力的玩家，剧本可以覆盖（例如死在今夜才唤醒的守鸦人）。
function nightStepSeats(room, step) {
  const seats = room.seats.filter(s => s.alive && abilityOf(s) === step).map(s => s.index);
  const custom = editionOf(room).wakeSeats?.[step];
  return custom ? custom(room, seats) : seats;
}

export function runNightQueue(room) {
  if (!room.night) return;
  const ed = editionOf(room);
  for (const step of nightOrder(room)) {
    for (const idx of nightStepSeats(room, step)) {
      const key = `${step}:${idx}`;
      if (room.night.done.includes(key)) continue;
      let decision = ed.steps[step](room, idx);
      // 需要先唤醒玩家做选择（守鸦人）：AI 补位玩家当场选；真人则挂起，等他选或超时。
      while (decision?.kind === 'wake') {
        if (!wakePlayer(room, decision, key)) return;
        decision = ed.steps[step](room, idx);
      }
      if (decision && !settleDecision(room, { ...decision, stepKey: key })) return;
      room.night.done.push(key);
    }
  }
  if (room.night.holdUntil && clockNow() < room.night.holdUntil) {
    room.night.awaitDawn = true;
    room.updatedAt = clockNow();
    return;
  }
  finishDawn(room);
}

// ───────────────────────── 夜里单独唤醒一名玩家 ─────────────────────────
// 守鸦人在夜里死亡后被唤醒选人。真人限时 WAKE_MS，超时由 AI 代选；AI 补位玩家当场选。

export const WAKE_MS = 30000;

function recordWakeChoice(room, seat, role, targets) {
  room.night.wakeChoices = { ...(room.night.wakeChoices || {}), [seat]: [...targets] };
  room.ledger.push({ t: 'act', day: room.day, seat, role, targets: [...targets], wake: true });
}

function autoWakeTargets(room, w) {
  return shuffle(room.seats.map(s => s.index).filter(i => i !== w.seat), miscRand).slice(0, w.count);
}

function wakePlayer(room, w, stepKey) {
  if (room.seats[w.seat]?.occupantType !== 'human') {
    recordWakeChoice(room, w.seat, w.role, autoWakeTargets(room, w));
    return true;
  }
  room.night.wake = { seat: w.seat, role: w.role, count: w.count, stepKey, deadline: clockNow() + WAKE_MS };
  room.updatedAt = clockNow();
  return false;
}

/** 被唤醒的玩家提交选择。 */
export function submitWakeChoiceState(room, { playerToken, targets = [] }) {
  const w = room.night?.wake;
  const idx = findSeatByToken(room, playerToken);
  if (!w || idx === -1 || idx !== w.seat) throw new Error('现在没有需要你做的夜间选择');
  const N = room.seats.length;
  const clean = Array.isArray(targets) ? [...new Set(targets.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < N))] : [];
  if (clean.length !== w.count) throw new Error(`请先在圆桌上选择 ${w.count} 名玩家`);
  room.night.wake = null;
  recordWakeChoice(room, idx, w.role, clean);
  runNightQueue(room);
  room.updatedAt = clockNow();
}

/** 被唤醒的玩家离开、改由 AI 托管时，当场代选。 */
export function resolveBotWake(room) {
  const w = room.night?.wake;
  if (!w || room.seats[w.seat]?.occupantType === 'human') return false;
  room.night.wake = null;
  recordWakeChoice(room, w.seat, w.role, autoWakeTargets(room, w));
  runNightQueue(room);
  return true;
}

/** 下一个到点要处理的时刻（夜晚最短时长、唤醒超时）；没有时为 null。服务端与浏览器房主据此设定时器。 */
export function nextTimerAt(room) {
  const n = room.night;
  if (!n) return null;
  if (n.wake) return n.wake.deadline;
  if (n.awaitDawn) return n.holdUntil || 0;
  return null;
}

/** 处理到点的事项；状态有变化时返回 true。 */
export function runTimers(room) {
  const n = room.night;
  if (!n) return false;
  if (n.wake) {
    if (clockNow() < n.wake.deadline) return false;
    const w = n.wake;
    n.wake = null;
    recordWakeChoice(room, w.seat, w.role, autoWakeTargets(room, w));
    runNightQueue(room);
    room.updatedAt = clockNow();
    return true;
  }
  return releaseDawn(room);
}

/** 服务端在 holdUntil 到点后调用，统一夜晚时长（防止从天亮快慢推断夜里是否触发了裁定）。 */
export function releaseDawn(room) {
  if (!room.night?.awaitDawn || clockNow() < room.night.holdUntil) return false;
  finishDawn(room);
  return true;
}

export function killAtNight(room, i) {
  const s = room.seats[i];
  if (!s?.alive) return;
  s.alive = false;
  room.night?.deaths.push(i);
  room.ledger.push({ t: 'death', day: room.day, seat: i, cause: 'night' });
}

function finishDawn(room) {
  const deaths = room.night?.deaths || [];
  for (const m of room.night?.outbox || []) addLog(room, m.text, { seat: m.seat, cue: m.cue ?? null });
  room.night = null;
  room.stPending = null;
  room.lastExecutedSeat = null;
  const names = deaths.map(i => `${i + 1} 号「${room.seats[i].name}」`);
  if (room.day === 1) {
    addLog(room, '☀ 第 1 天黎明到来，昨夜是个平安夜，无人死亡。');
  } else if (names.length) {
    addLog(room, `☀ 第 ${room.day} 天黎明到来，昨夜 ${names.join('、')} 惨遭杀害！`);
  } else {
    addLog(room, `☀ 第 ${room.day} 天黎明到来，昨夜无人死亡！`);
  }

  room.phase = 'day';
  room.nominated = [];
  room.nominators = [];
  room.voteState = null;
  room.onTheBlock = null;
  room.seats.forEach(s => {
    s.dayEndReady = false;
  });
  room.ledger.push({ t: 'phase', day: room.day, phase: 'day', at: clockNow() });

  if (checkWin(room)) return;
  recordForecast(room, 'dawn');

  addLog(room, `进入第 ${room.day} 天自由讨论与提名阶段。存活玩家可在公屏或私聊交流，点击圆桌座位可发起提名（任何人都可以公开宣称猎手开枪）。`);
  const aliveBots = room.seats.filter(s => s.alive && s.occupantType === 'bot');
  if (aliveBots.length > 0) {
    const speaker = pick(aliveBots, miscRand);
    const lines = [
      '大家可以把首夜或昨晚的线索对一下，留意场上是否有男爵或酒鬼。',
      '先听听有信息位的玩家怎么说，注意投毒者或陌客可能干扰信息。',
      '今天我们可以积极提名试探票型，如果有贞洁者或猎手也可以找机会验证。',
      '如果有共情者、厨师或占卜师查到了关键位置，不妨私聊或公屏给点提示。'
    ];
    addLog(room, pick(lines, miscRand), { kind: 'chat', seat: speaker.index, senderName: `${speaker.index + 1}号 ${speaker.name}` });
  }
  room.updatedAt = clockNow();
}
