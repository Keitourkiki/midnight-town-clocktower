// 梦殒春宵的信息角色：钟表匠、筑梦师、数学家、卖花女孩、城镇公告员、神谕者、女裁缝、杂耍艺人、贤者。
// 每个候选带 truth（与魔典是否相符）；filterByMode 按"只能真 / 只能假（涡流）/ 都可以（醉毒）"筛选。

import { roleAlign, roleName, roleTeam, scriptGroups } from '../../rules/registry.mjs';
import { alignOf } from '../../rules/seats.mjs';
import { abnormalSinceDawn, filterByMode, markUsed, seatName, snvInfo, stepTargets } from './common.mjs';

const range = n => [...Array(n + 1).keys()];

/** 钟表匠：恶魔到最近爪牙的步数（顺时针、逆时针取小；死者也算座位）。中途获得这个能力时按存活的恶魔算。 */
export function clockDistance(room) {
  const N = room.seats.length;
  const alive = room.seats.findIndex(s => s.alive && roleTeam(s.role) === 'demon');
  const demon = alive !== -1 ? alive : room.seats.findIndex(s => roleTeam(s.role) === 'demon');
  const minions = room.seats.filter(s => roleTeam(s.role) === 'minion').map(s => s.index);
  if (demon === -1 || !minions.length) return null;
  return Math.min(...minions.map(m => Math.min((m - demon + N) % N, (demon - m + N) % N)));
}

export function clockmakerDecision(room, idx) {
  const N = room.seats.length;
  const truth = clockDistance(room);
  const opts = range(Math.floor(N / 2)).slice(1).map(n => ({
    key: `ck${n}`, label: `${n} 步`, truth: n === truth,
    msg: `恶魔与离他最近的爪牙之间相隔 ${n} 步。`, evidence: { k: 'clock', n }
  }));
  return snvInfo(room, idx, '⏱ 【钟表匠首夜信息】', filterByMode(room, idx, opts), `真实距离：${truth ?? '—'} 步`);
}

export function dreamerDecision(room, idx) {
  const tg = stepTargets(room, idx, 'dreamer', 1, { notSelf: true });
  if (!Array.isArray(tg)) return tg;
  const t = tg[0];
  if (t == null || !room.seats[t]) return null;
  const g = scriptGroups(room);
  const goods = [...g.townsfolk, ...g.outsider];
  const evils = [...g.minion, ...g.demon];
  const real = room.seats[t].role;
  const opts = [];
  for (const a of goods) for (const b of evils) {
    opts.push({
      key: `dr-${a}-${b}`, label: `【${roleName(a)}】/【${roleName(b)}】`, shownRole: roleAlign(real) === 'good' ? a : b,
      truth: a === real || b === real,
      msg: `${seatName(room, t)}的角色是【${roleName(a)}】或【${roleName(b)}】之一。`, evidence: { k: 'dream', x: t, good: a, evil: b }
    });
  }
  return snvInfo(room, idx, `☁ 【筑梦师第 ${room.day} 夜信息】`, filterByMode(room, idx, opts), `目标：${t + 1}号【${roleName(real)}】`);
}

export function mathematicianDecision(room, idx) {
  const N = room.seats.length;
  const truth = abnormalSinceDawn(room, idx);
  // 候选到 6 为止，但真实人数更多时也要包含它（否则健康的数学家没有合法选项）。
  const opts = range(Math.max(truth + 1, Math.min(N - 1, 6))).map(n => ({
    key: `m${n}`, label: `${n} 人`, truth: n === truth,
    msg: `从上个黎明起，有 ${n} 名玩家的能力因为其他角色而未正常生效。`, evidence: { k: 'math', n }
  }));
  return snvInfo(room, idx, `∑ 【数学家第 ${room.day} 夜信息】`, filterByMode(room, idx, opts), `实际异常：${truth} 人`);
}

function yesNo(room, idx, prefix, truth, yesMsg, noMsg, k) {
  const opts = [
    { key: 'yes', label: '是', truth: truth === true, msg: yesMsg, evidence: { k, yes: true } },
    { key: 'no', label: '否', truth: truth === false, msg: noMsg, evidence: { k, yes: false } }
  ];
  return snvInfo(room, idx, prefix, filterByMode(room, idx, opts), `真实：${truth ? '是' : '否'}`);
}

