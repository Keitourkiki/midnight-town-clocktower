// 房间与座位：创建房间、入座离座、托管、房主与说书人席位、旧房间字段补齐。

import { normalizeStConfig } from '../ai/config.mjs';
import { clockNow } from '../core/clock.mjs';
import { cleanPlayerName } from '../core/text.mjs';
import { checkVoteComplete } from './day.mjs';
import { resumeAutoStoryteller } from './decision.mjs';
import { addLog } from './log.mjs';
import { botNightAct, checkNightComplete, resolveBotWake } from './night.mjs';
import { randomCode } from './random.mjs';
import { DEFAULT_EDITION, roleAlign, roleDef } from './registry.mjs';
import { reminders } from './reminders.mjs';
import { alignOf, getApparentRole } from './seats.mjs';
import { clampSeatCount, getBaseSetup } from './setup-counts.mjs';

export const BOT_NAMES = [
  '林间客', '晚风', '渡鸦', '月白', '无声',
  '拾光', '星回', '寒鸦', '夜行者', '青苔',
  '孤灯', '霜降', '守钟人', '白雾', '荆棘'
];
export const SEAT_SYMBOLS = ['✧', '❀', '☷', '♜', '☽', '♧', '♞', '☸', '⚜', '🏹', '♛', '🛎', '🕯', '⚗', '👁'];

function makeDefaultSeat(i, fillBots) {
  return {
    index: i,
    name: fillBots ? (BOT_NAMES[i] || `旅人${i + 1}`) : `空位 ${i + 1}`,
    occupantType: fillBots ? 'bot' : 'empty',
    playerToken: null,
    ready: fillBots,
    alive: true,
    ghostVote: true,
    role: null,
    drunkAs: null,
    align: null,
    virginUsed: false,
    slayerUsed: false,
    nightDone: false,
    nightTargets: [],
    dayEndReady: false
  };
}

export function createRoomState({ code, hostName, hostToken, fillBots = true, seatCount = 7, allowPresets = false }) {
  const count = clampSeatCount(seatCount);
  const cleanName = cleanPlayerName(hostName);
  const seats = Array.from({ length: count }, (_, i) => {
    const s = makeDefaultSeat(i, fillBots);
    if (i === 0) {
      s.name = cleanName;
      s.occupantType = 'human';
      s.playerToken = hostToken;
      s.ready = true;
    }
    return s;
  });

  const dist = getBaseSetup(count);
  const room = {
    version: 4,
    code,
    edition: DEFAULT_EDITION,
    hostToken,
    seatCount: count,
    storyteller: null,
    phase: 'lobby',
    day: 0,
    fillBots: !!fillBots,
    seats,
    logs: [],
    logSeq: 0,
    reminders: [],
    lastExecutedSeat: null,
    nominated: [],
    nominators: [],
    voteState: null,
    onTheBlock: null,
    winner: null,
    bluffs: [],
    bluffKeys: [],
    allowPresets: Boolean(allowPresets),
    stConfig: normalizeStConfig(null),
    ledger: [],
    stLog: [],
    stPending: null,
    setupDraft: null,
    night: null,
    updatedAt: clockNow()
  };

  addLog(
    room,
    `房间 ${code} 已创建（${count} 人局：${dist.townsfolk}镇民·${dist.outsider}外来者·${dist.minion}爪牙·${dist.demon}恶魔）。房主「${cleanName}」入座 1 号位。`
  );
  return room;
}

export function findSeatByToken(room, playerToken) {
  if (!playerToken) return -1;
  return room.seats.findIndex(s => s.occupantType === 'human' && s.playerToken === playerToken);
}

export function isStorytellerToken(room, playerToken) {
  return Boolean(playerToken && room.storyteller && room.storyteller.playerToken === playerToken);
}

