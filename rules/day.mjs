// 白天：猎手开枪、提名、投票、处决与推进阶段。

import { clockNow } from '../core/clock.mjs';
import { checkScarletWomanTakeover } from '../editions/tb/night.mjs';
import { flushDayDecisions, instantRuling } from './decision.mjs';
import { recordForecast } from './history.mjs';
import { addLog } from './log.mjs';
import { onSeatDeath, setupNight } from './night.mjs';
import { miscChance } from './random.mjs';
import { editionById, editionOf, roleAlign, roleName, roleTeam, scriptRoles } from './registry.mjs';
import { masterOf } from './reminders.mjs';
import { findSeatByToken, isStorytellerToken } from './room.mjs';
import { alignOf, apparentAlive, getApparentRole } from './seats.mjs';
import { startGameState } from './setup.mjs';
import { isHealthy } from './status.mjs';
import { checkWin } from './win.mjs';

export function slayerShotState(room, { playerToken, targetSeat }) {
  // 公开开枪（含伪装开枪）只在剧本里有猎手时存在；梦殒春宵等没有猎手的剧本直接拒绝。
  if (!scriptRoles(room).slayer) throw new Error('本剧本没有【猎手】，不能公开开枪');
  if (room.phase !== 'day') {
    throw new Error('只有在白天自由讨论阶段才能公开声称发动【猎手】开枪');
  }
  const idx = findSeatByToken(room, playerToken);
  if (idx === -1) throw new Error('你尚未入座');
  const me = room.seats[idx];
  if (!me.alive) throw new Error('亡灵无法发动公开开枪技能');

  if (me.slayerUsed) {
    throw new Error('每名玩家每局只能发动一次公开【猎手】开枪（含伪装开枪）');
  }

  const N = room.seats.length;
  const tIdx = Number(targetSeat);
  if (!Number.isInteger(tIdx) || tIdx < 0 || tIdx >= N) {
    throw new Error('请选择有效的射击目标');
  }
  const target = room.seats[tIdx];
  // 官方规则：猎手可以选择任意玩家；选中已死的玩家时无事发生，能力照样用掉。

  me.slayerUsed = true;
  const appRole = getApparentRole(me);
  const realShot = isHealthy(room, idx) && me.role === 'slayer';
  let hitDemon = realShot && target.alive && roleTeam(target.role) === 'demon';
  if (realShot && target.alive && target.role === 'recluse' && isHealthy(room, tIdx)) {
    hitDemon = instantRuling(room, 'recluseSlayer', `第 ${room.day} 天 · 猎手 ${idx + 1}号射击陌客 ${tIdx + 1}号：陌客是否登记为恶魔`, [
      { key: 'yes', label: '登记为恶魔，陌客中箭死亡', kills: [tIdx] },
      { key: 'no', label: '不登记，无事发生', publicEvidence: [{ k: 'slayer_miss', x: tIdx }] }
    ]);
  }

  if (hitDemon) {
    me.slayerHit = true;
    const aliveBefore = room.seats.filter(s => s.alive).length;
    target.alive = false;
    room.ledger.push({ t: 'death', day: room.day, seat: tIdx, cause: 'slayer' });
    onSeatDeath(room, tIdx, 'slayer', idx);
    addLog(
      room,
      `🏹 【猎手神威】${idx + 1} 号「${me.name}」公开亮出【猎手】身份，一箭射向 ${tIdx + 1} 号「${target.name}」——${tIdx + 1} 号当场倒地死亡！`,
      { cue: 'slayer' }
    );
    checkScarletWomanTakeover(room, aliveBefore);
    checkWin(room);
  } else {
    if (appRole !== 'slayer') {
      addLog(
        room,
        `🎭 你假装【猎手】向 ${tIdx + 1} 号「${target.name}」开了一枪（公屏表现为无事发生，可用于伪装身份或混淆视听）。`,
        { seat: idx }
      );
    }
    addLog(
      room,
      `🏹 ${idx + 1} 号「${me.name}」公开声称发动【猎手】向 ${tIdx + 1} 号「${target.name}」开枪——但无事发生。`,
      { cue: 'slayer' }
    );
    room.ledger.push({ t: 'slayer_miss', day: room.day, shooter: idx, x: tIdx });
  }
  room.updatedAt = clockNow();
}

