// 暗流涌动的证据种类。AI 说书人的公开信念（ai/belief.mjs）只通过登记表读取这里的定义。
//
// 私密信息：holds(ev, d, mask, N, alive, tm) = 这条信息在"现在的恶魔 d + 邪恶阵营 mask"这个世界里是否成立；
//           miss(ev) = 可靠来源给出不成立信息的概率（缺省用 ai/evidence.mjs 的 MISS）；
//           timed = 同一来源重复给出同样内容时，期间若有人死亡就算一条新信息（恶魔可能已经换人）。
// 公开事件：(ev, d, mask) => 该事件在这个世界里的相对似然。
// 世界只描述现在的恶魔；按信息所在那一晚判断时，"那晚之后才死去的邪恶玩家"可以是当时的恶魔（见 formerDemon / laterHeir）。

import { formerDemon, laterHeir, worldBit } from '../../ai/evidence.mjs';
import { adjPairs } from '../../ai/worlds.mjs';
import { roleAlign } from '../../rules/registry.mjs';

const RH_MISS = 0.3; // 占卜师"是"但两人都不是恶魔：可能是红鲱鱼

const pairNotBothEvil = { holds: (ev, d, mask) => !(worldBit(mask, ev.a) && worldBit(mask, ev.b)) };

export const TB_INFO_EVIDENCE = {
  pair_tf: pairNotBothEvil,
  pair_out: pairNotBothEvil,
  pair_min: {
    // 现在的恶魔若是之后才继任的，当晚他还是爪牙。
    holds(ev, d, mask, N, alive, tm) {
      const minion = i => worldBit(mask, i) && (i !== d || laterHeir(d, mask, N, alive, tm, [i]));
      return minion(ev.a) || minion(ev.b);
    }
  },
  chef: { holds: (ev, d, mask, N) => adjPairs(mask, N) === ev.n },
  empath: { holds: (ev, d, mask) => ev.nb.reduce((c, i) => c + worldBit(mask, i), 0) === ev.n },
  ft: {
    // "是"：当晚的恶魔在两人之中——可以是现在的恶魔，也可以是那晚之后才死去的前任恶魔。
    // "否"：现在的恶魔若在两人之中，只有他是之后才继任的（当晚另有其人是恶魔），这条"否"才成立。
    holds(ev, d, mask, N, alive, tm) {
      const pair = [ev.a, ev.b];
      if (ev.yes) return pair.some(x => x === d || formerDemon(mask, alive, tm, x));
      return !pair.includes(d) || laterHeir(d, mask, N, alive, tm, pair);
    },
    miss: ev => (ev.yes ? RH_MISS : undefined),
    timed: true
  },
  reveal: { holds: (ev, d, mask) => (roleAlign(ev.role) === 'evil') === Boolean(worldBit(mask, ev.x)) }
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
