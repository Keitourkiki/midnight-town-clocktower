// 视角过滤：按玩家/说书人身份裁剪房间状态，生成夜间行动提示。

import { analyzeRoom } from '../ai/policy.mjs';
import { getNightRequiredCount } from '../editions/tb/night.mjs';
import { ROLES } from '../editions/tb/roles.mjs';
import { historyKey } from './history.mjs';
import { roleName } from './registry.mjs';
import { masterOf, poisonedSeat, protectedSeat, redHerringSeat, stPoisonSeat } from './reminders.mjs';
import { findSeatByToken, isStorytellerToken } from './room.mjs';
import { getApparentRole, getTrueRoleDisplayName } from './seats.mjs';

export function buildStorytellerView(room) {
  const draft = room.setupDraft;
  return {
    config: room.stConfig,
    analysis: room.phase === 'lobby' || room.phase === 'setup' ? null : analyzeRoom(room),
    pending: room.stPending,
    resolving: Boolean(room.night),
    waiting: room.phase === 'night' && !room.night
      ? room.seats.filter(s => s.alive && s.occupantType === 'human' && !s.nightDone).map(s => s.index)
      : [],
    setupDraft: draft
      ? {
          roles: draft.roles,
          drunkAs: draft.drunkAs,
          redHerring: draft.redHerring,
          bluffKeys: draft.bluffKeys,
          pGood: draft.pGood,
          good: draft.good,
          evil: draft.evil,
          notes: draft.notes,
          edited: Boolean(draft.edited),
          ai: draft.ai || null,
          target: draft.target ?? null
        }
      : null,
    setupSummary: room.setupSummary || null,
    llm: room.llm || null,
    log: (room.stLog || []).slice(-40)
  };
}

export function buildNightPromptForRole(appRole, day, alive, nightDone, isStoryteller, resolving = false) {
  if (isStoryteller) {
    return resolving
      ? '【说书人】请在下方控制台按夜晚顺序逐条裁定，AI 已给出建议（可一键采纳）。'
      : '【说书人魔典视角】等待所有真人完成夜间行动，之后按夜晚顺序逐条裁定信息与死亡。';
  }
  if (resolving) {
    return '说书人正在按夜晚顺序结算，请闭眼稍候…';
  }
  if (!alive) {
    return '你已化作亡灵，夜晚无需行动，等待存活玩家完成夜间操作。';
  }
  if (nightDone) {
    return '你已完成今夜操作，正在等待其他玩家闭眼确认…';
  }
  if (appRole === 'fortune') {
    return '【占卜师】请点击圆桌上的 2 名玩家，然后点击「提交占卜」。';
  }
  if (appRole === 'poisoner') {
    return '【投毒者】请点击圆桌上的 1 名玩家下毒，然后点击「提交行动」。';
  }
  if (appRole === 'monk' && day >= 2) {
    return '【僧侣】请点击圆桌上除你以外的 1 名玩家，保护其今晚免受恶魔杀害。';
  }
  if (appRole === 'imp' && day >= 2) {
    return '【小恶魔】请点击圆桌上的 1 名玩家将其在夜里杀死（选自己可自刀传位给存活爪牙）。';
  }
  if (appRole === 'butler') {
    return '【管家】请点击圆桌上除你以外的 1 名玩家作为明日主人（明日只有主人举手时你才能举手）。';
  }
  if (appRole === 'ravenkeeper' && day >= 2) {
    return '【守鸦人】请点击圆桌上的 1 名玩家作为预设查验目标（若你今夜被恶魔杀害，将得知其真实角色）。';
  }
  const rName = ROLES[appRole]?.[0] || '旅人';
  return `【${rName}】今夜无需手动选人，请点击右侧「确认闭眼」以同步推进到黎明。`;
}

/** 下发给客户端的日志只保留展示字段（私聊日志内部记着收发双方的令牌，绝不能外发）。 */
export function publicLogFields(l) {
  return {
    id: l.id, day: l.day, phase: l.phase, text: l.text, kind: l.kind, seat: l.seat,
    fromSeat: l.fromSeat, toSeat: l.toSeat, senderName: l.senderName, time: l.time
  };
}

