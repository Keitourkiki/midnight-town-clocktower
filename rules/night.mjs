// 夜晚：玩家提交行动、按夜晚顺序结算、黎明公布。

import { clockNow } from '../core/clock.mjs';
import { miscRand, pick, shuffle } from '../core/random.mjs';
import { resolveTimedDecision, settleDecision } from './decision.mjs';
import { recordForecast } from './history.mjs';
import { addLog } from './log.mjs';
import { editionOf, getNightRequiredCount, nightOrder, roleDef, roleName, scriptRoles } from './registry.mjs';
import { expireReminders, setMaster } from './reminders.mjs';
import { findSeatByToken } from './room.mjs';
import { abilityOf, alignOf, apparentAlive, getApparentRole, hasAbility } from './seats.mjs';
import { checkWin } from './win.mjs';

// ───────────────────────── 夜晚：玩家行动 ─────────────────────────

export function setupNight(room) {
  room.night = null;
  room.seats.forEach(s => {
    s.nightDone = !hasAbility(s);
    s.nightTargets = [];
    s.nightChars = [];
    s.nightRole = null;
    s.dayEndReady = false;
  });
  room.seats.forEach((_, i) => botNightAct(room, i));
  checkNightComplete(room);
}

/**
 * 某座位今夜的选择规格 { players, optional, notSelf, aliveOnly, characters: { count, pool } }；今夜不需要选择时为 null。
 * 暗流涌动只有"选 n 名玩家"（角色的 targets）；梦殒春宵的角色可以给出 choice(room, i) 函数（选角色、可以不选、每局一次）。
 */
export function nightChoiceFor(room, i) {
  const s = room.seats[i];
  if (!s || !hasAbility(s)) return null;
  const role = abilityOf(s);
  const m = roleDef(role)?.night;
  if (!m) return null;
  if (typeof m.choice === 'function') {
    const choice = m.choice(room, i) || null;
    // 若公开存活数不足（如侍女找不到两名其他玩家），不能要求提交不可能完成的选择。
    if (choice?.aliveOnly && editionOf(room).apparentAlive) {
      const available = room.seats.filter((_, j) => (!choice.notSelf || j !== i)
        && !choice.exclude?.includes(j) && apparentAlive(room, j));
      if (available.length < choice.players) return null;
    }
    return choice;
  }
  const n = getNightRequiredCount(role, room.day);
  return n ? { players: n, notSelf: Boolean(m.notSelf) } : null;
}

/** 规格里是否有暗流涌动之外的要求（视图只在这时下发 nightChoice，暗流涌动的视图保持不变）。 */
export const isRichChoice = c => Boolean(c && (c.characters || c.optional || c.aliveOnly || c.deadOnly || c.excludeLast));

export function botNightAct(room, i) {
  const s = room.seats[i];
  if (!hasAbility(s) || s.occupantType !== 'bot' || s.nightDone) return;
  const role = abilityOf(s);
  const choice = nightChoiceFor(room, i);
  if (!choice) {
    s.nightTargets = [];
  } else {
    const t = editionOf(room).botTargets?.(room, i, role, choice);
    if (Array.isArray(t)) s.nightTargets = t;
    else if (t) {
      s.nightTargets = t.targets || [];
      s.nightChars = t.characters || [];
    }
  }
  s.nightRole = role;
  s.nightDone = true;
}

