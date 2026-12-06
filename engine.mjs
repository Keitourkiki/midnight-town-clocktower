// 午夜镇规则引擎：房间状态机、夜晚结算、投票处决、视角过滤与云同步。服务端与浏览器共用。
import {
  ROLES, ROLE_GROUPS, shuffle, pick, clampSeatCount, getBaseSetup, roleTeam, roleAlign, roleName, poisonedSeat, isPoisoned, cleanPlayerName, clockNow,
  setupRand, ruleRand, miscRand, idRand, secureRand
} from './core.mjs';
import {
  planSetup, describeSetup, rankCandidates, analyzeRoom, normalizeStConfig, sampleCoverWorld, currentFeatures, WIN_FEATURES, gameTarget, washerwomanStranded
} from './storyteller.mjs';
import { KNOWLEDGE } from './knowledge.mjs';

export const BOT_NAMES = [
  '林间客', '晚风', '渡鸦', '月白', '无声',
  '拾光', '星回', '寒鸦', '夜行者', '青苔',
  '孤灯', '霜降', '守钟人', '白雾', '荆棘'
];
export const SEAT_SYMBOLS = ['✧', '❀', '☷', '♜', '☽', '♧', '♞', '☸', '⚜', '🏹', '♛', '🛎', '🕯', '⚗', '👁'];
const CODE_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export const PRESET_ROOMS = {
  VIP888: ['imp', 'poisoner', 'slayer', 'fortune', 'monk', 'empath', 'mayor'],
  GOD666: ['slayer', 'imp', 'scarlet', 'fortune', 'virgin', 'ravenkeeper', 'saint'],
  IMP001: { 1: 'imp' },
  SLAYER: { 1: 'slayer' },
  FORTUN: { 1: 'fortune' },
  RAVEN1: { 1: 'ravenkeeper' },
  SPY001: { 1: 'spy' },
  POISON: { 1: 'poisoner' },
  SCARLT: { 1: 'scarlet' },
  BARON1: { 1: 'baron' },
  DRUNK1: { 1: 'drunk' },
  VIRGIN: { 1: 'virgin' },
  MAYOR1: { 1: 'mayor' },
  SAINT1: { 1: 'saint' },
  MONK01: { 1: 'monk' },
  SOLDIR: { 1: 'soldier' },
  BUTLER: { 1: 'butler' },
  RECLUS: { 1: 'recluse' },
  CHEF01: { 1: 'chef' },
  EMPATH: { 1: 'empath' },
  UNDERT: { 1: 'undertaker' },
  WASH01: { 1: 'washerwoman' },
  LIBR01: { 1: 'librarian' },
  INVEST: { 1: 'investigator' }
};

export function resolvePreset(code, N) {
  const c = String(code || '').trim().toUpperCase();
  const out = {};
  const p = PRESET_ROOMS[c];
  if (typeof p === 'string' && ROLES[p]) out[0] = p;
  else if (Array.isArray(p)) p.forEach((r, i) => { if (i < N && ROLES[r]) out[i] = r; });
  else if (p && typeof p === 'object') {
    for (const [k, r] of Object.entries(p)) {
      const idx = Number(k) - 1;
      if (idx >= 0 && idx < N && ROLES[r]) out[idx] = r;
    }
  } else {
    const m = c.match(/^S?(\d{1,2})?([A-Z]{3,12})$/);
    if (m) {
      const idx = Math.max(0, Math.min(N - 1, (Number(m[1]) || 1) - 1));
      const slug = m[2].toLowerCase();
      const key = Object.keys(ROLES).find(k => k === slug || (slug.length >= 4 && k.startsWith(slug)));
      if (key) out[idx] = key;
    }
  }
  return out;
}

/** 编号（日志、裁定、申请、对局记录、房间号）。 */
export function randomCode(len = 6, rand = idRand) {
  let out = '';
  for (let i = 0; i < len; i++) {
    out += CODE_CHARS[Math.floor(rand() * CODE_CHARS.length)];
  }
  return out;
}

/** 凭据（玩家令牌、档案号）：只用不可注入的加密随机数。 */
export function secureCode(len = 16) {
  return randomCode(len, secureRand);
}

const ruleChance = p => ruleRand() < p;
const miscChance = p => miscRand() < p;

function nowTime() {
  const d = new Date(clockNow());
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function addLog(room, text, opts = {}) {
  room.logs.push({
    id: randomCode(10),
    at: clockNow(),
    day: room.day || 0,
    phase: room.phase,
    text: String(text).slice(0, 350),
    kind: opts.kind || (opts.seat != null ? 'private' : 'system'),
    seat: opts.seat ?? null,
    fromSeat: opts.fromSeat ?? null,
    toSeat: opts.toSeat ?? null,
    fromToken: opts.fromToken || null,
    toToken: opts.toToken || null,
    senderName: opts.senderName || null,
    time: nowTime()
  });
  if (room.logs.length > 260) {
    room.logs = room.logs.slice(-260);
  }
  room.updatedAt = clockNow();
}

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
    masterSeat: null,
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
    hostToken,
    seatCount: count,
    storyteller: null,
    phase: 'lobby',
    day: 0,
    fillBots: !!fillBots,
    seats,
    logs: [],
    logSeq: 0,
    redHerring: null,
    poisoned: null,
    monkProtected: null,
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

export function getApparentRole(seat) {
  if (!seat) return null;
  if (seat.role === 'drunk' && seat.drunkAs) return seat.drunkAs;
  return seat.role;
}

export function getTrueRoleDisplayName(seat) {
  if (!seat || !seat.role || !ROLES[seat.role]) return '未知';
  if (seat.role === 'drunk' && seat.drunkAs && ROLES[seat.drunkAs]) {
    return `酒鬼(以为是${ROLES[seat.drunkAs][0]})`;
  }
  return ROLES[seat.role][0];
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
  addLog(room, `「${cleanName}」接管了 ${target + 1} 号座位。`);
  const r = ROLES[getApparentRole(s)];
  if (r) addLog(room, `你接管了 ${target + 1} 号位。你的秘密身份是【${r[0]}】（${r[4] === 'evil' ? '邪恶阵营' : '善良阵营'} · ${r[1]}）：${r[2]}`, { seat: target });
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
  const curIdx = findSeatByToken(room, playerToken);
  const cleanName = cleanPlayerName(
    name || (curIdx !== -1 ? room.seats[curIdx].name : room.storyteller?.playerToken === playerToken ? room.storyteller.name : ''),
    '说书人'
  );

  if (leave || isStorytellerToken(room, playerToken)) {
    if (isStorytellerToken(room, playerToken)) {
      const oldName = room.storyteller.name;
      room.storyteller = null;
      addLog(room, `📖 「${oldName}」离开了说书人席位（转为自动说书人模式）。`);
      if (room.phase === 'lobby' && findSeatByToken(room, playerToken) === -1) {
        joinRoomState(room, { name: cleanName, playerToken });
      }
      resumeAutoStoryteller(room);
      room.updatedAt = clockNow();
    }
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
  for (const k of ['stPending', 'setupDraft', 'night', 'recordId', 'advisor', 'coverWorld', 'poisonedBy', 'stPoison']) if (room[k] === undefined) room[k] = null;
  if (!room.feedback || typeof room.feedback !== 'object') room.feedback = {};
  if (!room.seatHistory || typeof room.seatHistory !== 'object') room.seatHistory = {};
  delete room.coverWorlds;
}

// 浏览器在 localStorage 里保存的长期匿名档案号，用于跨场次统计玩家水平（可伪造，只影响发身份的参考）。
const cleanProfileId = v => (typeof v === 'string' && /^[A-Za-z0-9_-]{8,40}$/.test(v) ? v : null);

export function applyAction(room, action, b = {}, playerToken) {
  ensureRoomFields(room);
  const profileId = cleanProfileId(b.profileId);
  if (profileId) {
    const idx = findSeatByToken(room, playerToken);
    if (idx !== -1 && room.phase === 'lobby') room.seats[idx].profileId = profileId;
  }
  const p = { ...b, playerToken, targetSeat: Number(b.targetSeat), seatCount: Number(b.seatCount), leave: Boolean(b.leave), yes: Boolean(b.yes), force: Boolean(b.force), senderName: b.name };
  const fn = {
    join: joinRoomState, leave: leaveRoomState, claim_seat: claimSeatState, claim_storyteller: claimStorytellerState,
    set_seat_count: setSeatCountState, ready: toggleReadyState, toggle_bots: toggleFillBotsState, claim_host: claimHostState,
    start: startGameState, night_action: submitNightActionState, slayer_shot: slayerShotState, nominate: nominateState,
    vote: castVoteState, advance: advanceDayState, chat: sendChatState, whisper: sendWhisperState,
    st_config: setStorytellerConfigState, st_setup: storytellerSetupState, st_decide: storytellerDecideState,
    st_auto: storytellerAutoState, st_tool: storytellerToolState, feedback: submitFeedbackState,
    join_request: hostJoinRequestState
  }[action];
  if (!fn) throw new Error(`未知操作: ${action}`);
  if (action === 'join') p.preferredSeat = b.preferredSeat;
  if (action === 'join_request') p.approve = b.approve !== false;
  fn(room, p);
  if (profileId && room.phase === 'lobby') {
    const idx = findSeatByToken(room, playerToken);
    if (idx !== -1) room.seats[idx].profileId = profileId;
  }
}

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

export function getNightRequiredCount(apparentRole, day) {
  if (apparentRole === 'fortune') return 2;
  if (apparentRole === 'poisoner') return 1;
  if (apparentRole === 'butler') return 1;
  if (apparentRole === 'monk' && day >= 2) return 1;
  if (apparentRole === 'imp' && day >= 2) return 1;
  if (apparentRole === 'ravenkeeper' && day >= 2) return 1;
  return 0;
}

// ───────────────────────── 开局：配板与发身份 ─────────────────────────

// 有长期档案号时按档案统计（服务端会跨房间累积），否则退回本次会话令牌。
export const historyKey = (room, i) => {
  const s = room.seats[i];
  if (s.occupantType === 'human' && s.profileId) return `pf_${s.profileId}`;
  return s.playerToken || `seat_${i}`;
};

function seatInfoOf(room) {
  return room.seats.map((s, i) => ({ human: s.occupantType === 'human', hist: room.playerHistory?.[historyKey(room, i)] || null }));
}

// 客户端只能上传自己的历史记录，数值做范围校验；服务端已有档案时以服务端为准。
function mergeClientHistory(room, clientHistory, playerToken) {
  room.playerHistory = room.playerHistory || {};
  const v = clientHistory && typeof clientHistory === 'object' ? clientHistory[playerToken] : null;
  const seat = findSeatByToken(room, playerToken);
  const key = seat !== -1 ? historyKey(room, seat) : playerToken;
  if (!playerToken || !v || typeof v !== 'object' || room.playerHistory[key]) return;
  const num = x => Math.max(0, Math.min(999, Math.floor(Number(x) || 0)));
  const roles = {};
  for (const [r, c] of Object.entries(v.roles || {})) if (ROLES[r]) roles[r] = num(c);
  const games = num(v.games);
  room.playerHistory[key] = {
    roles,
    lastRole: ROLES[v.lastRole] ? v.lastRole : null,
    lastAlign: v.lastAlign === 'good' || v.lastAlign === 'evil' ? v.lastAlign : null,
    alignStreak: num(v.alignStreak),
    games,
    wins: Math.min(num(v.wins), games)
  };
}

function recordAssignmentHistory(room) {
  room.playerHistory = room.playerHistory || {};
  room.seats.forEach((s, i) => {
    const key = historyKey(room, i);
    const role = room.setupRoles?.[i] || s.role;
    const align = roleAlign(role) || 'good';
    const h = room.playerHistory[key] || (room.playerHistory[key] = { roles: {}, lastRole: null, lastAlign: null, alignStreak: 0, games: 0, wins: 0 });
    h.roles = h.roles || {};
    h.roles[role] = (h.roles[role] || 0) + 1;
    h.alignStreak = h.lastAlign === align ? (h.alignStreak || 1) + 1 : 1;
    h.lastRole = role;
    h.lastAlign = align;
  });
}

function recordResults(room) {
  const winAlign = String(room.winner || '').includes('邪恶') ? 'evil' : 'good';
  room.seats.forEach((s, i) => {
    if (s.occupantType !== 'human') return;
    const h = room.playerHistory?.[historyKey(room, i)];
    if (!h) return;
    h.games = (h.games || 0) + 1;
    if (roleAlign(s.role) === winAlign) h.wins = (h.wins || 0) + 1;
  });
}

// 每天开始与结束时记录一次实时局势估算与特征，供真实数据校准。
function recordForecast(room, when) {
  if (!room.seats.some(s => s.role)) return;
  const a = analyzeRoom(room);
  const f = currentFeatures(room);
  room.forecasts.push({ day: room.day, when, p: a?.pGood ?? null, x: f.x ? f.x.map(v => Math.round(v * 1000) / 1000) : null });
}

/** 去掉所有「昵称」：记录与发给大模型的文本里只保留座位号。 */
export function scrubNames(value) {
  if (typeof value === 'string') return value.replace(/「[^」]*」/g, '');
  if (Array.isArray(value)) return value.map(scrubNames);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubNames(v)]));
  return value;
}

