// 自对局模拟：所有座位由简单策略的"真人"代理操作，走真实引擎接口。
// 用途：① 回归测试整套流程不崩；② 比较不同说书人风格下的善良胜率；③ 校准实时局势估算。
//
//   node scripts/simulate.mjs --games 300 --players 7 --mode balanced --intensity 0.7
//   node scripts/simulate.mjs --compare          # 所有风格 × 多个人数对比
//   加 --seed 任意字符串：每局用带种子的随机数（第 g 局的种子 = 种子:人数:g），结果可复现，不同版本之间可以逐局配对比较。
//   带种子时引擎的 setup / rule / misc / id 四条随机流和模拟玩家自己的随机流各用独立种子：
//   只改了裁定逻辑时，开局配板和模拟玩家的选择仍然与旧版本逐局对得上。

import { pathToFileURL } from 'node:url';
import { createRoomState, applyAction, getApparentRole, getNightRequiredCount, releaseDawn, runTimers, hasAbility, nightChoiceFor, isRichChoice, reminders, winAlignOf } from '../engine.mjs';
import { publicDemonBelief, analyzeRoom, setupScale } from '../storyteller.mjs';
import { roleAlign, roleTeam, pick, shuffle, setRandomSource, setRandomStreams, seededRandom, cryptoRand } from '../core.mjs';
import { beliefFromLedger } from '../ai/evaluate.mjs';
import { sourceParams } from '../ai/evidence.mjs';
import { alignOf, apparentAlive } from '../rules/seats.mjs';

// ── 模拟玩家档 ──
// v1（简单档）：所有善良玩家都按 AI 说书人的"公开信念"行动，等于假设信息都按 AI 设想的比例分享了。
// v2：善良玩家只把信息告诉部分人（公开说、私下告诉两个人、或不说，比例与 AI 的假设不同），每人按自己知道的信息推理。
// AI 说书人看不到这个线下通道，所以 v2 用来检验模型在"假设分享程度不对"时是否还稳健。
let AGENTS = 'v1';
const SHARE_V2 = {
  firstNight: { pub: 0.45, priv: 0.3 },
  early: { pub: 0.25, priv: 0.3 },
  late: { pub: 0.55, priv: 0.25 },
  dead: { pub: 0.85, priv: 0.1 }
};
const FIRST_NIGHT_KINDS = new Set(['pair_tf', 'pair_out', 'pair_min', 'chef', 'no_out']);
const shares = new WeakMap();
const beliefCache = new WeakMap();

function updateShares(room) {
  let m = shares.get(room);
  if (!m) shares.set(room, (m = new Map()));
  (room.ledger || []).forEach((e, k) => {
    if ((e.t !== 'info' && e.t !== 'bmr_observation') || !e.ev || e.custom || m.has(k)) return;
    const s = room.seats[e.seat];
    const p = !s?.alive ? SHARE_V2.dead : FIRST_NIGHT_KINDS.has(e.ev.k) ? SHARE_V2.firstNight : (room.day || 1) <= 2 ? SHARE_V2.early : SHARE_V2.late;
    const r = agentRand();
    const others = room.seats.map(x => x.index).filter(x => x !== e.seat);
    m.set(k, r < p.pub ? 'all' : r < p.pub + p.priv ? new Set(shuffle(others, agentRand).slice(0, 2)) : null);
  });
}

/** 座位 i 的模拟玩家眼中每个座位是恶魔的概率。 */
function agentBelief(room, i) {
  if (AGENTS !== 'v2') return publicDemonBelief(room);
  updateShares(room);
  let c = beliefCache.get(room);
  if (!c || c.len !== room.ledger.length || c.day !== room.day) beliefCache.set(room, (c = { len: room.ledger.length, day: room.day, by: new Map() }));
  if (c.by.has(i)) return c.by.get(i);
  const m = shares.get(room);
  const ledger = room.ledger.filter((e, k) => {
    if (e.t !== 'info' && e.t !== 'bmr_observation') return true;
    if (e.seat === i) return true;
    const a = m.get(k);
    return a === 'all' || (a instanceof Set && a.has(i));
  });
  const bel = beliefFromLedger(room, { ledger, sourceParams: e => { const p = sourceParams(room, e.seat, e.role); return p && { ...p, sh: 1 }; } });
  c.by.set(i, bel);
  return bel;
}

