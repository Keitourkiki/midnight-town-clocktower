// 裁量点打分：每个候选的胜率影响、与目标胜率的距离、意外度，给出推荐与抽样概率。

import { makeContext } from './belief.mjs';
import { choose } from './choice.mjs';
import { nearestKey, normalizeStConfig, targetWithJitter } from './config.mjs';
import { evaluate } from './evaluate.mjs';
import { consistent } from './evidence.mjs';
import { round2 } from './math.mjs';
import { ONGOING_INFO } from './strength.mjs';
import { pendingInfoOf, stateFeatures } from './winmodel.mjs';
import { ruleRand } from '../core/random.mjs';
import { KNOWLEDGE } from '../editions/tb/knowledge.mjs';
import { infoEvidence, roleName } from '../rules/registry.mjs';
import { alignOf } from '../rules/seats.mjs';
import { isHealthy } from '../rules/status.mjs';
import { reminders, reminderActive } from '../rules/reminders.mjs';

/** 本局实际使用的目标胜率：风格目标 + 开局时抽的隐藏偏移（只有说书人可见）。 */
export function gameTarget(room) {
  return targetWithJitter(normalizeStConfig(room.stConfig), room.stTargetJitter);
}

const ANALYSIS_CACHE = new WeakMap();

/** 说书人魔典里显示的实时局势。 */
export function analyzeRoom(room) {
  const stamp = `${room.updatedAt}:${room.ledger?.length || 0}:${room.phase}:${pendingInfoOf(room)}`;
  const hit = ANALYSIS_CACHE.get(room);
  if (hit && hit.stamp === stamp) return hit.value;

  const cfg = normalizeStConfig(room.stConfig);
  let value;
  if (!room.seats.some(s => s.role)) {
    value = null;
  } else {
    const r = evaluate(makeContext(room));
    const ranked = r.belief.map((p, i) => ({ seat: i, p })).filter(x => r.alive[x.seat]).sort((a, b) => b.p - a.p);
    const rank = 1 + ranked.filter(x => x.p > r.pTrue + 1e-6).length; // 并列不算排在前面
    const A = r.alive.filter(Boolean).length;
    const notes = [];
    if (r.demonSeat !== -1) {
      notes.push(`公开信息指向真恶魔 ${r.demonSeat + 1} 号的概率 ${Math.round(r.pTrue * 100)}%（嫌疑排名第 ${rank}/${ranked.length}）`);
    }
    notes.push(`存活 ${A} 人，按常规节奏善良约剩 ${Math.max(1, r.execLeft)} 次处决机会`);
    const infoHumans = room.seats.filter(s => s.alive && s.occupantType === 'human' && ONGOING_INFO.has(s.role)).map(s => `${s.index + 1}号${roleName(s.role)}`);
    if (infoHumans.length) notes.push(`仍在产出信息的真人：${infoHumans.join('、')}`);
    const flags = [];
    if (room.seats.some(s => s.alive && s.role === 'scarlet') && A >= 5) flags.push('红唇女郎可继任');
    if (room.seats.some(s => s.alive && s.role === 'slayer' && !s.slayerUsed)) flags.push('猎手未开枪');
    if (room.seats.some(s => s.alive && s.role === 'saint')) flags.push('圣徒存活');
    if (room.seats.some(s => s.alive && s.role === 'mayor')) flags.push('镇长存活');
    if (flags.length) notes.push(flags.join(' · '));
    const goodAlive = room.seats.filter(s => s.alive && alignOf(room, s.index) === 'good');
    const goodBots = goodAlive.filter(s => s.occupantType !== 'human').length;
    if (goodBots * 2 > goodAlive.length) {
      notes.push(`善良阵营 ${goodBots}/${goodAlive.length} 为 AI 补位玩家（不分享信息、不主动提名），估算已按此下调；发给 AI 的信息不影响局势`);
    }
    value = {
      pGood: round2(r.pGood),
      target: gameTarget(room),
      mode: cfg.mode,
      intensity: cfg.intensity,
      demonSeat: r.demonSeat,
      pTrue: round2(r.pTrue),
      suspects: ranked.slice(0, 5).map(x => ({ seat: x.seat, p: round2(x.p), evil: round2(r.evilBelief[x.seat]) })),
      notes
    };
  }
  ANALYSIS_CACHE.set(room, { stamp, value });
  return value;
}