/** 当前配板是否符合官方配比（说书人手动改出的非标准配板不参与角色强度校准）。 */
function isStandardSetup(roles) {
  const N = roles.length;
  const base = getBaseSetup(N);
  const std = roles.includes('baron') ? { ...base, townsfolk: base.townsfolk - 2, outsider: base.outsider + 2 } : base;
  const count = team => roles.filter(r => roleTeam(r) === team).length;
  return count('townsfolk') === std.townsfolk && count('outsider') === Math.min(4, std.outsider) && count('minion') === std.minion && count('demon') === 1;
}

/**
 * 一局结束后的结构化记录（不含令牌与玩家昵称）。服务端负责追加到 .data/records/*.jsonl，
 * 并把 seats[].profileId 替换成不可逆的匿名编号。
 */
export function buildGameRecord(room) {
  const winAlign = String(room.winner || '').includes('邪恶') ? 'evil' : 'good';
  const roles = room.setupRoles || room.seats.map(s => s.role);
  return scrubNames({
    type: 'game',
    v: 2,
    id: room.recordId,
    startedAt: room.startedAt ? new Date(room.startedAt).toISOString() : null,
    endedAt: new Date(clockNow()).toISOString(),
    durationMin: room.startedAt ? Math.round((clockNow() - room.startedAt) / 6000) / 10 : null,
    knowledge: KNOWLEDGE.version,
    features: WIN_FEATURES,
    players: room.seats.length,
    humans: room.seats.filter(s => s.occupantType === 'human').length,
    config: room.stConfig,
    targetJitter: room.stTargetJitter ?? 0,
    humanStoryteller: Boolean(room.storyteller),
    advisor: room.advisor || null,
    presetLocks: room.presetLocks || 0,
    standardSetup: isStandardSetup(roles),
    seats: room.seats.map((s, i) => ({
      seat: i,
      human: s.occupantType === 'human',
      profileId: s.occupantType === 'human' ? s.profileId || null : null,
      role: roles[i],
      finalRole: s.role,
      drunkAs: s.drunkAs || null,
      align: roleAlign(roles[i]),
      alive: s.alive
    })),
    setup: {
      roles,
      redHerring: room.redHerring,
      bluffKeys: room.bluffKeys,
      ...(room.setupSummary || {})
    },
    ledger: room.ledger,
    decisions: room.stLog,
    forecasts: room.forecasts,
    outcome: { winner: room.winner, winAlign, days: room.day }
  });
}

// 终局问卷。玩家亮完身份后对"哪方占优"的判断会被胜负污染，所以玩家主要回答体验类问题：
//   suspense 悬念：0 很早看穿 / 1 中盘分晓 / 2 胶着到最后
//   agency   能动感：0 没有 / 1 有一点 / 2 我的选择影响了结局
//   natural  我收到的信息：0 一眼看出不对劲 / 1 略怪 / 2 自然（没收到信息可不答）
//   shared   我在线下分享自己的信息：0 没分享 / 1 只告诉少数人 / 2 公开说过
//   fun 1–5；balance −2…2（邪恶明显占优…善良明显占优，主要请说书人回答，玩家可选）
const FEEDBACK_FIELDS = { suspense: [0, 2], agency: [0, 2], natural: [0, 2], shared: [0, 2], fun: [1, 5], balance: [-2, 2] };

export function submitFeedbackState(room, body) {
  const { playerToken } = body;
  if (room.phase !== 'end' || !room.recordId) throw new Error('对局结束后才能评价');
  const isSt = isStorytellerToken(room, playerToken);
  const seat = findSeatByToken(room, playerToken);
  if (!isSt && seat === -1) throw new Error('只有本局玩家或说书人可以评价');
  const key = isSt ? 'st' : `s${seat}`;
  const entry = { ...(room.feedback[key] || {}) };
  let any = false;
  for (const [f, [lo, hi]] of Object.entries(FEEDBACK_FIELDS)) {
    if (body[f] == null || body[f] === '') continue;
    const v = Math.round(Number(body[f]));
    if (!(v >= lo && v <= hi)) throw new Error('评价选项无效');
    entry[f] = v;
    any = true;
  }
  if (!any) throw new Error('请至少选择一项评价');
  Object.assign(entry, {
    seat: isSt ? null : seat,
    storyteller: isSt,
    align: isSt ? null : roleAlign(room.setupRoles?.[seat] || room.seats[seat].role),
    at: clockNow()
  });
  room.feedback[key] = entry;
  room.updatedAt = clockNow();
}

function pushStLog(room, entry) {
  room.stLog.push({ day: room.day || 0, phase: room.phase, ...entry });
  if (room.stLog.length > 200) room.stLog = room.stLog.slice(-200);
}

function setupLabel(roles) {
  return roles.map((r, i) => `${i + 1}${roleName(r)}`).join(' ');
}

export function startGameState(room, { playerToken, clientHistory }) {
  const seatIdx = findSeatByToken(room, playerToken);
  const isSt = isStorytellerToken(room, playerToken);
  if (room.hostToken !== playerToken && !isSt && seatIdx !== 0) {
    throw new Error('仅房主或说书人可以开启新对局');
  }
  mergeClientHistory(room, clientHistory, playerToken);

  const N = room.seats.length;
  room.seatCount = N;
  room.seats.forEach((s, i) => {
    if (s.occupantType === 'empty') {
      s.occupantType = 'bot';
      s.name = BOT_NAMES[i] || `旅人${i + 1}`;
    }
    Object.assign(s, {
      ready: true, alive: true, ghostVote: true, role: null, drunkAs: null, masterSeat: null,
      virginUsed: false, slayerUsed: false, slayerHit: false, nightDone: false, nightTargets: [], dayEndReady: false
    });
  });
  Object.assign(room, {
    review: null, winner: null, day: 0, poisoned: null, monkProtected: null, lastExecutedSeat: null,
    nominated: [], nominators: [], voteState: null, onTheBlock: null, redHerring: null, bluffs: [], bluffKeys: [],
    ledger: [], stLog: [], stPending: null, night: null, setupDraft: null, setupSummary: null, setupRoles: null,
    forecasts: [], coverWorld: null, feedback: {}, recordId: null, poisonedBy: null, stPoison: null, joinRequests: [], midGameHost: false,
    grimoireSeen: room.storyteller ? [room.storyteller.playerToken] : [],
    seatHistory: Object.fromEntries(room.seats.filter(s => s.occupantType === 'human').map(s => [s.playerToken, s.index])),
    startedAt: clockNow(),
    stTargetJitter: Math.round(((setupRand() + setupRand() + setupRand() - 1.5) / 1.5) * (KNOWLEDGE.storyteller?.targetJitter ?? 0) * 1000) / 1000
  });
  delete room.coverWorlds;

  const locks = room.allowPresets ? resolvePreset(room.code, N) : {};
  room.presetLocks = Object.keys(locks).length;
  const plan = planSetup({ seatInfo: seatInfoOf(room), locks, config: room.stConfig });
  if (room.storyteller) {
    room.phase = 'setup';
    room.setupDraft = { ...plan, edited: false, ai: { roles: [...plan.roles], pGood: plan.pGood } };
    addLog(room, `📖 说书人「${room.storyteller.name}」正在为 ${N} 人局分配身份，请稍候…`);
    return room;
  }
  applySetupPlan(room, plan, 'AI');
  return room;
}

function validateSetupDraft(room, d) {
  const N = room.seats.length;
  if (!Array.isArray(d.roles) || d.roles.length !== N) throw new Error('身份列表与座位数不一致');
  const roles = d.roles.map(r => String(r));
  if (roles.some(r => !ROLES[r])) throw new Error('存在未知角色');
  if (new Set(roles).size !== N) throw new Error('同一角色不能分给两名玩家');
  if (roles.filter(r => r === 'imp').length !== 1) throw new Error('场上需要恰好一名小恶魔');

  const outTownsfolk = ROLE_GROUPS.townsfolk.filter(r => !roles.includes(r));
  let drunkAs = null;
  if (roles.includes('drunk')) {
    drunkAs = outTownsfolk.includes(d.drunkAs) ? d.drunkAs : pick(outTownsfolk, setupRand) || null;
  }
  const goodSeats = roles.map((_, i) => i).filter(i => roleAlign(roles[i]) === 'good');
  const rh = Number(d.redHerring);
  const redHerring = goodSeats.includes(rh) ? rh : goodSeats.length ? pick(goodSeats, setupRand) : null;
  const bluffOk = r => ROLES[r] && roleAlign(r) === 'good' && r !== 'drunk' && r !== drunkAs && !roles.includes(r);
  const bluffKeys = [...new Set((Array.isArray(d.bluffKeys) ? d.bluffKeys : []).filter(bluffOk))].slice(0, 3);
  for (const r of shuffle([...ROLE_GROUPS.townsfolk, ...ROLE_GROUPS.outsider], setupRand)) {
    if (bluffKeys.length >= 3) break;
    if (bluffOk(r) && !bluffKeys.includes(r)) bluffKeys.push(r);
  }
  return { roles, drunkAs, redHerring, bluffKeys };
}

export function storytellerSetupState(room, { playerToken, op, roles, drunkAs, redHerring, bluffKeys }) {
  requireStoryteller(room, playerToken);
  if (room.phase !== 'setup' || !room.setupDraft) throw new Error('当前不在发身份阶段');
  if (op === 'regen') {
    const plan = planSetup({ seatInfo: seatInfoOf(room), locks: room.allowPresets ? resolvePreset(room.code, room.seats.length) : {}, config: room.stConfig });
    room.setupDraft = { ...plan, edited: false, ai: { roles: [...plan.roles], pGood: plan.pGood } };
  } else if (op === 'update') {
    const draft = validateSetupDraft(room, { roles, drunkAs, redHerring, bluffKeys });
    const desc = describeSetup({ ...draft, seatInfo: seatInfoOf(room) });
    if (!isStandardSetup(draft.roles)) {
      const base = getBaseSetup(draft.roles.length);
      const baron = draft.roles.includes('baron');
      const want = `${base.townsfolk - (baron ? 2 : 0)} 镇民 / ${Math.min(4, base.outsider + (baron ? 2 : 0))} 外来者 / ${base.minion} 爪牙 / 1 恶魔`;
      desc.notes = [`⚠ 非标准配比（标准应为 ${want}${baron ? '，含男爵 +2 外来者' : ''}）：允许开局，但胜率估算不再可靠，本局也不参与角色强度校准。`, ...(desc.notes || [])];
    }
    if (washerwomanStranded(draft.roles)) {
      desc.notes = ['⚠ 洗衣妇是场上唯一的镇民、又没有间谍：健康的洗衣妇首夜没有任何合法信息可给。建议换掉洗衣妇或加入间谍。', ...(desc.notes || [])];
    }
    room.setupDraft = { ...room.setupDraft, ...draft, ...desc, edited: true };
  } else if (op === 'confirm') {
    applySetupPlan(room, room.setupDraft, room.setupDraft.edited ? '说书人' : '说书人（采纳 AI）');
  } else {
    throw new Error('未知的发身份操作');
  }
  room.updatedAt = clockNow();
}

function applySetupPlan(room, plan, by) {
  const N = room.seats.length;
  room.seats.forEach((s, i) => {
    s.role = plan.roles[i];
    s.drunkAs = s.role === 'drunk' ? plan.drunkAs : null;
  });
  room.redHerring = plan.redHerring ?? null;
  room.bluffKeys = [...(plan.bluffKeys || [])];
  room.bluffs = room.bluffKeys.map(roleName);
  room.setupSummary = {
    pGood: plan.pGood, score: plan.score ?? null, notes: plan.notes || [], by,
    drunkAs: plan.drunkAs ?? null, aiRoles: plan.ai?.roles || null, aiPGood: plan.ai?.pGood ?? null
  };
  room.setupRoles = [...plan.roles];
  room.setupDraft = null;
  pushStLog(room, {
    title: '开局配板与发身份',
    chosen: setupLabel(plan.roles),
    recommended: plan.ai ? setupLabel(plan.ai.roles) : null,
    followed: !plan.edited,
    by,
    pAfter: plan.pGood,
    target: plan.target ?? null
  });

  room.day = 1;
  room.phase = 'night';
  const baseDist = getBaseSetup(N);
  const humanCount = room.seats.filter(s => s.occupantType === 'human').length;
  const stDesc = room.storyteller ? ` · 说书人「${room.storyteller.name}」主持` : ' · AI 说书人主持';
  addLog(room, `═══ 钟声敲响，${N} 人局新故事开启（${humanCount} 真人 / ${N - humanCount} AI${stDesc} · 标准基准 ${baseDist.townsfolk}镇/${baseDist.outsider}外/${baseDist.minion}爪/${baseDist.demon}恶魔）═══`);
  addLog(room, '第 1 夜降临。所有旅人请闭眼，查看右侧你的秘密身份与首夜指引。');
  room.seats.forEach((s, i) => {
    const r = ROLES[getApparentRole(s)];
    addLog(room, `你的秘密身份是【${r[0]}】（${r[4] === 'evil' ? '邪恶阵营' : '善良阵营'} · ${r[1]}）。能力：${r[2]}`, { seat: i });
  });
  announceEvilTeam(room);
  setupNight(room);
}

