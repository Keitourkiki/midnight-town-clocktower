// 梦殒春宵的白天能力：博学者拜访说书人、艺术家提问、杂耍艺人猜测、呆瓜选人。
// 博学者与艺术家的回答是裁量点：真人说书人在控制台里选（或改写），AI 说书人按局势选并统一延迟 4–8 秒回复。

import { miscRand, pick, ruleRand } from '../../core/random.mjs';
import { settleDecision } from '../../rules/decision.mjs';
import { addLog } from '../../rules/log.mjs';
import { roleName, scriptRoles } from '../../rules/registry.mjs';
import { abilityOf, alignOf } from '../../rules/seats.mjs';
import { STATEMENT_KINDS, sampleStatements, statementText, statementTrue } from '../../rules/statements.mjs';
import { checkWin } from '../../rules/win.mjs';
import { clockNow } from '../../core/clock.mjs';
import { WAKE_MS, checkNightComplete } from '../../rules/night.mjs';
import { abilityUsed, filterByMode, markUsed, snvInfo, truthMode } from './common.mjs';

/** AI 说书人回复白天私下请求的延迟：4–8 秒随机。 */
export const replyDelay = () => 4000 + Math.floor(miscRand() * 4000);

function requireAbility(room, idx, role) {
  const s = room.seats[idx];
  if (!s.alive || abilityOf(s) !== role) throw new Error(`只有存活的【${roleName(role)}】可以这样做`);
}

/** 博学者：每天一次，得到两条陈述（一真一假；醉/毒时任意；涡流时两条都假）。 */
function savantVisit(room, idx) {
  requireAbility(room, idx, 'savant');
  const s = room.seats[idx];
  if (s.savantDay === room.day) throw new Error('你今天已经拜访过说书人了');
  s.savantDay = room.day;
  room.ledger.push({ t: 'visit', day: room.day, seat: idx, role: 'savant' });
  addLog(room, '📜 你去拜访了说书人，请稍候……', { seat: idx });
  const stmts = sampleStatements(room, ruleRand, { exclude: [], count: 28, roles: Object.keys(scriptRoles(room)) })
    .map(x => ({ s: x, t: statementTrue(room, x) }));
  const trues = stmts.filter(x => x.t);
  const falses = stmts.filter(x => !x.t);
  const pairs = [];
  const add = (a, b) => {
    const [x, y] = ruleRand() < 0.5 ? [a, b] : [b, a];
    pairs.push({
      key: `sv${pairs.length}`,
      a: x, b: y,
      label: `${statementText(x.s)} ／ ${statementText(y.s)}`,
      truth: x.t !== y.t, // "一真一假"是否成立
      msg: `说书人告诉你两条信息，一条为真、一条为假：① ${statementText(x.s)}；② ${statementText(y.s)}。`,
      evidence: { k: 'savant', a: x.s, b: y.s }
    });
  };
  for (let k = 0; k < Math.min(10, trues.length, falses.length); k++) add(trues[k], falses[k]);
  for (let k = 0; k + 1 < Math.min(8, falses.length); k += 2) add(falses[k], falses[k + 1]);
  for (let k = 0; k + 1 < Math.min(6, trues.length); k += 2) add(trues[k], trues[k + 1]);
  // 官方百科（涡流）：涡流在场时博学者的两条信息都是假的（不能是两条真的）。
  const mode = truthMode(room, idx);
  const legal = mode === 'false' ? pairs.filter(p => !p.a.t && !p.b.t) : pairs;
  const d = snvInfo(room, idx, '📜 【博学者】', filterByMode(room, idx, legal).map(({ a, b, ...o }) => o), '', { daytime: true });
  settleDecision(room, { ...d, delayMs: replyDelay() });
}

/** 艺术家可以问的结构化问题：与博学者的陈述相同的种类（"X 号是邪恶的吗？"）。没有大模型时只能问这些。 */
export const ARTIST_KINDS = Object.keys(STATEMENT_KINDS);

/** 艺术家：每局一次，问一个是非问题。question 为结构化陈述（{ k, ... }）；text 为自由提问（需要真人说书人或大模型）。 */
function artistAsk(room, idx, { question, text }) {
  requireAbility(room, idx, 'artist');
  if (abilityUsed(room, idx, 'artist')) throw new Error('艺术家的能力每局只能用一次');
  const q = question && STATEMENT_KINDS[question.k] ? question : null;
  const free = !q && String(text || '').trim().slice(0, 200);
  if (!q && !free) throw new Error('请提出一个问题');
  if (free && !room.storyteller && !room.advisor) throw new Error('没有真人说书人或大模型时，只能用结构化提问');
  markUsed(room, idx, 'artist');
  room.ledger.push({ t: 'visit', day: room.day, seat: idx, role: 'artist' });
  const asked = q ? `${statementText(q)}？` : free;
  addLog(room, `🎨 你私下问说书人："${asked}"，请稍候……`, { seat: idx });
  const truth = q ? statementTrue(room, q) : null;
  const opts = ['yes', 'no'].map(a => ({
    key: a, label: a === 'yes' ? '是' : '否', truth: truth == null ? true : (a === 'yes') === truth,
    msg: `关于"${asked}"，说书人的回答是：【${a === 'yes' ? '是' : '否'}】。`,
    evidence: q ? { k: 'artist', q, yes: a === 'yes' } : null
  }));
  const d = snvInfo(room, idx, '🎨 【艺术家】', truth == null ? opts.map(o => ({ ...o, truthful: null, tag: '自由提问：请说书人判断' })) : filterByMode(room, idx, opts), q ? '' : `自由提问：${free}`, { daytime: true });
  d.title = `${d.title} · 提问：${asked}`;
  settleDecision(room, { ...d, delayMs: replyDelay() });
}

