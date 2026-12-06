// 公屏聊天与私聊（含 AI 补位玩家的回复）。

import { miscRand, pick } from '../core/random.mjs';
import { addLog } from './log.mjs';
import { findSeatByToken, isStorytellerToken } from './room.mjs';
import { roleDef } from './registry.mjs';
import { alignOf, getApparentRole } from './seats.mjs';

export function sendChatState(room, { playerToken, text, senderName }) {
  const clean = String(text || '').trim().slice(0, 160);
  if (!clean) return;
  const idx = findSeatByToken(room, playerToken);
  const isSt = isStorytellerToken(room, playerToken);
  const label = isSt
    ? `📖 说书人 · ${room.storyteller.name}`
    : idx !== -1
    ? `${idx + 1}号 ${room.seats[idx].name}${!room.seats[idx].alive && room.phase !== 'lobby' ? '(亡灵)' : ''}`
    : (senderName || '旁观旅人').slice(0, 16);

  addLog(room, clean, {
    kind: 'chat',
    seat: idx !== -1 ? idx : null,
    senderName: label
  });
}

export function sendWhisperState(room, { playerToken, target, text }) {
  const clean = String(text || '').trim().slice(0, 160);
  if (!clean) return;
  const fromSeat = findSeatByToken(room, playerToken);
  const fromSt = isStorytellerToken(room, playerToken);
  if (fromSeat === -1 && !fromSt) {
    throw new Error('请先入座玩家席位或说书人席位后再发送私聊');
  }

  const senderLabel = fromSt
    ? `📖 说书人(${room.storyteller.name})`
    : `${fromSeat + 1}号 ${room.seats[fromSeat].name}`;

  if (target === 'storyteller') {
    if (fromSt) throw new Error('不能给自己发送私聊');
    const stLabel = room.storyteller ? `📖 说书人(${room.storyteller.name})` : '📖 自动说书人';
    const stToken = room.storyteller?.playerToken || null;
    addLog(room, clean, {
      kind: 'whisper',
      fromSeat: fromSeat,
      toSeat: 'storyteller',
      fromToken: playerToken,
      toToken: stToken,
      senderName: `${senderLabel} 🤫 ${stLabel}`
    });
    if (!room.storyteller) {
      addLog(
        room,
        `收到你的私信。当前房间无真人入座说书人席，由自动说书人主持（第 ${room.day || 0} 天 · ${room.phase}）。如需真人执掌魔典，可点击圆桌上方的「入座说书人席」。`,
        {
          kind: 'whisper',
          fromSeat: 'storyteller',
          toSeat: fromSeat,
          fromToken: null,
          toToken: playerToken,
          senderName: `📖 自动说书人 🤫 ${senderLabel}`
        }
      );
    }
    return;
  }

  const N = room.seats.length;
  const toSeat = Number(target);
  if (!Number.isInteger(toSeat) || toSeat < 0 || toSeat >= N) {
    throw new Error('请选择有效的私聊对象');
  }
  if (!fromSt && toSeat === fromSeat) {
    throw new Error('不能给自己发送私聊');
  }

  const dest = room.seats[toSeat];
  const destLabel = `${toSeat + 1}号 ${dest.name}`;
  addLog(room, clean, {
    kind: 'whisper',
    fromSeat: fromSt ? 'storyteller' : fromSeat,
    toSeat: toSeat,
    fromToken: playerToken,
    toToken: dest.playerToken || null,
    senderName: `${senderLabel} 🤫 ${destLabel}`
  });

  if (dest.occupantType === 'bot') {
    const botReplies = room.phase === 'lobby'
      ? [
          `你好！我是 ${toSeat + 1} 号 AI 补位玩家「${dest.name}」，开局后我们可以随时私聊交换线索。`,
          `收到悄悄话！等钟声敲响后，欢迎随时找我对身份。`
        ]
      : alignOf(room, toSeat) === 'evil'
      ? [
          `嘘……我其实是善良阵营的（【${room.bluffs?.[0] || '士兵'}】），这轮我们可以合作保一下彼此。`,
          `我昨晚没查出异常，但我觉得场上有人在故意带节奏，你怎么看？`
        ]
      : [
          `我这边是善良阵营的【${roleDef(getApparentRole(dest))?.name || '镇民'}】，这轮可以先听听大家公屏怎么表水。`,
          `收到你的私聊！目前我还在观察票型，注意提防投毒者与间谍的干扰。`
        ];
    const replyText = pick(botReplies, miscRand);
    addLog(room, replyText, {
      kind: 'whisper',
      fromSeat: toSeat,
      toSeat: fromSt ? 'storyteller' : fromSeat,
      fromToken: null,
      toToken: playerToken,
      senderName: `${destLabel}(AI) 🤫 ${senderLabel}`
    });
  }
}
