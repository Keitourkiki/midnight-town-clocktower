// 梦殒春宵的疯狂（洗脑师、畸形秀演员），按规则 A 在 App 里认定：
//   · 被洗脑师选中的玩家，当天要用"公开声明身份"按钮声明成指定角色。最后一次声明是别的角色，或者没声明、又被人举报，算违反疯狂。
//   · 畸形秀演员在 App 里声明自己是外来者，直接算违反；没在 App 里声明任何角色、又被人举报（举报者说他在线下自称外来者），也算违反。
//   · 违反疯狂的人"可能"被处决：由说书人决定，算作当天唯一的一次处决，处决后直接入夜。
//     AI 说书人在黄昏时逐个裁定（按局势选，善良的双子不会因此被处决，避免邪恶借此获胜）；真人说书人用魔典工具随时处决。
//   · 举报一名没有被要求疯狂的玩家，什么也不会发生，也不会透露任何信息。

import { rankCandidates } from '../../ai/policy.mjs';
import { pushStLog } from '../../rules/log.mjs';
import { roleName, roleTeam } from '../../rules/registry.mjs';
import { reminderActive, reminders } from '../../rules/reminders.mjs';
import { abilityOf, hasAbility } from '../../rules/seats.mjs';
import { isHealthy } from '../../rules/status.mjs';
import { twinActive, twinPair } from './common.mjs';

const today = (room, t) => (room.ledger || []).filter(e => e.t === t && e.day === room.day);

/** 今天被要求疯狂的玩家：[{ seat, kind: 'cerenovus' | 'mutant', role? }]（死者也可能被洗脑师选中）。 */
export function madToday(room) {
  const out = [];
  for (const r of reminders(room)) {
    if (r.key === 'mad' && r.source === 'cerenovus' && r.day === room.day && reminderActive(room, r)) out.push({ seat: r.seat, kind: 'cerenovus', role: r.role });
  }
  for (const s of room.seats) {
    if (abilityOf(s) === 'mutant' && hasAbility(s) && isHealthy(room, s.index)) out.push({ seat: s.index, kind: 'mutant' });
  }
  return out;
}

/** 某个疯狂要求今天是否被违反；返回违反的原因文字，没有违反时为 null。 */
export function madViolation(room, m) {
  const decls = today(room, 'declare').filter(e => e.seat === m.seat);
  const reported = today(room, 'report').some(e => e.x === m.seat);
  const last = decls.length ? decls[decls.length - 1].role : null;
  if (m.kind === 'cerenovus') {
    if (last && last !== m.role) return `最后一次声明的是【${roleName(last)}】，不是要求的【${roleName(m.role)}】`;
    if (!last && reported) return `被举报，且没有在 App 里声明为【${roleName(m.role)}】`;
    return null;
  }
  const outsider = decls.find(e => roleTeam(e.role) === 'outsider');
  if (outsider) return `畸形秀演员在 App 里声明自己是外来者【${roleName(outsider.role)}】`;
  if (!decls.length && reported) return '畸形秀演员被举报（在线下自称外来者），且没有在 App 里声明身份';
  return null;
}

/** 说书人视图：今天的疯狂要求、是否违反、收到的举报。 */
export function madnessSummary(room) {
  const mad = madToday(room).map(m => ({ seat: m.seat, kind: m.kind, role: m.role ?? null, violation: madViolation(room, m) }));
  const reports = today(room, 'report').map(e => ({ by: e.by, x: e.x }));
  return { mad, reports, executedToday: Boolean(room.onTheBlock?.mad) };
}

/** 能否以违反疯狂处决这名玩家（今天被要求疯狂，且已经违反）。 */
export function madCase(room, seat) {
  const m = madToday(room).find(x => x.seat === seat);
  const why = m && madViolation(room, m);
  return why ? { ...m, why } : null;
}

/** 把一名违反疯狂的玩家放上处决台（替换原来的处决台）；随后的黄昏结算会处决他并入夜。 */
export function putMadOnBlock(room, seat, why) {
  room.onTheBlock = { seat, votes: room.onTheBlock?.seat === seat ? room.onTheBlock.votes : 0, tied: false, mad: true, why, replaced: room.onTheBlock && !room.onTheBlock.tied && room.onTheBlock.seat !== seat ? room.onTheBlock.seat : null };
}

/** AI 说书人在黄昏时裁定违反疯狂的玩家：处决或放过（每天最多处决一人）。 */
export function snvMadAtDusk(room) {
  if (room.storyteller || room.phase !== 'day') return;
  const cases = madToday(room).map(m => ({ ...m, why: madViolation(room, m) })).filter(m => m.why);
  for (const m of cases) {
    const pair = twinPair(room);
    const goodTwin = pair && pair.good === m.seat && twinActive(room);
    const title = `第 ${room.day} 天 · ${m.seat + 1}号违反疯狂（${m.why}）：是否处决`;
    if (goodTwin) {
      pushStLog(room, { title, chosen: '不处决（他是善良的双子，处决会让邪恶直接获胜）', by: 'AI' });
      continue;
    }
    const cands = [
      { key: 'exec', label: `处决 ${m.seat + 1}号（算作今天的处决）`, truthful: true, kills: room.seats[m.seat].alive ? [m.seat] : [] },
      { key: 'spare', label: '不处决', truthful: true }
    ];
    const ranked = rankCandidates(room, cands, { highLeverage: true, kind: 'madness', seat: m.seat });
    const cand = cands.find(c => c.key === ranked.recommended) || cands[1];
    pushStLog(room, { title, chosen: cand.label, recommended: cand.label, followed: true, by: 'AI', pBefore: ranked.pBefore, pAfter: cand.pGood, target: ranked.target, prob: cand.prob ?? null, options: 2, x: ranked.features });
    if (cand.key === 'exec') {
      putMadOnBlock(room, m.seat, m.why);
      return;
    }
  }
}