const tok = i => `sim_${i}`;

// 模拟玩家自己的随机数（带种子运行时与引擎的随机流分开）。
let agentRand = cryptoRand;
const apick = arr => pick(arr, agentRand);

/** 为一局对局设置种子：引擎四条随机流 + 模拟玩家的随机流，各自独立。 */
export function seedGame(seed) {
  setRandomStreams({ setup: seededRandom(`${seed}:setup`), rule: seededRandom(`${seed}:rule`), misc: seededRandom(`${seed}:misc`), id: seededRandom(`${seed}:id`) });
  agentRand = seededRandom(`${seed}:agents`);
}

/** 恢复加密随机数。 */
export function unseedGame() {
  setRandomStreams(null);
  setRandomSource(null);
  agentRand = cryptoRand;
}

/** 邪恶玩家是否知道 target 是邪恶：7 人及以上邪恶方互认；5–6 人局官方规则下互不认识（只知道自己是邪恶）。 */
export function evilKnows(room, viewer, target) {
  const va = room.seats[viewer]?.align ?? roleAlign(room.seats[viewer]?.role);
  if (va !== 'evil') return false;
  if (viewer === target) return true;
  const ta = room.seats[target]?.align ?? roleAlign(room.seats[target]?.role);
  return room.seats.length >= 7 && ta === 'evil';
}

/** 邪恶玩家眼中"可能是善良"的存活座位：小局不知道队友，不能按真实阵营作弊。 */
function goodAliveFor(room, i) {
  return room.seats.filter(x => x.alive && x.index !== i && !evilKnows(room, i, x.index)).map(x => x.index);
}

function nightTargets(room, i, need) {
  if (!need) return [];
  const s = room.seats[i];
  const role = getApparentRole(s);
  const N = room.seats.length;
  const alive = room.seats.filter(x => x.alive).map(x => x.index);
  const othersAlive = alive.filter(x => x !== i);
  const everyoneElse = Array.from({ length: N }, (_, x) => x).filter(x => x !== i);
  const goodAlive = goodAliveFor(room, i);
  if (role === 'imp' || role === 'poisoner') return [apick(goodAlive.length ? goodAlive : othersAlive)];
  // 梦殒春宵的恶魔：杀公开信念里最可信的善良玩家之一（被大家信任的信息位最先死）；女巫诅咒随机一名善良玩家。
  if (room.edition === 'snv' && roleTeam(role) === 'demon') return [trustedGood(room, i)];
  if (room.edition === 'snv' && role === 'witch') return [apick(goodAlive.length ? goodAlive : othersAlive)];
  if (role === 'fortune') {
    const bel = agentBelief(room, i);
    const top = [...othersAlive].sort((a, b) => bel[b] - bel[a])[0] ?? everyoneElse[0];
    return [top, apick(everyoneElse.filter(x => x !== top))];
  }
  return [apick(othersAlive.length ? othersAlive : everyoneElse)];
}

// 梦殒春宵里善良玩家会用自己最怀疑的人做目标的能力：舞蛇人、筑梦师、女裁缝（选最怀疑的人与另一人比较）。
const SUSPECT_FIRST = new Set(['snakecharmer', 'dreamer', 'seamstress']);

