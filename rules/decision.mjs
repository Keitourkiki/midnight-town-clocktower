// 裁量点：候选排序与截断、挂起等待真人说书人或大模型顾问、采纳后生效。

import { normalizeStConfig } from '../ai/config.mjs';
import { rankCandidates } from '../ai/policy.mjs';
import { clockNow } from '../core/clock.mjs';
import { idRand } from '../core/random.mjs';
import { becomeImpByStarpass, markSaved } from '../editions/tb/night.mjs';
import { pushStLog } from './log.mjs';
import { killAtNight, nightPrivate, runNightQueue } from './night.mjs';
import { ensureRoomFields } from './room.mjs';
import { editionOf } from './registry.mjs';
import { getApparentRole } from './seats.mjs';
import { applySetupPlan } from './setup.mjs';
import { isHealthy } from './status.mjs';

function trimCandidates(sorted, recommended) {
  const keep = sorted.slice(0, 10);
  const add = c => c && !keep.includes(c) && keep.push(c);
  add(sorted.find(c => c.key === recommended));
  add(sorted.find(c => c.truthful));
  add(sorted.find(c => c.cover));
  add(sorted.find(c => c.bluff));
  return keep;
}

// 大模型代为裁定时，只能在"与统计最优项效用接近"的候选里选（至少 2 个、至多 5 个），局势仍由统计模型把关。
function advisorPool(sorted) {
  const best = sorted[0]?.util ?? 0;
  const ok = c => best - (c.util ?? best) <= 0.04 && (c.surprise ?? 0) < 2.5;
  let pool = sorted.filter(ok).slice(0, 5);
  if (pool.length < 2) pool = sorted.slice(0, 2);
  // 给大模型留一个有叙事素材的选项（掩护世界一致 / 顺着恶魔伪装）。
  const flavored = sorted.find(c => ok(c) && (c.cover || c.bluff || c.bluffMatch) && !pool.includes(c));
  if (flavored) pool = pool.length >= 5 ? [...pool.slice(0, 4), flavored] : [...pool, flavored];
  return pool.map(c => c.key);
}

// 返回 true 表示已结算；false 表示已挂起，等待真人说书人、服务端的大模型顾问，或 AI 说书人的回复延迟（d.delayMs）。
// 白天的裁量点（博学者、艺术家……）遇到已有待裁定项时排队，前一项处理完再接着处理。
export function settleDecision(room, d) {
  if (!d.candidates.length) return true;
  if (!d.stepKey && room.stPending) {
    (room.decisionQueue = room.decisionQueue || []).push(d);
    return false;
  }
  const ranked = rankCandidates(room, d.candidates, { ...(d.meta || { seat: d.infoSeat }), kind: d.kind, title: d.title });
  const kept = trimCandidates(ranked.sorted, ranked.recommended);
  const pending = {
    id: `${room.day}-${d.stepKey || d.kind}-${room.stLog.length}-${Math.floor(idRand() * 1e6)}`,
    kind: d.kind,
    title: d.title,
    desc: d.desc || '',
    seat: d.seat ?? null,
    prefix: d.prefix || '',
    cue: d.cue || null,
    stepKey: d.stepKey || null,
    allowCustom: Boolean(d.allowCustom),
    pBefore: ranked.pBefore,
    target: ranked.target,
    // 必须由真人判断的内容在无人确认时退回，不能把随机推荐当成事实。
    recommended: d.manualFallback ?? ranked.recommended,
    ...(d.manualFallback ? { manualOnly: true } : {}),
    candidates: kept,
    more: ranked.sorted.filter(c => !kept.includes(c)).slice(0, 60),
    advisorKeys: advisorPool(ranked.sorted),
    features: ranked.features,
    awaiting: null,
    advice: null
  };
  const pause = normalizeStConfig(room.stConfig).pause;
  const branching = pending.candidates.length + pending.more.length > 1;
  const humanReview = room.storyteller && !room.night?.autoRest && (branching || (pause === 'all' && pending.allowCustom));
  const advisorReview = !pending.manualOnly && !room.storyteller && room.advisor === 'llm' && !room.night?.autoRest && branching && !room.llmPaused;
  // AI 说书人回复白天的私下请求时，回复时刻固定在 readyAt：大模型顾问早到的建议先保存、到点再生效，
  // 迟到的建议作废、按统计推荐回复，避免从回复快慢推断这条信息有没有分歧（例如醉/毒时才有两个候选）。
  if (!room.storyteller && d.delayMs) pending.readyAt = d.readyAt ?? clockNow() + d.delayMs;
  if (humanReview || advisorReview) {
    pending.awaiting = humanReview ? 'storyteller' : 'advisor';
    room.stPending = pending;
    room.updatedAt = clockNow();
    return false;
  }
  if (!room.storyteller && d.delayMs) {
    pending.awaiting = 'timer';
    room.stPending = pending;
    room.updatedAt = clockNow();
    return false;
  }
  applyDecision(room, pending, pending.recommended, null, room.storyteller ? '说书人（自动放行）' : 'AI');
  return true;
}

