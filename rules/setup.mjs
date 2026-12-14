// 开局：配板、说书人审阅配板、发身份、邪恶阵营互认。

import { normalizeStConfig, targetWithJitter } from '../ai/config.mjs';
import { describeSetup, evaluateSetup, planSetup, setupZ, washerwomanStranded } from '../ai/setup.mjs';
import { clockNow } from '../core/clock.mjs';
import { pick, setupRand, shuffle } from '../core/random.mjs';
import { KNOWLEDGE } from '../editions/tb/knowledge.mjs';
import { isStandardSetup, mergeClientHistory, seatInfoOf } from './history.mjs';
import { addLog, pushStLog } from './log.mjs';
import { setupNight } from './night.mjs';
import { resolvePreset } from './presets.mjs';
import { setRedHerring } from './reminders.mjs';
import { editionOf, roleAlign, roleDef, roleName, roleTeam, scriptGroups, scriptRoles } from './registry.mjs';
import { BOT_NAMES, findSeatByToken, isStorytellerToken } from './room.mjs';
import { alignOf, getApparentRole } from './seats.mjs';
import { getBaseSetup } from './setup-counts.mjs';
import { requireStoryteller } from './st-tools.mjs';

function setupLabel(roles) {
  return roles.map((r, i) => `${i + 1}${roleName(r)}`).join(' ');
}

export function startGameState(room, { playerToken, clientHistory }) {
  const isSt = isStorytellerToken(room, playerToken);
  // v1 还允许坐在 1 号位的任何人开局（seatIdx !== 0 的判断），已改为只有房主或说书人。
  if (room.hostToken !== playerToken && !isSt) {
    throw new Error('仅房主或说书人可以开启新对局');
  }
  if (editionOf(room).preview) throw new Error('该剧本尚未开放');
  mergeClientHistory(room, clientHistory, playerToken);

  const N = room.seats.length;
  room.seatCount = N;
  room.seats.forEach((s, i) => {
    if (s.occupantType === 'empty') {
      s.occupantType = 'bot';
      s.name = BOT_NAMES[i] || `旅人${i + 1}`;
    }
    Object.assign(s, {
      ready: true, alive: true, ghostVote: true, role: null, drunkAs: null, align: null,
      virginUsed: false, slayerUsed: false, slayerHit: false, nightDone: false, nightTargets: [], dayEndReady: false,
      // 剧本写在座位上的单局状态（哲学家获得的能力、亡骨魔留下的死后能力、夜里选的角色、博学者与杂耍艺人的使用记录）：
      // 同房再开一局、换剧本时不清掉，上一局的能力会盖过新身份、死人还能在夜里行动、白天能力被判为"已经用过"。
      ability: null, abilityFrom: null, keepsAbility: false, nightChars: [], nightRole: null, savantDay: null, artistFreeFails: 0, juggle: null,
      feigned: false, bmrOncePer: {}, lastExorcist: null, lastDevilsAdvocate: null, pukkaCharge: false, poCharge: false
    });
  });
  Object.assign(room, {
    review: null, winner: null, day: 0, reminders: [], setupZ: null, lastExecutedSeat: null,
    nominated: [], nominators: [], voteState: null, onTheBlock: null, bluffs: [], bluffKeys: [],
    ledger: [], stLog: [], stPending: null, night: null, setupDraft: null, setupSummary: null, setupRoles: null,
    forecasts: [], coverWorld: null, feedback: {}, recordId: null, joinRequests: [], midGameHost: false,
    // 单局的记账标记：终局时刻（checkWin 写入）与服务端是否已写入对局记录、是否收问卷（server.mjs 写入，随房间持久化）。
    endedAt: null, recordWritten: false, recordKept: false,
    // 排队中的裁量点与大模型任务、剧本的挂起状态（梦殒春宵的 snvOnSetup 只在下一局仍是梦殒春宵时才重置这些）。
    decisionQueue: [], llmTasks: [], pendingBotVotes: null, fangguJumped: false, sweetheartDied: false, sweetheartHandled: false, sweetheartSeat: null, barberPending: null, klutzPending: null,
    grimoireSeen: room.storyteller ? [room.storyteller.playerToken] : [],
    seatHistory: Object.fromEntries(room.seats.filter(s => s.occupantType === 'human').map(s => [s.playerToken, s.index])),
    startedAt: clockNow(),
    stTargetJitter: Math.round(((setupRand() + setupRand() + setupRand() - 1.5) / 1.5) * (KNOWLEDGE.storyteller?.targetJitter ?? 0) * 1000) / 1000
  });
  delete room.coverWorlds;
  // 从黯月初升切换到其他剧本时，新剧本不会清理上一局的延长或伪装身份。
  delete room.bmrMastermind;
  delete room.bmrMoonchildPending;
  delete room.bmrLunaticDemon;
  editionOf(room).onReset?.(room);

  const locks = room.allowPresets ? resolvePreset(room.code, N) : {};
  room.presetLocks = Object.keys(locks).length;
  const plan = planFor(room, locks);
  if (room.storyteller) {
    room.phase = 'setup';
    room.setupDraft = { ...plan, edited: false, ai: { roles: [...plan.roles], pGood: plan.pGood } };
    addLog(room, `📖 说书人「${room.storyteller.name}」正在为 ${N} 人局分配身份，请稍候…`);
    return room;
  }
  applySetupPlan(room, plan, 'AI');
  return room;
}