/** 梦殒春宵的夜间选择（选角色、可以不选、只能选存活的人）：善良的信息位先查最怀疑的人，其余随机合法选择。 */
function richNightChoice(room, i, c) {
  const N = room.seats.length;
  if (c.optional && agentRand() < 0.5) return { targets: [], characters: [] };
  let pool = [...Array(N).keys()];
  if (c.notSelf) pool = pool.filter(x => x !== i);
  if (c.aliveOnly) pool = pool.filter(x => apparentAlive(room, x));
  if (c.deadOnly) pool = pool.filter(x => !room.seats[x].alive);
  if (c.exclude?.length) pool = pool.filter(x => !c.exclude.includes(x));
  const shuffled = shuffle(pool, agentRand);
  const role = room.seats[i].ability ?? room.seats[i].role;
  if (room.edition === 'bmr' && (roleTeam(role) === 'demon' || ['assassin', 'godfather', 'lunatic'].includes(role))) {
    // 只用公开生死及首夜已知的同伴。小局与疯子不读真同伴，也不根据莽夫的实时阵营筛选。
    // 多选缺人时允许补选已死座位，避免随机选中自己。
    const priority = x => {
      if (x === i) return 3;
      if (N >= 7 && role !== 'lunatic' && roleAlign(room.setupRoles[x]) === 'evil') return 2;
      return apparentAlive(room, x) ? 0 : 1;
    };
    shuffled.sort((a, b) => priority(a) - priority(b));
  } else if (room.edition === 'bmr' && ['exorcist', 'innkeeper', 'sailor'].includes(role)) {
    // 驱魔人优先找可疑玩家，旅店老板优先保护可信者，水手避免选自己。
    const bel = agentBelief(room, i);
    const priority = x => {
      if (!apparentAlive(room, x)) return 3;
      if (role === 'innkeeper') return bel[x];
      return x === i ? 2 : -bel[x];
    };
    shuffled.sort((a, b) => priority(a) - priority(b));
  }
  let targets = shuffled.slice(0, c.players || 0);
  if (SUSPECT_FIRST.has(role) && roleAlign(room.seats[i].role) === 'good' && c.players) {
    const bel = agentBelief(room, i);
    const live = pool.filter(x => x !== i && room.seats[x].alive);
    const top = [...(live.length ? live : pool.filter(x => x !== i))].sort((a, b) => bel[b] - bel[a])[0];
    if (top != null) targets = [top, ...shuffle(pool.filter(x => x !== top && x !== i), agentRand)].slice(0, c.players);
  }
  let characters = c.characters ? [apick(c.characters.pool)] : [];
  if (room.edition === 'bmr' && role === 'courtier' && c.characters) {
    characters = [apick(c.characters.pool.filter(r => roleTeam(r) === 'demon'))];
  }
  // 邪恶的洗脑师、麻脸巫婆选善良玩家；麻脸巫婆优先把他变成不在场的外来者（削弱善良）。
  const evilSeat = (room.seats[i].align ?? roleAlign(room.seats[i].role)) === 'evil';
  if (evilSeat && (role === 'cerenovus' || role === 'pithag') && c.players) {
    targets = [trustedGood(room, i)];
    if (role === 'pithag') {
      const inPlay = new Set(room.seats.map(s => s.role));
      const outs = c.characters.pool.filter(r => !inPlay.has(r) && roleTeam(r) === 'outsider');
      if (outs.length && agentRand() < 0.7) characters = [apick(outs)];
    }
  }
  return { targets, characters };
}

/** 公开信念里最不像恶魔的三名存活玩家之一；7 人及以上排除邪恶队友，小局按官方规则不排除。 */
function trustedGood(room, i) {
  const bel = publicDemonBelief(room);
  const goods = goodAliveFor(room, i);
  const pool = goods.length ? goods : room.seats.filter(s => s.alive && s.index !== i).map(s => s.index);
  return apick([...shuffle(pool, agentRand)].sort((a, b) => bel[a] - bel[b]).slice(0, 3));
}

/** 呆瓜（善良）公开选人：选自己最不怀疑的存活玩家。 */
function klutzPick(room, k) {
  const opts = room.seats.filter(x => x.alive && x.index !== k).map(x => x.index);
  if (!opts.length) return null;
  const bel = agentBelief(room, k);
  return roleAlign(room.seats[k].role) === 'good' ? [...shuffle(opts, agentRand)].sort((a, b) => bel[a] - bel[b])[0] : apick(opts);
}