export const anonText = text => String(text || '').replace(/「[^」]*」/g, '');
export const findCandidate = (p, key) => p.candidates.find(c => c.key === key) || (p.more || []).find(c => c.key === key);

function applyDecision(room, p, key, customText, by, note = null) {
  const cand = customText ? null : findCandidate(p, key);
  if (!cand && !customText) throw new Error('无效的选项');
  if (p.kind === 'info') {
    const text = customText || cand.msg;
    nightPrivate(room, `${p.prefix}${text}`, p.seat, p.cue ?? null);
    if (room.night && room.seats[p.seat]?.occupantType === 'human') room.night.pendingInfo = Math.max(0, room.night.pendingInfo - 1);
    room.ledger.push({
      t: 'info', day: room.day, seat: p.seat, human: room.seats[p.seat]?.occupantType === 'human',
      role: getApparentRole(room.seats[p.seat]), healthy: isHealthy(room, p.seat),
      ev: cand?.evidence || null, truthful: cand ? cand.truthful : null, tag: cand?.tag || null,
      cover: Boolean(cand?.cover), custom: Boolean(customText), text: anonText(`${p.prefix}${text}`).slice(0, 200)
    });
  } else if (p.kind === 'kill') {
    const { victim, bounced, mayor } = cand.effect;
    if (bounced != null) room.ledger.push({ t: 'saved', day: room.day, seat: mayor, by: 'mayor', to: bounced });
    if (bounced != null && victim == null) markSaved(room, bounced);
    if (victim != null) killAtNight(room, victim);
  } else if (p.kind === 'starpass') {
    becomeImpByStarpass(room, cand.effect.heir);
  } else {
    editionOf(room).applyDecision?.(room, p, cand, customText);
  }
  if (p.kind === 'info') editionOf(room).onInfoGiven?.(room, p, cand, customText);
  const rec = findCandidate(p, p.recommended);
  pushStLog(room, {
    title: p.title,
    chosen: customText ? `自定义：${customText}` : `${cand.label}${cand.tag ? `（${cand.tag}）` : ''}`,
    recommended: rec ? rec.label : null,
    followed: !customText && key === p.recommended,
    by,
    pBefore: p.pBefore,
    pAfter: cand ? cand.pGood : null,
    target: p.target,
    prob: cand?.prob ?? null,
    options: (p.candidates.length + (p.more?.length || 0)),
    x: p.features || null,
    advice: p.advice?.key ? { key: p.advice.key, followed: !customText && key === p.advice.key } : null,
    note
  });
}

export function resolvePending(room, key, customText, by, note = null) {
  const p = room.stPending;
  applyDecision(room, p, key, customText, by, note);
  room.stPending = null;
  if (p.stepKey && room.night) {
    room.night.done.push(p.stepKey);
    runNightQueue(room);
  } else {
    runDecisionQueue(room);
  }
}

/** 处理排队中的白天裁量点（前一项刚处理完）。 */
export function runDecisionQueue(room) {
  while (!room.stPending && room.decisionQueue?.length) {
    const d = room.decisionQueue.shift();
    settleDecision(room, d);
  }
}

/** 白天结束前把所有没处理的白天裁量点按推荐处理掉（真人说书人没来得及处理时也是如此）。 */
export function flushDayDecisions(room, by = 'AI（白天结束）') {
  // 还在等大模型的私下请求先退回模板（博学者得到模板候选、艺术家的自由提问不消耗能力），再一起按推荐处理。
  editionOf(room).flushLlmTasks?.(room);
  let guard = 0;
  while ((room.stPending && !room.stPending.stepKey) && guard++ < 50) resolvePending(room, room.stPending.recommended, null, by);
}