// 夜晚 N 前面的白天是第 N − 1 天（room.day 在黄昏时加一），卖花女孩、城镇公告员夜里问的"今天白天"就是它。
const dayBefore = room => (room.phase === 'night' ? room.day - 1 : room.day);

/** 今天白天的投票里是否有恶魔投过赞成（按投票时的角色，记在账本的 snv_vote 里）。 */
export const demonVotedToday = room => (room.ledger || []).some(e => e.t === 'snv_vote' && e.day === dayBefore(room) && e.demonVoted);
/** 今天白天是否有爪牙发起过提名。 */
export const minionNominatedToday = room => (room.ledger || []).some(e => e.t === 'snv_nom' && e.day === dayBefore(room) && e.minion);

export const flowergirlDecision = (room, idx) => yesNo(room, idx, `✿ 【卖花女孩第 ${room.day} 夜信息】`, demonVotedToday(room),
  '今天白天【有】恶魔投过票。', '今天白天【没有】恶魔投过票。', 'flower');

export const towncrierDecision = (room, idx) => yesNo(room, idx, `📯 【城镇公告员第 ${room.day} 夜信息】`, minionNominatedToday(room),
  '今天白天【有】爪牙发起过提名。', '今天白天【没有】爪牙发起过提名。', 'crier');

export function oracleDecision(room, idx) {
  const dead = room.seats.filter(s => !s.alive).map(s => s.index);
  const truth = dead.filter(i => alignOf(room, i) === 'evil').length;
  const opts = range(dead.length).map(n => ({
    key: `o${n}`, label: `${n} 名`, truth: n === truth,
    msg: `死亡的玩家中有 ${n} 名是邪恶的。`, evidence: { k: 'oracle', n }
  }));
  return snvInfo(room, idx, `🔮 【神谕者第 ${room.day} 夜信息】`, filterByMode(room, idx, opts), `死者 ${dead.length} 人，其中邪恶 ${truth} 人`);
}

export function seamstressDecision(room, idx) {
  const tg = stepTargets(room, idx, 'seamstress', 2, { optional: true, notSelf: true });
  if (!Array.isArray(tg)) return tg;
  const [a, b] = tg;
  if (a == null || b == null) return null;
  markUsed(room, idx, 'seamstress');
  const same = alignOf(room, a) === alignOf(room, b);
  return yesNo(room, idx, '🧵 【女裁缝的信息】', same,
    `${a + 1}号与 ${b + 1}号【是】同一阵营。`, `${a + 1}号与 ${b + 1}号【不是】同一阵营。`, 'same');
}

/** 杂耍艺人：白天猜测时记下的正确个数（按猜测时的角色）。 */
export function jugglerDecision(room, idx) {
  const g = room.seats[idx].juggle;
  if (!g || g.day !== room.day || g.done) return null;
  g.done = true;
  const opts = range(g.guesses.length).map(n => ({
    key: `j${n}`, label: `猜对 ${n} 个`, truth: n === g.correct,
    msg: `你今天白天的 ${g.guesses.length} 个猜测里，猜对了 ${n} 个。`, evidence: { k: 'juggle', guesses: g.guesses, n }
  }));
  return snvInfo(room, idx, '🤹 【杂耍艺人的信息】', filterByMode(room, idx, opts), `实际猜对 ${g.correct} 个`);
}

/** 贤者被恶魔杀死：得知两名玩家，其中一名是杀死他的恶魔。 */
export function sageDecision(room, idx) {
  const k = room.night?.sageKilled?.[idx];
  if (k == null) return null;
  const others = room.seats.map(s => s.index).filter(i => i !== idx);
  const opts = [];
  for (let x = 0; x < others.length; x++) for (let y = x + 1; y < others.length; y++) {
    const a = others[x];
    const b = others[y];
    opts.push({ key: `sg${a}-${b}`, label: `${a + 1}号 / ${b + 1}号`, truth: a === k || b === k,
      msg: `杀死你的恶魔是 ${seatName(room, a)}或 ${seatName(room, b)}。`, evidence: { k: 'sage', a, b } });
  }
  return snvInfo(room, idx, '📿 【贤者临终信息】', filterByMode(room, idx, opts), `凶手：${k + 1}号`);
}