/** 梦殒春宵的白天：被要求疯狂的人声明、偶尔举报；博学者拜访；杂耍艺人首日猜测；艺术家提一个结构化问题；呆瓜选人。 */
function playSnvDay(room) {
  const alive = room.seats.filter(s => s.alive).map(s => s.index);
  for (const r of reminders(room).filter(x => x.key === 'mad' && x.day === room.day)) {
    if (room.seats[r.seat]?.alive && agentRand() < 0.8) try { applyAction(room, 'declare', { role: r.role }, tok(r.seat)); } catch {}
  }
  if (agentRand() < 0.3 && alive.length > 1) try { applyAction(room, 'report', { targetSeat: apick(alive.slice(1)) }, tok(alive[0])); } catch {}
  for (const s of room.seats) {
    if (!s.alive || s.occupantType !== 'human') continue;
    const role = s.ability ?? s.role;
    try {
      if (role === 'savant' && agentRand() < 0.7) applyAction(room, 'day_ability', { ability: 'savant' }, tok(s.index));
      if (role === 'juggler' && room.day === (s.abilityFrom || 1)) {
        const guesses = shuffle(alive.filter(x => x !== s.index), agentRand).slice(0, 3).map(x => ({ seat: x, role: agentRand() < 0.5 ? room.seats[x].role : apick(Object.keys(room.seats.reduce((m, y) => ({ ...m, [y.role]: 1 }), {}))) }));
        applyAction(room, 'day_ability', { ability: 'juggler', guesses }, tok(s.index));
      }
      if (role === 'artist' && agentRand() < 0.4) applyAction(room, 'day_ability', { ability: 'artist', question: { k: 'align_is', seat: apick(alive), align: 'evil' } }, tok(s.index));
    } catch {}
  }
  if (room.klutzPending) {
    const k = room.klutzPending.seat;
    const t = klutzPick(room, k);
    if (t != null) try { applyAction(room, 'day_ability', { ability: 'klutz', targetSeat: t }, tok(k)); } catch {}
  }
}

function wakeTargets(room, w) {
  if (w.optional && agentRand() < 0.4) return [];
  const bel = agentBelief(room, w.seat);
  // 唤醒的限制（梦殒春宵）：不能选自己、只能选存活、不能选的座位（理发师：另一个恶魔）。
  const ex = new Set(w.exclude || []);
  const legal = room.seats.map(s => s.index).filter(i => !(w.notSelf && i === w.seat) && !(w.aliveOnly && !room.seats[i].alive) && !ex.has(i));
  const others = legal.filter(i => room.seats[i].alive && i !== w.seat);
  const pool = others.length >= w.count ? others : legal;
  if (w.count > 1) return shuffle(pool, agentRand).slice(0, w.count);
  return [...pool].sort((a, b) => bel[b] - bel[a]).slice(0, w.count);
}

function playBmrMoonchild(room) {
  const k = room.bmrMoonchildPending.seat;
  const targets = room.seats.filter(s => s.alive && s.index !== k);
  if (!targets.length) return;
  const target = apick(targets);
  applyAction(room, 'day_ability', { ability: 'moonchild', targetSeat: target.index }, tok(k));
}