export function submitNightActionState(room, { playerToken, targets = [], characters = [] }) {
  if (room.phase !== 'night') {
    throw new Error('当前不是夜晚阶段');
  }
  if (room.night) throw new Error('今夜行动已截止，说书人正在结算');
  const idx = findSeatByToken(room, playerToken);
  if (idx === -1) throw new Error('你尚未入座');
  const s = room.seats[idx];
  if (!hasAbility(s)) {
    s.nightDone = true;
    checkNightComplete(room);
    return;
  }

  const N = room.seats.length;
  const role = abilityOf(s);
  const choice = nightChoiceFor(room, idx);
  const need = choice?.players || 0;
  const cleanTargets = Array.isArray(targets)
    ? [...new Set(targets.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < N))]
    : [];
  const cleanChars = Array.isArray(characters) ? [...new Set(characters.map(String).filter(k => roleDef(k)))] : [];
  const ed = editionOf(room);
  // 不允许把越界、重复目标或未知角色清洗成一次有效的主动放弃。
  if (ed.strictNightInput && (!Array.isArray(targets) || !Array.isArray(characters)
    || cleanTargets.length !== targets.length || cleanChars.length !== characters.length
    || !targets.every(Number.isInteger) || !characters.every(k => typeof k === 'string'))) {
    throw new Error('夜间选择含有重复或无效的玩家或角色');
  }
  const skipped = Boolean(choice?.optional) && !cleanTargets.length && !cleanChars.length;

  if (!skipped) {
    if (cleanTargets.length !== need) {
      throw new Error(need === 0 ? '无需选择目标，直接确认即可' : `请先在圆桌上选择 ${need} 名玩家`);
    }
    if (choice?.notSelf && cleanTargets.includes(idx)) {
      throw new Error(`【${roleName(role)}】必须选择除你自己以外的一名玩家`);
    }
    if (choice?.excludeLast && cleanTargets.some(t => choice.exclude?.includes(t))) {
      throw new Error('不能连续两晚选择同一名玩家');
    }
    if (choice?.deadOnly && cleanTargets.some(t => room.seats[t].alive)) {
      throw new Error('只能选择死亡的玩家');
    }
    if (choice?.aliveOnly && cleanTargets.some(t => !apparentAlive(room, t))) {
      throw new Error(`【${roleName(role)}】只能选择存活的玩家`);
    }
    if (choice?.characters) {
      const pool = new Set(choice.characters.pool || []);
      if (cleanChars.length !== (choice.characters.count || 1) || cleanChars.some(k => !pool.has(k))) {
        throw new Error(`请为【${roleName(role)}】选择${choice.characters.label || '一个角色'}`);
      }
    } else if (cleanChars.length) {
      throw new Error('今夜不需要选择角色');
    }
  }

  s.nightTargets = skipped ? [] : cleanTargets;
  s.nightChars = skipped ? [] : cleanChars;
  s.nightRole = role;
  s.nightDone = true;
  ed.onSubmit?.(room, idx, role, s.nightTargets);
  const note = ed.actionNote?.(room, idx, role, s.nightTargets, s.nightChars);
  addLog(room, note || `第 ${room.day} 夜：你已确认闭眼，静候黎明钟声。`, { seat: idx, cue: note ? role : null });

  room.updatedAt = clockNow();
  checkNightComplete(room);
}

export function checkNightComplete(room) {
  if (room.phase !== 'night' || room.night) return;
  const allDone = room.seats.every(s => !hasAbility(s) || s.occupantType !== 'human' || s.nightDone);
  // 剧本可以让夜晚结算等一等（例如黄昏被处决的呆瓜还没公开选人）。
  if (allDone && !editionOf(room).holdNight?.(room)) beginNightResolution(room);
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
    aliveAtStart: room.seats.map((s, i) => apparentAlive(room, i)),
    // 本人看到的自己（身份、阵营、获得的能力、死后保留能力）同样冻结在入夜时，见 rules/view.mjs 的 frozenSelfOf。
    seatAtStart: room.seats.map((s, i) => ({
      role: getApparentRole(s) || null, align: alignOf(room, i) || null,
      ...ed.selfIdentity?.(room, i), ability: s.ability || null, keepsAbility: Boolean(s.keepsAbility)
    })),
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
    if (hasAbility(s) && (s.nightTargets?.length || s.nightChars?.length)) {
      room.ledger.push({ t: 'act', day: room.day, seat: s.index, role: app, targets: [...(s.nightTargets || [])], ...(s.nightChars?.length ? { chars: [...s.nightChars] } : {}) });
    }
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
  let seats = room.seats.filter(s => hasAbility(s) && abilityOf(s) === step).map(s => s.index);
  if (room.day !== 1 && editionOf(room).startKnowing?.has(step)) seats = seats.filter(i => room.seats[i].abilityFrom === room.day);
  const custom = editionOf(room).wakeSeats?.[step];
  return custom ? custom(room, seats) : seats;
}