const canon = x => (Array.isArray(x) ? x.map(canon) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map(k => [k, canon(x[k])])) : x);
const evKey = ev => (ev ? JSON.stringify(canon(ev)) : '');

/** 这名玩家此前被说书人"操纵"过的程度：假信息、被心上人/亡骨魔等机制醉或毒。真人玩家连续被点名会很快觉得游戏在针对自己。 */
function manipulationBurden(room, seat) {
  if (seat == null) return 0;
  let n = 0;
  for (const e of room.ledger || []) {
    if (e.t === 'info' && e.seat === seat && e.truthful === false) n++;
    if ((e.t === 'poison' || e.t === 'drunk') && e.seat === seat) n++;
  }
  return n;
}

/** 这名信息位此前已经拿过几条假信息；完全相同的假答案有没有重复出现过。 */
function falseInfoHistory(room, seat, ev) {
  let count = 0;
  let repeated = false;
  const key = evKey(ev);
  for (const e of room.ledger || []) {
    if (e.t !== 'info' || e.seat !== seat || e.truthful !== false) continue;
    count++;
    if (key && evKey(e.ev) === key) repeated = true;
  }
  return { count, repeated };
}

/** 这个醉/毒候选是否基本没有新增效果。临时毒到期后永久醉仍有意义，所以不能只按"此刻不健康"判断。 */
function redundantSickness(room, x, meta) {
  const active = (key, pred = () => true) => reminders(room).some(r => r.key === key && r.seat === x && pred(r) && reminderActive(room, r));
  if (meta.kind === 'snv_drunk') return room.seats[x]?.role === 'drunk' || active('drunk', r => r.while === 'always' || r.source === 'st');
  if (meta.kind === 'snv_vigor') return active('poisoned', r => r.while === 'vigor');
  return !isHealthy(room, x);
}

/**
 * 真人说书人式的额外考量。胜率仍然主导，但这些小项决定"同样差 2 个百分点时，真人会选哪一个"：
 * 不连续戏弄同一名玩家、让静态假信息前后一致、不把多余的醉/毒堆在已经失常的人身上、
 * 违反疯狂要有威慑力；每一项都写进 c.parts，真人说书人能在控制台看到 AI 为什么这样推荐。
 */
function humanTerms(room, c, meta, st) {
  const parts = {};
  const add = (k, v) => { if (v) parts[k] = Math.round(v * 10000) / 10000; };

  if (c.evidence && meta.seat != null) {
    const h = falseInfoHistory(room, meta.seat, c.evidence);
    if (c.truthful === false) {
      // 静态局面下重复同一条假答案不是偷懒，而是维持同一个虚构世界；前后摇摆才会让玩家立刻看穿。
      add('continuity', h.repeated ? st.falseContinuityBonus ?? 0 : 0);
      add('fatigue', -(st.falseFatiguePenalty ?? 0) * Math.min(2, h.count));
    } else if (c.truthful && meta.droisoned && h.count) {
      add('mercy', (st.droisonedMercyBonus ?? 0) * Math.min(2, h.count));
    }
  }

  if (c.sick?.length) {
    let redundant = 0;
    let spread = 0;
    for (const x of c.sick) {
      if (redundantSickness(room, x, meta)) redundant++;
      spread += Math.min(2, manipulationBurden(room, x));
    }
    add('redundant', -(st.redundantSickPenalty ?? 0) * redundant);
    add('spread', -(st.manipulationSpreadPenalty ?? 0) * spread);
  }

  if (meta.kind === 'madness' && c.key === 'exec') add('rule', st.ruleEnforcementBonus ?? 0);
  return parts;
}

const partsTotal = parts => Object.values(parts || {}).reduce((a, b) => a + b, 0);

/**
 * 给一个裁量点的所有合法候选打分并选出 AI 推荐。
 * 候选字段：key, label, evidence?(私密信息内容), publicEvidence?(全场可见的后果), kills?, roleChanges?,
 *          truthful(是否与魔典本体相符), cover(是否与掩护世界一致)。
 * meta：seat 私密信息接收者；role 接收者的表面角色；highLeverage 高杠杆裁定；droisoned 接收者醉/毒；kind 裁量点类型。
 * 返回按效用由高到低排序的候选（附 pGood、surprise、prob、parts）与推荐 key。
 */
