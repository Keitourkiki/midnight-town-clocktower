// 视角过滤：按玩家/说书人身份裁剪房间状态，生成夜间行动提示。

import { analyzeRoom } from '../ai/policy.mjs';
import { historyKey } from './history.mjs';
import { nightChoiceFor } from './night.mjs';
import { DEFAULT_EDITION, editionOf, getNightRequiredCount, roleDef, roleName } from './registry.mjs';
import { masterOf, poisonedSeat, protectedSeat, redHerringSeat, reminderActive, reminders, stPoisonSeat } from './reminders.mjs';
import { findSeatByToken, isStorytellerToken } from './room.mjs';
import { abilityOf, alignOf, getApparentRole, getTrueRoleDisplayName, hasAbility } from './seats.mjs';

// ───────────────────────── 暗流涌动之外的剧本 ─────────────────────────
// 下面这些字段只在房间不是暗流涌动时下发，暗流涌动的视图与 v1 逐字节相同（黄金对照不受影响）。

const isTb = room => editionOf(room).id === DEFAULT_EDITION;

const REMINDER_TEXT = {
  poisoned: '中毒', drunk: '醉酒', protected: '保护', red_herring: '红鲱鱼', master: '主人', cursed: '诅咒', mad: '疯狂',
  twin: '对立双子', used: '能力已用', grandchild: '孙子', sailor: '水手醉酒', innkeeper: '旅店老板醉酒',
  minstrel: '吟游诗人醉酒', courtier: '侍臣醉酒', goon: '莽夫醉酒'
};

/** 魔典上的提醒标记（说书人视图）：[{ key, seat, by, text, active }]。 */
export function grimoireReminders(room) {
  return reminders(room).map(r => ({
    key: r.key, seat: r.seat, by: r.by ?? null, active: reminderActive(room, r)
      && (r.source !== 'innkeeper' || r.key !== 'protected' || (room.phase === 'night' && r.day === room.day)),
    text: `${REMINDER_TEXT[r.key] || r.key}${r.key === 'mad' && r.role ? `：${roleName(r.role)}` : ''}${r.key === 'used' && r.role ? `：${roleName(r.role)}` : ''}${r.source && roleDef(r.source) && r.key !== 'used' ? `（${roleName(r.source)}）` : r.source === 'st' ? '（说书人）' : ''}`
  }));
}

/** 唤醒请求下发给本人的字段（暗流涌动的守鸦人只有 role、count、deadline）。 */
function wakeFields(w) {
  return {
    role: w.role, count: w.count, deadline: w.deadline,
    ...(w.optional ? { optional: true } : {}), ...(w.notSelf ? { notSelf: true } : {}), ...(w.aliveOnly ? { aliveOnly: true } : {}),
    ...(w.exclude?.length ? { exclude: [...w.exclude] } : {})
  };
}

/**
 * 黎明前（夜晚结算中）本人看到的自己：身份、阵营、获得的能力、死后保留能力冻结在入夜时，与存活状态、私密信息一样在黎明统一更新，
 * 否则本人能从"自己的身份/阵营/能力在夜里变了"推出谁对自己做了什么（方古跳身、亡骨魔杀爪牙、舞蛇人交换……）。
 * 被单独唤醒做选择的人看到实时状态，才能按新的身份操作。暗流涌动不冻结（视图与 v1 逐字节相同）。返回 null 表示用实时状态。
 */
export function frozenSelfOf(room, i) {
  if (isTb(room) || i == null || i < 0 || !room.night?.seatAtStart || room.night.wake?.seat === i) return null;
  return room.night.seatAtStart[i] || null;
}

/**
 * 暗流涌动之外的剧本给本人的额外字段：实际阵营、获得的能力、夜间选择规格（选角色、可以不选、只能选存活）、
 * 唤醒的限制、剧本自己的字段（呆瓜选人、疯狂要求、白天能力）。暗流涌动返回 null。
 */