function playBmrDay(room) {
  if (room.bmrMoonchildPending) playBmrMoonchild(room);
  const alive = room.seats.filter(s => apparentAlive(room, s.index)).map(s => s.index);
  const bel = publicDemonBelief(room);
  const ranked = [...alive].sort((a, b) => bel[b] - bel[a]);
  for (const i of alive) {
    if (room.seats[i].role !== 'gossip' && agentRand() > .12) continue;
    const seat = ranked.find(j => j !== i);
    if (seat == null || room.ledger.some(e => e.t === 'bmr_gossip' && e.day === room.day && e.seat === i)) continue;
    applyAction(room, 'declare_public', { statement: { k: 'align_is', seat, align: 'evil' } }, tok(i));
  }
  if (alive.length < 2) return;
  const good = alive.filter(i => alignOf(room, i) === 'good');
  let nom = apick(good.length ? good : alive);
  const own = AGENTS === 'v2' ? agentBelief(room, nom) : bel;
  // 只看公开的生死与历史投票。平安夜增多时，允许复查曾经死亡、未被复查过的座位。
  const tried = new Map(), reviewed = new Set(), dead = new Set();
  for (const e of room.ledger) {
    if (e.t === 'death' || e.t === 'bmr_feign') dead.add(e.seat);
    if (e.t === 'bmr_revive') dead.delete(e.seat);
    if (e.t === 'vote' && dead.has(e.x)) reviewed.add(e.x);
    if (e.t === 'execution') tried.set(e.seat, (tried.get(e.seat) || 0) + 1);
  }
  const suspects = [...dead].filter(i => own[i] > 0 && !reviewed.has(i)).sort((a, b) => own[b] - own[a]);
  const revisit = suspects.length && agentRand() < Math.min(.55, suspects.reduce((sum, i) => sum + own[i], 0) * 2);
  const order = (a, b) => (tried.get(a) || 0) - (tried.get(b) || 0) || own[b] - own[a];
  let target = revisit ? suspects[0] : ranked.filter(i => i !== nom).sort(order)[0];
  if (!good.length) {
    target = ranked.find(i => roleTeam(room.seats[i].role) !== 'demon') ?? target;
    nom = alive.find(i => i !== target);
  }
  applyAction(room, 'nominate', { targetSeat: target }, tok(nom));
  // 简单档每天只提出一名最可疑者。支持本轮首提，避免证据稀少时连续空过。
  if (room.phase === 'vote') castVotes(room, target, true, alive.length);
  if (room.phase !== 'day') return;
  // 邪恶已把善良玩家推上处决台时不再另提一人制造平票。
  if (room.onTheBlock?.seat != null && good.includes(room.onTheBlock.seat)) return;
  const evil = alive.filter(i => !good.includes(i));
  const other = evil.find(i => !room.nominators.includes(i));
  const choices = good.filter(i => !room.nominated.includes(i));
  if (other != null && evil.length * 2 >= alive.length && choices.length) {
    const next = apick(choices);
    applyAction(room, 'nominate', { targetSeat: next }, tok(other));
    if (room.phase === 'vote') castVotes(room, next, false, alive.length);
  }
}

function playDay(room) {
  const alive = room.seats.filter(s => s.alive).map(s => s.index);
  const bel = publicDemonBelief(room);
  const ranked = [...alive].sort((a, b) => bel[b] - bel[a]);

  const slayer = room.seats.find(s => s.alive && getApparentRole(s) === 'slayer' && !s.slayerUsed);
  if (slayer && room.day >= 2) {
    const own = agentBelief(room, slayer.index);
    const t = [...alive].sort((a, b) => own[b] - own[a]).find(x => x !== slayer.index);
    if (t != null) applyAction(room, 'slayer_shot', { targetSeat: t }, tok(slayer.index));
    if (room.phase !== 'day') return;
  }

  let target = ranked[0];
  let nominator;
  if (AGENTS === 'v2') {
    // v2：先选一名善良提名者，他提名自己最怀疑的人。
    const goods = alive.filter(x => roleAlign(room.seats[x].role) === 'good');
    nominator = apick(goods.length ? goods : alive);
    if (nominator == null) return;
    const own = agentBelief(room, nominator);
    target = [...alive].sort((a, b) => own[b] - own[a]).find(x => x !== nominator);
    if (target == null) return;
  } else {
    const nominators = alive.filter(x => x !== target && roleAlign(room.seats[x].role) === 'good');
    nominator = apick(nominators.length ? nominators : alive.filter(x => x !== target));
  }
  if (nominator == null) return;
  try {
    applyAction(room, 'nominate', { targetSeat: target }, tok(nominator));
  } catch {
    return;
  }
  if (room.phase !== 'vote') return;

  const A = alive.length;
  const confident = bel[target] > 1.4 / A || A <= 4;
  castVotes(room, target, confident, A);

  // 邪恶占到半数时会主动推一名善良玩家上处决台。
  if (room.phase !== 'day') return;
  const evil = alive.filter(x => roleAlign(room.seats[x].role) === 'evil');
  const goodLeft = alive.filter(x => roleAlign(room.seats[x].role) === 'good' && !room.nominated.includes(x));
  if (evil.length * 2 >= A && goodLeft.length) {
    const nom = evil.find(x => !room.nominators.includes(x));
    if (nom == null) return;
    try {
      applyAction(room, 'nominate', { targetSeat: apick(goodLeft) }, tok(nom));
    } catch {
      return;
    }
    if (room.phase === 'vote') castVotes(room, room.voteState.target, false, A);
  }
}

