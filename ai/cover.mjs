// 掩护世界：给醉/毒玩家一套彼此一致、跨夜自洽的假邪恶阵营。

import { makeContext } from './belief.mjs';
import { ruleRand } from '../core/random.mjs';
import { roleAlign } from '../rules/registry.mjs';

/**
 * 房间级"掩护世界"：说书人为醉/毒玩家虚构的一套邪恶阵营（恶魔 + 爪牙），所有醉/毒玩家的假信息都按它回答，
 * 彼此一致、多晚自洽。按当前公开推断的权重抽取（越合理越容易被抽中），排除：真实邪恶阵营、
 * 真恶魔当掩护恶魔、以及 excludeSeats（醉/毒玩家本人，他们相信自己是善良的）出现在邪恶阵营里。
 */
export function sampleCoverWorld(room, excludeSeats = []) {
  const ctx = makeContext(room);
  const { W, w, N } = ctx;
  let trueMask = 0;
  room.seats.forEach((s, i) => { if (roleAlign(s.role) === 'evil') trueMask |= 1 << i; });
  const trueDemon = room.seats.findIndex(s => s.alive && s.role === 'imp');
  let excl = 0;
  for (const i of excludeSeats) excl |= 1 << i;
  const ok = [];
  let total = 0;
  for (let j = 0; j < W.n; j++) {
    const msk = W.mask[j];
    if (!room.seats[W.demon[j]].alive || msk & excl || msk === trueMask || W.demon[j] === trueDemon) continue;
    ok.push(j);
    total += w[j];
  }
  if (!ok.length) return null;
  let r = ruleRand() * total;
  let j = ok[ok.length - 1];
  for (const k of ok) {
    r -= w[k];
    if (r <= 0) { j = k; break; }
  }
  const evil = [];
  for (let i = 0; i < N; i++) if ((W.mask[j] >>> i) & 1) evil.push(i);
  return { demon: W.demon[j], evil };
}