export function rankCandidates(room, candidates, meta = {}) {
  if (decisionCapture) decisionCapture({ room, candidates, meta });
  const t0 = decisionProbe ? performance.now() : 0;
  const cfg = normalizeStConfig(room.stConfig);
  const target = gameTarget(room);
  const ctx = makeContext(room);
  const base = evaluate(ctx);
  const st = KNOWLEDGE.storyteller || {};
  const memo = new Map();
  const matches = new Uint8Array(ctx.W.n);
  for (const c of candidates) {
    const info = c.evidence && meta.seat != null ? { seat: meta.seat, role: meta.role || room.seats[meta.seat]?.role, ev: c.evidence } : null;
    const hyp = { info, public: c.publicEvidence || [], kills: c.kills, revives: c.revives, roleChanges: c.roleChanges, ...(c.sick?.length ? { sick: c.sick } : {}) };
    // 首夜同一对座位会因展示的角色或先后次序产生多个候选。只合并无历史且对称的证据，
    // 标签、合法性和角色相关效用仍逐项处理，不改变已有来源的重复报告判定。
    const ev = info?.ev;
    const symmetric = ev && ev.a > ev.b && !ctx.sources.has(info.seat)
      && infoEvidence(ev.k)?.symmetric;
    const key = JSON.stringify(symmetric ? { ...hyp, info: { ...info, ev: { ...ev, a: ev.b, b: ev.a } } } : hyp);
    const needsSurprise = c.evidence && c.truthful === false;
    const reuse = needsSurprise && info && room.seats[info.seat]?.occupantType === 'human'
      && !hyp.kills?.length && !hyp.revives?.length && !memo.has(key);
    if (!memo.has(key)) memo.set(key, evaluate(ctx, hyp, reuse ? matches : null));
    const r = memo.get(key);
    c.pGood = round2(r.pGood);
    c.pTrueAfter = r.pTrue;
    c.execLeftAfter = r.execLeft;
    // 假信息的"意外程度"：按公开信息，这条信息与多少可能世界相容（只算一致/不一致，不含折扣）。
    if (needsSurprise && info && r.surprise == null) r.surprise = round2(surprise(ctx, ev, reuse ? matches : null));
    c.surprise = needsSurprise ? r.surprise ?? round2(surprise(ctx, c.evidence)) : 0;
  }
  const gap = target == null ? 0 : Math.abs(base.pGood - target);
  const band = st.toleranceBand ?? 0.15;
  const bw = st.bandWeight ?? 0.4;
  const wBal = gap >= band ? 1 : bw + (1 - bw) * (gap / band);
  // 悬念：还剩 2 次以上处决机会时，不希望一方提前"锁死"局面。只惩罚已经领先（相对目标）的一方继续锁死：
  // 善良落后时锁定恶魔是翻盘，不该被压；否则这一项会系统性地偏向邪恶（自对局 13 人局约 −4 个百分点）。
  // "彻底隐身"的下限相对均匀先验 1/(存活−1)：15 人局开局先验本来只有 0.07，7 人局是 0.17，用固定的 0.03 尺度不一致。
  const aliveNow = base.alive.filter(Boolean).length;
  const lockLow = st.lockLowRel != null ? st.lockLowRel / Math.max(1, aliveNow - 1) : st.lockLow ?? 0.03;
  const suspense = c => {
    if (c.execLeftAfter < 2) return 0;
    const goodAhead = target == null || c.pGood >= target;
    const hi = goodAhead ? Math.max(0, c.pTrueAfter - (st.lockHigh ?? 0.6)) : 0;
    const lo = !goodAhead || target == null ? Math.max(0, lockLow - c.pTrueAfter) : 0;
    return -(hi + lo);
  };
  // 送葬者/守鸦人的假角色：与别人自认的身份撞车会让双方当场对质，最容易露馅；
  // 顺着恶魔的伪装说最自然；不在场的角色次之。真信息不受影响。
  const naturalness = c => {
    if (c.truthful !== false || c.evidence?.k !== 'reveal') return 0;
    return (c.bluffMatch ? st.revealBluffBonus ?? 0 : 0) + (c.outOfPlay ? st.revealOutOfPlayBonus ?? 0 : 0) - (c.clash ? st.revealClashPenalty ?? 0 : 0);
  };
  // 终局把"扳回目标"的权重放低：真人说书人会在中盘维护悬念，但很少在最后两名玩家面前强行橡皮筋式纠偏，
  // 否则会抹掉玩家前几天凭推理与发言挣来的优势。胜率差很大时 wBal 仍然会升到 1，这项只是缩小平衡项的相对支配力。
  const endgameScale = base.execLeft <= 2 || aliveNow <= 5 ? st.endgameBalanceScale ?? 0.75 : 1;
  const utilityParts = c => {
    const nat = naturalness(c);
    const parts = {
      balance: -wBal * endgameScale * Math.abs(c.pGood - target),
      suspense: (st.suspenseWeight ?? 0) * suspense(c),
      plausibility: -(st.falseInfoPlausibility ?? 0) * c.surprise,
      cover: c.cover ? st.coverWorldBonus ?? 0 : 0,
      natural: nat,
      ...humanTerms(room, c, meta, st)
    };
    return Object.fromEntries(Object.entries(parts).filter(([, v]) => Math.abs(v) >= 0.00005).map(([k, v]) => [k, Math.round(v * 10000) / 10000]));
  };
  const partsof = new Map();
  const util = c => {
    if (target == null) return 0;
    const p = utilityParts(c);
    partsof.set(c, p);
    return partsTotal(p);
  };
  const utils = candidates.map(util);
  candidates.forEach((c, i) => {
    c.util = Math.round(utils[i] * 10000) / 10000;
    const p = partsof.get(c);
    if (p && Object.keys(p).length) c.parts = p;
  });
  const explore = meta.highLeverage ? Math.max(st.highLeverageExplore ?? 0.2, nearestKey(st.explore, cfg.intensity) ?? 0.1) : null;
  let { probs } = choose(candidates, utils, target == null ? null : cfg, { explore });
  // 醉/毒玩家保留拿到真信息的最低概率，避免"信息怪 = 必中毒"。
  const floor = st.droisonedTruthFloor ?? 0;
  if (meta.droisoned && floor > 0 && target != null) {
    const tMass = candidates.reduce((a, c, i) => a + (c.truthful ? probs[i] : 0), 0);
    if (tMass > 0 && tMass < floor) {
      probs = probs.map((p, i) => (candidates[i].truthful ? (p * floor) / tMass : (p * (1 - floor)) / (1 - tMass)));
    }
  }
  candidates.forEach((c, i) => { c.prob = Math.round(probs[i] * 1000) / 1000; });
  let r = ruleRand();
  let chosen = candidates[candidates.length - 1];
  for (let i = 0; i < candidates.length; i++) {
    r -= probs[i];
    if (r <= 0) { chosen = candidates[i]; break; }
  }
  const order = candidates.map((c, i) => [c, utils[i]]).sort((a, b) => b[1] - a[1]).map(x => x[0]);
  const f = stateFeatures(room, room.seats.map(s => s.role), base.alive, base.demonSeat, base.pTrue, pendingInfoOf(room), base.extra);
  if (decisionProbe) decisionProbe({ ms: performance.now() - t0, candidates: candidates.length, players: room.seats.length });
  return { recommended: chosen?.key ?? null, pBefore: round2(base.pGood), target, sorted: order, features: f.x || null };
}

