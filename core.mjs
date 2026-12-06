// 角色数据与通用工具：服务端、浏览器房主模式、单文件版共用，不依赖 DOM 或 Node API。

export const ROLES = {
  washerwoman:  ['洗衣妇',     '镇民',   '在你的首个夜晚，你会得知两名玩家和一个镇民角色：这两名玩家之一是该角色。', '❀', 'good'],
  librarian:    ['图书管理员', '镇民',   '在你的首个夜晚，你会得知两名玩家和一个外来者角色：这两名玩家之一是该角色（或得知没有外来者在场）。', '📖', 'good'],
  investigator: ['调查员',     '镇民',   '在你的首个夜晚，你会得知两名玩家和一个爪牙角色：这两名玩家之一是该角色。', '🔍', 'good'],
  chef:         ['厨师',       '镇民',   '在你的首个夜晚，你会得知场上邻座的邪恶玩家有多少对。', '♨', 'good'],
  empath:       ['共情者',     '镇民',   '每个夜晚，你会得知与你邻近的两名存活玩家中邪恶玩家的数量。', '♡', 'good'],
  fortune:      ['占卜师',     '镇民',   '每个夜晚，你要选择两名玩家：你会得知他们之中是否有恶魔。会有一名善良玩家始终被你的能力当作恶魔（红鲱鱼）。', '✧', 'good'],
  undertaker:   ['送葬者',     '镇民',   '每个夜晚*（第二夜起），你会得知今天白天死于处决的玩家的角色。', '⚰', 'good'],
  monk:         ['僧侣',       '镇民',   '每个夜晚*（第二夜起），你要选择除你以外的一名玩家：当晚恶魔的负面能力对他无效。', '☸', 'good'],
  ravenkeeper:  ['守鸦人',     '镇民',   '如果你在夜晚死亡，你会被唤醒并选择一名玩家：你会得知他的角色。（第二夜起每晚预设查验目标）', '🐦‍⬛', 'good'],
  virgin:       ['贞洁者',     '镇民',   '当你首次被提名时，如果提名你的玩家是镇民，他立刻被处决且今日白天立即结束。', '⚜', 'good'],
  slayer:       ['猎手',       '镇民',   '每局游戏限一次，你可以在白天公开选择一名玩家射击：如果他是恶魔，他立刻死亡。', '🏹', 'good'],
  soldier:      ['士兵',       '镇民',   '恶魔的负面能力（夜间袭击）对你无效。', '♜', 'good'],
  mayor:        ['镇长',       '镇民',   '如果只有三名玩家存活且白天没有人被处决，你的阵营获胜。如果你在夜晚即将死于恶魔袭击，可能会有另一名玩家代替你死亡。', '♛', 'good'],

  butler:       ['管家',       '外来者', '每个夜晚，你要选择除你以外的一名玩家作为主人：明天白天，只有他投票赞成时你才能投赞成票。', '🛎', 'good'],
  drunk:        ['酒鬼',       '外来者', '你不知道你是酒鬼。你以为你是一个镇民角色，但其实你不是（能力无效且只会得到假信息）。', '🍺', 'good'],
  recluse:      ['陌客',       '外来者', '你可能会被当作邪恶阵营、爪牙角色或恶魔角色，即使你已死亡。', '🕯', 'good'],
  saint:        ['圣徒',       '外来者', '如果你死于处决，你的阵营立即落败。', '✟', 'good'],

  poisoner:     ['投毒者',     '爪牙',   '每个夜晚，你要选择一名玩家：他在当晚和明天白天中毒（能力失效、信息可能出错）。', '⚗', 'evil'],
  spy:          ['间谍',       '爪牙',   '每个夜晚，你能查看魔典密报。你可能会被当作善良阵营、镇民角色或外来者角色，即使你已死亡。', '👁', 'evil'],
  scarlet:      ['红唇女郎',   '爪牙',   '如果大于等于五名玩家存活时恶魔死亡，你立刻变成新的小恶魔。', '💋', 'evil'],
  baron:        ['男爵',       '爪牙',   '场上有额外的外来者在场。［+2 外来者，-2 镇民］', '🎩', 'evil'],

  imp:          ['小恶魔',     '恶魔',   '每个夜晚*（第二夜起），你要选择一名玩家：他死亡。如果你以这种方式自杀，一名存活爪牙会变成新的小恶魔。', '♆', 'evil']
};