/** 杂耍艺人：自己的首个白天，公开猜测最多五名玩家的角色。当晚得知猜对几个（按猜测时的角色）。 */
function jugglerGuess(room, idx, { guesses }) {
  requireAbility(room, idx, 'juggler');
  const s = room.seats[idx];
  const first = s.abilityFrom || 1; // 开局就是杂耍艺人：第 1 天；中途成为杂耍艺人：那一夜之后的白天
  if (first !== room.day || s.juggle) throw new Error('杂耍艺人只能在自己的首个白天猜测一次');
  const N = room.seats.length;
  const script = scriptRoles(room);
  const clean = (Array.isArray(guesses) ? guesses : [])
    .map(g => ({ seat: Number(g?.seat), role: String(g?.role || '') }))
    .filter(g => Number.isInteger(g.seat) && g.seat >= 0 && g.seat < N && script[g.role])
    .slice(0, 5);
  if (!clean.length) throw new Error('请至少猜测一名玩家的角色');
  const correct = clean.filter(g => room.seats[g.seat].role === g.role).length;
  s.juggle = { day: room.day + 1, guesses: clean, correct, done: false };
  room.ledger.push({ t: 'juggle', day: room.day, seat: idx, guesses: clean.map(g => ({ ...g })) });
  addLog(room, `🤹 ${idx + 1} 号「${s.name}」公开猜测：${clean.map(g => `${g.seat + 1}号是【${roleName(g.role)}】`).join('，')}。`, { cue: 'juggler' });
}

/** 呆瓜得知自己死亡后，公开选择一名存活的玩家：如果他是邪恶的，善良落败。 */
export function klutzChoose(room, idx, { targetSeat }) {
  const p = room.klutzPending;
  if (!p || p.seat !== idx) throw new Error('现在不需要你做这个选择');
  const t = Number(targetSeat);
  if (!Number.isInteger(t) || !room.seats[t]?.alive || t === idx) throw new Error('请选择一名存活的其他玩家');
  room.klutzPending = null;
  addLog(room, `🤡 呆瓜 ${idx + 1} 号「${room.seats[idx].name}」公开选择了 ${t + 1} 号「${room.seats[t].name}」。`, { cue: 'klutz' });
  room.ledger.push({ t: 'klutz', day: room.day, seat: idx, x: t });
  // 官方百科：选中邪恶玩家时呆瓜的阵营落败（呆瓜本人是邪恶的、又选中邪恶玩家时，善良获胜）。
  if (p.healthy && alignOf(room, t) === 'evil') {
    room.winner = alignOf(room, idx) === 'evil' ? '善良阵营获胜（邪恶的呆瓜选中了邪恶玩家）' : '邪恶阵营获胜（呆瓜选中了邪恶玩家）';
    checkWin(room);
    return;
  }
  // 黄昏被处决的呆瓜在入夜后才选完：夜晚结算一直在等他。
  if (room.phase === 'night') checkNightComplete(room);
}

/**
 * 呆瓜被处决时当场得知自己死亡：AI 补位的呆瓜立即选；真人呆瓜限时 30 秒（与守鸦人相同），夜晚结算等他选完，超时由 AI 代选。
 * 夜里死亡的呆瓜在黎明得知（AI 补位的当场选，真人在白天选）；白天被女巫诅咒死亡的当场得知。
 */
export function klutzAfterExecute(room, i) {
  const p = room.klutzPending;
  if (!p || p.seat !== i) return;
  if (room.seats[i].occupantType !== 'human') autoKlutz(room);
  else p.deadline = clockNow() + WAKE_MS;
}

export const klutzHoldsNight = room => room.klutzPending?.deadline != null;
export const klutzTimerAt = room => room.klutzPending?.deadline ?? null;

export function klutzTimer(room) {
  const p = room.klutzPending;
  if (p?.deadline == null || clockNow() < p.deadline) return false;
  autoKlutz(room);
  return true;
}

/** AI 补位的呆瓜、或者白天结束还没选的呆瓜：随机选一名存活玩家。 */
export function autoKlutz(room) {
  const p = room.klutzPending;
  if (!p) return;
  const alive = room.seats.filter(s => s.alive && s.index !== p.seat).map(s => s.index);
  if (!alive.length) { room.klutzPending = null; return; }
  klutzChoose(room, p.seat, { targetSeat: pick(alive, miscRand) });
}

export const SNV_DAY = {
  savant: savantVisit,
  artist: artistAsk,
  juggler: jugglerGuess,
  klutz: klutzChoose
};