export function nominateState(room, { playerToken, targetSeat }) {
  if (room.phase !== 'day') {
    throw new Error('只有在白天讨论阶段才能发起提名');
  }
  const idx = findSeatByToken(room, playerToken);
  const isSt = isStorytellerToken(room, playerToken);
  if (idx === -1 && !isSt) throw new Error('你尚未入座');

  if (!isSt) {
    if (!apparentAlive(room, idx)) {
      throw new Error('亡灵可以发言和举手投票，但不能发起提名');
    }
    if (room.nominators.includes(idx)) {
      throw new Error('你今天已经发起过一次提名了');
    }
  }
  const N = room.seats.length;
  if (typeof targetSeat !== 'number' || targetSeat < 0 || targetSeat >= N) {
    throw new Error('请选择有效的被提名座位');
  }
  const target = room.seats[targetSeat];
  if (!target.alive && !editionOf(room).allowDeadNominees) {
    throw new Error('只能提名当前存活的玩家');
  }
  if (room.nominated.includes(targetSeat)) {
    throw new Error('该玩家今天已经被提名过了');
  }

  if (!isSt) room.nominators.push(idx);
  room.nominated.push(targetSeat);
  room.ledger.push({ t: 'nom', day: room.day, from: isSt ? -1 : idx, x: targetSeat, at: clockNow() });
  // 剧本的提名钩子（女巫的诅咒）：返回 true 表示对局已结束。
  if (!isSt && editionOf(room).onNominate?.(room, idx, targetSeat)) return;

  const targetAppRole = getApparentRole(target);
  // 说书人代为发起的提名不是玩家的提名，不消耗贞洁者的能力。
  if (!isSt && targetAppRole === 'virgin' && !target.virginUsed) {
    target.virginUsed = true;
    if (idx !== -1 && target.role === 'virgin' && isHealthy(room, targetSeat)) {
      const nominator = room.seats[idx];
      let nomIsTownsfolk = roleTeam(nominator.role) === 'townsfolk';
      if (nominator.role === 'spy' && isHealthy(room, idx)) {
        nomIsTownsfolk = instantRuling(room, 'spyVirgin', `第 ${room.day} 天 · 间谍 ${idx + 1}号提名贞洁者：间谍是否登记为镇民`, [
          { key: 'yes', label: '登记为镇民，间谍被当场处决', kills: [idx], publicEvidence: [{ k: 'virgin', n: idx }] },
          { key: 'no', label: '不登记，进入正常投票' }
        ]);
      }
      if (nomIsTownsfolk) {
        nominator.alive = false;
        room.lastExecutedSeat = idx;
        room.ledger.push({ t: 'virgin', day: room.day, n: idx }, { t: 'death', day: room.day, seat: idx, cause: 'virgin' });
        onSeatDeath(room, idx, 'virgin', targetSeat);
        addLog(
          room,
          `⚜ 【贞洁者】${idx + 1} 号「${nominator.name}」提名了 ${targetSeat + 1} 号「${target.name}」，${idx + 1} 号立刻被处决！`,
          { cue: 'virgin' }
        );
        if (checkWin(room)) return;
        room.day += 1;
        room.phase = 'night';
        room.onTheBlock = null;
        room.nominated = [];
        room.nominators = [];
        room.voteState = null;
        addLog(room, `═══ 贞洁者处决已完成，今日白天立即结束，第 ${room.day} 夜降临 ═══`);
        setupNight(room);
        room.updatedAt = clockNow();
        return;
      }
    }
  }

  room.phase = 'vote';
  room.voteState = {
    from: isSt ? -1 : idx,
    target: targetSeat,
    votes: {}
  };
  room.pendingBotVotes = null;

  const aliveCount = room.seats.filter((s, i) => apparentAlive(room, i)).length;
  const need = Math.ceil(aliveCount / 2);
  const blockNeed = room.onTheBlock ? Math.max(need, room.onTheBlock.votes + 1) : need;

  const nominatorLabel = isSt
    ? `📖 说书人「${room.storyteller.name}」`
    : `${idx + 1} 号「${room.seats[idx].name}」`;

  addLog(
    room,
    `⚖ ${nominatorLabel}提名处决 ${targetSeat + 1} 号「${target.name}」！请全体玩家表决（上处决台需至少 ${blockNeed} 票）。`
  );

  room.seats.forEach((s, i) => {
    if (s.occupantType !== 'bot') return;
    const alive = apparentAlive(room, i);
    if (!alive && !s.ghostVote) {
      room.voteState.votes[i] = false;
      return;
    }
    const isEvil = alignOf(room, i) === 'evil';
    const targetEvil = alignOf(room, targetSeat) === 'evil';
    let p = isEvil ? (targetEvil ? 0.12 : 0.82) : 0.52;
    if (!alive) p *= 0.5;
    room.voteState.votes[i] = miscChance(p);
  });

  // AI 补位的管家：主人已经弃票就弃票；主人是还没表决的真人时，先记下意向，等主人表决后再落票
  // （主人赞成才按意向投，否则弃票）。意向记在 room.pendingBotVotes，不放进 voteState：voteState 对所有人可见，
  // 圆桌上这一格显示"思考中…"，不会提前暴露谁是管家。随机数的消耗次数与顺序不变。
  room.seats.forEach((s, i) => {
    const master = masterOf(room, i);
    if (s.occupantType === 'bot' && s.alive && getApparentRole(s) === 'butler' && master != null) {
      const mv = room.voteState.votes[master];
      if (mv === false) {
        room.voteState.votes[i] = false;
      } else if (typeof mv !== 'boolean') {
        (room.pendingBotVotes ||= {})[i] = Boolean(room.voteState.votes[i]);
        delete room.voteState.votes[i];
      }
    }
  });

  room.updatedAt = clockNow();
  checkVoteComplete(room);
}