/** 按房间剧本出开局方案：暗流涌动用 ai/setup.mjs 的按局势配板，其他剧本用剧本自己的 planSetup。 */
function planFor(room, locks) {
  const ed = editionOf(room);
  if (ed.planSetup) return ed.planSetup(room, { locks, seatInfo: seatInfoOf(room) });
  const targetOverride = targetWithJitter(normalizeStConfig(room.stConfig), room.stTargetJitter);
  return planSetup({ seatInfo: seatInfoOf(room), locks, config: room.stConfig, targetOverride });
}

function validateSetupDraft(room, d) {
  const ed = editionOf(room);
  if (ed.validateSetup) return ed.validateSetup(room, d);
  const N = room.seats.length;
  if (!Array.isArray(d.roles) || d.roles.length !== N) throw new Error('身份列表与座位数不一致');
  const roles = d.roles.map(r => String(r));
  const script = scriptRoles(room);
  const groups = scriptGroups(room);
  if (roles.some(r => !script[r])) throw new Error('存在未知角色');
  if (new Set(roles).size !== N) throw new Error('同一角色不能分给两名玩家');
  if (roles.filter(r => roleTeam(r) === 'demon').length !== 1) throw new Error('场上需要恰好一名小恶魔');

  const outTownsfolk = groups.townsfolk.filter(r => !roles.includes(r));
  let drunkAs = null;
  if (roles.includes('drunk')) {
    drunkAs = outTownsfolk.includes(d.drunkAs) ? d.drunkAs : pick(outTownsfolk, setupRand) || null;
  }
  const goodSeats = roles.map((_, i) => i).filter(i => roleAlign(roles[i]) === 'good');
  const rh = Number(d.redHerring);
  const redHerring = goodSeats.includes(rh) ? rh : goodSeats.length ? pick(goodSeats, setupRand) : null;
  const bluffOk = r => script[r] && roleAlign(r) === 'good' && r !== 'drunk' && r !== drunkAs && !roles.includes(r);
  const bluffKeys = [...new Set((Array.isArray(d.bluffKeys) ? d.bluffKeys : []).filter(bluffOk))].slice(0, 3);
  for (const r of shuffle([...groups.townsfolk, ...groups.outsider], setupRand)) {
    if (bluffKeys.length >= 3) break;
    if (bluffOk(r) && !bluffKeys.includes(r)) bluffKeys.push(r);
  }
  return { roles, drunkAs, redHerring, bluffKeys };
}

export function storytellerSetupState(room, { playerToken, op, roles, drunkAs, redHerring, bluffKeys, twin, grandchild, lunaticDemon, lunaticMinions, lunaticBluffs }) {
  requireStoryteller(room, playerToken);
  if (room.phase !== 'setup' || !room.setupDraft) throw new Error('当前不在发身份阶段');
  if (op === 'regen') {
    const plan = planFor(room, room.allowPresets ? resolvePreset(room.code, room.seats.length) : {});
    room.setupDraft = { ...plan, edited: false, ai: { roles: [...plan.roles], pGood: plan.pGood } };
  } else if (op === 'update') {
    const draft = validateSetupDraft(room, { roles, drunkAs, redHerring, bluffKeys, twin, grandchild, lunaticDemon, lunaticMinions, lunaticBluffs });
    const ed = editionOf(room);
    const desc = ed.describeSetup ? ed.describeSetup(draft) : describeSetup({ ...draft, seatInfo: seatInfoOf(room) });
    if (!ed.describeSetup && !isStandardSetup(draft.roles)) {
      const base = getBaseSetup(draft.roles.length);
      const baron = draft.roles.includes('baron');
      const want = `${base.townsfolk - (baron ? 2 : 0)} 镇民 / ${Math.min(4, base.outsider + (baron ? 2 : 0))} 外来者 / ${base.minion} 爪牙 / 1 恶魔`;
      desc.notes = [`⚠ 非标准配比（标准应为 ${want}${baron ? '，含男爵 +2 外来者' : ''}）：允许开局，但胜率估算不再可靠，本局也不参与角色强度校准。`, ...(desc.notes || [])];
    }
    if (!ed.describeSetup && washerwomanStranded(draft.roles)) {
      desc.notes = ['⚠ 洗衣妇是场上唯一的镇民、又没有间谍：健康的洗衣妇首夜没有任何合法信息可给。建议换掉洗衣妇或加入间谍。', ...(desc.notes || [])];
    }
    room.setupDraft = { ...room.setupDraft, ...draft, ...desc, edited: true };
  } else if (op === 'confirm') {
    applySetupPlan(room, room.setupDraft, room.setupDraft.edited ? '说书人' : '说书人（采纳 AI）');
  } else {
    throw new Error('未知的发身份操作');
  }
  room.updatedAt = clockNow();
}