export function resumeAutoStoryteller(room) {
  if (room.storyteller) return;
  if (room.phase === 'setup' && room.setupDraft) {
    applySetupPlan(room, room.setupDraft, 'AI');
    return;
  }
  if (!room.stPending) return;
  if (!room.stPending.manualOnly && room.advisor === 'llm' && room.stPending.candidates.length > 1) {
    room.stPending.awaiting = 'advisor';
    return;
  }
  resolvePending(room, room.stPending.recommended, null, 'AI');
}

// 到达白天回复时刻后，无论定时器和顾问回调谁先执行，都只采用此前保存的选择或统计推荐。
export function resolveTimedDecision(room) {
  const p = room.stPending;
  const late = p.awaiting === 'advisor';
  resolvePending(room, p.held?.key ?? p.recommended, null, p.held?.by ?? 'AI', p.held?.note ?? (late ? '大模型超时，采用统计推荐' : null));
  room.updatedAt = clockNow();
  return true;
}

/**
 * 服务端大模型顾问的回调（不经过玩家令牌，只由服务端调用）。
 * awaiting = 'advisor'：代为裁定，只接受 advisorKeys 里的 key，否则退回统计推荐。
 * awaiting = 'storyteller'：只附上建议，供真人说书人参考。
 */
export function applyAdvisorResult(room, { pendingId, key = null, reason = '', model = '', error = '' }) {
  ensureRoomFields(room);
  const p = room.stPending;
  if (!p || p.id !== pendingId) return false;
  if (p.awaiting === 'timer') return false;
  if (p.awaiting === 'advisor' && p.readyAt != null && clockNow() >= p.readyAt) return resolveTimedDecision(room);
  const valid = key != null && Boolean(findCandidate(p, key));
  if (p.awaiting === 'advisor') {
    const allowed = valid && p.advisorKeys.includes(key);
    const note = allowed ? `大模型（${model}）：${reason}`.slice(0, 160) : `大模型${error ? '不可用' : '建议越界'}，采用统计推荐`;
    p.advice = allowed ? { key, reason, model } : { error: error || '建议不在允许范围内', model };
    const choice = { key: allowed ? key : p.recommended, by: allowed ? 'AI（大模型）' : 'AI', note };
    if (p.readyAt != null) {
      // 白天的私下回复：结果先存着，到 readyAt 再发出（runTimers）。
      p.held = choice;
      p.awaiting = 'timer';
    } else {
      resolvePending(room, choice.key, null, choice.by, choice.note);
    }
  } else {
    p.advice = valid ? { key, reason: String(reason).slice(0, 200), model } : { error: error || '大模型返回了无效选项', model };
  }
  room.updatedAt = clockNow();
  return true;
}

/** 等待服务端大模型处理的剧本任务（梦殒春宵：艺术家自由提问的翻译、博学者的陈述提议）。 */
export const llmTasksOf = room => (Array.isArray(room.llmTasks) ? room.llmTasks : []);

/**
 * 服务端大模型任务的回调（不经过玩家令牌）：result 为解析、校验后的结果，error 为失败原因。
 * 任务已处理或不存在时返回 false；超时未处理的任务由剧本按失败退回。
 */
export function applyLlmTaskResult(room, { id, result = null, error = '' }) {
  ensureRoomFields(room);
  const task = llmTasksOf(room).find(t => t.id === id);
  if (!task) return false;
  if (!error && task.deadline != null && clockNow() >= task.deadline) error = '大模型没有在时限内完成';
  room.llmTasks = llmTasksOf(room).filter(t => t !== task);
  editionOf(room).applyLlmTask?.(room, task, error ? null : result, error);
  room.updatedAt = clockNow();
  return true;
}

// ───────────────────────── 白天的即时裁定 ─────────────────────────

export function instantRuling(room, rulingKey, title, candidates, meta = {}) {
  const ranked = rankCandidates(room, candidates, { ...meta, highLeverage: true });
  const preset = room.stConfig?.rulings?.[rulingKey];
  let key = ranked.recommended;
  let by = 'AI';
  if (room.storyteller && (preset === 'yes' || preset === 'no')) {
    key = preset;
    by = '说书人预设';
  }
  const cand = candidates.find(c => c.key === key) || candidates[0];
  const rec = candidates.find(c => c.key === ranked.recommended);
  pushStLog(room, { title, chosen: cand.label, recommended: rec?.label || null, followed: key === ranked.recommended, by, pBefore: ranked.pBefore, pAfter: cand.pGood, target: ranked.target, prob: cand.prob ?? null, options: candidates.length, x: ranked.features });
  return cand.key === 'yes';
}