let decisionCapture = null;
/** 裁定点采集：每次打分之前回调 { room, candidates, meta }（打分前的状态）。只供 scripts/decisions.mjs 比较两个模型版本；传 null 关闭。 */
export function setDecisionCapture(fn) {
  decisionCapture = typeof fn === 'function' ? fn : null;
}

let decisionProbe = null;
/** 性能探针：每次裁定打分后回调 { ms, candidates, players }。只供基线报表测量单次裁定耗时；传 null 关闭。 */
export function setDecisionProbe(fn) {
  decisionProbe = typeof fn === 'function' ? fn : null;
}

/** 假信息的意外程度 = −ln(与它相容的世界所占的权重)，加 1% 底数避免无穷大。 */
function surprise(ctx, ev, matches) {
  const { W, w, N, alive, deathKey, room, facts } = ctx;
  const tm = facts ? { day: room.day || 1, deathKey, facts } : { day: room.day || 1, deathKey };
  const eligible = facts?.demonTypes?.();
  let z0 = 0;
  let z1 = 0;
  for (let j = 0; j < W.n; j++) {
    if (eligible ? !(eligible[W.demon[j]] & (1 << W.type[j])) : !alive[W.demon[j]]) continue;
    z0 += w[j];
    if (matches ? matches[j] : consistent(ev, W.demon[j], W.mask[j], N, alive, tm, W.type ? W.type[j] : 0)) z1 += w[j];
  }
  return z0 > 0 ? -Math.log((z1 + 0.01 * z0) / (1.01 * z0)) : 0;
}
