// 暗流涌动的信息角色：洗衣妇/图书管理员/调查员、厨师、共情者、占卜师、送葬者、守鸦人的合法候选。

import { pick, ruleRand } from '../../core/random.mjs';
import { ROLE_GROUPS } from './roles.mjs';
import {
  TAG_FALSE, TAG_TRUE_DROISONED, canMisregister, coverWorldFor, infoDecision, markCover, numberCandidates,
  registrableAs, revealCandidates
} from '../../rules/info.mjs';
import { ruleChance, sample } from '../../rules/random.mjs';
import { redHerringSeat } from '../../rules/reminders.mjs';
import { roleAlign, roleName, roleTeam } from '../../rules/registry.mjs';
import { getTrueRoleDisplayName, livingNeighbors, othersOf, seatLabel } from '../../rules/seats.mjs';
import { isHealthy } from '../../rules/status.mjs';

const PAIR_INFO = {
  washerwoman: { prefix: '❀ 【洗衣妇首夜信息】', ev: 'pair_tf', team: 'townsfolk', word: '' },
  librarian: { prefix: '📖 【图书管理员首夜信息】', ev: 'pair_out', team: 'outsider', word: '外来者' },
  investigator: { prefix: '🔍 【调查员首夜信息】', ev: 'pair_min', team: 'minion', word: '爪牙' }
};

export function pairInfoDecision(room, idx, roleKey) {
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

export function chefDecision(room, idx) {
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

export function empathDecision(room, idx) {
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

export function fortuneDecision(room, idx) {
  const s = room.seats[idx];
  if (s.nightTargets.length !== 2) return null;
  const [a, b] = s.nightTargets;
  // 死去的恶魔仍是恶魔；健康陌客即使已死也可以登记为恶魔；红鲱鱼始终登记为恶魔。
  const hasDemon = [a, b].some(t => room.seats[t]?.role === 'imp');
  const rh = redHerringSeat(room);
  const real = hasDemon || [a, b].includes(rh);
  const legal = new Set([real]);
  if (!real && [a, b].some(t => room.seats[t]?.role === 'recluse' && canMisregister(room, t))) legal.add(true);
  const healthy = isHealthy(room, idx);
  const opts = healthy ? [...legal] : [true, false];
  let coverYes = null;
  if (!healthy) {
    const cw = coverWorldFor(room, idx);
    if (cw) coverYes = [a, b].includes(cw.demon) || [a, b].includes(rh);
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
  return infoDecision(room, idx, `✧ 【占卜师第 ${room.day} 夜结果】`, cands, `目标：${[a, b].map(t => `${t + 1}号${roleName(room.seats[t].role)}`).join('、')}${rh != null ? ` · 红鲱鱼 ${rh + 1}号` : ''}`);
}

export function undertakerDecision(room, idx) {
  const x = room.lastExecutedSeat;
  if (x == null || !room.seats[x]) return null;
  const cands = revealCandidates(room, x, idx, role => `昨天白天被处决的 ${seatLabel(room, x)}，其真实角色是【${roleName(role)}】。`);
  return infoDecision(room, idx, `⚰ 【送葬者第 ${room.day} 夜信息】`, cands, `被处决者：${x + 1}号 ${getTrueRoleDisplayName(room.seats[x])}`);
}

export function ravenkeeperDecision(room, idx) {
  const s = room.seats[idx];
  const t = s.nightTargets?.[0] ?? pick(othersOf(room, idx), ruleRand);
  if (t == null || !room.seats[t]) return null;
  const cands = revealCandidates(room, t, idx, role => `你在第 ${room.day} 夜不幸遇害，临终查验了 ${seatLabel(room, t)}——他的角色是【${roleName(role)}】！`);
  return infoDecision(room, idx, '🐦 【守鸦人临终查验】', cands, `查验目标：${t + 1}号 ${getTrueRoleDisplayName(room.seats[t])}`);
}