export function editionViewerExtras(room, i) {
  if (isTb(room) || i == null || i < 0 || !room.seats[i]) return null;
  const ed = editionOf(room);
  const s = room.seats[i];
  const f = frozenSelfOf(room, i);
  const x = { align: f ? f.align : alignOf(room, i) };
  const ability = f ? f.ability : s.ability;
  if (ability) x.ability = ability;
  if (f ? f.keepsAbility : s.keepsAbility) x.keepsAbility = true;
  if (room.phase === 'night' && !room.night) {
    const c = hasAbility(s) ? nightChoiceFor(room, i) : null;
    x.nightNeed = c?.players || 0;
    if (c) x.nightChoice = c;
    if (hasAbility(s) && !s.nightDone) {
      x.nightPrompt = (c && ed.nightPrompt?.(room, i, c)) || `【${roleName(abilityOf(s))}】今夜无需手动选人，请点击「确认闭眼」以同步推进到黎明。`;
    }
  }
  // 已经闭眼的人：等别人行动与说书人结算时看到同一句话（暗流涌动分成两句），看不出夜里是不是还在等某个死后保留能力的人。
  // 存活与否按入夜时判断：结算中途被杀的人在黎明前看到的提示不变。
  const w = room.night?.wake;
  const aliveNow = room.night?.aliveAtStart ? room.night.aliveAtStart[i] : s.alive;
  if (room.phase === 'night' && aliveNow && (s.nightDone || room.night) && !(w && w.seat === i)) x.nightPrompt = '你已闭眼，等待天亮…';
  if (w && w.seat === i) x.wake = wakeFields(w);
  return Object.assign(x, ed.viewerExtras?.(room, i, f) || {});
}

/**
 * 还没完成夜间行动的真人数。暗流涌动与 v1 相同；其他剧本里死后保留能力的爪牙（亡骨魔杀死的）不计入玩家看到的人数，
 * 否则"存活的人都闭眼了、还差一人"会暴露有人死后仍在行动（说书人看到全部）。
 */
export function nightPendingCount(room, forStoryteller = false) {
  const hide = !isTb(room) && !forStoryteller;
  return room.seats.filter((s, i) => hasAbility(s) && s.occupantType === 'human' && !s.nightDone
    && (!hide || (editionOf(room).apparentAlive?.(room, i) ?? s.alive))).length;
}

export function buildStorytellerView(room) {
  const draft = room.setupDraft;
  return {
    config: room.stConfig,
    analysis: room.phase === 'lobby' || room.phase === 'setup' ? null : analyzeRoom(room),
    pending: room.stPending,
    resolving: Boolean(room.night),
    // optional（可以不选）、exclude（不能选的座位）只在有时下发，暗流涌动守鸦人的说书人视图不变。
    wake: room.night?.wake
      ? {
          seat: room.night.wake.seat, role: room.night.wake.role, deadline: room.night.wake.deadline,
          ...(room.night.wake.optional ? { optional: true } : {}),
          ...(room.night.wake.exclude?.length ? { exclude: [...room.night.wake.exclude] } : {})
        }
      : null,
    waiting: room.phase === 'night' && !room.night
      ? room.seats.filter(s => hasAbility(s) && s.occupantType === 'human' && !s.nightDone).map(s => s.index)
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
          target: draft.target ?? null,
          ...(draft.twin != null ? { twin: draft.twin } : {}),
          ...(draft.grandchild != null ? { grandchild: draft.grandchild } : {}),
          ...(draft.lunaticDemon ? { lunaticDemon: draft.lunaticDemon, lunaticMinions: draft.lunaticMinions ?? [],
            lunaticBluffs: draft.lunaticBluffs ?? [] } : {})
        }
      : null,
    setupSummary: room.setupSummary || null,
    llm: room.llm || null,
    log: (room.stLog || []).slice(-40),
    ...(isTb(room) ? {} : {
      edition: editionOf(room).stView?.(room) || null,
      reminders: grimoireReminders(room),
      queue: room.decisionQueue?.length || 0
    })
  };
}