export function setSeatCountState(room, { playerToken, seatCount }) {
  if (room.phase !== 'lobby') {
    throw new Error('只有在大厅等待阶段可以调整房间人数');
  }
  const isSt = isStorytellerToken(room, playerToken);
  if (room.hostToken !== playerToken && !isSt) {
    throw new Error('仅房主或说书人可以修改对局人数');
  }
  const nextCount = clampSeatCount(seatCount);
  const oldCount = room.seats.length;
  if (nextCount === oldCount) {
    room.seatCount = nextCount;
    return;
  }

  if (nextCount > oldCount) {
    for (let i = oldCount; i < nextCount; i++) {
      room.seats.push(makeDefaultSeat(i, room.fillBots));
    }
  } else {
    const displacedHumans = room.seats.slice(nextCount).filter(s => s.occupantType === 'human');
    room.seats = room.seats.slice(0, nextCount);
    for (const h of displacedHumans) {
      const freeIdx = room.seats.findIndex(s => s.occupantType !== 'human');
      if (freeIdx !== -1) {
        room.seats[freeIdx].occupantType = 'human';
        room.seats[freeIdx].playerToken = h.playerToken;
        room.seats[freeIdx].name = h.name;
        room.seats[freeIdx].ready = h.ready;
      }
    }
  }
  room.seats.forEach((s, i) => {
    s.index = i;
  });
  room.seatCount = nextCount;
  const dist = getBaseSetup(nextCount);
  addLog(
    room,
    `👥 房间人数已调整为 ${nextCount} 人局（标准配比：${dist.townsfolk}镇民 · ${dist.outsider}外来者 · ${dist.minion}爪牙 · ${dist.demon}恶魔）。`
  );
  room.updatedAt = clockNow();
}

export function joinRoomState(room, { name, playerToken, preferredSeat }) {
  const cleanName = cleanPlayerName(name);
  if (isStorytellerToken(room, playerToken) && preferredSeat == null) {
    if (cleanName && room.storyteller.name !== cleanName) {
      room.storyteller.name = cleanName;
      room.updatedAt = clockNow();
    }
    return { seat: -1, isStoryteller: true, joined: true };
  }

  let seatIdx = findSeatByToken(room, playerToken);
  if (seatIdx !== -1) {
    if (cleanName && room.seats[seatIdx].name !== cleanName) {
      room.seats[seatIdx].name = cleanName;
      room.updatedAt = clockNow();
    }
    return { seat: seatIdx, joined: true };
  }

  const N = room.seats.length;
  const midGame = !['lobby', 'end'].includes(room.phase);
  if (midGame) {
    ensureRoomFields(room);
    // 对局中只能回到自己原来的座位；看过魔典的人不能再接管玩家座位；其余人需房主批准，避免多开换座偷看身份。
    if (room.grimoireSeen.includes(playerToken)) return { seat: -1, joined: false, reason: '你在本局看过魔典，终局前只能旁观。' };
    const own = room.seatHistory[playerToken];
    if (own != null && room.seats[own]?.occupantType === 'bot') {
      return takeOverSeat(room, own, playerToken, cleanName);
    }
    if (!room.joinRequests.some(r => r.token === playerToken)) {
      room.joinRequests.push({ id: randomCode(8), token: playerToken, name: cleanName, at: clockNow() });
      if (room.joinRequests.length > 20) room.joinRequests.shift();
      addLog(room, `「${cleanName}」申请中途接管一个 AI 托管座位，等待房主批准。`);
    }
    return { seat: -1, joined: false, reason: '对局进行中，已向房主申请接管座位。' };
  }
  let target = -1;
  if (
    typeof preferredSeat === 'number' &&
    preferredSeat >= 0 &&
    preferredSeat < N &&
    room.seats[preferredSeat].occupantType !== 'human'
  ) {
    target = preferredSeat;
  }
  if (target === -1) {
    target = room.seats.findIndex(s => s.occupantType === 'empty');
  }
  if (target === -1) {
    target = room.seats.findIndex(s => s.occupantType === 'bot');
  }

  if (target === -1) {
    return { seat: -1, joined: false, reason: `房间 ${N} 个座位均已有真人玩家入座，当前以旁观视角进入。` };
  }

  const s = room.seats[target];
  s.occupantType = 'human';
  s.playerToken = playerToken;
  s.name = cleanName;
  s.ready = true;
  addLog(room, `「${cleanName}」入座 ${target + 1} 号位。`);
  room.updatedAt = clockNow();
  return { seat: target, joined: true };
}

