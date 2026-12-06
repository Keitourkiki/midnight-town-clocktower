// 暗流涌动的独立合法性检查（"预言机"）：不看引擎给候选打的 truthful 标记，而是从开局身份和账本里的
// 死亡、传位、投毒记录重新推出每条信息当时的真实局面，判断"健康且清醒的玩家拿到的信息是否合法"，
// 并核对引擎记录的"是否健康"本身对不对。
//
// 陌客、间谍只有在自己没有醉/毒时才能错误登记；登记由说书人逐次决定，所以检查的是"存在一种登记方式使信息成立"。
// 说书人用魔典工具改身份、复活、手动下毒时，这些变化不进账本，无法重建，整局跳过（返回 skipped）。

import { ROLES, roleTeam, roleAlign } from '../../core.mjs';
import { redHerringSeat } from '../../engine.mjs';

const NAME_TO_KEY = Object.fromEntries(Object.entries(ROLES).map(([k, v]) => [v[0], k]));
const PAIR_TEAM = { pair_tf: 'townsfolk', pair_out: 'outsider', pair_min: 'minion' };

/** 返回 { checked, skipped, violations: [{ day, seat, role, kind, reason }] }。 */
export function auditLedger(room) {
  const N = room.seats.length;
  const tools = (room.stLog || []).filter(d => d.title === '魔典工具' && /身份改为|设为中毒|清除中毒|复活/.test(String(d.chosen || '')));
  if (tools.length) return { checked: 0, skipped: `说书人用魔典工具改过身份/中毒/生死（${tools.length} 次），无法从账本重建`, violations: [] };
  const start = room.setupRoles || room.seats.map(s => s.role);
  if (!start?.every(r => ROLES[r])) return { checked: 0, skipped: '缺少开局身份', violations: [] };

  const roles = [...start];
  const alive = new Array(N).fill(true);
  const poisonAct = new Map(); // 第几夜 → { by, target }
  const violations = [];
  let checked = 0;
  const bad = (e, kind, reason) => violations.push({ day: e.day, seat: e.seat, role: e.role, kind, reason });

  const poisonedAt = (day, i) => {
    const p = poisonAct.get(day);
    return Boolean(p && p.target === i && alive[p.by] && roles[p.by] === 'poisoner');
  };
  const healthyAt = (day, i) => roles[i] !== 'drunk' && !poisonedAt(day, i);
  const canReg = (day, i) => (roles[i] === 'spy' || roles[i] === 'recluse') && healthyAt(day, i);
  const evilOptions = (day, i) => (canReg(day, i) ? [true, false] : [roleAlign(roles[i]) === 'evil']);
  const sums = sets => sets.reduce((acc, opts) => new Set([...acc].flatMap(s => opts.map(o => s + (o ? 1 : 0)))), new Set([0]));
  const livingNeighbors = i => {
    const find = dir => {
      for (let step = 1; step < N; step++) {
        const c = (i + dir * step + N * N) % N;
        if (alive[c]) return c;
      }
      return -1;
    };
    return [...new Set([find(-1), find(1)].filter(x => x !== -1 && x !== i))];
  };

  for (const e of room.ledger || []) {
    if (e.t === 'act' && e.role === 'poisoner' && e.targets?.length) poisonAct.set(e.day, { by: e.seat, target: e.targets[0] });
    else if (e.t === 'death') alive[e.seat] = false;
    else if (e.t === 'starpass' || e.t === 'scarlet') roles[e.seat] = 'imp';
    if (e.t !== 'info' || e.custom || !e.ev) continue;

    const day = e.day;
    const healthy = healthyAt(day, e.seat);
    if (Boolean(e.healthy) !== healthy) bad(e, 'health', `引擎记为${e.healthy ? '健康' : '醉/毒'}，按账本重建应为${healthy ? '健康' : '醉/毒'}`);
    if (!healthy) continue;
    checked++;
    const ev = e.ev;
    const roleOf = i => roles[i];
    if (PAIR_TEAM[ev.k]) {
      const team = PAIR_TEAM[ev.k];
      const name = [...String(e.text || '').matchAll(/【([^】]+)】/g)].map(m => m[1]).at(-1);
      const shown = NAME_TO_KEY[name];
      if (!shown || roleTeam(shown) !== team) { bad(e, ev.k, `展示的角色「${name}」不是${team}`); continue; }
      if (team === 'townsfolk' && shown === e.role) { bad(e, ev.k, '洗衣妇不应被告知"有人是洗衣妇"'); continue; }
      if (ev.a === ev.b || ev.a === e.seat || ev.b === e.seat) { bad(e, ev.k, '两名玩家重复或包含自己'); continue; }
      const fits = x => roleOf(x) === shown
        || (canReg(day, x) && ((roleOf(x) === 'spy' && (team === 'townsfolk' || team === 'outsider')) || (roleOf(x) === 'recluse' && team === 'minion')));
      if (!fits(ev.a) && !fits(ev.b)) bad(e, ev.k, `${ev.a + 1}号（${roleOf(ev.a)}）与 ${ev.b + 1}号（${roleOf(ev.b)}）都不可能是 ${shown}`);
    } else if (ev.k === 'no_out') {
      const outsiders = roles.map((r, i) => i).filter(i => roleTeam(roles[i]) === 'outsider');
      if (!outsiders.every(i => roles[i] === 'recluse' && canReg(day, i))) bad(e, 'no_out', '场上有外来者，且不都是可以错误登记的陌客');
    } else if (ev.k === 'chef') {
      const opts = roles.map((_, i) => evilOptions(day, i));
      // 逐对枚举：每一对的两端各自选择登记方式（与官方"每次登记由说书人决定"一致）。
      const pairOpts = [];
      for (let i = 0; i < N; i++) {
        const j = (i + 1) % N;
        const o = new Set();
        for (const a of opts[i]) for (const b of opts[j]) o.add(a && b);
        pairOpts.push([...o]);
      }
      if (!sums(pairOpts).has(ev.n)) bad(e, 'chef', `${ev.n} 对不在可能的取值里`);
    } else if (ev.k === 'empath') {
      const nb = livingNeighbors(e.seat);
      if ([...nb].sort((a, b) => a - b).join() !== [...ev.nb].sort((a, b) => a - b).join()) { bad(e, 'empath', `邻座应为 ${nb.map(x => x + 1).join('、')}，信息里是 ${ev.nb.map(x => x + 1).join('、')}`); continue; }
      if (!sums(nb.map(i => evilOptions(day, i))).has(ev.n)) bad(e, 'empath', `${ev.n} 名邪恶不在可能的取值里`);
    } else if (ev.k === 'ft') {
      const pair = [ev.a, ev.b];
      const yesForSure = pair.some(x => roleOf(x) === 'imp' || x === redHerringSeat(room));
      const yesPossible = yesForSure || pair.some(x => roleOf(x) === 'recluse' && canReg(day, x));
      if (ev.yes && !yesPossible) bad(e, 'ft', '两人都不可能被当作恶魔，却得到"是"');
      if (!ev.yes && yesForSure) bad(e, 'ft', '两人中有恶魔或红鲱鱼，却得到"否"');
    } else if (ev.k === 'reveal') {
      const r = roleOf(ev.x);
      const ok = ev.role === r
        || (canReg(day, ev.x) && ((r === 'recluse' && (ev.role === 'imp' || roleTeam(ev.role) === 'minion')) || (r === 'spy' && roleAlign(ev.role) === 'good')));
      if (!ok) bad(e, 'reveal', `${ev.x + 1}号实为 ${r}，信息说是 ${ev.role}`);
    } else {
      bad(e, 'unknown', `未知的信息类型 ${ev.k}`);
    }
  }
  return { checked, skipped: null, violations };
}