function announceEvilTeam(room) {
  const N = room.seats.length;
  const hasBaron = room.seats.some(s => s.role === 'baron');
  const impIdx = room.seats.findIndex(s => s.role === 'imp');
  const minionIdxs = room.seats.map((_, i) => i).filter(i => roleTeam(room.seats[i].role) === 'minion');
  const baronNote = i => (hasBaron && room.seats[i].role === 'baron' ? '你的【男爵】能力已使场上额外增加了 2 名外来者！' : '');
  if (impIdx === -1) return;
  if (N >= 7) {
    const minionText = minionIdxs.map(m => `${m + 1}号「${room.seats[m].name}」`).join('、');
    addLog(room, `【恶魔首夜信息】你的爪牙同伴是：${minionText || '无'}。本局不在场的三个善良身份伪装：${room.bluffs.join('、')}。`, { seat: impIdx });
    for (const mIdx of minionIdxs) {
      const otherMinions = minionIdxs.filter(x => x !== mIdx).map(x => `${x + 1}号「${room.seats[x].name}」`);
      addLog(room, `【爪牙首夜信息】你的恶魔（小恶魔）是 ${impIdx + 1} 号「${room.seats[impIdx].name}」${otherMinions.length ? `；其他爪牙同伴：${otherMinions.join('、')}` : ''}。${baronNote(mIdx)}`, { seat: mIdx });
    }
  } else {
    addLog(room, `【弦月局规则】当前为 ${N} 人弦月局，恶魔与爪牙首夜互不认识，且恶魔不获得不在场伪装身份。`, { seat: impIdx });
    for (const mIdx of minionIdxs) {
      addLog(room, `【弦月局规则】当前为 ${N} 人弦月局，爪牙与恶魔首夜互不认识，请通过发言寻找同伴。${baronNote(mIdx)}`, { seat: mIdx });
    }
  }
}

// ───────────────────────── 夜晚：玩家行动 ─────────────────────────

function setupNight(room) {
  room.night = null;
  room.seats.forEach(s => {
    s.nightDone = !s.alive;
    s.nightTargets = [];
    s.dayEndReady = false;
  });
  room.seats.forEach((_, i) => botNightAct(room, i));
  checkNightComplete(room);
}

function botNightAct(room, i) {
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
    s.masterSeat = t;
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

function checkNightComplete(room) {
  if (room.phase !== 'night' || room.night) return;
  const allDone = room.seats.every(s => !s.alive || s.occupantType !== 'human' || s.nightDone);
  if (allDone) beginNightResolution(room);
}

export function isHealthy(room, idx) {
  const s = room.seats[idx];
  return Boolean(s && s.role !== 'drunk' && !isPoisoned(room, idx));
}

function livingNeighbors(room, idx) {
  const N = room.seats.length;
  const find = dir => {
    for (let step = 1; step < N; step++) {
      const cand = (idx + dir * step + N * N) % N;
      if (room.seats[cand].alive) return cand;
    }
    return -1;
  };
  return [...new Set([find(-1), find(1)].filter(x => x !== -1 && x !== idx))];
}

function checkScarletWomanTakeover(room, aliveBeforeDeath) {
  const impAlive = room.seats.some(s => s.alive && s.role === 'imp');
  if (impAlive) return false;
  if (aliveBeforeDeath < 5) return false;

  const scarlet = room.seats.find(s => s.alive && s.role === 'scarlet' && isHealthy(room, s.index));
  if (!scarlet) return false;

  scarlet.role = 'imp';
  room.ledger?.push({ t: 'scarlet', day: room.day, seat: scarlet.index });
  addLog(
    room,
    `💋 【红唇女郎继任】原小恶魔已死亡，且当时场上有 ${aliveBeforeDeath} 名玩家存活（≥5人），你已秘密化身为新的【小恶魔】！`,
    { seat: scarlet.index }
  );
  return true;
}

// ───────────────────────── 夜晚：说书人按夜晚顺序结算 ─────────────────────────
// 每一步要么直接生效，要么生成一个"裁量点"（合法候选 + AI 推荐）。
// 无真人说书人时直接采纳 AI 推荐；有真人说书人时停在该步等待拍板。

const NIGHT_ORDER_FIRST = ['poisoner', 'washerwoman', 'librarian', 'investigator', 'chef', 'empath', 'fortune', 'butler', 'spy'];
const NIGHT_ORDER_OTHER = ['poisoner', 'monk', 'imp', 'ravenkeeper', 'empath', 'fortune', 'undertaker', 'butler', 'spy'];

const seatLabel = (room, i) => `${i + 1} 号「${room.seats[i].name}」`;
const othersOf = (room, idx) => room.seats.map((_, i) => i).filter(i => i !== idx);
const sample = (arr, k) => shuffle(arr, ruleRand).slice(0, k);
const TAG_FALSE = '假信息（醉/毒）';
const TAG_TRUE_DROISONED = '真实（醉/毒也可给真）';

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
  room.poisoned = null;
  room.poisonedBy = null;
  room.monkProtected = null;
  // 入夜时也记一次特征：只有这时"今夜待发的真人信息"不为 0，校准脚本才能学到这一项的系数。
  recordForecast(room, 'night');
  runNightQueue(room);
}