function takeOverSeat(room, target, playerToken, cleanName) {
  const s = room.seats[target];
  s.occupantType = 'human';
  s.playerToken = playerToken;
  s.name = cleanName;
  s.ready = true;
  room.seatHistory[playerToken] = target;
  room.joinRequests = room.joinRequests.filter(r => r.token !== playerToken);
  // 私聊只按令牌显示：把本局里与这个座位有关的私聊交给接管者（之前的局、大厅里的私聊不带过去）。
  if (room.startedAt != null) {
    for (const l of room.logs) {
      if (l.kind !== 'whisper' || l.phase === 'lobby' || (l.at ?? 0) < room.startedAt) continue;
      if (l.fromSeat === target) l.fromToken = playerToken;
      if (l.toSeat === target) l.toToken = playerToken;
    }
  }
  addLog(room, `「${cleanName}」接管了 ${target + 1} 号座位。`);
  const r = roleDef(getApparentRole(s));
  if (r) addLog(room, `你接管了 ${target + 1} 号位。你的秘密身份是【${r.name}】（${alignOf(room, target) === 'evil' ? '邪恶阵营' : '善良阵营'} · ${r.teamName}）：${r.ability}`, { seat: target, cue: `reveal:${r.key}` });
  room.updatedAt = clockNow();
  return { seat: target, joined: true };
}

/** 房主批准/拒绝中途接管申请。 */
export function hostJoinRequestState(room, { playerToken, requestId, seat, approve = true }) {
  ensureRoomFields(room);
  if (room.hostToken !== playerToken) throw new Error('只有房主可以处理接管申请');
  const req = room.joinRequests.find(r => r.id === requestId);
  if (!req) throw new Error('该申请已失效');
  if (!approve) {
    room.joinRequests = room.joinRequests.filter(r => r !== req);
    room.updatedAt = clockNow();
    return;
  }
  const i = Number(seat);
  if (!room.seats[i] || room.seats[i].occupantType !== 'bot') throw new Error('只能把 AI 托管的座位交给申请者');
  if (room.grimoireSeen.includes(req.token)) throw new Error('该玩家本局看过魔典，不能接管座位');
  takeOverSeat(room, i, req.token, req.name);
}

export function leaveRoomState(room, { playerToken }) {
  if (isStorytellerToken(room, playerToken)) {
    const stName = room.storyteller.name;
    room.storyteller = null;
    addLog(room, `📖 说书人「${stName}」离开了说书人席位，由 AI 说书人接手。`);
    resumeAutoStoryteller(room);
  }
  const seatIdx = findSeatByToken(room, playerToken);
  if (seatIdx !== -1) {
    const s = room.seats[seatIdx];
    const oldName = s.name;

    if (room.phase === 'lobby') {
      s.occupantType = room.fillBots ? 'bot' : 'empty';
      s.playerToken = null;
      s.profileId = null;
      s.name = room.fillBots ? (BOT_NAMES[seatIdx] || `旅人${seatIdx + 1}`) : `空位 ${seatIdx + 1}`;
      s.ready = room.fillBots;
      addLog(room, `「${oldName}」离开了 ${seatIdx + 1} 号位。`);
    } else {
      s.occupantType = 'bot';
      s.playerToken = null;
      s.profileId = null;
      s.name = `${oldName}(托管)`;
      addLog(room, `「${oldName}」暂时离开，${seatIdx + 1} 号位由 AI 自动托管。`);
      autoBotProgress(room);
    }
  }

  if (room.hostToken === playerToken) {
    if (room.storyteller?.playerToken) {
      room.hostToken = room.storyteller.playerToken;
      addLog(room, `房主已移交予说书人「${room.storyteller.name}」。`);
    } else {
      const nextHuman = room.seats.find(x => x.occupantType === 'human' && x.playerToken);
      if (nextHuman) {
        room.hostToken = nextHuman.playerToken;
        // 对局中途自动接手房主的玩家同样不能去说书人席看魔典。
        room.midGameHost = !['lobby', 'end'].includes(room.phase);
        addLog(room, `房主已移交予 ${nextHuman.index + 1} 号「${nextHuman.name}」。`);
      }
    }
  }
  room.updatedAt = clockNow();
}