function castVotes(room, target, confident, A) {
  const side = i => room.edition === 'bmr' ? alignOf(room, i) : roleAlign(room.seats[i].role);
  const allEvil = room.edition === 'bmr' && room.seats.every((s, i) => !s.alive || alignOf(room, i) === 'evil');
  const targetGood = side(target) === 'good' || (allEvil && roleTeam(room.seats[target].role) !== 'demon');
  // 梦殒春宵：恶魔已经不在了、只是镜像双子挡着善良获胜时，善良玩家每次都赞成（总要处决掉一名双子）。
  // 打到第 10 天还没结束（恶魔一直醉/毒、杀不了人）时同样每次都赞成，免得模拟陷入僵局。
  const noDemon = !room.seats.some(s => s.alive && roleTeam(s.role) === 'demon') || (room.edition && room.edition !== 'tb' && room.day >= 10);
  // 梦殒春宵：涡流可能在场，没人被处决的一天就可能直接输掉。善良玩家在处决台还空着时总是赞成（每天都处决一人）。
  const mustExecute = room.edition === 'snv' && !room.onTheBlock;
  for (const s of shuffle(room.seats, agentRand)) {
    if (room.phase !== 'vote') break;
    if (!apparentAlive(room, s.index) && !s.ghostVote) continue;
    if (noDemon && side(s.index) !== 'evil') {
      try { applyAction(room, 'vote', { yes: true }, tok(s.index)); } catch {}
      continue;
    }
    // v2：每名善良玩家按自己的信念决定是否赞成：比"在其余存活玩家里平均分配"明显更可疑就赞成；只剩 5 人时总是赞成
    // （信息少的玩家也知道不处决就会被慢慢屠城）。
    const sure = AGENTS === 'v2' && side(s.index) !== 'evil' ? agentBelief(room, s.index)[target] > 1.2 / Math.max(1, A - 1) || A <= 5 : confident;
    let yes = side(s.index) === 'evil' ? targetGood : sure || mustExecute;
    if (!apparentAlive(room, s.index)) yes = yes && A <= 5;
    try {
      applyAction(room, 'vote', { yes }, tok(s.index));
    } catch {
      try { applyAction(room, 'vote', { yes: false }, tok(s.index)); } catch {}
    }
  }
}

export function playGame({ players = 7, mode = 'balanced', intensity = 0.7, storyteller = false, onDay = null, code = 'SIM', agents = 'v1', edition = 'tb' } = {}) {
  AGENTS = agents || 'v1';
  const room = createRoomState({ code, hostName: 'p0', hostToken: tok(0), fillBots: false, seatCount: players });
  for (let i = 1; i < players; i++) applyAction(room, 'join', { name: `p${i}`, preferredSeat: i }, tok(i));
  if (edition !== 'tb') applyAction(room, 'set_edition', { edition }, tok(0));
  if (storyteller) applyAction(room, 'claim_storyteller', { name: 'ST' }, 'sim_st');
  applyAction(room, 'st_config', { mode, intensity }, tok(0));
  applyAction(room, 'start', {}, tok(0));
  if (storyteller) applyAction(room, 'st_setup', { op: 'confirm' }, 'sim_st');
  return playRoom(room, { onDay });
}

