// 证据似然：每条私密信息与公开事件在某个世界里是否成立、按信息来源合并。

import { KNOWLEDGE } from '../editions/tb/knowledge.mjs';
import { modelVariant } from './model.mjs';
import { infoEvidence, publicEvidence } from '../rules/registry.mjs';

// ───────────────────────── 公开信息推理（可能世界） ─────────────────────────
// 枚举所有"恶魔座位 + 爪牙集合"组合，用系统发出的信息与公开事件给每个组合打权重，
// 得到"如果善良玩家在线下交流了信息，他们会多怀疑谁"。
//
// 同一名玩家的多条信息不是独立证据：如果他是酒鬼或一直被毒，所有信息一起作废。
// 所以按"信息来源"建模：P(来源 j 的全部信息 | 世界) = (1−分享) + 分享 × [(1−不可靠)·Π一致性 + 不可靠·噪声^k]。

// 只给一次的信息（首夜或每局一次）：分享得更早、更可靠。梦殒春宵的角色键与暗流涌动不重复，放在一起不影响暗流涌动。
const ONE_SHOT = new Set(['washerwoman', 'librarian', 'investigator', 'chef', 'clockmaker', 'seamstress', 'artist', 'juggler', 'sage']);
const MISS = 0.05; // 可靠来源给出与该世界矛盾的信息的概率
const NOISE = 0.5; // v1：不可靠来源每条信息的似然（与世界无关），所有信息种类都一样

/**
 * 不可靠来源（醉/毒）的一条信息的似然。v2 按答案空间计算：说书人随便给一个答案时，它恰好与某个世界相容的概率
 * （各剧本在证据定义里给出 noise(ev, N, m)，N = 人数，m = 爪牙数）。v1 固定为 0.5，等于假设每种信息都只有两种答案，
 * 共情者（0/1/2）、送葬者（任意角色）这类答案多的信息会被低估，洗衣妇这类几乎总与世界相容的信息会被高估。
 * 没有登记的种类（例如"没有外来者"）与任何世界都相容，不说明来源是否可靠，记为 1。
 */
export function itemNoise(ev, N, m) {
  if (modelVariant().noise === 'flat') return NOISE;
  const def = infoEvidence(ev.k);
  if (!def) return 1;
  return def.noise ? def.noise(ev, N, m) : NOISE;
}

// ── 世界与时间的小工具（各剧本的证据定义共用） ──

/** 座位 i 在世界 mask 里是否邪恶（1 / 0）。 */
export const worldBit = (mask, i) => (mask >>> i) & 1;

/**
 * 恶魔可能中途换人（自刀传位、红唇继任），所以信息按它所在的那一晚判断：
 * 一名在那晚之后才死去的邪恶玩家 x，可以是当时的恶魔（前任恶魔）。
 * tm = { day: 信息所在的夜晚, deathKey: 每个座位的死亡时刻（2×天 + 白天死亡 1 / 夜里死亡 0） }。
 */
export function formerDemon(mask, alive, tm, x) {
  const at = 2 * (tm?.day ?? Infinity) + 0.5; // 夜里的信息在当晚的死亡之后、次日白天之前
  return Boolean(alive && !alive[x] && worldBit(mask, x) && (tm?.deathKey?.[x] ?? Infinity) > at);
}

/** 除 exclude 与 d 以外，是否有人可以是那晚的前任恶魔（此时现在的恶魔 d 当晚还只是爪牙）。 */
export function laterHeir(d, mask, N, alive, tm, exclude) {
  for (let x = 0; x < N; x++) if (!exclude.includes(x) && x !== d && formerDemon(mask, alive, tm, x)) return true;
  return false;
}

/**
 * 一条私密信息在某个世界（现在的恶魔 d + 邪恶阵营 mask）里是否成立（不含任何折扣）。
 * 每种信息的判定由剧本登记（暗流涌动见 editions/tb/evidence.mjs）；没有登记的种类与任何世界都相容。
 */
export function consistent(ev, d, mask, N, alive, tm = null, type = 0) {
  const def = infoEvidence(ev.k);
  if (!def) return true;
  return def.lik ? def.lik(ev, d, mask, N, alive, tm, type) > 0 : def.holds(ev, d, mask, N, alive, tm);
}

