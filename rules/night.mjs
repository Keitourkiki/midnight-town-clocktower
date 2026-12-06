// 夜晚：玩家提交行动、按夜晚顺序结算、黎明公布。

import { clockNow } from '../core/clock.mjs';
import { miscRand, pick, shuffle } from '../core/random.mjs';
import { NIGHT_ORDER_FIRST, NIGHT_ORDER_OTHER, NIGHT_STEPS, getNightRequiredCount } from '../editions/tb/night.mjs';
import { ROLES } from '../editions/tb/roles.mjs';
import { settleDecision } from './decision.mjs';
import { recordForecast } from './history.mjs';
import { addLog } from './log.mjs';
import { roleAlign } from './registry.mjs';
import { expireReminders, setMaster } from './reminders.mjs';
import { findSeatByToken } from './room.mjs';
import { getApparentRole } from './seats.mjs';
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
  const N = room.seats.length;
  const appRole = getApparentRole(s);
  const need = getNightRequiredCount(appRole, room.day);
  const living = room.seats.map((_, idx) => idx).filter(idx => room.seats[idx].alive);
  if (need === 0) {
    s.nightTargets = [];
  } else if (appRole === 'poisoner' || appRole === 'imp') {
    const good = living.filter(idx => roleAlign(room.seats[idx].role) === 'good');
    s.nightTargets = [pick(good.length ? good : living, miscRand)];
  } else if (appRole === 'monk' || appRole === 'butler') {
    const others = living.filter(idx => idx !== i);
    s.nightTargets = [pick(others.length ? others : Array.from({ length: N }, (_, idx) => idx).filter(idx => idx !== i), miscRand)];
  } else if (appRole === 'ravenkeeper') {
    s.nightTargets = [pick(Array.from({ length: N }, (_, idx) => idx).filter(idx => idx !== i), miscRand) ?? 0];
  } else if (appRole === 'fortune') {
    s.nightTargets = shuffle(Array.from({ length: N }, (_, idx) => idx).filter(idx => idx !== i), miscRand).slice(0, 2);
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
  const appRole = getApparentRole(s);
  const need = getNightRequiredCount(appRole, room.day);
  const cleanTargets = Array.isArray(targets)
    ? [...new Set(targets.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < N))]
    : [];

  if (cleanTargets.length !== need) {
    throw new Error(need === 0 ? '无需选择目标，直接确认即可' : `请先在圆桌上选择 ${need} 名玩家`);
  }
  if ((appRole === 'monk' || appRole === 'butler') && cleanTargets[0] === idx) {
    throw new Error(`【${ROLES[appRole][0]}】必须选择除你自己以外的一名玩家`);
  }

  s.nightTargets = cleanTargets;
  s.nightDone = true;
  const t = cleanTargets[0];
  const tl = t != null ? `${t + 1} 号「${room.seats[t].name}」` : '';
  if (appRole === 'poisoner') {
    addLog(room, `第 ${room.day} 夜：你对 ${tl}悄然下毒。`, { seat: idx });
  } else if (appRole === 'monk' && room.day >= 2) {
    addLog(room, `第 ${room.day} 夜：你祈祷庇护 ${tl}今晚免受恶魔侵害。`, { seat: idx });
  } else if (appRole === 'imp' && room.day >= 2) {
    addLog(room, `第 ${room.day} 夜：你选择在暗夜中袭击 ${tl}。`, { seat: idx });
  } else if (appRole === 'butler') {
    setMaster(room, idx, t);
    addLog(room, `第 ${room.day} 夜：你选择 ${tl}作为明天白天的主人（只有他举手时你才能举手）。`, { seat: idx });
  } else if (appRole === 'ravenkeeper' && room.day >= 2) {
    addLog(room, `第 ${room.day} 夜：你已预设若今夜不幸遇害，将临终查验 ${tl}的身份。`, { seat: idx });
  } else if (appRole === 'fortune') {
    addLog(room, `第 ${room.day} 夜：你已提交占卜目标（${cleanTargets.map(x => `${x + 1}号`).join('、')}），天亮前将揭晓占卜结果。`, { seat: idx });
  } else {
    addLog(room, `第 ${room.day} 夜：你已确认闭眼，静候黎明钟声。`, { seat: idx });
  }

  room.updatedAt = clockNow();
  checkNightComplete(room);
}

export function checkNightComplete(room) {
  if (room.phase !== 'night' || room.night) return;
  const allDone = room.seats.every(s => !s.alive || s.occupantType !== 'human' || s.nightDone);
  if (allDone) beginNightResolution(room);
}

function beginNightResolution(room) {
  const infoSteps = room.day === 1
    ? ['washerwoman', 'librarian', 'investigator', 'chef', 'empath', 'fortune']
    : ['empath', 'fortune', ...(room.lastExecutedSeat != null ? ['undertaker'] : [])];
  const pendingInfo = room.seats.filter(s => s.alive && s.occupantType === 'human' && infoSteps.includes(getApparentRole(s))).length;
  const minMs = Number(room.nightMinMs) || 0;
  room.night = {
    day: room.day,
    done: [],
    deaths: [],
    impSeat: room.seats.findIndex(s => s.alive && s.role === 'imp'),
    autoRest: false,
    // 黎明前玩家看到的存活状态与私密信息都冻结在入夜时：死亡与信息在黎明统一公布，
    // 避免从"谁先收到信息/谁先变成死亡"推断夜里发生了什么。
    aliveAtStart: room.seats.map(s => s.alive),
    outbox: [],
    pendingInfo,
    startedAt: clockNow(),
    holdUntil: minMs ? clockNow() + minMs + Math.floor(miscRand() * Math.min(4000, minMs)) : 0,
    awaitDawn: false
  };
  for (const s of room.seats) {
    const app = getApparentRole(s);
    if (s.alive && s.nightTargets?.length) room.ledger.push({ t: 'act', day: room.day, seat: s.index, role: app, targets: [...s.nightTargets] });
  }
  expireReminders(room, 'night'); // 上一夜投毒者的毒、僧侣的保护
  // 入夜时也记一次特征：只有这时"今夜待发的真人信息"不为 0，校准脚本才能学到这一项的系数。
  recordForecast(room, 'night');
  runNightQueue(room);
}

// 夜里的私密信息先放进待发箱，黎明时统一送达。
export function nightPrivate(room, text, seat) {
  if (room.night) room.night.outbox.push({ text, seat });
  else addLog(room, text, { seat });
}

function nightStepSeats(room, step) {
  const n = room.night;
  if (step === 'imp') return room.day >= 2 && n.impSeat !== -1 ? [n.impSeat] : [];
  if (step === 'ravenkeeper') return n.deaths.filter(i => getApparentRole(room.seats[i]) === 'ravenkeeper');
  if (step === 'undertaker' && room.lastExecutedSeat == null) return [];
  if (step === 'monk' && room.day < 2) return [];
  return room.seats.filter(s => s.alive && getApparentRole(s) === step).map(s => s.index);
}

export function runNightQueue(room) {
  if (!room.night) return;
  const order = room.day === 1 ? NIGHT_ORDER_FIRST : NIGHT_ORDER_OTHER;
  for (const step of order) {
    for (const idx of nightStepSeats(room, step)) {
      const key = `${step}:${idx}`;
      if (room.night.done.includes(key)) continue;
      const decision = NIGHT_STEPS[step](room, idx);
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
  for (const m of room.night?.outbox || []) addLog(room, m.text, { seat: m.seat });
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
