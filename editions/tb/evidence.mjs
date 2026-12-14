// 暗流涌动的证据种类。AI 说书人的公开信念（ai/belief.mjs）只通过登记表读取这里的定义。
//
// 私密信息：holds(ev, d, mask, N, alive, tm) = 这条信息在"现在的恶魔 d + 邪恶阵营 mask"这个世界里是否成立；
//           miss(ev) = 可靠来源给出不成立信息的概率（缺省用 ai/evidence.mjs 的 MISS）；
//           noise(ev, N, m) = 醉/毒来源随便给的答案恰好与某个世界相容的概率（见下）；
//           timed = 同一来源重复给出同样内容时，期间若有人死亡就算一条新信息（恶魔可能已经换人）。
// 公开事件：(ev, d, mask) => 该事件在这个世界里的相对似然。
// 世界只描述现在的恶魔；按信息所在那一晚判断时，"那晚之后才死去的邪恶玩家"可以是当时的恶魔（见 formerDemon / laterHeir）。

import { formerDemon, laterHeir, worldBit } from '../../ai/evidence.mjs';
import { adjPairs } from '../../ai/worlds.mjs';
import { ROLES, ROLE_GROUPS } from './roles.mjs';
import { roleAlign } from '../../rules/registry.mjs';

const RH_MISS = 0.3; // 占卜师"是"但两人都不是恶魔：可能是红鲱鱼

// noise(ev, N, m)：醉/毒的玩家拿到一个随便给的答案时，它恰好与某个世界相容的概率（按标准配比 E = m + 1 名邪恶玩家近似）。
// 例如洗衣妇"两人之一是某镇民"几乎总与世界相容（两人同为邪恶的概率很小），所以它几乎不能说明来源可靠；
// 共情者的 0/1/2 只有三分之一的机会碰巧对上。
const pairNotBothEvil = {
  symmetric: true,
  holds: (ev, d, mask) => !(worldBit(mask, ev.a) && worldBit(mask, ev.b)),
  noise: (ev, N, m) => 1 - ((m + 1) * m) / ((N - 1) * (N - 2))
};
const TB_EVIL_SHARE = (ROLE_GROUPS.minion.length + ROLE_GROUPS.demon.length) / Object.keys(ROLES).length;

export const TB_INFO_EVIDENCE = {
  pair_tf: pairNotBothEvil,
  pair_out: pairNotBothEvil,
  pair_min: {
    symmetric: true,
    // 现在的恶魔若是之后才继任的，当晚他还是爪牙。
    holds(ev, d, mask, N, alive, tm) {
      const minion = i => worldBit(mask, i) && (i !== d || laterHeir(d, mask, N, alive, tm, [i]));
      return minion(ev.a) || minion(ev.b);
    },
    noise: (ev, N, m) => 1 - ((N - 1 - m) * (N - 2 - m)) / ((N - 1) * (N - 2))
  },
  chef: { holds: (ev, d, mask, N) => adjPairs(mask, N) === ev.n, noise: (ev, N, m) => 1 / (m + 2) }, // 假数字取 0…邪恶人数
  empath: { holds: (ev, d, mask) => ev.nb.reduce((c, i) => c + worldBit(mask, i), 0) === ev.n, noise: ev => 1 / (ev.nb.length + 1) },
  ft: {
    // "是"：当晚的恶魔在两人之中——可以是现在的恶魔，也可以是那晚之后才死去的前任恶魔。
    // "否"：现在的恶魔若在两人之中，只有他是之后才继任的（当晚另有其人是恶魔），这条"否"才成立。
    holds(ev, d, mask, N, alive, tm) {
      const pair = [ev.a, ev.b];
      if (ev.yes) return pair.some(x => x === d || formerDemon(mask, alive, tm, x));
      return !pair.includes(d) || laterHeir(d, mask, N, alive, tm, pair);
    },
    miss: ev => (ev.yes ? RH_MISS : undefined),
    noise: () => 0.5,
    timed: true
  },
  // 送葬者/守鸦人：判定只看所示角色的阵营，随便给的角色是邪恶角色的概率约为剧本里邪恶角色的占比。
  reveal: {
    holds: (ev, d, mask) => (roleAlign(ev.role) === 'evil') === Boolean(worldBit(mask, ev.x)),
    noise: ev => (roleAlign(ev.role) === 'evil' ? TB_EVIL_SHARE : 1 - TB_EVIL_SHARE)
  }
  // no_out（图书管理员"没有外来者"）与任何世界都相容，不登记。
};

export const TB_PUBLIC_EVIDENCE = {
  nightdeath: (ev, d, mask) => (ev.x !== d && worldBit(mask, ev.x) ? 0.3 : 1),
  slayer_miss: (ev, d) => (ev.x === d ? 0.6 : 1),
  virgin: (ev, d, mask) => (worldBit(mask, ev.n) ? 0.1 : 1)
};

/** 账本条目 → 公开事件（夜里死亡、猎手打空、贞洁者处决了镇民提名者）；其他条目返回 null。 */
export function tbPublicEvidence(e) {
  if (e.t === 'death' && e.cause === 'night') return { k: 'nightdeath', x: e.seat };
  if (e.t === 'slayer_miss') return { k: 'slayer_miss', x: e.x };
  if (e.t === 'virgin') return { k: 'virgin', n: e.n };
  return null;
}