export function claimSeatState(room, { playerToken, targetSeat, name }) {
  if (room.phase !== 'lobby') {
    throw new Error('对局已开始，无法更换座位');
  }
  const N = room.seats.length;
  if (typeof targetSeat !== 'number' || targetSeat < 0 || targetSeat >= N) {
    throw new Error('无效的座位号');
  }
  const dest = room.seats[targetSeat];
  const curIdx = findSeatByToken(room, playerToken);

  if (dest.occupantType === 'human' && dest.playerToken !== playerToken) {
    throw new Error('该座位已有其他真人玩家');
  }
  if (curIdx === targetSeat) return;

  const cleanName = cleanPlayerName(
    name || (curIdx !== -1 ? room.seats[curIdx].name : room.storyteller?.playerToken === playerToken ? room.storyteller.name : '')
  );

  if (isStorytellerToken(room, playerToken)) {
    room.storyteller = null;
    addLog(room, `📖 「${cleanName}」离开说书人席位，入座玩家席。`);
  }

  if (curIdx !== -1) {
    const oldSeat = room.seats[curIdx];
    oldSeat.occupantType = room.fillBots ? 'bot' : 'empty';
    oldSeat.playerToken = null;
    oldSeat.profileId = null;
    oldSeat.name = room.fillBots ? (BOT_NAMES[curIdx] || `旅人${curIdx + 1}`) : `空位 ${curIdx + 1}`;
    oldSeat.ready = room.fillBots;
  }

  dest.occupantType = 'human';
  dest.playerToken = playerToken;
  dest.name = cleanName;
  dest.ready = true;
  addLog(room, `「${cleanName}」入座到了 ${targetSeat + 1} 号玩家座位。`);
  room.updatedAt = clockNow();
}

export function claimStorytellerState(room, { playerToken, name, leave = false }) {
  // 入座和离席都是明确请求，重复入座不能把正在等待真人的裁定交给 AI。
  const seated = isStorytellerToken(room, playerToken);
  if (seated && leave !== true) return;
  if (!seated && leave === true) return;
  const curIdx = findSeatByToken(room, playerToken);
  const cleanName = cleanPlayerName(
    name || (curIdx !== -1 ? room.seats[curIdx].name : room.storyteller?.playerToken === playerToken ? room.storyteller.name : ''),
    '说书人'
  );

  if (leave === true) {
    const oldName = room.storyteller.name;
    room.storyteller = null;
    addLog(room, `📖 「${oldName}」离开了说书人席位（转为自动说书人模式）。`);
    if (room.phase === 'lobby' && curIdx === -1) {
      joinRoomState(room, { name: cleanName, playerToken });
    }
    resumeAutoStoryteller(room);
    room.updatedAt = clockNow();
    return;
  }

  if (room.storyteller && room.storyteller.playerToken !== playerToken) {
    throw new Error(`说书人席位已有「${room.storyteller.name}」入座`);
  }
  if (!['lobby', 'end'].includes(room.phase) && room.hostToken !== playerToken) {
    throw new Error('对局进行中只有房主可以入座说书人席');
  }
  if (!['lobby', 'end'].includes(room.phase) && room.midGameHost) {
    throw new Error('对局中途接手的房主不能入座说书人席（终局后可以）');
  }

  if (curIdx !== -1) {
    const s = room.seats[curIdx];
    if (room.phase === 'lobby') {
      s.occupantType = room.fillBots ? 'bot' : 'empty';
      s.playerToken = null;
      s.profileId = null;
      s.name = room.fillBots ? (BOT_NAMES[curIdx] || `旅人${curIdx + 1}`) : `空位 ${curIdx + 1}`;
      s.ready = room.fillBots;
    } else {
      s.occupantType = 'bot';
      s.playerToken = null;
      s.profileId = null;
      s.name = `${s.name}(AI补位)`;
      autoBotProgress(room);
    }
  }

  room.storyteller = {
    name: cleanName,
    playerToken
  };
  if (room.stPending) room.stPending.awaiting = 'storyteller'; // 真人接手正在等待大模型的裁定
  ensureRoomFields(room);
  if (!['lobby', 'end'].includes(room.phase) && !room.grimoireSeen.includes(playerToken)) room.grimoireSeen.push(playerToken);
  addLog(room, `📖 「${cleanName}」入座【独立说书人席位】（不占用玩家席，开启全知魔典视角）${['lobby', 'end'].includes(room.phase) ? '' : '。对局进行中入座，终局前不能再回到玩家席'}。`);
  room.updatedAt = clockNow();
}