export const ROLE_GROUPS = {
  townsfolk: ['washerwoman', 'librarian', 'investigator', 'chef', 'empath', 'fortune', 'undertaker', 'monk', 'ravenkeeper', 'virgin', 'slayer', 'soldier', 'mayor'],
  outsider:  ['butler', 'drunk', 'recluse', 'saint'],
  minion:    ['poisoner', 'spy', 'scarlet', 'baron'],
  demon:     ['imp']
};

export const SETUP_TABLE = {
  5:  { townsfolk: 3, outsider: 0, minion: 1, demon: 1 },
  6:  { townsfolk: 3, outsider: 1, minion: 1, demon: 1 },
  7:  { townsfolk: 5, outsider: 0, minion: 1, demon: 1 },
  8:  { townsfolk: 5, outsider: 1, minion: 1, demon: 1 },
  9:  { townsfolk: 5, outsider: 2, minion: 1, demon: 1 },
  10: { townsfolk: 7, outsider: 0, minion: 2, demon: 1 },
  11: { townsfolk: 7, outsider: 1, minion: 2, demon: 1 },
  12: { townsfolk: 7, outsider: 2, minion: 2, demon: 1 },
  13: { townsfolk: 9, outsider: 0, minion: 3, demon: 1 },
  14: { townsfolk: 9, outsider: 1, minion: 3, demon: 1 },
  15: { townsfolk: 9, outsider: 2, minion: 3, demon: 1 }
};

const TEAM_BY_ROLE = Object.fromEntries(
  Object.entries(ROLE_GROUPS).flatMap(([team, keys]) => keys.map(k => [k, team]))
);

/** 'townsfolk' | 'outsider' | 'minion' | 'demon' | null */
export function roleTeam(key) {
  return TEAM_BY_ROLE[key] || null;
}

/** 'good' | 'evil' | null */
export function roleAlign(key) {
  return ROLES[key]?.[4] || null;
}

export function roleName(key) {
  return ROLES[key]?.[0] || '未知';
}

// ── 随机源与时钟 ──
// 生产环境始终用加密安全的随机数与系统时钟。测试、自对局与"黄金对照"可以注入带种子的随机源和假时钟，
// 让同一份代码、同一个种子得到逐步相同的对局（这些设置函数只在进程内可调，网络请求够不到）。
//
// 随机数按用途分成四条流，可以分别注入。这样改动一处的随机数用量，不会连带打乱其他用途的随机序列：
//   setup —— 开局配板、落座、酒鬼假身份、红鲱鱼、伪装、目标偏移
//   rule  —— 夜间候选里的随机部分、裁定抽取、掩护世界、白天即时裁定、说书人工具里的随机补全
//   misc  —— AI 补位玩家的行动与投票、闲聊、私聊回复、夜晚时长抖动
//   id    —— 日志、待裁定项、接管申请、对局记录、房间号等编号
// 没有单独注入的流用 setRandomSource 设的总随机源；都没设时用加密随机数。
// 玩家令牌、档案号等凭据只用 secureRand，永远不可注入。
let randomSource = null;
const streamSource = { setup: null, rule: null, misc: null, id: null };
let clockSource = null;

/** 注入总随机源（返回 [0,1) 的函数），四条流都用它；传 null 恢复加密随机数。只供测试与离线脚本使用。 */
export function setRandomSource(fn) {
  randomSource = typeof fn === 'function' ? fn : null;
}

