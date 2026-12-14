// 结构化陈述（"陈述 DSL"）：博学者的两条信息、艺术家的结构化提问都用它表示。
// 每条陈述是一个小对象 { k, ...参数 }，可以渲染成中文（statementText）、在当前魔典上求真假（statementTrue），
// 也能被独立合法性检查与 AI 的推理直接读懂，不需要解析自然语言。
//
// 求值用的是"魔典真相"：角色、阵营、生死都按当前状态；"恶魔"指当前存活的恶魔（可能有多个）。

import { roleName, roleTeam, scriptRoles } from './registry.mjs';
import { alignOf, livingNeighbors } from './seats.mjs';

const TEAM_NAME = { townsfolk: '镇民', outsider: '外来者', minion: '爪牙', demon: '恶魔' };
const ALIGN_NAME = { good: '善良', evil: '邪恶' };
const seatsText = xs => xs.map(i => `${i + 1}号`).join('、');

/** 陈述的种类：text(陈述) → 中文；truth(room, 陈述) → 真假。 */
export const STATEMENT_KINDS = {
  role_is: {
    text: s => `${s.seat + 1}号的角色是【${roleName(s.role)}】`,
    truth: (room, s) => room.seats[s.seat]?.role === s.role
  },
  align_is: {
    text: s => `${s.seat + 1}号是${ALIGN_NAME[s.align]}阵营`,
    truth: (room, s) => alignOf(room, s.seat) === s.align
  },
  team_is: {
    text: s => `${s.seat + 1}号是${TEAM_NAME[s.team]}`,
    truth: (room, s) => roleTeam(room.seats[s.seat]?.role) === s.team
  },
  same_align: {
    text: s => `${s.a + 1}号与${s.b + 1}号是同一阵营`,
    truth: (room, s) => alignOf(room, s.a) === alignOf(room, s.b)
  },
  role_in_play: {
    text: s => `【${roleName(s.role)}】在场`,
    truth: (room, s) => room.seats.some(x => x.role === s.role)
  },
  demon_is_role: {
    text: s => `恶魔是【${roleName(s.role)}】`,
    truth: (room, s) => room.seats.some(x => x.alive && x.role === s.role && roleTeam(x.role) === 'demon')
  },
  demon_among: {
    text: s => `恶魔在 ${seatsText(s.seats)} 之中`,
    truth: (room, s) => s.seats.some(i => room.seats[i]?.alive && roleTeam(room.seats[i].role) === 'demon')
  },
  evil_count_among: {
    text: s => `${seatsText(s.seats)} 之中有 ${s.n} 名邪恶玩家`,
    truth: (room, s) => s.seats.filter(i => alignOf(room, i) === 'evil').length === s.n
  },
  outsider_count: {
    text: s => `场上有 ${s.n} 名外来者`,
    truth: (room, s) => room.seats.filter(x => roleTeam(x.role) === 'outsider').length === s.n
  },
  evil_neighbors: {
    text: s => `${s.seat + 1}号的存活邻座里有 ${s.n} 名邪恶玩家`,
    truth: (room, s) => livingNeighbors(room, s.seat).filter(i => alignOf(room, i) === 'evil').length === s.n
  },
  dead_evil_count: {
    text: s => `死亡的玩家里有 ${s.n} 名邪恶玩家`,
    truth: (room, s) => room.seats.filter((x, i) => !x.alive && alignOf(room, i) === 'evil').length === s.n
  },
  minion_next_to_demon: {
    text: () => '有爪牙与恶魔相邻而坐',
    truth: room => {
      const N = room.seats.length;
      return room.seats.some((x, i) => roleTeam(x.role) === 'demon' && [-1, 1].some(d => roleTeam(room.seats[(i + d + N) % N].role) === 'minion'));
    }
  }
};

export function statementText(s) {
  const k = STATEMENT_KINDS[s?.k];
  return k ? k.text(s) : String(s?.text || '（无法识别的陈述）');
}

/**
 * 校验并规范化一条来自外部（大模型、客户端）的陈述：种类已知、座位在范围内、角色属于本剧本、数字在合理范围。
 * oneBased：座位号按 1 开始（大模型的写法）；角色可以写键名或中文名，阵营、类别也接受中文。不合法时返回 null。
 */