/** 主人表决之后落下 AI 管家的待定票（主人也是待定的管家时一并收敛）。 */
function settlePendingBotVotes(room) {
  const pend = room.pendingBotVotes;
  const votes = room.voteState?.votes;
  if (!pend || !votes) return;
  for (let moved = true; moved;) {
    moved = false;
    for (const k of Object.keys(pend)) {
      const mv = votes[masterOf(room, Number(k))];
      if (typeof mv !== 'boolean') continue;
      votes[k] = mv ? pend[k] : false;
      delete pend[k];
      moved = true;
    }
  }
  if (!Object.keys(pend).length) room.pendingBotVotes = null;
}

export function castVoteState(room, { playerToken, yes }) {
  if (room.phase !== 'vote' || !room.voteState) {
    throw new Error('当前不在投票阶段');
  }
  const idx = findSeatByToken(room, playerToken);
  if (idx === -1) throw new Error('你尚未入座');
  const me = room.seats[idx];
  // 网页上大家是同时表决的；允许改票会让主人"先举后放"绕过管家限制，所以每人只能表决一次（对应线下按顺序数手）。
  if (typeof room.voteState.votes[idx] === 'boolean') throw new Error('你已经表决过了');
  if (!apparentAlive(room, idx) && !me.ghostVote && yes) {
    throw new Error('你的亡灵票已耗尽，无法再投赞成票');
  }

  // 管家的限制是自愿遵守的能力：死去的管家失去能力，可以自由使用亡灵票。
  const master = masterOf(room, idx);
  if (yes && me.alive && getApparentRole(me) === 'butler' && master != null) {
    const masterVote = room.voteState.votes[master];
    if (masterVote !== true) {
      throw new Error(`【管家规则】只有你的主人（${master + 1}号「${room.seats[master]?.name}」）已举手赞成时，你才能投赞成票！`);
    }
  }

  room.voteState.votes[idx] = !!yes;
  addLog(
    room,
    `${idx + 1} 号「${me.name}」已表决：${yes ? '【举手赞成】' : '【弃票】'}。`
  );
  room.updatedAt = clockNow();
  checkVoteComplete(room);
}