/** 分别注入四条随机流：{ setup, rule, misc, id }，缺省的流退回总随机源；传 null 全部清除。只供测试与离线脚本使用。 */
export function setRandomStreams(map) {
  for (const k of Object.keys(streamSource)) streamSource[k] = typeof map?.[k] === 'function' ? map[k] : null;
}

/** 注入时钟（返回毫秒时间戳的函数）；传 null 恢复系统时钟。只供测试与离线脚本使用。 */
export function setClock(fn) {
  clockSource = typeof fn === 'function' ? fn : null;
}

/** 当前时间（毫秒）。引擎与服务端一律用它，不直接调用 Date.now()。 */
export function clockNow() {
  return clockSource ? clockSource() : Date.now();
}
/** 带种子的伪随机数（sfc32，种子可以是任意字符串）。精度与 cryptoRand 相同：u32 / 2^32。 */
export function seededRandom(seed) {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  const s = String(seed);
  for (let i = 0; i < s.length; i++) {
    const k = s.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  let a = (h1 ^ h2 ^ h3 ^ h4) >>> 0, b = (h2 ^ h1) >>> 0, c = (h3 ^ h1) >>> 0, d = (h4 ^ h1) >>> 0;
  const next = () => {
    const t = (((a + b) >>> 0) + d) >>> 0;
    d = (d + 1) >>> 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) >>> 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) >>> 0;
    return t / 4294967296;
  };
  for (let i = 0; i < 12; i++) next(); // 丢掉前几个输出，让相近的种子充分分开
  return next;
}

/** 不可注入的加密随机数 [0,1)。凭据只用它。 */
export function secureRand() {
  try {
    const u = new Uint32Array(1);
    globalThis.crypto.getRandomValues(u);
    return u[0] / 4294967296;
  } catch {
    return Math.random();
  }
}

/** 通用随机数（未归入某条流的调用）。 */
export function cryptoRand() {
  return randomSource ? randomSource() : secureRand();
}

const drawStream = k => (streamSource[k] || randomSource || secureRand)();
export const setupRand = () => drawStream('setup');
export const ruleRand = () => drawStream('rule');
export const miscRand = () => drawStream('misc');
export const idRand = () => drawStream('id');

export function shuffle(arr, rand = cryptoRand) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function pick(arr, rand = cryptoRand) {
  return arr.length ? arr[Math.floor(rand() * arr.length)] : undefined;
}
export function clampSeatCount(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return 7;
  return Math.max(5, Math.min(15, Math.round(num)));
}

export function getBaseSetup(seatCount) {
  const c = clampSeatCount(seatCount);
  return { ...(SETUP_TABLE[c] || SETUP_TABLE[7]) };
}

/**
 * 投毒者的毒当前落在哪个座位。投毒者死亡或不再是投毒者（例如自刀传位后成了小恶魔）时，毒立即解除。
 * （旧版本房间里 poisonedBy 为空的手动中毒也按此返回；新版本的手动中毒存放在 room.stPoison。）
 */
export function poisonedSeat(room) {
  if (room.poisoned == null) return null;
  const p = room.poisonedBy;
  if (p != null && !(room.seats[p]?.alive && room.seats[p].role === 'poisoner')) return null;
  return room.poisoned;
}

/** 某座位此刻是否中毒：投毒者的毒（随投毒者失效）或说书人手动设置的毒（room.stPoison，直到说书人清除）。 */
export function isPoisoned(room, i) {
  return poisonedSeat(room) === i || (room.stPoison != null && room.stPoison === i);
}

/** 玩家名清洗：去掉控制字符和用于标记名字的「」，避免伪造日志格式或注入提示词。 */
export function cleanPlayerName(name, fallback = '旅人') {
  const s = String(name ?? '').replace(/[\u0000-\u001f\u007f「」<>]/g, '').trim().slice(0, 16);
  return s || fallback;
}