// 旧版本持久化的房间缺少说书人相关字段，入口处统一补齐。
export function ensureRoomFields(room) {
  room.stConfig = normalizeStConfig(room.stConfig);
  for (const k of ['ledger', 'stLog', 'bluffKeys', 'forecasts', 'joinRequests', 'grimoireSeen']) if (!Array.isArray(room[k])) room[k] = [];
  for (const k of ['stPending', 'setupDraft', 'night', 'recordId', 'advisor', 'coverWorld']) if (room[k] === undefined) room[k] = null;
  reminders(room); // 旧版的中毒、保护、红鲱鱼、管家主人字段迁移成提醒标记
  if (!room.edition) room.edition = DEFAULT_EDITION;
  for (const s of room.seats || []) if (s.align === undefined) s.align = s.role ? roleAlign(s.role) : null;
  if (!room.feedback || typeof room.feedback !== 'object') room.feedback = {};
  if (!room.seatHistory || typeof room.seatHistory !== 'object') room.seatHistory = {};
  delete room.coverWorlds;
}

// 浏览器在 localStorage 里保存的长期匿名档案号，用于跨场次统计玩家水平（可伪造，只影响发身份的参考）。
export const cleanProfileId = v => (typeof v === 'string' && /^[A-Za-z0-9_-]{8,40}$/.test(v) ? v : null);

export function toggleReadyState(room, { playerToken, name }) {
  const idx = findSeatByToken(room, playerToken);
  if (idx === -1) throw new Error('请先点击一个座位入座');
  const s = room.seats[idx];
  if (name && String(name).trim()) {
    s.name = cleanPlayerName(name);
  }
  if (room.phase === 'lobby') {
    s.ready = !s.ready;
    addLog(room, `${idx + 1} 号「${s.name}」${s.ready ? '已准备就绪' : '取消了准备'}。`);
  }
  room.updatedAt = clockNow();
}

export function toggleFillBotsState(room, { playerToken }) {
  if (room.hostToken !== playerToken && !isStorytellerToken(room, playerToken)) {
    throw new Error('仅房主或说书人可切换 AI 补位设置');
  }
  if (room.phase !== 'lobby') {
    throw new Error('只能在等待大厅修改此设置');
  }
  room.fillBots = !room.fillBots;
  room.seats.forEach((s, i) => {
    if (s.occupantType !== 'human') {
      s.occupantType = room.fillBots ? 'bot' : 'empty';
      s.name = room.fillBots ? (BOT_NAMES[i] || `旅人${i + 1}`) : `空位 ${i + 1}`;
      s.ready = room.fillBots;
    }
  });
  addLog(room, room.fillBots ? '房主已开启「空位由 AI 补位玩家自动补齐」。' : '房主已改为「仅限真人入座（开局时未满座仍会自动补齐）」。');
  room.updatedAt = clockNow();
}

/** 房主是否还在房间里（坐在玩家席或说书人席）。房主离开后其他人才能接管。 */
export function hostPresent(room) {
  return room.seats.some(s => s.occupantType === 'human' && s.playerToken === room.hostToken) || room.storyteller?.playerToken === room.hostToken;
}

export function claimHostState(room, { playerToken, name }) {
  const isSt = isStorytellerToken(room, playerToken);
  let idx = findSeatByToken(room, playerToken);
  if (!isSt && idx === -1) {
    const joined = joinRoomState(room, { name, playerToken });
    idx = joined.seat;
  }
  if (!isSt && idx === -1) {
    throw new Error('请先入座玩家席位或说书人席位后再成为房主');
  }
  if (room.hostToken === playerToken) return;
  if (hostPresent(room)) throw new Error('房主仍在房间里，不能接管房主');
  room.hostToken = playerToken;
  // 对局中途接手的房主不能入座说书人席（否则任何人都能等房主离开后去看魔典）；下一局开始时清除。
  room.midGameHost = !['lobby', 'end'].includes(room.phase);
  const label = isSt
    ? `说书人「${room.storyteller.name}」`
    : `${idx + 1} 号「${room.seats[idx].name}」`;
  addLog(room, `👑 ${label}已成为本房间的房主。`);
  room.updatedAt = clockNow();
}

// 玩家中途离开后由 AI 托管：只补上这名托管者的行动，不重置其他人已提交的夜间行动。
function autoBotProgress(room) {
  if (room.phase === 'night' && room.night?.wake) {
    resolveBotWake(room);
  } else if (room.phase === 'night' && !room.night) {
    room.seats.forEach((_, i) => botNightAct(room, i));
    checkNightComplete(room);
  } else if (room.phase === 'vote') {
    checkVoteComplete(room);
  }
}