export function checkVoteComplete(room) {
  if (room.phase !== 'vote' || !room.voteState) return;
  const allVoted = room.seats.every((s, i) => {
    if (s.occupantType !== 'human') return true;
    if (!apparentAlive(room, i) && !s.ghostVote) {
      room.voteState.votes[i] = false;
      return true;
    }
    return typeof room.voteState.votes[i] === 'boolean';
  });
  settlePendingBotVotes(room);
  if (allVoted) {
    finishVote(room);
  }
}

export function finishVote(room) {
  if (room.phase !== 'vote' || !room.voteState) return;
  const { target, votes } = room.voteState;
  // 强制提前结算时主人还没表决：待定的 AI 管家一律弃票（主人没有举手）。
  settlePendingBotVotes(room);
  for (const k of Object.keys(room.pendingBotVotes || {})) votes[k] = false;
  room.pendingBotVotes = null;
  const targetSeat = room.seats[target];
  const voters = [];

  room.seats.forEach((s, i) => {
    if (votes[i]) {
      if (!apparentAlive(room, i) && s.ghostVote) {
        s.ghostVote = false;
      }
      voters.push(i);
    }
  });

  const aliveCount = room.seats.filter((s, i) => apparentAlive(room, i)).length;
  const need = Math.ceil(aliveCount / 2);
  const yesCount = voters.length;
  const voterNames = voters.map(i => `${i + 1}号`).join('、') || '无人';

  addLog(
    room,
    `📊 对 ${target + 1} 号「${targetSeat.name}」的投票结束：共 ${yesCount} 票赞成（门槛 ${need} 票，举手：${voterNames}）。`
  );
  room.ledger.push({ t: 'vote', day: room.day, x: target, yes: yesCount, alive: aliveCount, voters });
  editionOf(room).onVotesDone?.(room, target, voters);

  if (yesCount >= need) {
    if (!room.onTheBlock || yesCount > room.onTheBlock.votes) {
      room.onTheBlock = { seat: target, votes: yesCount, tied: false };
      addLog(
        room,
        `🔔 ${target + 1} 号「${targetSeat.name}」（${yesCount} 票）站上了处决台！若白天结束前无人获得更高票数，将被处决。`
      );
    } else if (yesCount === room.onTheBlock.votes) {
      room.onTheBlock = { seat: null, votes: yesCount, tied: true };
      addLog(room, `⚖ 出现最高票平票（${yesCount} 票），处决台暂时无人将被处决！`);
    } else {
      addLog(room, `票数未超过当前处决台最高票（${room.onTheBlock.votes} 票），处决台人选不变。`);
    }
  } else {
    addLog(room, `赞成票未达 ${need} 票门槛，${target + 1} 号「${targetSeat.name}」安全。`);
  }

  room.phase = 'day';
  room.voteState = null;
  room.updatedAt = clockNow();
}

// force 只对房主和说书人有效（v1 里任何在座玩家带上 force 都能直接结束白天或投票）；其他人带 force 等同于普通的"提议结束白天"。
// ───────────────────────── 剧本、白天能力、疯狂 ─────────────────────────

/** 大厅里切换剧本（房主或说书人）。 */
export function setEditionState(room, { playerToken, edition }) {
  if (room.phase !== 'lobby' && room.phase !== 'end') throw new Error('只有在大厅或终局后可以切换剧本');
  if (room.hostToken !== playerToken && !isStorytellerToken(room, playerToken)) throw new Error('仅房主或说书人可以切换剧本');
  const ed = editionById(edition);
  if (ed.id !== edition) throw new Error('未知的剧本');
  if (ed.preview) throw new Error('该剧本尚未开放');
  if (room.edition === ed.id) return;
  room.edition = ed.id;
  addLog(room, `📜 剧本切换为《${ed.name}》。`);
  room.updatedAt = clockNow();
}

/** 白天能力（博学者拜访、艺术家提问、杂耍艺人猜测、呆瓜选人……），由剧本的 dayAbilities 处理。 */
export function dayAbilityState(room, { playerToken, ability, ...payload }) {
  // 公开的即时选择（黄昏被处决的呆瓜）可以在入夜后、夜晚结算前做出。
  const anyPhase = editionOf(room).anyPhaseAbilities?.has(ability);
  if (room.phase !== 'day' && !(anyPhase && room.phase === 'night')) throw new Error('只有在白天才能使用这个能力');
  const idx = findSeatByToken(room, playerToken);
  if (idx === -1) throw new Error('你尚未入座');
  const h = editionOf(room).dayAbilities?.[ability];
  if (!h) throw new Error('本剧本没有这个白天能力');
  h(room, idx, payload);
  room.updatedAt = clockNow();
}