export function sanitizeRoomForViewer(room, viewerToken) {
  const mySeat = findSeatByToken(room, viewerToken);
  const isHost = Boolean(viewerToken && room.hostToken === viewerToken);
  const isStoryteller = isStorytellerToken(room, viewerToken);
  const revealAll = room.phase === 'end' || isStoryteller;
  const frozenAlive = !isStoryteller && room.night?.aliveAtStart;

  const seats = room.seats.map((s, i) => {
    const canSeeRole = revealAll || i === mySeat;
    const shownKey = revealAll ? s.role : i === mySeat ? getApparentRole(s) : null;
    const roleMeta = shownKey && ROLES[shownKey] ? ROLES[shownKey] : null;
    const roleName = revealAll && s.role === 'drunk' && s.drunkAs
      ? getTrueRoleDisplayName(s)
      : (roleMeta ? roleMeta[0] : null);

    return {
      index: i,
      name: s.name,
      occupantType: s.occupantType,
      isHostSeat: Boolean(s.playerToken && s.playerToken === room.hostToken),
      isMe: i === mySeat,
      ready: s.ready,
      alive: frozenAlive ? frozenAlive[i] : s.alive,
      ghostVote: s.ghostVote,
      // 夜里谁还在"行动中"会暴露谁有夜间目标（恶魔、投毒者、占卜师……），只有说书人和本人能看到。
      nightDone: room.phase !== 'night' || isStoryteller || i === mySeat ? s.nightDone : null,
      dayEndReady: s.dayEndReady,
      slayerUsed: Boolean(s.slayerUsed),
      masterSeat: (i === mySeat || isStoryteller) ? masterOf(room, i) : null,
      role: shownKey,
      roleName,
      roleTeam: roleMeta ? roleMeta[1] : null,
      roleDesc: roleMeta ? roleMeta[2] : null,
      roleSymbol: roleMeta ? roleMeta[3] : null,
      roleAlign: roleMeta ? roleMeta[4] : null,
      nightTargets: (i === mySeat || isStoryteller) ? s.nightTargets : []
    };
  });

  const logs = room.logs.filter(l => {
    if (l.kind === 'private') {
      return isStoryteller || l.seat === mySeat;
    }
    if (l.kind === 'whisper') {
      if (isStoryteller) return true;
      if (viewerToken && (l.fromToken === viewerToken || l.toToken === viewerToken)) return true;
      if (mySeat !== -1 && (l.fromSeat === mySeat || l.toSeat === mySeat)) return true;
      return false;
    }
    return true;
  }).map(publicLogFields);

  let myNightNeed = 0;
  let myNightPrompt = '';
  const resolving = Boolean(room.night);
  if (room.phase === 'night') {
    if (isStoryteller) {
      myNightPrompt = buildNightPromptForRole(null, room.day, true, false, true, resolving);
    } else if (mySeat !== -1) {
      const me = room.seats[mySeat];
      const appRole = getApparentRole(me);
      myNightNeed = me.alive && !resolving ? getNightRequiredCount(appRole, room.day) : 0;
      myNightPrompt = buildNightPromptForRole(appRole, room.day, me.alive, me.nightDone, false, resolving);
    }
  }

  return {
    code: room.code,
    seatCount: room.seats.length,
    phase: room.phase,
    day: room.day,
    fillBots: room.fillBots,
    storyteller: room.storyteller
      ? {
          name: room.storyteller.name,
          isMe: isStoryteller,
          isHost: room.storyteller.playerToken === room.hostToken
        }
      : null,
    grimoire: isStoryteller
      ? {
          redHerring: redHerringSeat(room),
          poisoned: poisonedSeat(room),
          stPoison: stPoisonSeat(room),
          monkProtected: protectedSeat(room),
          bluffs: room.bluffs || []
        }
      : null,
    seats,
    logs,
    nominated: room.nominated,
    nominators: room.nominators,
    voteState: room.voteState,
    onTheBlock: room.onTheBlock,
    winner: room.winner,
    review: room.review || null,
    myHistory: mySeat !== -1 ? room.playerHistory?.[historyKey(room, mySeat)] || null : null,
    myFeedback: room.phase === 'end' ? room.feedback?.[isStoryteller ? 'st' : `s${mySeat}`] || null : null,
    stConfig: isHost || isStoryteller ? room.stConfig || null : null,
    storytellerView: isStoryteller ? buildStorytellerView(room) : null,
    presetLocks: room.presetLocks || 0,
    joinRequests: isHost ? (room.joinRequests || []).map(r => ({ id: r.id, name: r.name })) : [],
    llm: room.llm ? { enabled: Boolean(room.llm.enabled), narration: Boolean(room.llm.narration), locked: Boolean(room.llm.locked), unlocked: Boolean(room.llmUnlocked) } : null,
    updatedAt: room.updatedAt,
    viewer: {
      seat: mySeat,
      isHost,
      isStoryteller,
      nightNeed: myNightNeed,
      nightPrompt: myNightPrompt,
      joinPending: Boolean(viewerToken && mySeat === -1 && (room.joinRequests || []).some(r => r.token === viewerToken)),
      nightPending: room.phase === 'night' && !room.night ? room.seats.filter(s => s.alive && s.occupantType === 'human' && !s.nightDone).length : 0,
      receivedInfo: room.phase === 'end' && mySeat !== -1 ? (room.ledger || []).some(e => e.t === 'info' && e.seat === mySeat) : null,
      watchOnly: Boolean(viewerToken && !isStoryteller && room.phase !== 'end' && (room.grimoireSeen || []).includes(viewerToken))
    }
  };
}