/**
 * 把一个已经开局的房间按模拟策略打到终局。座位令牌须为 sim_<座位号>，真人说书人令牌为 sim_st（有挂起裁定时一律采纳 AI 推荐）。
 * onDay(room) 在每个白天开始时调用，可以自己处理整个白天（推进到夜晚或终局后，本轮就不再执行默认的提名投票）。
 * 400 步内没打完的局抛出 stalled 错误，由 playGameSafe 计为僵局；胜负（含镇长和平胜利）由引擎在黄昏时先判定，所以已分胜负的局不会被当成僵局。
 */
export function playRoom(room, { onDay = null } = {}) {
  const forecasts = [];
  let guard = 0;
  while (room.phase !== 'end' && guard++ < 400) {
    if (room.stPending?.awaiting === 'timer') {
      room.stPending.readyAt = 0;
      runTimers(room);
      continue;
    }
    if (room.phase === 'night') {
      // 夜里被单独唤醒（守鸦人、理发师死后的恶魔、刚获得能力的人）：选公开信念最高的玩家。
      if (room.night?.wake) {
        applyAction(room, 'night_wake', { targets: wakeTargets(room, room.night.wake) }, tok(room.night.wake.seat));
        continue;
      }
      // 夜晚最短时长：模拟里直接跳到点。
      if (room.night?.awaitDawn) {
        room.night.holdUntil = 0;
        releaseDawn(room);
        continue;
      }
      if (room.stPending) {
        applyAction(room, 'st_decide', { key: room.stPending.recommended }, 'sim_st');
        continue;
      }
      if (room.edition === 'bmr' && room.bmrMoonchildPending && !room.night) {
        playBmrMoonchild(room);
        continue;
      }
      // 黄昏被处决的呆瓜还没公开选人：夜晚结算等他。
      if (room.klutzPending && !room.night) {
        const k = room.klutzPending.seat;
        applyAction(room, 'day_ability', { ability: 'klutz', targetSeat: klutzPick(room, k) }, tok(k));
        continue;
      }
      const s = room.seats.find(x => hasAbility(x) && !x.nightDone && x.occupantType === 'human');
      if (!s) throw new Error(`夜晚卡住：day ${room.day}`);
      const choice = nightChoiceFor(room, s.index);
      const useSpec = isRichChoice(choice) || (room.edition === 'bmr' && choice);
      applyAction(room, 'night_action', useSpec ? richNightChoice(room, s.index, choice) : { targets: nightTargets(room, s.index, choice?.players || 0) }, tok(s.index));
    } else if (room.phase === 'day') {
      if (room.stPending && !room.stPending.stepKey) {
        applyAction(room, 'st_decide', { key: room.stPending.recommended }, 'sim_st');
        continue;
      }
      forecasts.push({ day: room.day, p: analyzeRoom(room).pGood });
      onDay?.(room);
      if (room.edition === 'bmr') {
        if (room.phase === 'day') playBmrDay(room);
      } else {
        if (room.edition !== 'tb' && room.phase === 'day') playSnvDay(room);
        if (room.phase === 'day') playDay(room);
      }
      if (room.phase === 'vote') applyAction(room, 'advance', { force: true }, tok(0));
      if (room.phase === 'day') applyAction(room, 'advance', { force: true }, tok(0));
    } else if (room.phase === 'vote') {
      applyAction(room, 'advance', { force: true }, tok(0));
    } else {
      throw new Error(`意外阶段 ${room.phase}`);
    }
  }
  if (room.phase !== 'end') {
    const err = new Error('对局未在 400 步内结束');
    err.stalled = true;
    err.room = room;
    throw err;
  }
  return { goodWin: winAlignOf(room.winner) === 'good', days: room.day, forecasts, setupP: room.setupSummary?.pGood ?? null, winner: room.winner, room };
}

// 模拟玩家偶尔会陷入僵局（例如只剩 3 人、夜里杀不死人、白天票数又不够），这种局不计入统计。
export function playGameSafe(opts) {
  try {
    return playGame(opts);
  } catch (e) {
    if (e.stalled) return null;
    throw e;
  }
}