/**
 * 公开声明身份（有疯狂角色的剧本）：出现在公屏；局势推理照旧不采纳。任何人都能用，所以"用了这个按钮"本身不说明谁疯狂。
 */
export function declareState(room, { playerToken, role }) {
  if (!editionOf(room).madness) throw new Error('本剧本没有疯狂机制');
  if (room.phase !== 'day' && room.phase !== 'vote') throw new Error('只有在白天可以公开声明');
  const idx = findSeatByToken(room, playerToken);
  if (idx === -1) throw new Error('你尚未入座');
  const r = String(role || '');
  if (!scriptRoles(room)[r]) throw new Error('请选择一个本剧本的角色');
  room.ledger.push({ t: 'declare', day: room.day, seat: idx, role: r });
  addLog(room, `📣 ${idx + 1} 号「${room.seats[idx].name}」公开声明：我是【${roleName(r)}】。`);
  room.updatedAt = clockNow();
}

/** 举报疯狂：只有说书人（或 AI）看得到；举报者只收到一条中性回执，不透露对方是否被要求疯狂。 */
export function reportState(room, { playerToken, targetSeat }) {
  if (!editionOf(room).madness) throw new Error('本剧本没有疯狂机制');
  if (room.phase !== 'day' && room.phase !== 'vote') throw new Error('只有在白天可以举报');
  const idx = findSeatByToken(room, playerToken);
  if (idx === -1) throw new Error('你尚未入座');
  const t = Number(targetSeat);
  if (!Number.isInteger(t) || !room.seats[t] || t === idx) throw new Error('请选择一名其他玩家');
  room.ledger.push({ t: 'report', day: room.day, by: idx, x: t });
  addLog(room, `📮 你的举报已送达说书人（${t + 1} 号）。说书人不会公开处理结果。`, { seat: idx });
  editionOf(room).onReport?.(room, idx, t);
  room.updatedAt = clockNow();
}

export function advanceDayState(room, { playerToken }) {
  const idx = findSeatByToken(room, playerToken);
  const isSt = isStorytellerToken(room, playerToken);
  const isHost = room.hostToken === playerToken || isSt;
  if (idx === -1 && !isSt && !isHost) throw new Error('你尚未入座');

  if (room.phase === 'end') {
    return startGameState(room, { playerToken });
  }

  if (room.phase === 'vote') {
    if (isHost) {
      finishVote(room);
      return;
    }
    throw new Error('请先完成当前投票');
  }

  if (room.phase === 'setup') throw new Error('说书人正在分配身份，请稍候');
  if (room.phase === 'night') throw new Error(room.night ? '说书人正在结算夜晚，请稍候' : '请等待所有玩家完成夜间行动');
  if (room.phase !== 'day') {
    throw new Error('当前阶段无法直接结束白天');
  }

  if (idx !== -1) {
    room.seats[idx].dayEndReady = true;
  }

  const livingHumans = room.seats.filter(p => p.alive && p.occupantType === 'human');

  if (!isHost && livingHumans.some(p => !p.dayEndReady)) {
    const readyNum = livingHumans.filter(p => p.dayEndReady).length;
    const s = room.seats[idx];
    addLog(room, `${idx + 1} 号「${s.name}」提议结束白天进入夜晚（已确认 ${readyNum}/${livingHumans.length}，房主或说书人可直接推进）。`);
    room.updatedAt = clockNow();
    return;
  }

  endDay(room);
}

/**
 * 黄昏：处理白天剩下的私下请求，处决处决台上的人（或说书人按违反疯狂处决的人），判定胜负，然后入夜。
 * 房主/说书人推进白天、真人说书人按违反疯狂处决时调用。
 */
