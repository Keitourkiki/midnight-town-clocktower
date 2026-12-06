// 证据似然：每条私密信息与公开事件在某个世界里是否成立、按信息来源合并。

import { adjPairs } from './worlds.mjs';
import { KNOWLEDGE } from '../editions/tb/knowledge.mjs';
import { roleAlign } from '../rules/registry.mjs';

// ───────────────────────── 公开信息推理（可能世界） ─────────────────────────
// 枚举所有"恶魔座位 + 爪牙集合"组合，用系统发出的信息与公开事件给每个组合打权重，
// 得到"如果善良玩家在线下交流了信息，他们会多怀疑谁"。
//
// 同一名玩家的多条信息不是独立证据：如果他是酒鬼或一直被毒，所有信息一起作废。
// 所以按"信息来源"建模：P(来源 j 的全部信息 | 世界) = (1−分享) + 分享 × [(1−不可靠)·Π一致性 + 不可靠·噪声^k]。

const ONE_SHOT = new Set(['washerwoman', 'librarian', 'investigator', 'chef']);
const MISS = 0.05; // 可靠来源给出与该世界矛盾的信息的概率
const RH_MISS = 0.3; // 占卜师"是"但两人都不是恶魔：可能是红鲱鱼
const NOISE = 0.5; // 不可靠来源每条信息的似然（与世界无关）

/**
 * 一条私密信息在某个世界里是否成立（不含任何折扣）。
 * 世界只描述"现在的恶魔 d + 邪恶阵营"。恶魔可能中途换人（自刀传位、红唇继任），所以按信息所在的那一晚判断：
 * 一名在那晚之后才死去的邪恶玩家，可以是当时的恶魔（前任恶魔）；此时现在的恶魔 d 当晚还只是爪牙。
 * tm = { day: 信息所在的夜晚, deathKey: 每个座位的死亡时刻（2×天 + 白天死亡 1 / 夜里死亡 0） }。
 */
export function consistent(ev, d, mask, N, alive, tm = null) {
  const bit = i => (mask >>> i) & 1;
  const at = 2 * (tm?.day ?? Infinity) + 0.5; // 夜里的信息在当晚的死亡之后、次日白天之前
  const formerDemon = x => Boolean(alive && !alive[x] && bit(x) && (tm?.deathKey?.[x] ?? Infinity) > at);
  const dLaterHeir = exclude => {
    for (let x = 0; x < N; x++) if (!exclude.includes(x) && x !== d && formerDemon(x)) return true;
    return false;
  };
  switch (ev.k) {
    case 'pair_tf':
    case 'pair_out':
      return !(bit(ev.a) && bit(ev.b));
    case 'pair_min': {
      // 现在的恶魔若是之后才继任的，当晚他还是爪牙。
      const minion = i => bit(i) && (i !== d || dLaterHeir([i]));
      return minion(ev.a) || minion(ev.b);
    }
    case 'chef':
      return adjPairs(mask, N) === ev.n;
    case 'empath':
      return ev.nb.reduce((c, i) => c + bit(i), 0) === ev.n;
    case 'ft': {
      // "是"：当晚的恶魔在两人之中——可以是现在的恶魔，也可以是那晚之后才死去的前任恶魔。
      // "否"：现在的恶魔若在两人之中，只有他是之后才继任的（当晚另有其人是恶魔），这条"否"才成立。
      const pair = [ev.a, ev.b];
      if (ev.yes) return pair.some(x => x === d || formerDemon(x));
      return !pair.includes(d) || dLaterHeir(pair);
    }
    case 'reveal':
      return (roleAlign(ev.role) === 'evil') === Boolean(bit(ev.x));
    default:
      return true;
  }
}

// 旧记录里的 ev.c（"会出面认领的真目标"）不再使用：那是从魔典真相推出来的，线下有没有人认领系统并没有观察到，
// 用它会让"公开信念"依赖玩家看不到的身份（交换两人的真实身份、信息不变，信念却会变）。自对局里去掉它对预测准确度没有可测的影响。
export function itemLik(ev, d, mask, N, alive, tm) {
  return consistent(ev, d, mask, N, alive, tm) ? 1 : ev.k === 'ft' && ev.yes ? RH_MISS : MISS;
}

/**
 * 同一来源重复给出完全相同的静态信息（例如共情者邻座和数字都没变）：不可靠来源按掩护世界回答时也会一模一样地重复，
 * 所以重复不能证明来源可靠——噪声指数 k 不再增加；信息内容仍按一次新的报告计入可靠分支。
 */
export function evidenceSig(ev, day, deathKey) {
  const { c, ...core } = ev;
  if (ev.k !== 'ft') return JSON.stringify(core);
  // 占卜：期间若有人死亡（恶魔可能已换人），同一对的同一结果就是新信息。
  const at = 2 * day + 0.5;
  const deaths = (deathKey || []).filter(x => x != null && x < at).length;
  return `${JSON.stringify(core)}|${deaths}`;
}

export function deathKeysOf(room) {
  const key = new Array(room.seats.length).fill(null);
  for (const e of room.ledger || []) if (e.t === 'death') key[e.seat] = 2 * e.day + (e.cause === 'night' ? 0 : 1);
  return key;
}

export function publicLik(ev, d, mask) {
  const bit = i => (mask >>> i) & 1;
  switch (ev.k) {
    case 'nightdeath':
      return ev.x !== d && bit(ev.x) ? 0.3 : 1;
    case 'slayer_miss':
      return ev.x === d ? 0.6 : 1;
    case 'virgin':
      return bit(ev.n) ? 0.1 : 1;
    default:
      return 1;
  }
}

/** 某座位作为信息来源的分享程度与可靠程度；AI 补位玩家不分享（返回 null）。 */
export function sourceParams(room, seat, role) {
  const s = room.seats[seat];
  if (!s || s.occupantType !== 'human') return null;
  const K = KNOWLEDGE.infoShare || {};
  const R = KNOWLEDGE.infoReliability || {};
  const oneShot = ONE_SHOT.has(role);
  const sh = !s.alive ? K.dead ?? 0.9 : oneShot ? K.firstNight ?? 0.85 : (room.day || 1) <= 2 ? K.ongoingEarly ?? 0.55 : K.ongoingLate ?? 0.85;
  const q = 1 - (oneShot ? R.firstNight ?? 0.88 : R.ongoing ?? 0.8);
  return { sh, q };
}

export const mixSource = (p, lrel, k) => (1 - p.sh) + p.sh * ((1 - p.q) * lrel + p.q * NOISE ** k);