export function applySetupPlan(room, plan, by) {
  const N = room.seats.length;
  room.seats.forEach((s, i) => {
    s.role = plan.roles[i];
    s.drunkAs = s.role === 'drunk' ? plan.drunkAs : null;
    s.align = roleAlign(s.role);
  });
  setRedHerring(room, plan.redHerring ?? null);
  room.bluffKeys = [...(plan.bluffKeys || [])];
  room.bluffs = room.bluffKeys.map(roleName);
  room.setupSummary = {
    pGood: plan.pGood, score: plan.score ?? null, notes: plan.notes || [], by,
    drunkAs: plan.drunkAs ?? null, aiRoles: plan.ai?.roles || null, aiPGood: plan.ai?.pGood ?? null
  };
  room.setupRoles = [...plan.roles];
  editionOf(room).onSetup?.(room, plan);
  // 开局强度（相对同人数随机配板的 z 分），作为实时胜率模型的一项特征。其他剧本的开局评估在 P4 加入。
  if (!editionOf(room).planSetup) room.setupZ = Math.round(setupZ(evaluateSetup({ roles: plan.roles, seatInfo: seatInfoOf(room), drunkAs: plan.drunkAs ?? null, redHerring: plan.redHerring ?? null, bluffKeys: plan.bluffKeys || [] }).score, N) * 1000) / 1000;
  room.setupDraft = null;
  pushStLog(room, {
    title: '开局配板与发身份',
    chosen: setupLabel(plan.roles),
    recommended: plan.ai ? setupLabel(plan.ai.roles) : null,
    followed: !plan.edited,
    by,
    pAfter: plan.pGood,
    target: plan.target ?? null
  });

  room.day = 1;
  room.phase = 'night';
  const baseDist = getBaseSetup(N);
  const humanCount = room.seats.filter(s => s.occupantType === 'human').length;
  const stDesc = room.storyteller ? ` · 说书人「${room.storyteller.name}」主持` : ' · AI 说书人主持';
  addLog(room, `═══ 钟声敲响，${N} 人局新故事开启（${humanCount} 真人 / ${N - humanCount} AI${stDesc} · 标准基准 ${baseDist.townsfolk}镇/${baseDist.outsider}外/${baseDist.minion}爪/${baseDist.demon}恶魔）═══`);
  addLog(room, '第 1 夜降临。所有旅人请闭眼，查看右侧你的秘密身份与首夜指引。');
  room.seats.forEach((s, i) => {
    const mask = editionOf(room).selfIdentity?.(room, i);
    const r = roleDef(mask?.role ?? getApparentRole(s));
    const align = mask?.align ?? alignOf(room, i);
    addLog(room, `你的秘密身份是【${r.name}】（${align === 'evil' ? '邪恶阵营' : '善良阵营'} · ${r.teamName}）。能力：${r.ability}`, { seat: i, cue: `reveal:${r.key}` });
  });
  announceEvilTeam(room);
  editionOf(room).afterDeal?.(room, plan);
  setupNight(room);
}

function announceEvilTeam(room) {
  const N = room.seats.length;
  const hasBaron = room.seats.some(s => s.role === 'baron');
  const impIdx = room.seats.findIndex(s => roleTeam(s.role) === 'demon');
  const minionIdxs = room.seats.map((_, i) => i).filter(i => roleTeam(room.seats[i].role) === 'minion');
  const baronNote = i => (hasBaron && room.seats[i].role === 'baron' ? '你的【男爵】能力已使场上额外增加了 2 名外来者！' : '');
  if (impIdx === -1) return;
  if (N >= 7) {
    const minionText = minionIdxs.map(m => `${m + 1}号「${room.seats[m].name}」`).join('、');
    addLog(room, `【恶魔首夜信息】你的爪牙同伴是：${minionText || '无'}。本局不在场的三个善良身份伪装：${room.bluffs.join('、')}。`, { seat: impIdx });
    for (const mIdx of minionIdxs) {
      const otherMinions = minionIdxs.filter(x => x !== mIdx).map(x => `${x + 1}号「${room.seats[x].name}」`);
      addLog(room, `【爪牙首夜信息】你的恶魔（${roleName(room.seats[impIdx].role)}）是 ${impIdx + 1} 号「${room.seats[impIdx].name}」${otherMinions.length ? `；其他爪牙同伴：${otherMinions.join('、')}` : ''}。${baronNote(mIdx)}`, { seat: mIdx, cue: baronNote(mIdx) ? 'baron' : null });
    }
  } else {
    addLog(room, `【弦月局规则】当前为 ${N} 人弦月局，恶魔与爪牙首夜互不认识，且恶魔不获得不在场伪装身份。`, { seat: impIdx });
    for (const mIdx of minionIdxs) {
      addLog(room, `【弦月局规则】当前为 ${N} 人弦月局，爪牙与恶魔首夜互不认识，请通过发言寻找同伴。${baronNote(mIdx)}`, { seat: mIdx, cue: baronNote(mIdx) ? 'baron' : null });
    }
  }
}