export function endDay(room) {
  // 白天还没处理的私下请求（博学者、艺术家……）在黄昏前按推荐处理掉；还没选人的呆瓜由 AI 代选。
  flushDayDecisions(room);
  editionOf(room).beforeDusk?.(room);
  if (room.phase === 'end') return;
  if (room.onTheBlock && room.onTheBlock.seat != null && !room.onTheBlock.tied) {
    const aliveBefore = room.seats.filter(s => s.alive).length;
    const block = room.onTheBlock;
    const execIdx = block.seat;
    const execSeat = room.seats[execIdx];
    const wasAlive = execSeat.alive;
    const outcome = editionOf(room).resolveExecution?.(room, execIdx) ?? { died: true };
    room.lastExecutedSeat = execIdx;
    if (!outcome.died) {
      room.ledger.push({ t: 'execution', day: room.day, seat: execIdx, died: false });
      // 假死对外仍按死亡公告，不公开免死来源。
      const result = outcome.feigned ? '被正式处决' : '被处决但未死亡';
      addLog(room, `⚔ 黄昏钟声敲响，处决台上的 ${execIdx + 1} 号「${execSeat.name}」${result}！`, { cue: 'execute' });
    } else {
      execSeat.alive = false;
      room.ledger.push({ t: 'death', day: room.day, seat: execIdx, cause: 'exec', ...(block.mad ? { mad: true } : {}) });
      if (wasAlive) onSeatDeath(room, execIdx, 'exec');
      editionOf(room).onExecute?.(room, execIdx);
      if (block.mad) {
        if (block.replaced != null) addLog(room, `⚖ 每天最多处决一人：处决台上的 ${block.replaced + 1} 号「${room.seats[block.replaced].name}」今天不再被处决。`);
        addLog(room, `⚔ 说书人宣布：${execIdx + 1} 号「${execSeat.name}」没有做到"疯狂"，被处决（算作今天的处决）！`, { cue: 'execute' });
      } else {
        addLog(room, `⚔ 黄昏钟声敲响，处决台上的 ${execIdx + 1} 号「${execSeat.name}」被正式处决！`, { cue: 'execute' });
      }

      if (execSeat.role === 'saint' && isHealthy(room, execIdx)) {
        addLog(room, `✟ 【圣徒殉道】被处决的 ${execIdx + 1} 号「${execSeat.name}」是善良的【圣徒】！圣徒蒙冤陨落，邪恶阵营立即获胜！`, { cue: 'saint' });
        room.winner = '邪恶阵营获胜（圣徒死于处决）';
        checkWin(room);
        return;
      }

      if (execSeat.role === 'imp') {
        checkScarletWomanTakeover(room, aliveBefore);
      }
      editionOf(room).afterExecute?.(room, execIdx);
    }
    if (room.phase === 'end') return;
  } else {
    room.lastExecutedSeat = null;
    addLog(room, `🌙 黄昏降临，今天小镇无人被处决。`);

    editionOf(room).onDusk?.(room, { executed: false });
    const aliveNow = room.seats.filter(s => s.alive);
    if (aliveNow.length === 3) {
      const healthyMayor = aliveNow.find(s => s.role === 'mayor' && isHealthy(room, s.index));
      if (healthyMayor) {
        addLog(
          room,
          `♛ 【镇长和平胜利】黄昏时场上恰好 3 人存活且今日无人被处决，存活的【镇长】${healthyMayor.index + 1} 号「${healthyMayor.name}」带领善良阵营直接获胜！`,
          { cue: 'mayor' }
        );
        room.winner = '善良阵营获胜（镇长和平胜利）';
        checkWin(room);
        return;
      }
    }
  }

  // 处决已结算（包括无人被处决和处决未死亡），由剧本先处理当日的特殊胜负。
  editionOf(room).afterDusk?.(room);
  if (checkWin(room)) {
    return;
  }
  recordForecast(room, 'dusk');

  room.day += 1;
  room.phase = 'night';
  room.onTheBlock = null;
  room.nominated = [];
  room.nominators = [];
  addLog(room, `═══ 第 ${room.day} 夜降临，所有旅人请闭上眼睛 ═══`);
  setupNight(room);
  room.updatedAt = clockNow();
}
