// 白天：猎手开枪、提名、投票、处决与推进阶段。

import { clockNow } from '../core/clock.mjs';
import { checkScarletWomanTakeover } from '../editions/tb/night.mjs';
import { instantRuling } from './decision.mjs';
import { recordForecast } from './history.mjs';
import { addLog } from './log.mjs';
import { setupNight } from './night.mjs';
import { miscChance } from './random.mjs';
import { roleAlign, roleTeam } from './registry.mjs';
import { masterOf } from './reminders.mjs';
import { findSeatByToken, isStorytellerToken } from './room.mjs';
import { alignOf, getApparentRole } from './seats.mjs';
import { startGameState } from './setup.mjs';
import { isHealthy } from './status.mjs';
import { checkWin } from './win.mjs';

export function slayerShotState(room, { playerToken, targetSeat }) {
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
    const me = room.seats[idx];
    if (!me.alive) {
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
  if (!target.alive) {
    throw new Error('只能提名当前存活的玩家');
  }
  if (room.nominated.includes(targetSeat)) {
    throw new Error('该玩家今天已经被提名过了');
  }

  if (!isSt) room.nominators.push(idx);
  room.nominated.push(targetSeat);
  room.ledger.push({ t: 'nom', day: room.day, from: isSt ? -1 : idx, x: targetSeat, at: clockNow() });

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

  const aliveCount = room.seats.filter(s => s.alive).length;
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
    if (!s.alive && !s.ghostVote) {
      room.voteState.votes[i] = false;
      return;
    }
    const isEvil = alignOf(room, i) === 'evil';
    const targetEvil = alignOf(room, targetSeat) === 'evil';
    let p = isEvil ? (targetEvil ? 0.12 : 0.82) : 0.52;
    if (!s.alive) p *= 0.5;
    room.voteState.votes[i] = miscChance(p);
  });

  room.seats.forEach((s, i) => {
    const master = masterOf(room, i);
    if (s.occupantType === 'bot' && s.alive && getApparentRole(s) === 'butler' && master != null) {
      if (room.voteState.votes[master] === false) {
        room.voteState.votes[i] = false;
      }
    }
  });

  room.updatedAt = clockNow();
  checkVoteComplete(room);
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
  if (!me.alive && !me.ghostVote && yes) {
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
    if (!s.alive && !s.ghostVote) {
      room.voteState.votes[i] = false;
      return true;
    }
    return typeof room.voteState.votes[i] === 'boolean';
  });
  if (allVoted) {
    finishVote(room);
  }
}

export function finishVote(room) {
  if (room.phase !== 'vote' || !room.voteState) return;
  const { target, votes } = room.voteState;
  const targetSeat = room.seats[target];
  const voters = [];

  room.seats.forEach((s, i) => {
    if (votes[i]) {
      if (!s.alive && s.ghostVote) {
        s.ghostVote = false;
      }
      voters.push(i);
    }
  });

  const aliveCount = room.seats.filter(s => s.alive).length;
  const need = Math.ceil(aliveCount / 2);
  const yesCount = voters.length;
  const voterNames = voters.map(i => `${i + 1}号`).join('、') || '无人';

  addLog(
    room,
    `📊 对 ${target + 1} 号「${targetSeat.name}」的投票结束：共 ${yesCount} 票赞成（门槛 ${need} 票，举手：${voterNames}）。`
  );
  room.ledger.push({ t: 'vote', day: room.day, x: target, yes: yesCount, alive: aliveCount, voters });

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

  if (room.onTheBlock && room.onTheBlock.seat != null && !room.onTheBlock.tied) {
    const aliveBefore = room.seats.filter(s => s.alive).length;
    const execIdx = room.onTheBlock.seat;
    const execSeat = room.seats[execIdx];
    execSeat.alive = false;
    room.lastExecutedSeat = execIdx;
    room.ledger.push({ t: 'death', day: room.day, seat: execIdx, cause: 'exec' });
    addLog(room, `⚔ 黄昏钟声敲响，处决台上的 ${execIdx + 1} 号「${execSeat.name}」被正式处决！`, { cue: 'execute' });

    if (execSeat.role === 'saint' && isHealthy(room, execIdx)) {
      addLog(room, `✟ 【圣徒殉道】被处决的 ${execIdx + 1} 号「${execSeat.name}」是善良的【圣徒】！圣徒蒙冤陨落，邪恶阵营立即获胜！`, { cue: 'saint' });
      room.winner = '邪恶阵营获胜（圣徒死于处决）';
      checkWin(room);
      return;
    }

    if (execSeat.role === 'imp') {
      checkScarletWomanTakeover(room, aliveBefore);
    }
  } else {
    room.lastExecutedSeat = null;
    addLog(room, `🌙 黄昏降临，今天小镇无人被处决。`);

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