export function runNightQueue(room) {
  if (!room.night) return;
  const ed = editionOf(room);
  let order = nightOrder(room);
  for (let k = 0; k < order.length; k++) {
    const step = order[k];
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
    // 这一步可能让别人当晚获得"开局得知"类能力（哲学家选了钟表匠、麻脸巫婆造出镜像双子）：按新的顺序继续排后面的步骤。
    // 暗流涌动的夜晚顺序整夜不变，这里不会改动。
    const again = nightOrder(room);
    const at = again.indexOf(step);
    if (at !== -1 && (again.length !== order.length || again.some((x, j) => x !== order[j]))) {
      order = again;
      k = at;
    }
  }
  // 无需唤醒某名玩家的整夜裁定。与普通步骤共用挂起、续跑和去重机制。
  if (ed.beforeDawn && !room.night.done.includes('beforeDawn')) {
    const decision = ed.beforeDawn(room);
    if (decision && !settleDecision(room, { ...decision, stepKey: 'beforeDawn' })) return;
    room.night.done.push('beforeDawn');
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

// 同一名玩家一夜里可能因为不同的角色被唤醒两次（例如理发师死后被唤醒的恶魔，当晚又刚获得了别的能力），按"座位:角色"分开记。
const wakeKey = (seat, role) => `${seat}:${role}`;

/** 今夜某座位以某个角色被唤醒时做出的选择；还没唤醒过时为 undefined。 */
export const wakeChoiceOf = (room, seat, role) => room.night?.wakeChoices?.[wakeKey(seat, role)];

function recordWakeChoice(room, seat, role, targets) {
  room.night.wakeChoices = { ...(room.night.wakeChoices || {}), [wakeKey(seat, role)]: [...targets] };
  room.ledger.push({ t: 'act', day: room.day, seat, role, targets: [...targets], wake: true });
}

/** 唤醒时可以点选的座位：notSelf 不能选自己，aliveOnly 只能选存活的玩家，exclude 不能选的座位（例如另一个恶魔）。 */
function wakePool(room, w, { forBot = false } = {}) {
  const ex = new Set(w.exclude || []);
  // 暗流涌动的守鸦人没有限制；AI 代选时沿用 v1 的"不选自己"。
  const noSelf = w.notSelf || (forBot && !w.selfOk);
  return room.seats.map(s => s.index).filter(i => !(noSelf && i === w.seat) && !(w.aliveOnly && !room.seats[i].alive) && !ex.has(i));
}

function autoWakeTargets(room, w) {
  if (w.optional && miscRand() < 0.5) return [];
  return shuffle(wakePool(room, w, { forBot: true }), miscRand).slice(0, w.count);
}

function wakePlayer(room, w, stepKey) {
  if (room.seats[w.seat]?.occupantType !== 'human') {
    recordWakeChoice(room, w.seat, w.role, autoWakeTargets(room, w));
    return true;
  }
  room.night.wake = {
    seat: w.seat, role: w.role, count: w.count, optional: Boolean(w.optional), stepKey, deadline: clockNow() + WAKE_MS,
    ...(w.notSelf ? { notSelf: true } : {}), ...(w.aliveOnly ? { aliveOnly: true } : {}), ...(w.selfOk ? { selfOk: true } : {}),
    ...(w.exclude?.length ? { exclude: [...w.exclude] } : {})
  };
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
  if (clean.length !== w.count && !(w.optional && !clean.length)) throw new Error(`请先在圆桌上选择 ${w.count} 名玩家`);
  const allowed = new Set(wakePool(room, w));
  if (clean.some(x => !allowed.has(x))) {
    throw new Error(w.notSelf && clean.includes(idx) ? '不能选择你自己' : w.aliveOnly && clean.some(x => !room.seats[x].alive) ? '只能选择存活的玩家' : '包含不能选择的玩家');
  }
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
  const p = room.stPending;
  const at = [
    p?.readyAt != null && (p.awaiting === 'timer' || p.awaiting === 'advisor') ? p.readyAt : null,
    n?.wake ? n.wake.deadline : null,
    n?.awaitDawn ? n.holdUntil || 0 : null,
    editionOf(room).timerAt?.(room) ?? null
  ].filter(x => x != null);
  return at.length ? Math.min(...at) : null;
}

/** 处理到点的事项；状态有变化时返回 true。 */
export function runTimers(room) {
  if (editionOf(room).runTimer?.(room)) {
    room.updatedAt = clockNow();
    return true;
  }
  // AI 说书人回复白天的私下请求（博学者、艺术家……）：统一延迟 4–8 秒，避免从回复快慢推断说书人是否"想了很久"。
  // 大模型顾问在回复时刻之前给出的选择存在 p.held；到点还没给出时按统计推荐回复。
  const p = room.stPending;
  if (p?.readyAt != null && (p.awaiting === 'timer' || p.awaiting === 'advisor') && clockNow() >= p.readyAt) {
    return resolveTimedDecision(room);
  }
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

/** by：造成死亡的座位（恶魔袭击时为恶魔），供剧本的死亡钩子判断（例如贤者"被恶魔杀死"）。 */
export function killAtNight(room, i, by = null) {
  const s = room.seats[i];
  if (!s?.alive) return;
  s.alive = false;
  room.night?.deaths.push(i);
  room.ledger.push({ t: 'death', day: room.day, seat: i, cause: 'night' });
  onSeatDeath(room, i, 'night', by);
}

/** 任何死亡之后调用：剧本的死亡钩子（心上人、理发师、呆瓜、贤者……）。暗流涌动没有。 */
export function onSeatDeath(room, i, cause, by = null) {
  editionOf(room).onDeath?.(room, i, cause, by);
}

function finishDawn(room) {
  const deaths = room.night?.deaths || [];
  for (const m of room.night?.outbox || []) addLog(room, m.text, { seat: m.seat, cue: m.cue ?? null });
  room.night = null;
  room.stPending = null;
  room.lastExecutedSeat = null;
  const names = deaths.map(i => `${i + 1} 号「${room.seats[i].name}」`);
  if (room.day === 1 && (!names.length || !editionOf(room).announceFirstNightDeaths)) {
    addLog(room, '☀ 第 1 天黎明到来，昨夜是个平安夜，无人死亡。');
  } else if (names.length) {
    addLog(room, `☀ 第 ${room.day} 天黎明到来，昨夜 ${names.join('、')} 惨遭杀害！`);
  } else {
    addLog(room, `☀ 第 ${room.day} 天黎明到来，昨夜无人死亡！`);
  }

  editionOf(room).onDawn?.(room);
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

  // 剧本里没有猎手时（梦殒春宵）不提公开开枪。
  const slayerHint = scriptRoles(room).slayer ? '（任何人都可以公开宣称猎手开枪）' : '';
  addLog(room, `进入第 ${room.day} 天自由讨论与提名阶段。存活玩家可在公屏或私聊交流，点击圆桌座位可发起提名${slayerHint}。`);
  const aliveBots = room.seats.filter(s => s.alive && s.occupantType === 'bot');
  if (aliveBots.length > 0) {
    const speaker = pick(aliveBots, miscRand);
    const lines = editionOf(room).botLines || [
      '大家可以把首夜或昨晚的线索对一下，留意场上是否有男爵或酒鬼。',
      '先听听有信息位的玩家怎么说，注意投毒者或陌客可能干扰信息。',
      '今天我们可以积极提名试探票型，如果有贞洁者或猎手也可以找机会验证。',
      '如果有共情者、厨师或占卜师查到了关键位置，不妨私聊或公屏给点提示。'
    ];
    addLog(room, pick(lines, miscRand), { kind: 'chat', seat: speaker.index, senderName: `${speaker.index + 1}号 ${speaker.name}` });
  }
  room.updatedAt = clockNow();
}