// 夜里的私密信息先放进待发箱，黎明时统一送达。
function nightPrivate(room, text, seat) {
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

function runNightQueue(room) {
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

function trimCandidates(sorted, recommended) {
  const keep = sorted.slice(0, 10);
  const add = c => c && !keep.includes(c) && keep.push(c);
  add(sorted.find(c => c.key === recommended));
  add(sorted.find(c => c.truthful));
  add(sorted.find(c => c.cover));
  add(sorted.find(c => c.bluff));
  return keep;
}

// 大模型代为裁定时，只能在"与统计最优项效用接近"的候选里选（至少 2 个、至多 5 个），局势仍由统计模型把关。
function advisorPool(sorted) {
  const best = sorted[0]?.util ?? 0;
  const ok = c => best - (c.util ?? best) <= 0.04 && (c.surprise ?? 0) < 2.5;
  let pool = sorted.filter(ok).slice(0, 5);
  if (pool.length < 2) pool = sorted.slice(0, 2);
  // 给大模型留一个有叙事素材的选项（掩护世界一致 / 顺着恶魔伪装）。
  const flavored = sorted.find(c => ok(c) && (c.cover || c.bluff || c.bluffMatch) && !pool.includes(c));
  if (flavored) pool = pool.length >= 5 ? [...pool.slice(0, 4), flavored] : [...pool, flavored];
  return pool.map(c => c.key);
}

// 返回 true 表示已结算；false 表示已挂起，等待真人说书人或服务端的大模型顾问。
function settleDecision(room, d) {
  if (!d.candidates.length) return true;
  const ranked = rankCandidates(room, d.candidates, d.meta || { seat: d.infoSeat });
  const kept = trimCandidates(ranked.sorted, ranked.recommended);
  const pending = {
    id: `${room.day}-${d.stepKey || d.kind}-${room.stLog.length}-${Math.floor(idRand() * 1e6)}`,
    kind: d.kind,
    title: d.title,
    desc: d.desc || '',
    seat: d.seat ?? null,
    prefix: d.prefix || '',
    stepKey: d.stepKey || null,
    allowCustom: Boolean(d.allowCustom),
    pBefore: ranked.pBefore,
    target: ranked.target,
    recommended: ranked.recommended,
    candidates: kept,
    more: ranked.sorted.filter(c => !kept.includes(c)).slice(0, 60),
    advisorKeys: advisorPool(ranked.sorted),
    features: ranked.features,
    awaiting: null,
    advice: null
  };
  const pause = normalizeStConfig(room.stConfig).pause;
  const branching = pending.candidates.length + pending.more.length > 1;
  const humanReview = room.storyteller && !room.night?.autoRest && (branching || (pause === 'all' && pending.allowCustom));
  const advisorReview = !room.storyteller && room.advisor === 'llm' && !room.night?.autoRest && branching && !room.llmPaused;
  if (humanReview || advisorReview) {
    pending.awaiting = humanReview ? 'storyteller' : 'advisor';
    room.stPending = pending;
    room.updatedAt = clockNow();
    return false;
  }
  applyDecision(room, pending, pending.recommended, null, room.storyteller ? '说书人（自动放行）' : 'AI');
  return true;
}

const anonText = text => String(text || '').replace(/「[^」]*」/g, '');
const findCandidate = (p, key) => p.candidates.find(c => c.key === key) || (p.more || []).find(c => c.key === key);

function applyDecision(room, p, key, customText, by, note = null) {
  const cand = customText ? null : findCandidate(p, key);
  if (!cand && !customText) throw new Error('无效的选项');
  if (p.kind === 'info') {
    const text = customText || cand.msg;
    nightPrivate(room, `${p.prefix}${text}`, p.seat);
    if (room.night && room.seats[p.seat]?.occupantType === 'human') room.night.pendingInfo = Math.max(0, room.night.pendingInfo - 1);
    room.ledger.push({
      t: 'info', day: room.day, seat: p.seat, human: room.seats[p.seat]?.occupantType === 'human',
      role: getApparentRole(room.seats[p.seat]), healthy: isHealthy(room, p.seat),
      ev: cand?.evidence || null, truthful: cand ? cand.truthful : null, tag: cand?.tag || null,
      cover: Boolean(cand?.cover), custom: Boolean(customText), text: anonText(`${p.prefix}${text}`).slice(0, 200)
    });
  } else if (p.kind === 'kill') {
    const { victim, bounced, mayor } = cand.effect;
    if (bounced != null) room.ledger.push({ t: 'saved', day: room.day, seat: mayor, by: 'mayor', to: bounced });
    if (bounced != null && victim == null) markSaved(room, bounced);
    if (victim != null) killAtNight(room, victim);
  } else if (p.kind === 'starpass') {
    becomeImpByStarpass(room, cand.effect.heir);
  }
  const rec = findCandidate(p, p.recommended);
  pushStLog(room, {
    title: p.title,
    chosen: customText ? `自定义：${customText}` : `${cand.label}${cand.tag ? `（${cand.tag}）` : ''}`,
    recommended: rec ? rec.label : null,
    followed: !customText && key === p.recommended,
    by,
    pBefore: p.pBefore,
    pAfter: cand ? cand.pGood : null,
    target: p.target,
    prob: cand?.prob ?? null,
    options: (p.candidates.length + (p.more?.length || 0)),
    x: p.features || null,
    advice: p.advice?.key ? { key: p.advice.key, followed: !customText && key === p.advice.key } : null,
    note
  });
}

function resolvePending(room, key, customText, by, note = null) {
  const p = room.stPending;
  applyDecision(room, p, key, customText, by, note);
  room.stPending = null;
  if (p.stepKey && room.night) {
    room.night.done.push(p.stepKey);
    runNightQueue(room);
  }
}

function resumeAutoStoryteller(room) {
  if (room.storyteller) return;
  if (room.phase === 'setup' && room.setupDraft) {
    applySetupPlan(room, room.setupDraft, 'AI');
    return;
  }
  if (!room.stPending) return;
  if (room.advisor === 'llm' && room.stPending.candidates.length > 1) {
    room.stPending.awaiting = 'advisor';
    return;
  }
  resolvePending(room, room.stPending.recommended, null, 'AI');
}

/**
 * 服务端大模型顾问的回调（不经过玩家令牌，只由服务端调用）。
 * awaiting = 'advisor'：代为裁定，只接受 advisorKeys 里的 key，否则退回统计推荐。
 * awaiting = 'storyteller'：只附上建议，供真人说书人参考。
 */
export function applyAdvisorResult(room, { pendingId, key = null, reason = '', model = '', error = '' }) {
  ensureRoomFields(room);
  const p = room.stPending;
  if (!p || p.id !== pendingId) return false;
  const valid = key != null && Boolean(findCandidate(p, key));
  if (p.awaiting === 'advisor') {
    const allowed = valid && p.advisorKeys.includes(key);
    const note = allowed ? `大模型（${model}）：${reason}`.slice(0, 160) : `大模型${error ? '不可用' : '建议越界'}，采用统计推荐`;
    p.advice = allowed ? { key, reason, model } : { error: error || '建议不在允许范围内', model };
    resolvePending(room, allowed ? key : p.recommended, null, allowed ? 'AI（大模型）' : 'AI', note);
  } else {
    p.advice = valid ? { key, reason: String(reason).slice(0, 200), model } : { error: error || '大模型返回了无效选项', model };
  }
  room.updatedAt = clockNow();
  return true;
}

function killAtNight(room, i) {
  const s = room.seats[i];
  if (!s?.alive) return;
  s.alive = false;
  room.night?.deaths.push(i);
  room.ledger.push({ t: 'death', day: room.day, seat: i, cause: 'night' });
}

// 保护成功只记入魔典账本（复盘可见），不给任何玩家发回执：真实游戏里僧侣、士兵、镇长都不会得知自己挡下了袭击。
function markSaved(room, i) {
  const s = room.seats[i];
  const by = room.monkProtected === i ? 'monk' : s?.role === 'soldier' ? 'soldier' : !s?.alive ? 'dead' : null;
  if (by) room.ledger.push({ t: 'saved', day: room.day, seat: i, by });
}

function becomeImpByStarpass(room, heir) {
  room.seats[heir].role = 'imp';
  room.ledger.push({ t: 'starpass', day: room.day, seat: heir });
  nightPrivate(room, '♆ 【恶魔传位】原小恶魔在暗夜自杀传位，你已继任成为新的【小恶魔】！', heir);
}

function infoDecision(room, idx, prefix, candidates, desc = '') {
  const s = room.seats[idx];
  const app = getApparentRole(s);
  const healthy = isHealthy(room, idx);
  const state = s.role === 'drunk' ? '（酒鬼，可给假信息或碰巧为真）' : healthy ? '' : '（今夜中毒）';
  for (const c of candidates) if (room.bluffKeys?.includes(c.shownRole)) c.bluff = true;
  return {
    kind: 'info',
    seat: idx,
    infoSeat: idx,
    prefix,
    allowCustom: true,
    meta: { seat: idx, role: app, droisoned: !healthy },
    title: `第 ${room.day} 夜 · ${idx + 1}号「${s.name}」【${roleName(app)}】${state}`,
    desc,
    candidates
  };
}

// ── 登记（陌客、间谍未中毒时，即使已死也可错误登记） ──
const canMisregister = (room, i) => ['recluse', 'spy'].includes(room.seats[i]?.role) && isHealthy(room, i);

/** 某座位对"镇民/外来者/爪牙"类信息可以合法登记成哪些角色（健康接收者视角）。 */
function registrableAs(room, i, team, selfRole) {
  const r = room.seats[i].role;
  const out = new Set();
  if (roleTeam(r) === team) out.add(r);
  if (canMisregister(room, i)) {
    if (r === 'spy' && (team === 'townsfolk' || team === 'outsider')) ROLE_GROUPS[team].forEach(x => out.add(x));
    if (r === 'recluse' && team === 'minion') ROLE_GROUPS.minion.forEach(x => out.add(x));
  }
  if (team === 'townsfolk') out.delete(selfRole); // 洗衣妇不会被告知"有人是洗衣妇"
  return out;
}

const PAIR_INFO = {
  washerwoman: { prefix: '❀ 【洗衣妇首夜信息】', ev: 'pair_tf', team: 'townsfolk', word: '' },
  librarian: { prefix: '📖 【图书管理员首夜信息】', ev: 'pair_out', team: 'outsider', word: '外来者' },
  investigator: { prefix: '🔍 【调查员首夜信息】', ev: 'pair_min', team: 'minion', word: '爪牙' }
};

function pairInfoDecision(room, idx, roleKey) {
  if (room.day !== 1) return null;
  const P = PAIR_INFO[roleKey];
  const others = othersOf(room, idx);
  const pool = ROLE_GROUPS[P.team].filter(r => r !== roleKey);
  const reg = new Map(others.map(i => [i, registrableAs(room, i, P.team, roleKey)]));
  const legal = (a, b, shown) => reg.get(a)?.has(shown) || reg.get(b)?.has(shown);
  // 图书管理员的"0"：所有外来者都是可被登记为爪牙/恶魔的健康陌客时也合法。
  const zeroLegal = roleKey === 'librarian' && others.every(i => {
    const r = room.seats[i].role;
    return roleTeam(r) !== 'outsider' || (r === 'recluse' && canMisregister(room, i));
  });
  const cands = new Map();
  const add = (t, d, shown) => {
    const key = `${Math.min(t, d)}-${Math.max(t, d)}-${shown}`;
    if (cands.has(key)) return;
    const [a, b] = ruleChance(0.5) ? [t, d] : [d, t];
    const truthful = legal(a, b, shown);
    const holder = [a, b].find(x => room.seats[x].role === shown && roleAlign(shown) === 'good');
    const misreg = truthful && holder == null;
    cands.set(key, {
      key,
      shownRole: shown,
      truthful,
      tag: truthful ? (misreg ? (room.seats[t].role === 'spy' ? '间谍登记' : '陌客登记为爪牙') : isHealthy(room, idx) ? '真实' : TAG_TRUE_DROISONED) : TAG_FALSE,
      label: truthful && reg.get(t)?.has(shown) ? `${t + 1}号是【${roleName(shown)}】· 干扰项 ${d + 1}号` : `${a + 1}号 / ${b + 1}号 ·【${roleName(shown)}】`,
      msg: `${seatLabel(room, a)}与 ${seatLabel(room, b)}之中，有一人是${P.word}【${roleName(shown)}】。`,
      evidence: { k: P.ev, a, b }
    });
  };
  const addNone = () => {
    cands.set('none', {
      key: 'none', shownRole: null, truthful: zeroLegal, tag: zeroLegal ? '真实' : TAG_FALSE,
      label: '告知：本局没有外来者', msg: '本局游戏没有【外来者】在场。', evidence: { k: 'no_out' }
    });
  };

  if (isHealthy(room, idx)) {
    for (const t of others) for (const shown of reg.get(t)) for (const d of others) if (d !== t) add(t, d, shown);
    if (zeroLegal) addNone();
  } else {
    // 醉/毒：任意两人 + 任意该类角色（含不在场角色），外加全部健康时合法的选项与掩护世界一致的选项。
    for (let n = 0; n < 40; n++) {
      const [a, b] = sample(others, 2);
      add(a, b, pick(pool, ruleRand));
    }
    for (const t of others) for (const shown of reg.get(t)) add(t, pick(others.filter(x => x !== t), ruleRand), shown);
    if (roleKey === 'librarian') addNone();
    const cw = coverWorldFor(room, idx);
    if (cw && roleKey === 'investigator') {
      const coverMinions = cw.evil.filter(i => i !== cw.demon && i !== idx);
      for (const t of coverMinions) add(t, pick(others.filter(x => x !== t), ruleRand), pick(pool, ruleRand));
      markCover([...cands.values()], c => c.evidence.k === 'pair_min' && coverMinions.some(t => t === c.evidence.a || t === c.evidence.b));
    } else if (cw) {
      markCover([...cands.values()], c => c.evidence.a != null && !(cw.evil.includes(c.evidence.a) && cw.evil.includes(c.evidence.b)));
    }
  }
  return infoDecision(room, idx, P.prefix, [...cands.values()]);
}

/**
 * 房间级掩护世界：所有醉/毒玩家共用，彼此一致、跨夜自洽。
 * 接收者（相信自己是善良的）若在掩护世界的邪恶阵营里，就把他换成另一名玩家；
 * 掩护恶魔死亡时优先做一次"假传位"（由掩护爪牙接任），实在无法延续才重抽。
 */
function coverWorldFor(room, idx) {
  const droisoned = room.seats.filter(s => !isHealthy(room, s.index)).map(s => s.index);
  const trueDemon = i => room.seats[i]?.role === 'imp';
  let cw = room.coverWorld;
  // 掩护恶魔死了，或者真恶魔传位/继任后恰好成了掩护恶魔：做一次假传位，继任者不能是真恶魔。
  if (cw && (!room.seats[cw.demon]?.alive || trueDemon(cw.demon))) {
    const heir = cw.evil.find(i => i !== cw.demon && room.seats[i]?.alive && !droisoned.includes(i) && !trueDemon(i));
    cw = heir != null ? { demon: heir, evil: cw.evil } : null;
  }
  if (cw && cw.evil.includes(idx)) {
    const pool = room.seats.map(s => s.index).filter(i => !cw.evil.includes(i) && !droisoned.includes(i) && room.seats[i].alive && roleAlign(room.seats[i].role) === 'good');
    const swap = pick(pool, ruleRand);
    if (swap == null) cw = null;
    else cw = { demon: cw.demon === idx ? swap : cw.demon, evil: cw.evil.map(i => (i === idx ? swap : i)) };
  }
  if (!cw) cw = sampleCoverWorld(room, [...new Set([...droisoned, idx])]);
  room.coverWorld = cw || null;
  return cw;
}

function markCover(cands, pred) {
  for (const c of cands) if (pred(c)) c.cover = true;
  return cands;
}

/**
 * 健康接收者可以合法得到的全部数字。陌客、间谍的登记由说书人逐次决定：
 * 厨师按"相邻对"逐对判定（陌客夹在两名邪恶之间可以得 1），共情者按邻座逐人判定。
 */
function chefValues(room) {
  const N = room.seats.length;
  const fixed = i => roleAlign(room.seats[i].role) === 'evil';
  const vals = new Set();
  // 每一对的两个端点都可以独立选择登记方式：枚举每对 (i,i+1) 的"是否算作邪恶对"。
  const pairOptions = [];
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    const opt = new Set();
    for (const ei of canMisregister(room, i) ? [true, false] : [fixed(i)]) {
      for (const ej of canMisregister(room, j) ? [true, false] : [fixed(j)]) opt.add(ei && ej ? 1 : 0);
    }
    pairOptions.push([...opt]);
  }
  let sums = new Set([0]);
  for (const opts of pairOptions) {
    const next = new Set();
    for (const s of sums) for (const o of opts) next.add(s + o);
    sums = next;
  }
  for (const s of sums) vals.add(s);
  let truth = 0;
  for (let i = 0; i < N; i++) if (fixed(i) && fixed((i + 1) % N)) truth++;
  return { truth, vals };
}

function empathValues(room, nb) {
  let sums = new Set([0]);
  let truth = 0;
  for (const i of nb) {
    const e = roleAlign(room.seats[i].role) === 'evil';
    truth += e ? 1 : 0;
    const opts = canMisregister(room, i) ? [0, 1] : [e ? 1 : 0];
    const next = new Set();
    for (const s of sums) for (const o of opts) next.add(s + o);
    sums = next;
  }
  return { truth, vals: sums };
}

function numberCandidates(room, idx, { truth, vals }, maxFalse, coverN, make) {
  const healthy = isHealthy(room, idx);
  const all = new Set(vals);
  if (!healthy) {
    for (let n = 0; n <= maxFalse; n++) all.add(n);
    if (coverN != null) all.add(coverN);
  }
  return [...all].sort((a, b) => a - b).map(n => {
    const legal = vals.has(n);
    const tag = healthy ? (n === truth ? '真实' : '陌客/间谍登记') : legal ? TAG_TRUE_DROISONED : TAG_FALSE;
    return { ...make(n), tag, truthful: legal, cover: n === coverN };
  });
}

function chefDecision(room, idx) {
  if (room.day !== 1) return null;
  const N = room.seats.length;
  const res = chefValues(room);
  let coverN = null;
  if (!isHealthy(room, idx)) {
    const cw = coverWorldFor(room, idx);
    if (cw) {
      coverN = 0;
      for (let i = 0; i < N; i++) if (cw.evil.includes(i) && cw.evil.includes((i + 1) % N)) coverN++;
    }
  }
  // 醉/毒上限按"假如有陌客"计算（邪恶数 + 1 名陌客 − 1）。若按真实魔典是否有陌客来定，
  // 7–9 人局厨师拿到 2 就等于告诉大家"场上一定有陌客"。
  const evilCount = room.seats.filter(s => roleAlign(s.role) === 'evil').length;
  const cands = numberCandidates(room, idx, res, evilCount, coverN, n => ({
    key: `c${n}`, label: `${n} 对`, msg: `场上相邻而坐的邪恶玩家共有 ${n} 对。`, evidence: { k: 'chef', n }
  }));
  return infoDecision(room, idx, '♨ 【厨师首夜信息】', cands);
}

function empathDecision(room, idx) {
  const nb = livingNeighbors(room, idx);
  let coverN = null;
  if (!isHealthy(room, idx)) {
    const cw = coverWorldFor(room, idx);
    if (cw) coverN = nb.filter(i => cw.evil.includes(i)).length;
  }
  const nText = nb.map(n => `${n + 1}号「${room.seats[n].name}」`).join(' 与 ');
  const cands = numberCandidates(room, idx, empathValues(room, nb), nb.length, coverN, n => ({
    key: `e${n}`, label: `${n} 名邪恶`, msg: `与你相邻的存活玩家（${nText}）中，共有 ${n} 名邪恶玩家。`, evidence: { k: 'empath', nb, n }
  }));
  return infoDecision(room, idx, `♡ 【共情者第 ${room.day} 夜信息】`, cands, `邻座：${nb.map(n => `${n + 1}号${roleName(room.seats[n].role)}`).join('、')}`);
}

function fortuneDecision(room, idx) {
  const s = room.seats[idx];
  if (s.nightTargets.length !== 2) return null;
  const [a, b] = s.nightTargets;
  // 死去的恶魔仍是恶魔；健康陌客即使已死也可以登记为恶魔；红鲱鱼始终登记为恶魔。
  const hasDemon = [a, b].some(t => room.seats[t]?.role === 'imp');
  const real = hasDemon || [a, b].includes(room.redHerring);
  const legal = new Set([real]);
  if (!real && [a, b].some(t => room.seats[t]?.role === 'recluse' && canMisregister(room, t))) legal.add(true);
  const healthy = isHealthy(room, idx);
  const opts = healthy ? [...legal] : [true, false];
  let coverYes = null;
  if (!healthy) {
    const cw = coverWorldFor(room, idx);
    if (cw) coverYes = [a, b].includes(cw.demon) || [a, b].includes(room.redHerring);
  }
  const cands = opts.map(yes => ({
    key: yes ? 'yes' : 'no',
    label: yes ? '是（有恶魔）' : '否（无恶魔）',
    truthful: legal.has(yes),
    tag: healthy ? (yes === real ? (real && !hasDemon ? '真实（红鲱鱼）' : '真实') : '陌客登记为恶魔') : legal.has(yes) ? TAG_TRUE_DROISONED : TAG_FALSE,
    cover: yes === coverYes,
    msg: `你占卜了 ${seatLabel(room, a)}与 ${seatLabel(room, b)}——结果：${yes ? '【是】其中存在恶魔气息！' : '【否】两人均无恶魔气息。'}`,
    evidence: { k: 'ft', a, b, yes }
  }));
  return infoDecision(room, idx, `✧ 【占卜师第 ${room.day} 夜结果】`, cands, `目标：${[a, b].map(t => `${t + 1}号${roleName(room.seats[t].role)}`).join('、')}${room.redHerring != null ? ` · 红鲱鱼 ${room.redHerring + 1}号` : ''}`);
}

/** 送葬者/守鸦人看到的角色。醉/毒时可以是任意角色，额外标出恶魔的伪装身份（顺着邪恶方的谎言做实）。 */
function revealCandidates(room, x, idx, msgOf) {
  const healthy = isHealthy(room, idx);
  const r = room.seats[x].role;
  const legal = new Set([r]);
  if (canMisregister(room, x)) {
    if (r === 'recluse') ['imp', ...ROLE_GROUPS.minion].forEach(k => legal.add(k));
    if (r === 'spy') [...ROLE_GROUPS.townsfolk, ...ROLE_GROUPS.outsider].forEach(k => legal.add(k));
  }
  const roles = healthy ? [...legal] : Object.keys(ROLES);
  let coverTeam = null;
  if (!healthy) {
    const cw = coverWorldFor(room, idx);
    if (cw) coverTeam = x === cw.demon ? 'demon' : cw.evil.includes(x) ? 'minion' : 'good';
  }
  const teamOf = role => (roleAlign(role) === 'good' ? 'good' : roleTeam(role));
  // 别人自认的身份（每个人只知道自己的表面角色）：假角色与之撞车，第二天一对就露馅。
  const claimed = new Set(room.seats.filter(s => s.index !== x && s.index !== idx).map(s => getApparentRole(s)));
  return roles.map(role => {
    const good = roleAlign(role) === 'good';
    const clash = good && claimed.has(role);
    const bluffMatch = r === 'imp' && (room.bluffKeys || []).includes(role);
    const outOfPlay = good && role !== 'drunk' && !claimed.has(role) && role !== getApparentRole(room.seats[x]);
    const truthful = legal.has(role);
    const base = healthy ? (role === r ? '真实' : r === 'recluse' ? '陌客登记' : '间谍登记') : truthful ? TAG_TRUE_DROISONED : TAG_FALSE;
    return {
      key: role,
      shownRole: role,
      label: `【${roleName(role)}】`,
      truthful,
      tag: !truthful && clash ? `${base} · 与在场身份撞车` : !truthful && bluffMatch ? `${base} · 恶魔伪装` : base,
      clash,
      bluffMatch,
      outOfPlay,
      cover: coverTeam != null && teamOf(role) === coverTeam,
      msg: msgOf(role),
      evidence: { k: 'reveal', x, role }
    };
  });
}

function undertakerDecision(room, idx) {
  const x = room.lastExecutedSeat;
  if (x == null || !room.seats[x]) return null;
  const cands = revealCandidates(room, x, idx, role => `昨天白天被处决的 ${seatLabel(room, x)}，其真实角色是【${roleName(role)}】。`);
  return infoDecision(room, idx, `⚰ 【送葬者第 ${room.day} 夜信息】`, cands, `被处决者：${x + 1}号 ${getTrueRoleDisplayName(room.seats[x])}`);
}

function ravenkeeperDecision(room, idx) {
  const s = room.seats[idx];
  const t = s.nightTargets?.[0] ?? pick(othersOf(room, idx), ruleRand);
  if (t == null || !room.seats[t]) return null;
  const cands = revealCandidates(room, t, idx, role => `你在第 ${room.day} 夜不幸遇害，临终查验了 ${seatLabel(room, t)}——他的角色是【${roleName(role)}】！`);
  return infoDecision(room, idx, '🐦 【守鸦人临终查验】', cands, `查验目标：${t + 1}号 ${getTrueRoleDisplayName(room.seats[t])}`);
}

function impDecision(room, idx) {
  const imp = room.seats[idx];
  const t = imp.nightTargets?.[0];
  if (!imp.alive || imp.role !== 'imp' || t == null || !isHealthy(room, idx)) return null;
  const target = room.seats[t];
  if (!target) return null;
  // 僧侣保护的目标（包括小恶魔自己）当晚不会因恶魔死亡：保护小恶魔时自刀无效，也不传位。
  if (room.monkProtected === t) {
    markSaved(room, t);
    return null;
  }
  if (!target.alive) return null;

  if (t === idx) {
    const aliveBefore = room.seats.filter(s => s.alive).length;
    killAtNight(room, idx);
    const minions = room.seats.filter(s => s.alive && roleTeam(s.role) === 'minion');
    if (!minions.length) return null;
    const scarlet = minions.find(s => s.role === 'scarlet' && isHealthy(room, s.index));
    if (scarlet && aliveBefore >= 5) {
      becomeImpByStarpass(room, scarlet.index);
      return null;
    }
    return {
      kind: 'starpass',
      seat: idx,
      meta: { highLeverage: true },
      title: `第 ${room.day} 夜 · 小恶魔 ${idx + 1}号自刀传位：选择继任的爪牙`,
      candidates: minions.map(m => ({
        key: `h${m.index}`, label: `${m.index + 1}号「${m.name}」（${roleName(m.role)}）继任`, tag: '', truthful: true,
        roleChanges: [[m.index, 'imp']], effect: { heir: m.index }
      }))
    };
  }
  if (target.role === 'mayor' && isHealthy(room, t)) {
    // 镇长转移可以指向任意其他玩家：已死玩家、健康士兵、受僧侣保护者都会导致平安夜。
    // 转给小恶魔本人属于"合法但不建议"的极端裁定，不列入候选（真人说书人可用魔典工具处理）。
    const cands = [{ key: 'none', label: `镇长 ${t + 1}号 正常死亡`, tag: '', truthful: true, kills: [t], publicEvidence: [{ k: 'nightdeath', x: t }], effect: { victim: t } }];
    for (const s of room.seats) {
      const v = s.index;
      if (v === t || v === idx) continue;
      const saved = !s.alive || room.monkProtected === v || (s.role === 'soldier' && isHealthy(room, v));
      cands.push({
        key: `b${v}`,
        label: `转移给 ${v + 1}号「${s.name}」（${roleName(s.role)}${s.alive ? '' : '·已死'}）${saved ? '，无人死亡' : ''}`,
        tag: '镇长能力',
        truthful: true,
        kills: saved ? [] : [v],
        publicEvidence: saved ? [] : [{ k: 'nightdeath', x: v }],
        effect: { victim: saved ? null : v, bounced: v, mayor: t }
      });
    }
    return { kind: 'kill', seat: t, meta: { highLeverage: true }, title: `第 ${room.day} 夜 · 恶魔袭击镇长 ${t + 1}号：是否转移死亡`, candidates: cands };
  }
  if (target.role === 'soldier' && isHealthy(room, t)) {
    markSaved(room, t);
    return null;
  }
  killAtNight(room, t);
  return null;
}

// 间谍看到的魔典：全员角色（含酒鬼以为的身份）、生死、中毒、红鲱鱼、僧侣保护、管家主人与恶魔伪装。
function grimoireView(room) {
  return {
    roles: room.seats.map(s => s.role),
    drunkAs: room.seats.map(s => s.drunkAs || null),
    poisoned: room.seats.map((_, i) => isPoisoned(room, i)),
    redHerring: room.redHerring,
    monk: room.monkProtected,
    masters: room.seats.filter(s => getApparentRole(s) === 'butler' && s.masterSeat != null).map(s => s.masterSeat)
  };
}

/**
 * 中毒间谍看到的展示魔典：善良角色打乱（酒鬼"以为的身份"跟着角色走），所有提示标记都按打乱后的局面重新生成，
 * 所以本人的"毒"不会因为真的中毒而出现。邪恶阵营与生死保持真实（间谍认识队友，生死是公开的）。
 */
function poisonedSpyView(room) {
  const real = grimoireView(room);
  const good = real.roles.map((_, i) => i).filter(i => roleAlign(real.roles[i]) === 'good');
  const perm = shuffle(good, ruleRand);
  const roles = [...real.roles];
  const drunkAs = [...real.drunkAs];
  good.forEach((seat, k) => { roles[seat] = real.roles[perm[k]]; drunkAs[seat] = real.drunkAs[perm[k]]; });
  const alive = i => room.seats[i].alive;
  const aliveGood = good.filter(alive);
  const holder = r => roles.findIndex(x => x === r);
  const poisonerAlive = room.seats.some(s => s.alive && s.role === 'poisoner');
  const poisonedAt = poisonerAlive || room.stPoison != null ? pick(aliveGood, ruleRand) : null;
  const monkSeat = holder('monk');
  const monk = room.day >= 2 && monkSeat !== -1 && alive(monkSeat) ? pick(room.seats.map(s => s.index).filter(i => i !== monkSeat && alive(i)), ruleRand) : null;
  const butlerSeat = roles.findIndex((r, i) => (r === 'butler' || (r === 'drunk' && drunkAs[i] === 'butler')));
  return {
    roles,
    drunkAs,
    poisoned: room.seats.map((_, i) => i === poisonedAt),
    redHerring: real.redHerring != null ? pick(good, ruleRand) : null,
    monk: monk ?? null,
    masters: butlerSeat !== -1 ? [pick(room.seats.map(s => s.index).filter(i => i !== butlerSeat), ruleRand)] : []
  };
}

function grimoireText(room, view) {
  const marks = i => [
    !room.seats[i].alive && '亡',
    view.poisoned[i] && '毒',
    view.redHerring === i && '红鲱鱼',
    view.monk === i && '僧侣保护',
    view.masters.includes(i) && '管家主人'
  ].filter(Boolean);
  const name = (i, r) => (r === 'drunk' && view.drunkAs[i] ? `酒鬼(以为是${roleName(view.drunkAs[i])})` : roleName(r));
  const seats = view.roles.map((r, i) => `${i + 1}号:${name(i, r)}${marks(i).length ? `(${marks(i).join('/')})` : ''}`).join(' ｜ ');
  return `${seats}${room.bluffs?.length ? ` ｜ 恶魔伪装：${room.bluffs.join('、')}` : ''}`;
}

const NIGHT_STEPS = {
  poisoner(room, idx) {
    const s = room.seats[idx];
    if (s.role === 'poisoner' && s.nightTargets.length === 1) {
      room.poisoned = s.nightTargets[0];
      room.poisonedBy = idx;
    }
    return null;
  },
  monk(room, idx) {
    const s = room.seats[idx];
    const t = s.nightTargets[0];
    if (s.role === 'monk' && isHealthy(room, idx) && t != null && t !== idx) room.monkProtected = t;
    return null;
  },
  imp: impDecision,
  ravenkeeper: ravenkeeperDecision,
  washerwoman: (room, idx) => pairInfoDecision(room, idx, 'washerwoman'),
  librarian: (room, idx) => pairInfoDecision(room, idx, 'librarian'),
  investigator: (room, idx) => pairInfoDecision(room, idx, 'investigator'),
  chef: chefDecision,
  empath: empathDecision,
  fortune: fortuneDecision,
  undertaker: undertakerDecision,
  butler(room, idx) {
    const s = room.seats[idx];
    if (s.nightTargets.length === 1) s.masterSeat = s.nightTargets[0];
    return null;
  },
  spy(room, idx) {
    if (room.seats[idx].role !== 'spy') return null;
    const view = isHealthy(room, idx) ? grimoireView(room) : poisonedSpyView(room);
    nightPrivate(room, `👁 【间谍第 ${room.day} 夜魔典密报】${grimoireText(room, view)}`, idx);
    return null;
  }
};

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

// ───────────────────────── 白天的即时裁定 ─────────────────────────

function instantRuling(room, rulingKey, title, candidates, meta = {}) {
  const ranked = rankCandidates(room, candidates, { ...meta, highLeverage: true });
  const preset = room.stConfig?.rulings?.[rulingKey];
  let key = ranked.recommended;
  let by = 'AI';
  if (room.storyteller && (preset === 'yes' || preset === 'no')) {
    key = preset;
    by = '说书人预设';
  }
  const cand = candidates.find(c => c.key === key) || candidates[0];
  const rec = candidates.find(c => c.key === ranked.recommended);
  pushStLog(room, { title, chosen: cand.label, recommended: rec?.label || null, followed: key === ranked.recommended, by, pBefore: ranked.pBefore, pAfter: cand.pGood, target: ranked.target, prob: cand.prob ?? null, options: candidates.length, x: ranked.features });
  return cand.key === 'yes';
}

// ───────────────────────── 真人说书人操作 ─────────────────────────

function requireStoryteller(room, playerToken) {
  if (!isStorytellerToken(room, playerToken)) throw new Error('只有入座说书人席的玩家可以执行此操作');
}

export function setStorytellerConfigState(room, { playerToken, mode, intensity, rulings, pause, seating, rotation }) {
  const isSt = isStorytellerToken(room, playerToken);
  if (!isSt && room.hostToken !== playerToken) throw new Error('仅房主或说书人可以设置说书人风格');
  if (!isSt && !['lobby', 'end'].includes(room.phase)) throw new Error('对局进行中只有说书人可以调整风格');
  const cur = room.stConfig;
  room.stConfig = normalizeStConfig({
    mode: mode ?? cur.mode,
    intensity: intensity ?? cur.intensity,
    rulings: { ...cur.rulings, ...(rulings && typeof rulings === 'object' ? rulings : {}) },
    pause: pause ?? cur.pause,
    seating: seating ?? cur.seating,
    rotation: rotation == null ? cur.rotation : rotation !== false && rotation !== 'false'
  });
  room.updatedAt = clockNow();
}

export function storytellerDecideState(room, { playerToken, pendingId, key, text }) {
  requireStoryteller(room, playerToken);
  const p = room.stPending;
  if (!p) throw new Error('当前没有待裁定事项');
  if (pendingId && p.id !== pendingId) throw new Error('该裁定已过期，请刷新后重试');
  const custom = String(text || '').trim().slice(0, 200);
  if (custom && !p.allowCustom) throw new Error('此项不支持自定义内容');
  const k = custom ? null : String(key ?? '');
  if (!custom && !findCandidate(p, k)) throw new Error('请选择一个候选项');
  resolvePending(room, k, custom || null, !custom && k === p.recommended ? '说书人（采纳 AI）' : '说书人');
  room.updatedAt = clockNow();
}

export function storytellerAutoState(room, { playerToken }) {
  requireStoryteller(room, playerToken);
  if (room.night) room.night.autoRest = true;
  if (room.stPending) resolvePending(room, room.stPending.recommended, null, '说书人（一键采纳 AI）');
  room.updatedAt = clockNow();
}

export function storytellerToolState(room, { playerToken, tool, seat, text, role, notify, align }) {
  requireStoryteller(room, playerToken);
  if (['lobby', 'setup'].includes(room.phase)) throw new Error('开局发身份后才能使用魔典工具');
  const N = room.seats.length;
  const i = seat == null || seat === '' ? NaN : Number(seat);
  const s = Number.isInteger(i) && i >= 0 && i < N ? room.seats[i] : null;
  const needSeat = () => {
    if (!s) throw new Error('请选择一名玩家');
  };
  let desc = '';

  if (tool === 'info') {
    needSeat();
    const clean = String(text || '').trim().slice(0, 200);
    if (!clean) throw new Error('请输入要告知的信息');
    addLog(room, `📖 【说书人信息】${clean}`, { seat: i });
    room.ledger.push({ t: 'info', day: room.day, seat: i, human: s.occupantType === 'human', role: getApparentRole(s), ev: null, truthful: null, custom: true, text: anonText(clean).slice(0, 200) });
    desc = `私下告知 ${i + 1}号：${clean}`;
  } else if (tool === 'kill' || tool === 'revive') {
    needSeat();
    if (room.phase === 'end') throw new Error('对局已结束');
    if (tool === 'kill') {
      if (!s.alive) throw new Error('该玩家已死亡');
      const aliveBefore = room.seats.filter(x => x.alive).length;
      s.alive = false;
      room.ledger.push({ t: 'death', day: room.day, seat: i, cause: 'st' });
      addLog(room, `☠ 说书人宣布：${seatLabel(room, i)}死亡。`);
      if (s.role === 'imp') checkScarletWomanTakeover(room, aliveBefore);
      desc = `宣布 ${i + 1}号 死亡`;
    } else {
      if (s.alive) throw new Error('该玩家仍存活');
      s.alive = true;
      s.ghostVote = true;
      addLog(room, `✨ 说书人宣布：${seatLabel(room, i)}复活。`);
      desc = `宣布 ${i + 1}号 复活`;
    }
  } else if (tool === 'poison') {
    // 手动中毒单独存放：不会在入夜结算时被清掉，也不会被投毒者当晚的选择覆盖；直到说书人清除。
    if (s) room.stPoison = i;
    else Object.assign(room, { stPoison: null, poisoned: null, poisonedBy: null });
    desc = s ? `将 ${i + 1}号 设为中毒（持续到手动清除）` : '清除中毒状态';
  } else if (tool === 'role') {
    needSeat();
    if (!ROLES[role]) throw new Error('请选择有效的角色');
    s.role = role;
    s.drunkAs = role === 'drunk' ? pick(ROLE_GROUPS.townsfolk.filter(r => !room.seats.some(x => x.role === r)), ruleRand) || 'soldier' : null;
    if (notify) {
      const r = ROLES[getApparentRole(s)];
      addLog(room, `📖 说书人告知：你的身份现在是【${r[0]}】（${r[4] === 'evil' ? '邪恶阵营' : '善良阵营'} · ${r[1]}）。能力：${r[2]}`, { seat: i });
    }
    desc = `将 ${i + 1}号 身份改为 ${getTrueRoleDisplayName(s)}${notify ? '（已告知）' : ''}`;
  } else if (tool === 'skip_night') {
    if (room.phase !== 'night' || room.night) throw new Error('只有在夜晚等待玩家行动时可以跳过');
    const waiting = room.seats.filter(x => x.alive && x.occupantType === 'human' && !x.nightDone);
    waiting.forEach(x => {
      x.nightDone = true;
      x.nightTargets = [];
    });
    desc = `跳过 ${waiting.map(x => `${x.index + 1}号`).join('、') || '无人'} 的夜间行动`;
    pushStLog(room, { title: '魔典工具', chosen: desc, by: '说书人' });
    checkNightComplete(room);
    room.updatedAt = clockNow();
    return;
  } else if (tool === 'end') {
    if (room.phase === 'end') throw new Error('对局已结束');
    if (align !== 'good' && align !== 'evil') throw new Error('请选择获胜阵营');
    room.winner = align === 'good' ? '善良阵营获胜（说书人裁定）' : '邪恶阵营获胜（说书人裁定）';
    desc = `裁定${align === 'good' ? '善良' : '邪恶'}阵营获胜`;
  } else {
    throw new Error('未知的魔典工具');
  }

  pushStLog(room, { title: '魔典工具', chosen: desc, by: '说书人' });
  if (['kill', 'revive', 'end'].includes(tool)) checkWin(room);
  room.updatedAt = clockNow();
}

export function buildGameReview(room) {
  const winAlign = String(room.winner || '').includes('邪恶') ? 'evil' : 'good';
  const roster = room.seats.map((s, i) => {
    const meta = ROLES[s.role] || ['旅人', '镇民', '', '✧', 'good'];
    const align = meta[4];
    const won = align === winAlign;
    let score = (won ? 55 : 28) + (s.alive ? 10 : 0);
    const highlights = [];

    if (s.slayerHit) { score += 45; highlights.push('🏹 猎手一箭诛魔'); }
    else if (s.slayerUsed && s.role !== 'slayer') { score += 14; highlights.push('🎭 伪装猎手开枪'); }
    else if (s.slayerUsed) { score += 8; highlights.push('🏹 亮出猎手开枪试探'); }

    if (s.role === 'imp' && won) { score += 28; highlights.push('♆ 暗夜恶魔统御全局'); }
    const led = room.ledger || [];
    if (led.some(e => e.t === 'scarlet' && e.seat === i)) { score += 36; highlights.push('💋 红唇女郎临危继位'); }
    if (led.some(e => e.t === 'starpass' && e.seat === i)) { score += 30; highlights.push('♆ 承接恶魔自刀传位'); }
    const monkSaves = led.filter(e => e.t === 'saved' && e.by === 'monk').length;
    if (s.role === 'monk' && monkSaves) { score += 34; highlights.push('☸ 圣光庇护挡下死劫'); }
    if (led.some(e => e.t === 'saved' && e.by === 'soldier' && e.seat === i)) { score += 30; highlights.push('♜ 坚盾硬抗恶魔夜袭'); }
    if (led.some(e => e.t === 'saved' && e.by === 'mayor' && e.seat === i)) { score += 26; highlights.push('♛ 镇长气运弹开夜袭'); }
    if (s.role === 'mayor' && String(room.winner || '').includes('镇长和平胜利')) { score += 45; highlights.push('♛ 达成镇长和平胜利'); }
    if (s.role === 'virgin' && led.some(e => e.t === 'virgin')) { score += 26; highlights.push('⚜ 贞洁者能力触发'); }

    const nightActs = room.logs.filter(l => l.kind === 'private' && l.seat === i && l.day >= 1 && !l.text?.startsWith('你的秘密身份') && !l.text?.includes('确认闭眼')).length;
    if (nightActs > 0) {
      score += Math.min(28, nightActs * 7);
      highlights.push(`🔍 完成 ${nightActs} 次暗夜关键行动/查验`);
    }
    if (!highlights.length) highlights.push(won ? '✨ 协同阵营夺取最终胜利' : '🕯 在迷雾博弈中奋战到底');

    const title = s.slayerHit ? '破魔神射手' : (s.role === 'imp' && won) ? '午夜支配者' : won ? '钟楼功勋旅人' : '迷雾探索者';
    return {
      seat: i,
      name: s.name,
      occupantType: s.occupantType,
      role: s.role,
      roleName: getTrueRoleDisplayName(s),
      roleSymbol: meta[3],
      align,
      alive: s.alive,
      won,
      score,
      title,
      highlights
    };
  });

  const sorted = [...roster].sort((a, b) => (b.score - a.score) || ((b.occupantType === 'human') - (a.occupantType === 'human')));
  const mvp = sorted[0] || null;
  const timeline = room.logs
    .filter(l => l.kind === 'system' || (l.kind === 'private' && !l.text?.startsWith('你的秘密身份') && !l.text?.includes('确认闭眼')))
    .slice(-60)
    .map(l => ({
      day: l.day || 0,
      phase: l.phase,
      time: l.time,
      seat: l.seat,
      text: l.seat != null ? `【${l.seat + 1}号 ${room.seats[l.seat]?.name || ''}】${l.text}` : l.text
    }));

  const decisions = (room.stLog || []).map(d => ({
    day: d.day,
    title: d.title,
    chosen: d.chosen,
    recommended: d.recommended,
    by: d.by,
    pAfter: d.pAfter ?? null
  }));
  return { winner: room.winner, winAlign, mvp, roster, timeline, decisions, setup: room.setupSummary || null };
}

export function checkWin(room) {
  if (room.phase === 'end') return true;
  const impAlive = room.seats.some(s => s.alive && s.role === 'imp');
  const aliveCount = room.seats.filter(s => s.alive).length;

  if (!impAlive && !room.winner) {
    room.winner = '善良阵营获胜（恶魔已伏诛）';
  } else if (aliveCount <= 2 && impAlive && !room.winner) {
    room.winner = '邪恶阵营获胜（恶魔屠城）';
  }

  if (room.winner) {
    room.phase = 'end';
    room.night = null;
    room.stPending = null;
    room.voteState = null;
    room.recordId = room.recordId || randomCode(12);
    recordAssignmentHistory(room);
    recordResults(room);
    const revealSummary = room.seats
      .map((s, i) => `${i + 1}号「${s.name}」:${getTrueRoleDisplayName(s)}`)
      .join(' ｜ ');
    addLog(room, `🏆 终局揭晓：【${room.winner}】！全员真实身份：${revealSummary}`);
    room.review = buildGameReview(room);
    room.updatedAt = clockNow();
    return true;
  }
  return false;
}

export function slayerShotState(room, { playerToken, targetSeat }) {
  if (room.phase !== 'day') {
    throw new Error('只有在白天自由讨论阶段才能公开声称发动【猎手】开枪');
  }
  const idx = findSeatByToken(room, playerToken);
  if (idx === -1) throw new Error('你尚未入座');
  const me = room.seats[idx];
  if (!me.alive) throw new Error('亡灵无法发动公开开枪技能');

  if (me.slayerUsed) {
    throw new Error('每名玩家每局只能发动一次公开【猎手】开枪（含伪装开枪）');
  }

  const N = room.seats.length;
  const tIdx = Number(targetSeat);
  if (!Number.isInteger(tIdx) || tIdx < 0 || tIdx >= N) {
    throw new Error('请选择有效的射击目标');
  }
  const target = room.seats[tIdx];
  if (!target.alive) {
    throw new Error('只能向当前存活的玩家开枪');
  }

  me.slayerUsed = true;
  const appRole = getApparentRole(me);
  const realShot = isHealthy(room, idx) && me.role === 'slayer';
  let hitDemon = realShot && target.role === 'imp';
  if (realShot && target.role === 'recluse' && isHealthy(room, tIdx)) {
    hitDemon = instantRuling(room, 'recluseSlayer', `第 ${room.day} 天 · 猎手 ${idx + 1}号射击陌客 ${tIdx + 1}号：陌客是否登记为恶魔`, [
      { key: 'yes', label: '登记为恶魔，陌客中箭死亡', kills: [tIdx] },
      { key: 'no', label: '不登记，无事发生', publicEvidence: [{ k: 'slayer_miss', x: tIdx }] }
    ]);
  }

  if (hitDemon) {
    me.slayerHit = true;
    const aliveBefore = room.seats.filter(s => s.alive).length;
    target.alive = false;
    room.ledger.push({ t: 'death', day: room.day, seat: tIdx, cause: 'slayer' });
    addLog(
      room,
      `🏹 【猎手神威】${idx + 1} 号「${me.name}」公开亮出【猎手】身份，一箭射向 ${tIdx + 1} 号「${target.name}」——${tIdx + 1} 号当场倒地死亡！`
    );
    checkScarletWomanTakeover(room, aliveBefore);
    checkWin(room);
  } else {
    if (appRole !== 'slayer') {
      addLog(
        room,
        `🎭 你假装【猎手】向 ${tIdx + 1} 号「${target.name}」开了一枪（公屏表现为无事发生，可用于伪装身份或混淆视听）。`,
        { seat: idx }
      );
    }
    addLog(
      room,
      `🏹 ${idx + 1} 号「${me.name}」公开声称发动【猎手】向 ${tIdx + 1} 号「${target.name}」开枪——但无事发生。`
    );
    room.ledger.push({ t: 'slayer_miss', day: room.day, shooter: idx, x: tIdx });
  }
  room.updatedAt = clockNow();
}

export function nominateState(room, { playerToken, targetSeat }) {
  if (room.phase !== 'day') {
    throw new Error('只有在白天讨论阶段才能发起提名');
  }
  const idx = findSeatByToken(room, playerToken);
  const isSt = isStorytellerToken(room, playerToken);
  if (idx === -1 && !isSt) throw new Error('你尚未入座');

  if (!isSt) {
    const me = room.seats[idx];
    if (!me.alive) {
      throw new Error('亡灵可以发言和举手投票，但不能发起提名');
    }
    if (room.nominators.includes(idx)) {
      throw new Error('你今天已经发起过一次提名了');
    }
  }
  const N = room.seats.length;
  if (typeof targetSeat !== 'number' || targetSeat < 0 || targetSeat >= N) {
    throw new Error('请选择有效的被提名座位');
  }
  const target = room.seats[targetSeat];
  if (!target.alive) {
    throw new Error('只能提名当前存活的玩家');
  }
  if (room.nominated.includes(targetSeat)) {
    throw new Error('该玩家今天已经被提名过了');
  }

  if (!isSt) room.nominators.push(idx);
  room.nominated.push(targetSeat);
  room.ledger.push({ t: 'nom', day: room.day, from: isSt ? -1 : idx, x: targetSeat, at: clockNow() });

  const targetAppRole = getApparentRole(target);
  if (targetAppRole === 'virgin' && !target.virginUsed) {
    target.virginUsed = true;
    if (!isSt && idx !== -1 && target.role === 'virgin' && isHealthy(room, targetSeat)) {
      const nominator = room.seats[idx];
      let nomIsTownsfolk = roleTeam(nominator.role) === 'townsfolk';
      if (nominator.role === 'spy' && isHealthy(room, idx)) {
        nomIsTownsfolk = instantRuling(room, 'spyVirgin', `第 ${room.day} 天 · 间谍 ${idx + 1}号提名贞洁者：间谍是否登记为镇民`, [
          { key: 'yes', label: '登记为镇民，间谍被当场处决', kills: [idx], publicEvidence: [{ k: 'virgin', n: idx }] },
          { key: 'no', label: '不登记，进入正常投票' }
        ]);
      }
      if (nomIsTownsfolk) {
        nominator.alive = false;
        room.lastExecutedSeat = idx;
        room.ledger.push({ t: 'virgin', day: room.day, n: idx }, { t: 'death', day: room.day, seat: idx, cause: 'virgin' });
        addLog(
          room,
          `⚜ 【贞洁者】${idx + 1} 号「${nominator.name}」提名了 ${targetSeat + 1} 号「${target.name}」，${idx + 1} 号立刻被处决！`
        );
        if (checkWin(room)) return;
        room.day += 1;
        room.phase = 'night';
        room.onTheBlock = null;
        room.nominated = [];
        room.nominators = [];
        room.voteState = null;
        addLog(room, `═══ 贞洁者处决已完成，今日白天立即结束，第 ${room.day} 夜降临 ═══`);
        setupNight(room);
        room.updatedAt = clockNow();
        return;
      }
    }
  }

  room.phase = 'vote';
  room.voteState = {
    from: isSt ? -1 : idx,
    target: targetSeat,
    votes: {}
  };

  const aliveCount = room.seats.filter(s => s.alive).length;
  const need = Math.ceil(aliveCount / 2);
  const blockNeed = room.onTheBlock ? Math.max(need, room.onTheBlock.votes + 1) : need;

  const nominatorLabel = isSt
    ? `📖 说书人「${room.storyteller.name}」`
    : `${idx + 1} 号「${room.seats[idx].name}」`;

  addLog(
    room,
    `⚖ ${nominatorLabel}提名处决 ${targetSeat + 1} 号「${target.name}」！请全体玩家表决（上处决台需至少 ${blockNeed} 票）。`
  );

  room.seats.forEach((s, i) => {
    if (s.occupantType !== 'bot') return;
    if (!s.alive && !s.ghostVote) {
      room.voteState.votes[i] = false;
      return;
    }
    const isEvil = roleAlign(s.role) === 'evil';
    const targetEvil = roleAlign(target.role) === 'evil';
    let p = isEvil ? (targetEvil ? 0.12 : 0.82) : 0.52;
    if (!s.alive) p *= 0.5;
    room.voteState.votes[i] = miscChance(p);
  });

  room.seats.forEach((s, i) => {
    if (s.occupantType === 'bot' && s.alive && getApparentRole(s) === 'butler' && s.masterSeat != null) {
      if (room.voteState.votes[s.masterSeat] === false) {
        room.voteState.votes[i] = false;
      }
    }
  });

  room.updatedAt = clockNow();
  checkVoteComplete(room);
}

export function castVoteState(room, { playerToken, yes }) {
  if (room.phase !== 'vote' || !room.voteState) {
    throw new Error('当前不在投票阶段');
  }
  const idx = findSeatByToken(room, playerToken);
  if (idx === -1) throw new Error('你尚未入座');
  const me = room.seats[idx];
  // 网页上大家是同时表决的；允许改票会让主人"先举后放"绕过管家限制，所以每人只能表决一次（对应线下按顺序数手）。
  if (typeof room.voteState.votes[idx] === 'boolean') throw new Error('你已经表决过了');
  if (!me.alive && !me.ghostVote && yes) {
    throw new Error('你的亡灵票已耗尽，无法再投赞成票');
  }

  // 管家的限制是自愿遵守的能力：死去的管家失去能力，可以自由使用亡灵票。
  if (yes && me.alive && getApparentRole(me) === 'butler' && me.masterSeat != null) {
    const masterVote = room.voteState.votes[me.masterSeat];
    if (masterVote !== true) {
      throw new Error(`【管家规则】只有你的主人（${me.masterSeat + 1}号「${room.seats[me.masterSeat]?.name}」）已举手赞成时，你才能投赞成票！`);
    }
  }

  room.voteState.votes[idx] = !!yes;
  addLog(
    room,
    `${idx + 1} 号「${me.name}」已表决：${yes ? '【举手赞成】' : '【弃票】'}。`
  );
  room.updatedAt = clockNow();
  checkVoteComplete(room);
}

function checkVoteComplete(room) {
  if (room.phase !== 'vote' || !room.voteState) return;
  const allVoted = room.seats.every((s, i) => {
    if (s.occupantType !== 'human') return true;
    if (!s.alive && !s.ghostVote) {
      room.voteState.votes[i] = false;
      return true;
    }
    return typeof room.voteState.votes[i] === 'boolean';
  });
  if (allVoted) {
    finishVote(room);
  }
}

export function finishVote(room) {
  if (room.phase !== 'vote' || !room.voteState) return;
  const { target, votes } = room.voteState;
  const targetSeat = room.seats[target];
  const voters = [];

  room.seats.forEach((s, i) => {
    if (votes[i]) {
      if (!s.alive && s.ghostVote) {
        s.ghostVote = false;
      }
      voters.push(i);
    }
  });

  const aliveCount = room.seats.filter(s => s.alive).length;
  const need = Math.ceil(aliveCount / 2);
  const yesCount = voters.length;
  const voterNames = voters.map(i => `${i + 1}号`).join('、') || '无人';

  addLog(
    room,
    `📊 对 ${target + 1} 号「${targetSeat.name}」的投票结束：共 ${yesCount} 票赞成（门槛 ${need} 票，举手：${voterNames}）。`
  );
  room.ledger.push({ t: 'vote', day: room.day, x: target, yes: yesCount, alive: aliveCount, voters });

  if (yesCount >= need) {
    if (!room.onTheBlock || yesCount > room.onTheBlock.votes) {
      room.onTheBlock = { seat: target, votes: yesCount, tied: false };
      addLog(
        room,
        `🔔 ${target + 1} 号「${targetSeat.name}」（${yesCount} 票）站上了处决台！若白天结束前无人获得更高票数，将被处决。`
      );
    } else if (yesCount === room.onTheBlock.votes) {
      room.onTheBlock = { seat: null, votes: yesCount, tied: true };
      addLog(room, `⚖ 出现最高票平票（${yesCount} 票），处决台暂时无人将被处决！`);
    } else {
      addLog(room, `票数未超过当前处决台最高票（${room.onTheBlock.votes} 票），处决台人选不变。`);
    }
  } else {
    addLog(room, `赞成票未达 ${need} 票门槛，${target + 1} 号「${targetSeat.name}」安全。`);
  }

  room.phase = 'day';
  room.voteState = null;
  room.updatedAt = clockNow();
}

export function advanceDayState(room, { playerToken, force = false }) {
  const idx = findSeatByToken(room, playerToken);
  const isSt = isStorytellerToken(room, playerToken);
  const isHost = room.hostToken === playerToken || isSt;
  if (idx === -1 && !isSt && !isHost) throw new Error('你尚未入座');

  if (room.phase === 'end') {
    return startGameState(room, { playerToken });
  }

  if (room.phase === 'vote') {
    if (isHost || force) {
      finishVote(room);
      return;
    }
    throw new Error('请先完成当前投票');
  }

  if (room.phase === 'setup') throw new Error('说书人正在分配身份，请稍候');
  if (room.phase === 'night') throw new Error(room.night ? '说书人正在结算夜晚，请稍候' : '请等待所有玩家完成夜间行动');
  if (room.phase !== 'day') {
    throw new Error('当前阶段无法直接结束白天');
  }

  if (idx !== -1) {
    room.seats[idx].dayEndReady = true;
  }

  const livingHumans = room.seats.filter(p => p.alive && p.occupantType === 'human');

  if (!isHost && !force && livingHumans.some(p => !p.dayEndReady)) {
    const readyNum = livingHumans.filter(p => p.dayEndReady).length;
    const s = room.seats[idx];
    addLog(room, `${idx + 1} 号「${s.name}」提议结束白天进入夜晚（已确认 ${readyNum}/${livingHumans.length}，房主或说书人可直接推进）。`);
    room.updatedAt = clockNow();
    return;
  }

  if (room.onTheBlock && room.onTheBlock.seat != null && !room.onTheBlock.tied) {
    const aliveBefore = room.seats.filter(s => s.alive).length;
    const execIdx = room.onTheBlock.seat;
    const execSeat = room.seats[execIdx];
    execSeat.alive = false;
    room.lastExecutedSeat = execIdx;
    room.ledger.push({ t: 'death', day: room.day, seat: execIdx, cause: 'exec' });
    addLog(room, `⚔ 黄昏钟声敲响，处决台上的 ${execIdx + 1} 号「${execSeat.name}」被正式处决！`);

    if (execSeat.role === 'saint' && isHealthy(room, execIdx)) {
      addLog(room, `✟ 【圣徒殉道】被处决的 ${execIdx + 1} 号「${execSeat.name}」是善良的【圣徒】！圣徒蒙冤陨落，邪恶阵营立即获胜！`);
      room.winner = '邪恶阵营获胜（圣徒死于处决）';
      checkWin(room);
      return;
    }

    if (execSeat.role === 'imp') {
      checkScarletWomanTakeover(room, aliveBefore);
    }
  } else {
    room.lastExecutedSeat = null;
    addLog(room, `🌙 黄昏降临，今天小镇无人被处决。`);

    const aliveNow = room.seats.filter(s => s.alive);
    if (aliveNow.length === 3) {
      const healthyMayor = aliveNow.find(s => s.role === 'mayor' && isHealthy(room, s.index));
      if (healthyMayor) {
        addLog(
          room,
          `♛ 【镇长和平胜利】黄昏时场上恰好 3 人存活且今日无人被处决，存活的【镇长】${healthyMayor.index + 1} 号「${healthyMayor.name}」带领善良阵营直接获胜！`
        );
        room.winner = '善良阵营获胜（镇长和平胜利）';
        checkWin(room);
        return;
      }
    }
  }

  if (checkWin(room)) {
    return;
  }
  recordForecast(room, 'dusk');

  room.day += 1;
  room.phase = 'night';
  room.onTheBlock = null;
  room.nominated = [];
  room.nominators = [];
  addLog(room, `═══ 第 ${room.day} 夜降临，所有旅人请闭上眼睛 ═══`);
  setupNight(room);
  room.updatedAt = clockNow();
}

export function sendChatState(room, { playerToken, text, senderName }) {
  const clean = String(text || '').trim().slice(0, 160);
  if (!clean) return;
  const idx = findSeatByToken(room, playerToken);
  const isSt = isStorytellerToken(room, playerToken);
  const label = isSt
    ? `📖 说书人 · ${room.storyteller.name}`
    : idx !== -1
    ? `${idx + 1}号 ${room.seats[idx].name}${!room.seats[idx].alive && room.phase !== 'lobby' ? '(亡灵)' : ''}`
    : (senderName || '旁观旅人').slice(0, 16);

  addLog(room, clean, {
    kind: 'chat',
    seat: idx !== -1 ? idx : null,
    senderName: label
  });
}

export function sendWhisperState(room, { playerToken, target, text }) {
  const clean = String(text || '').trim().slice(0, 160);
  if (!clean) return;
  const fromSeat = findSeatByToken(room, playerToken);
  const fromSt = isStorytellerToken(room, playerToken);
  if (fromSeat === -1 && !fromSt) {
    throw new Error('请先入座玩家席位或说书人席位后再发送私聊');
  }

  const senderLabel = fromSt
    ? `📖 说书人(${room.storyteller.name})`
    : `${fromSeat + 1}号 ${room.seats[fromSeat].name}`;

  if (target === 'storyteller') {
    if (fromSt) throw new Error('不能给自己发送私聊');
    const stLabel = room.storyteller ? `📖 说书人(${room.storyteller.name})` : '📖 自动说书人';
    const stToken = room.storyteller?.playerToken || null;
    addLog(room, clean, {
      kind: 'whisper',
      fromSeat: fromSeat,
      toSeat: 'storyteller',
      fromToken: playerToken,
      toToken: stToken,
      senderName: `${senderLabel} 🤫 ${stLabel}`
    });
    if (!room.storyteller) {
      addLog(
        room,
        `收到你的私信。当前房间无真人入座说书人席，由自动说书人主持（第 ${room.day || 0} 天 · ${room.phase}）。如需真人执掌魔典，可点击圆桌上方的「入座说书人席」。`,
        {
          kind: 'whisper',
          fromSeat: 'storyteller',
          toSeat: fromSeat,
          fromToken: null,
          toToken: playerToken,
          senderName: `📖 自动说书人 🤫 ${senderLabel}`
        }
      );
    }
    return;
  }

  const N = room.seats.length;
  const toSeat = Number(target);
  if (!Number.isInteger(toSeat) || toSeat < 0 || toSeat >= N) {
    throw new Error('请选择有效的私聊对象');
  }
  if (!fromSt && toSeat === fromSeat) {
    throw new Error('不能给自己发送私聊');
  }

  const dest = room.seats[toSeat];
  const destLabel = `${toSeat + 1}号 ${dest.name}`;
  addLog(room, clean, {
    kind: 'whisper',
    fromSeat: fromSt ? 'storyteller' : fromSeat,
    toSeat: toSeat,
    fromToken: playerToken,
    toToken: dest.playerToken || null,
    senderName: `${senderLabel} 🤫 ${destLabel}`
  });

  if (dest.occupantType === 'bot') {
    const botReplies = room.phase === 'lobby'
      ? [
          `你好！我是 ${toSeat + 1} 号 AI 补位玩家「${dest.name}」，开局后我们可以随时私聊交换线索。`,
          `收到悄悄话！等钟声敲响后，欢迎随时找我对身份。`
        ]
      : ROLES[dest.role]?.[4] === 'evil'
      ? [
          `嘘……我其实是善良阵营的（【${room.bluffs?.[0] || '士兵'}】），这轮我们可以合作保一下彼此。`,
          `我昨晚没查出异常，但我觉得场上有人在故意带节奏，你怎么看？`
        ]
      : [
          `我这边是善良阵营的【${ROLES[getApparentRole(dest)]?.[0] || '镇民'}】，这轮可以先听听大家公屏怎么表水。`,
          `收到你的私聊！目前我还在观察票型，注意提防投毒者与间谍的干扰。`
        ];
    const replyText = pick(botReplies, miscRand);
    addLog(room, replyText, {
      kind: 'whisper',
      fromSeat: toSeat,
      toSeat: fromSt ? 'storyteller' : fromSeat,
      fromToken: null,
      toToken: playerToken,
      senderName: `${destLabel}(AI) 🤫 ${senderLabel}`
    });
  }
}

// 玩家中途离开后由 AI 托管：只补上这名托管者的行动，不重置其他人已提交的夜间行动。
function autoBotProgress(room) {
  if (room.phase === 'night' && !room.night) {
    room.seats.forEach((_, i) => botNightAct(room, i));
    checkNightComplete(room);
  } else if (room.phase === 'vote') {
    checkVoteComplete(room);
  }
}

export function buildStorytellerView(room) {
  const draft = room.setupDraft;
  return {
    config: room.stConfig,
    analysis: room.phase === 'lobby' || room.phase === 'setup' ? null : analyzeRoom(room),
    pending: room.stPending,
    resolving: Boolean(room.night),
    waiting: room.phase === 'night' && !room.night
      ? room.seats.filter(s => s.alive && s.occupantType === 'human' && !s.nightDone).map(s => s.index)
      : [],
    setupDraft: draft
      ? {
          roles: draft.roles,
          drunkAs: draft.drunkAs,
          redHerring: draft.redHerring,
          bluffKeys: draft.bluffKeys,
          pGood: draft.pGood,
          good: draft.good,
          evil: draft.evil,
          notes: draft.notes,
          edited: Boolean(draft.edited),
          ai: draft.ai || null,
          target: draft.target ?? null
        }
      : null,
    setupSummary: room.setupSummary || null,
    llm: room.llm || null,
    log: (room.stLog || []).slice(-40)
  };
}

export function buildNightPromptForRole(appRole, day, alive, nightDone, isStoryteller, resolving = false) {
  if (isStoryteller) {
    return resolving
      ? '【说书人】请在下方控制台按夜晚顺序逐条裁定，AI 已给出建议（可一键采纳）。'
      : '【说书人魔典视角】等待所有真人完成夜间行动，之后按夜晚顺序逐条裁定信息与死亡。';
  }
  if (resolving) {
    return '说书人正在按夜晚顺序结算，请闭眼稍候…';
  }
  if (!alive) {
    return '你已化作亡灵，夜晚无需行动，等待存活玩家完成夜间操作。';
  }
  if (nightDone) {
    return '你已完成今夜操作，正在等待其他玩家闭眼确认…';
  }
  if (appRole === 'fortune') {
    return '【占卜师】请点击圆桌上的 2 名玩家，然后点击「提交占卜」。';
  }
  if (appRole === 'poisoner') {
    return '【投毒者】请点击圆桌上的 1 名玩家下毒，然后点击「提交行动」。';
  }
  if (appRole === 'monk' && day >= 2) {
    return '【僧侣】请点击圆桌上除你以外的 1 名玩家，保护其今晚免受恶魔杀害。';
  }
  if (appRole === 'imp' && day >= 2) {
    return '【小恶魔】请点击圆桌上的 1 名玩家将其在夜里杀死（选自己可自刀传位给存活爪牙）。';
  }
  if (appRole === 'butler') {
    return '【管家】请点击圆桌上除你以外的 1 名玩家作为明日主人（明日只有主人举手时你才能举手）。';
  }
  if (appRole === 'ravenkeeper' && day >= 2) {
    return '【守鸦人】请点击圆桌上的 1 名玩家作为预设查验目标（若你今夜被恶魔杀害，将得知其真实角色）。';
  }
  const rName = ROLES[appRole]?.[0] || '旅人';
  return `【${rName}】今夜无需手动选人，请点击右侧「确认闭眼」以同步推进到黎明。`;
}

/** 下发给客户端的日志只保留展示字段（私聊日志内部记着收发双方的令牌，绝不能外发）。 */
export function publicLogFields(l) {
  return {
    id: l.id, day: l.day, phase: l.phase, text: l.text, kind: l.kind, seat: l.seat,
    fromSeat: l.fromSeat, toSeat: l.toSeat, senderName: l.senderName, time: l.time
  };
}

export function sanitizeRoomForViewer(room, viewerToken) {
  const mySeat = findSeatByToken(room, viewerToken);
  const isHost = Boolean(viewerToken && room.hostToken === viewerToken);
  const isStoryteller = isStorytellerToken(room, viewerToken);
  const revealAll = room.phase === 'end' || isStoryteller;
  const frozenAlive = !isStoryteller && room.night?.aliveAtStart;

  const seats = room.seats.map((s, i) => {
    const canSeeRole = revealAll || i === mySeat;
    const shownKey = revealAll ? s.role : i === mySeat ? getApparentRole(s) : null;
    const roleMeta = shownKey && ROLES[shownKey] ? ROLES[shownKey] : null;
    const roleName = revealAll && s.role === 'drunk' && s.drunkAs
      ? getTrueRoleDisplayName(s)
      : (roleMeta ? roleMeta[0] : null);

    return {
      index: i,
      name: s.name,
      occupantType: s.occupantType,
      isHostSeat: Boolean(s.playerToken && s.playerToken === room.hostToken),
      isMe: i === mySeat,
      ready: s.ready,
      alive: frozenAlive ? frozenAlive[i] : s.alive,
      ghostVote: s.ghostVote,
      // 夜里谁还在"行动中"会暴露谁有夜间目标（恶魔、投毒者、占卜师……），只有说书人和本人能看到。
      nightDone: room.phase !== 'night' || isStoryteller || i === mySeat ? s.nightDone : null,
      dayEndReady: s.dayEndReady,
      slayerUsed: Boolean(s.slayerUsed),
      masterSeat: (i === mySeat || isStoryteller) ? s.masterSeat : null,
      role: shownKey,
      roleName,
      roleTeam: roleMeta ? roleMeta[1] : null,
      roleDesc: roleMeta ? roleMeta[2] : null,
      roleSymbol: roleMeta ? roleMeta[3] : null,
      roleAlign: roleMeta ? roleMeta[4] : null,
      nightTargets: (i === mySeat || isStoryteller) ? s.nightTargets : []
    };
  });

  const logs = room.logs.filter(l => {
    if (l.kind === 'private') {
      return isStoryteller || l.seat === mySeat;
    }
    if (l.kind === 'whisper') {
      if (isStoryteller) return true;
      if (viewerToken && (l.fromToken === viewerToken || l.toToken === viewerToken)) return true;
      if (mySeat !== -1 && (l.fromSeat === mySeat || l.toSeat === mySeat)) return true;
      return false;
    }
    return true;
  }).map(publicLogFields);

  let myNightNeed = 0;
  let myNightPrompt = '';
  const resolving = Boolean(room.night);
  if (room.phase === 'night') {
    if (isStoryteller) {
      myNightPrompt = buildNightPromptForRole(null, room.day, true, false, true, resolving);
    } else if (mySeat !== -1) {
      const me = room.seats[mySeat];
      const appRole = getApparentRole(me);
      myNightNeed = me.alive && !resolving ? getNightRequiredCount(appRole, room.day) : 0;
      myNightPrompt = buildNightPromptForRole(appRole, room.day, me.alive, me.nightDone, false, resolving);
    }
  }

  return {
    code: room.code,
    seatCount: room.seats.length,
    phase: room.phase,
    day: room.day,
    fillBots: room.fillBots,
    storyteller: room.storyteller
      ? {
          name: room.storyteller.name,
          isMe: isStoryteller,
          isHost: room.storyteller.playerToken === room.hostToken
        }
      : null,
    grimoire: isStoryteller
      ? {
          redHerring: room.redHerring,
          poisoned: poisonedSeat(room),
          stPoison: room.stPoison ?? null,
          monkProtected: room.monkProtected,
          bluffs: room.bluffs || []
        }
      : null,
    seats,
    logs,
    nominated: room.nominated,
    nominators: room.nominators,
    voteState: room.voteState,
    onTheBlock: room.onTheBlock,
    winner: room.winner,
    review: room.review || null,
    myHistory: mySeat !== -1 ? room.playerHistory?.[historyKey(room, mySeat)] || null : null,
    myFeedback: room.phase === 'end' ? room.feedback?.[isStoryteller ? 'st' : `s${mySeat}`] || null : null,
    stConfig: isHost || isStoryteller ? room.stConfig || null : null,
    storytellerView: isStoryteller ? buildStorytellerView(room) : null,
    presetLocks: room.presetLocks || 0,
    joinRequests: isHost ? (room.joinRequests || []).map(r => ({ id: r.id, name: r.name })) : [],
    llm: room.llm ? { enabled: Boolean(room.llm.enabled), narration: Boolean(room.llm.narration), locked: Boolean(room.llm.locked), unlocked: Boolean(room.llmUnlocked) } : null,
    updatedAt: room.updatedAt,
    viewer: {
      seat: mySeat,
      isHost,
      isStoryteller,
      nightNeed: myNightNeed,
      nightPrompt: myNightPrompt,
      joinPending: Boolean(viewerToken && mySeat === -1 && (room.joinRequests || []).some(r => r.token === viewerToken)),
      nightPending: room.phase === 'night' && !room.night ? room.seats.filter(s => s.alive && s.occupantType === 'human' && !s.nightDone).length : 0,
      receivedInfo: room.phase === 'end' && mySeat !== -1 ? (room.ledger || []).some(e => e.t === 'info' && e.seat === mySeat) : null,
      watchOnly: Boolean(viewerToken && !isStoryteller && room.phase !== 'end' && (room.grimoireSeen || []).includes(viewerToken))
    }
  };
}