export function normalizeStatement(room, raw, { oneBased = false } = {}) {
  if (!raw || typeof raw !== 'object' || typeof raw.k !== 'string' || !Object.hasOwn(STATEMENT_KINDS, raw.k)) return null;
  const N = room.seats.length;
  const script = scriptRoles(room);
  const intIn = (v, lo, hi) => {
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
  };
  const seatOf = v => {
    const n = intIn(v, oneBased ? 1 : 0, oneBased ? N : N - 1);
    return n == null ? null : n - (oneBased ? 1 : 0);
  };
  const roleOf = v => {
    const s = String(v ?? '').trim().replace(/[【】]/g, '');
    if (Object.hasOwn(script, s)) return s;
    return Object.keys(script).find(r => roleName(r) === s) ?? null;
  };
  const alignOfText = v => {
    const key = String(v ?? '').trim();
    return Object.keys(ALIGN_NAME).find(a => a === key || ALIGN_NAME[a] === key) ?? null;
  };
  const teamOf = v => {
    const s = String(v ?? '').trim();
    return Object.hasOwn(TEAM_NAME, s) ? s : Object.keys(TEAM_NAME).find(t => TEAM_NAME[t] === s) ?? null;
  };
  const seatList = v => {
    if (!Array.isArray(v) || !v.length || v.length > N) return null;
    const xs = v.map(seatOf);
    return xs.some(x => x == null) || new Set(xs).size !== xs.length ? null : xs.sort((a, b) => a - b);
  };
  const k = raw.k;
  if (k === 'role_is') {
    const seat = seatOf(raw.seat), role = roleOf(raw.role);
    return seat == null || !role ? null : { k, seat, role };
  }
  if (k === 'align_is') {
    const seat = seatOf(raw.seat), align = alignOfText(raw.align);
    return seat == null || !align ? null : { k, seat, align };
  }
  if (k === 'team_is') {
    const seat = seatOf(raw.seat), team = teamOf(raw.team);
    return seat == null || !team ? null : { k, seat, team };
  }
  if (k === 'same_align') {
    const a = seatOf(raw.a), b = seatOf(raw.b);
    return a == null || b == null || a === b ? null : { k, a: Math.min(a, b), b: Math.max(a, b) };
  }
  if (k === 'role_in_play') {
    const role = roleOf(raw.role);
    return role ? { k, role } : null;
  }
  if (k === 'demon_is_role') {
    const role = roleOf(raw.role);
    return role && roleTeam(role) === 'demon' ? { k, role } : null;
  }
  if (k === 'demon_among') {
    const seats = seatList(raw.seats);
    return seats ? { k, seats } : null;
  }
  if (k === 'evil_count_among') {
    const seats = seatList(raw.seats);
    const n = seats ? intIn(raw.n, 0, seats.length) : null;
    return seats && n != null ? { k, seats, n } : null;
  }
  if (k === 'outsider_count' || k === 'dead_evil_count') {
    const n = intIn(raw.n, 0, N);
    return n == null ? null : { k, n };
  }
  if (k === 'evil_neighbors') {
    const seat = seatOf(raw.seat), n = intIn(raw.n, 0, 2);
    return seat == null || n == null ? null : { k, seat, n };
  }
  return { k };
}

/** 陈述在当前魔典上是否为真；无法识别时返回 null。 */
export function statementTrue(room, s) {
  const k = STATEMENT_KINDS[s?.k];
  return k ? Boolean(k.truth(room, s)) : null;
}

/**
 * 随机生成一批陈述（真假都有），供博学者组合"一真一假"的两条信息。rand 为随机源，roles 为剧本的全部角色。
 * 只用玩家能理解、能拿去核对的种类：具体座位的角色/阵营/类别、两人是否同阵营、某角色是否在场、恶魔是什么、
 * 若干人中的邪恶人数、外来者人数、死者中的邪恶人数。
 */
export function sampleStatements(room, rand, { exclude = [], count = 24, roles: scriptKeys = [] } = {}) {
  const N = room.seats.length;
  const seats = room.seats.map(s => s.index).filter(i => !exclude.includes(i));
  const pickOf = arr => arr[Math.floor(rand() * arr.length)];
  const roles = scriptKeys.length ? scriptKeys : [...new Set(room.seats.map(s => s.role).filter(Boolean))];
  const demons = roles.filter(r => roleTeam(r) === 'demon');
  const out = [];
  const seen = new Set();
  const push = s => {
    const key = JSON.stringify(s);
    if (!seen.has(key)) { seen.add(key); out.push(s); }
  };
  for (let t = 0; t < count * 4 && out.length < count; t++) {
    const kind = pickOf(['role_is', 'role_is', 'align_is', 'team_is', 'same_align', 'role_in_play', 'demon_is_role', 'evil_count_among', 'outsider_count', 'dead_evil_count']);
    const a = pickOf(seats);
    if (a == null) break;
    if (kind === 'role_is') push({ k: kind, seat: a, role: rand() < 0.5 ? room.seats[a].role : pickOf(roles) });
    else if (kind === 'align_is') push({ k: kind, seat: a, align: rand() < 0.5 ? 'good' : 'evil' });
    else if (kind === 'team_is') push({ k: kind, seat: a, team: pickOf(['townsfolk', 'outsider', 'minion', 'demon']) });
    else if (kind === 'same_align') { const b = pickOf(seats.filter(x => x !== a)); if (b != null) push({ k: kind, a: Math.min(a, b), b: Math.max(a, b) }); }
    else if (kind === 'role_in_play') push({ k: kind, role: pickOf(roles) });
    else if (kind === 'demon_is_role' && demons.length) push({ k: kind, role: pickOf(demons) });
    else if (kind === 'evil_count_among') {
      const xs = [...new Set([a, pickOf(seats), pickOf(seats)])].sort((x, y) => x - y);
      push({ k: kind, seats: xs, n: Math.floor(rand() * (xs.length + 1)) });
    } else if (kind === 'outsider_count') push({ k: kind, n: Math.floor(rand() * 4) });
    else if (kind === 'dead_evil_count') push({ k: kind, n: Math.floor(rand() * Math.min(4, N)) });
  }
  return out;
}