export function buildNightPromptForRole(appRole, day, alive, nightDone, isStoryteller, resolving = false) {
  if (isStoryteller) {
    return resolving
      ? '【说书人】点右侧按钮可直接采纳 AI 建议；想改判时再展开下方控制台逐条调整。'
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
  const rName = roleDef(appRole)?.name || '旅人';
  return `【${rName}】今夜无需手动选人，请点击右侧「确认闭眼」以同步推进到黎明。`;
}

/** 夜里被单独唤醒的玩家看到的提示（例如死在今夜的守鸦人）。 */
export function wakePrompt(room, wake) {
  return editionOf(room).wakePrompt?.(wake) || `【${roleName(wake.role)}】你被唤醒了：请在倒计时结束前点击圆桌上的 ${wake.count} 名玩家。`;
}

/** 下发给客户端的日志只保留展示字段（私聊日志内部记着收发双方的令牌，绝不能外发）。 */
export function publicLogFields(l) {
  return {
    id: l.id, day: l.day, phase: l.phase, text: l.text, kind: l.kind, cue: l.cue, seat: l.seat,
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
    // 暗流涌动之外的剧本：黎明前本人看到的是入夜时的自己（见 frozenSelfOf）。
    const frozen = i === mySeat && !revealAll ? frozenSelfOf(room, i) : null;
    const self = frozen || (!revealAll && i === mySeat && editionOf(room).selfIdentity?.(room, i));
    const shownKey = revealAll ? s.role : i === mySeat ? (self ? self.role : getApparentRole(s)) : null;
    const roleMeta = shownKey ? roleDef(shownKey) : null;
    const roleName = revealAll && roleMeta
      ? getTrueRoleDisplayName(s, room)
      : (roleMeta ? roleMeta.name : null);

    return {
      index: i,
      name: s.name,
      occupantType: s.occupantType,
      isHostSeat: Boolean(s.playerToken && s.playerToken === room.hostToken),
      isMe: i === mySeat,
      ready: s.ready,
      alive: isStoryteller ? s.alive : frozenAlive ? frozenAlive[i] : (editionOf(room).apparentAlive?.(room, i) ?? s.alive),
      ghostVote: isStoryteller ? s.ghostVote : room.night?.seatAtStart?.[i]?.ghostVote ?? s.ghostVote,
      // 夜里谁还在"行动中"会暴露谁有夜间目标（恶魔、投毒者、占卜师……），只有说书人和本人能看到。
      nightDone: isStoryteller || i === mySeat ? frozen?.nightDone ?? s.nightDone
        : room.phase === 'night' || editionOf(room).privateNightDone ? null : s.nightDone,
      dayEndReady: s.dayEndReady,
      slayerUsed: Boolean(s.slayerUsed),
      masterSeat: (i === mySeat || isStoryteller) ? masterOf(room, i) : null,
      role: shownKey,
      roleName,
      roleTeam: roleMeta ? roleMeta.teamName : null,
      roleDesc: roleMeta ? roleMeta.ability : null,
      roleSymbol: roleMeta ? roleMeta.icon : null,
      roleAlign: roleMeta ? (self ? self.align : alignOf(room, i)) : null,
      nightTargets: (i === mySeat || isStoryteller) ? frozen?.nightTargets ?? s.nightTargets : [],
      // 梦殒春宵：获得的能力（哲学家）、夜里选的角色、死后保留能力，只给说书人看（本人的在 viewer 里）。
      ...(isStoryteller && s.ability ? { ability: s.ability } : {}),
      ...(isStoryteller && s.nightChars?.length ? { nightChars: [...s.nightChars] } : {}),
      ...(isStoryteller && s.keepsAbility ? { keepsAbility: true } : {})
    };
  });

  const logs = room.logs.filter(l => {
    if (l.kind === 'private') {
      return isStoryteller || l.seat === mySeat;
    }
    if (l.kind === 'whisper') {
      if (isStoryteller) return true;
      // 只按令牌：座位换了主人（大厅换座、离开后别人入座、下一局换座）不会把前任的私聊带给新的人。
      // 对局中途接管 AI 座位时，本局与该座位有关的私聊由 takeOverSeat 改到接管者的令牌上。
      return Boolean(viewerToken && (l.fromToken === viewerToken || l.toToken === viewerToken));
    }
    return true;
  }).map(publicLogFields);

  let myNightNeed = 0;
  let myNightPrompt = '';
  const resolving = Boolean(room.night);
  const w = room.night?.wake;
  const myWake = w && !isStoryteller && mySeat !== -1 && w.seat === mySeat ? { role: w.role, count: w.count, deadline: w.deadline } : null;
  if (room.phase === 'night') {
    if (isStoryteller) {
      myNightPrompt = buildNightPromptForRole(null, room.day, true, false, true, resolving);
    } else if (mySeat !== -1) {
      const me = room.seats[mySeat];
      const appRole = editionOf(room).selfIdentity?.(room, mySeat)?.role ?? getApparentRole(me);
      myNightNeed = me.alive && !resolving ? getNightRequiredCount(appRole, room.day) : 0;
      myNightPrompt = myWake ? wakePrompt(room, myWake) : buildNightPromptForRole(appRole, room.day, me.alive, me.nightDone, false, resolving);
    }
  }

  const extras = isStoryteller ? null : editionViewerExtras(room, mySeat);
  return {
    code: room.code,
    ...(isTb(room) ? {} : { edition: { id: editionOf(room).id, name: editionOf(room).name } }),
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
          bluffs: room.bluffs || [],
          ...(isTb(room) ? {} : { reminders: grimoireReminders(room) })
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
      wake: myWake,
      joinPending: Boolean(viewerToken && mySeat === -1 && (room.joinRequests || []).some(r => r.token === viewerToken)),
      nightPending: room.phase === 'night' && !room.night ? nightPendingCount(room, isStoryteller) : 0,
      receivedInfo: room.phase === 'end' && mySeat !== -1 ? (room.ledger || []).some(e => e.t === 'info' && e.seat === mySeat) : null,
      watchOnly: Boolean(viewerToken && !isStoryteller && room.phase !== 'end' && (room.grimoireSeen || []).includes(viewerToken)),
      ...(extras || {})
    }
  };
}