/**
 * 开局评估的基线分布在进程里第一次用到某个人数时才计算，并且会消耗随机数。带种子运行时先用固定种子把 5–15 人都算好，
 * 这样每一局的结果只取决于它自己的种子，与同一进程里先跑了哪些局无关。
 */
export function warmSetupBaselines(seed = 'setup-baseline') {
  setRandomSource(seededRandom(seed));
  try {
    for (let n = 5; n <= 15; n++) setupScale(n);
  } finally {
    setRandomSource(null);
  }
}

/** seed 不为空时第 g 局使用种子 `${seed}:${人数}:${g}`。 */
export function runBatch(opts, games, { seed = null } = {}) {
  const res = [];
  let stalled = 0;
  if (seed != null) warmSetupBaselines();
  try {
    for (let g = 0; g < games; g++) {
      if (seed != null) seedGame(`${seed}:${opts.players}:${g}`);
      const r = playGameSafe(opts);
      if (r) res.push(r);
      else stalled++;
    }
  } finally {
    if (seed != null) unseedGame();
  }
  const n = Math.max(1, res.length);
  const goodRate = res.filter(r => r.goodWin).length / n;
  const days = res.reduce((a, r) => a + r.days, 0) / n;
  return { goodRate, days, res, stalled };
}

function calibration(res) {
  const buckets = Array.from({ length: 10 }, () => ({ n: 0, win: 0 }));
  for (const r of res) {
    for (const f of r.forecasts) {
      const b = buckets[Math.min(9, Math.floor(f.p * 10))];
      b.n++;
      b.win += r.goodWin ? 1 : 0;
    }
  }
  return buckets.map((b, i) => (b.n ? `${i * 10}-${i * 10 + 10}%: 实际 ${Math.round((b.win / b.n) * 100)}% (n=${b.n})` : null)).filter(Boolean);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (k, d) => {
    const i = process.argv.indexOf(`--${k}`);
    return i === -1 ? d : process.argv[i + 1];
  };
  const games = Number(arg('games', 200));
  const seed = arg('seed', null);
  if (process.argv.includes('--compare')) {
    // 每格同时列出：善良胜 / 邪恶胜 / 僵局（模拟玩家打不完、被排除的局）/ 开局总数。胜率只按打完的局计算，
    // 所以要看僵局数是否在某种风格下明显增多（那样胜率会被"筛"过）。
    for (const players of [5, 7, 10, 13]) {
      const line = [];
      for (const mode of ['random', 'balanced', 'newbie', 'hard']) {
        const b = runBatch({ players, mode, intensity: 0.7 }, games, { seed });
        const good = b.res.filter(r => r.goodWin).length;
        line.push(`${mode} 善良胜率 ${Math.round(b.goodRate * 100)}%（善 ${good} / 恶 ${b.res.length - good} / 僵局 ${b.stalled} / 共 ${games}）· 平均 ${b.days.toFixed(1)} 天`);
      }
      console.log(`${players} 人局 | ${line.join(' | ')}`);
    }
  } else {
    const opts = { players: Number(arg('players', 7)), mode: arg('mode', 'balanced'), intensity: Number(arg('intensity', 0.7)), storyteller: process.argv.includes('--st') };
    const t0 = Date.now();
    const b = runBatch(opts, games, { seed });
    console.log(`${opts.players} 人局 · ${opts.mode} · 强度 ${opts.intensity}${opts.storyteller ? ' · 真人说书人(全部采纳AI)' : ''}`);
    console.log(`善良胜率 ${Math.round(b.goodRate * 100)}% · 平均 ${b.days.toFixed(1)} 天 · ${((Date.now() - t0) / games).toFixed(0)} ms/局`);
    console.log('实时估算校准（白天开始时的预测 → 实际善良胜率）：');
    for (const line of calibration(b.res)) console.log('  ' + line);
  }
}