// 旧记录里的 ev.c（"会出面认领的真目标"）不再使用：那是从魔典真相推出来的，线下有没有人认领系统并没有观察到，
// 用它会让"公开信念"依赖玩家看不到的身份（交换两人的真实身份、信息不变，信念却会变）。自对局里去掉它对预测准确度没有可测的影响。
//
// 剧本也可以直接给出 lik(ev, d, mask, N, alive, tm, type)：这条信息在该世界里出现的相对概率（与 noise 同一尺度，
// "完全吻合"为 1）。梦殒春宵用它表达"世界只知道阵营、不知道具体角色"（筑梦师、杂耍艺人）与涡流世界里信息为假。
export function itemLik(ev, d, mask, N, alive, tm, type = 0) {
  const def = infoEvidence(ev.k);
  if (!def) return 1;
  if (def.lik) return Math.max(def.lik(ev, d, mask, N, alive, tm, type), MISS * (def.floor ?? 1));
  if (def.holds(ev, d, mask, N, alive, tm)) return 1;
  return def.miss?.(ev) ?? MISS;
}

/** 与 itemLik 相同，但先查好这条信息的定义：在所有世界上逐个求值时用（每个世界查一次登记表占了可观的时间）。 */
export function itemLikFor(ev, matches = null) {
  const def = infoEvidence(ev.k);
  if (!def) {
    matches?.fill(1);
    return () => 1;
  }
  // 打分时同时保留折扣前的一致性，避免为估算意外程度再次计算整套证据。
  if (matches) {
    if (def.lik) return (d, mask, N, alive, tm, type, j) => {
      const raw = def.lik(ev, d, mask, N, alive, tm, type);
      matches[j] = raw > 0;
      return Math.max(raw, MISS * (def.floor ?? 1));
    };
    return (d, mask, N, alive, tm, type, j) => {
      const ok = def.holds(ev, d, mask, N, alive, tm);
      matches[j] = Boolean(ok);
      return ok ? 1 : def.miss?.(ev) ?? MISS;
    };
  }
  if (def.lik) return (d, mask, N, alive, tm, type = 0) => Math.max(def.lik(ev, d, mask, N, alive, tm, type), MISS * (def.floor ?? 1));
  return (d, mask, N, alive, tm) => (def.holds(ev, d, mask, N, alive, tm) ? 1 : def.miss?.(ev) ?? MISS);
}

/**
 * 同一来源重复给出完全相同的静态信息（例如共情者邻座和数字都没变）：不可靠来源按掩护世界回答时也会一模一样地重复，
 * 所以重复不能证明来源可靠——噪声指数 k 不再增加；信息内容仍按一次新的报告计入可靠分支。
 */
export function evidenceSig(ev, day, deathKey) {
  const { c, ...core } = ev;
  if (!infoEvidence(ev.k)?.timed) return JSON.stringify(core);
  // 例如占卜：期间若有人死亡（恶魔可能已换人），同一对的同一结果就是新信息。
  const at = 2 * day + 0.5;
  const deaths = (deathKey || []).filter(x => x != null && x < at).length;
  return `${JSON.stringify(core)}|${deaths}`;
}

export function deathKeysOf(room) {
  const key = new Array(room.seats.length).fill(null);
  for (const e of room.ledger || []) if (e.t === 'death') key[e.seat] = 2 * e.day + (e.cause === 'night' ? 0 : 1);
  return key;
}

/** 公开事件（夜里死亡、猎手打空……）在某个世界里的相对似然；没有登记的种类为 1。 */
export function publicLik(ev, d, mask, type = 0) {
  const f = publicEvidence(ev.k);
  return f ? f(ev, d, mask, type) : 1;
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

/** P(来源的全部信息 | 世界) = (1−分享) + 分享 × [(1−不可靠)·Π一致性 + 不可靠·Π噪声]；nz 为该来源各条（不重复）信息的噪声之积。 */
export const mixSource = (p, lrel, nz) => (1 - p.sh) + p.sh * ((1 - p.q) * lrel + p.q * nz);
