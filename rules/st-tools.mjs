// 真人说书人操作：风格设置、拍板、一键采纳、魔典工具。

import { normalizeStConfig } from '../ai/config.mjs';
import { clockNow } from '../core/clock.mjs';
import { pick, ruleRand } from '../core/random.mjs';
import { checkScarletWomanTakeover } from '../editions/tb/night.mjs';
import { anonText, findCandidate, resolvePending } from './decision.mjs';
import { addLog, pushStLog } from './log.mjs';
import { checkNightComplete, onSeatDeath } from './night.mjs';
import { editionOf, roleAlign, roleDef, scriptGroups, scriptRoles } from './registry.mjs';
import { setStPoison } from './reminders.mjs';
import { isStorytellerToken } from './room.mjs';
import { alignOf, getApparentRole, getTrueRoleDisplayName, hasAbility, seatLabel } from './seats.mjs';
import { checkWin } from './win.mjs';

// ───────────────────────── 真人说书人操作 ─────────────────────────

export function requireStoryteller(room, playerToken) {
  if (!isStorytellerToken(room, playerToken)) throw new Error('只有入座说书人席的玩家可以执行此操作');
}

export function setStorytellerConfigState(room, { playerToken, mode, intensity, rulings, pause, seating, rotation }) {
  const isSt = isStorytellerToken(room, playerToken);
  if (!isSt && room.hostToken !== playerToken) throw new Error('仅房主或说书人可以设置说书人风格');
  if (!isSt && !['lobby', 'end'].includes(room.phase)) throw new Error('对局进行中只有说书人可以调整风格');
  const cur = room.stConfig;
  room.stConfig = normalizeStConfig({
    mode: mode ?? cur.mode,
    intensity: intensity ?? cur.intensity,
    rulings: { ...cur.rulings, ...(rulings && typeof rulings === 'object' ? rulings : {}) },
    pause: pause ?? cur.pause,
    seating: seating ?? cur.seating,
    rotation: rotation == null ? cur.rotation : rotation !== false && rotation !== 'false'
  });
  room.updatedAt = clockNow();
}

export function storytellerDecideState(room, { playerToken, pendingId, key, text }) {
  requireStoryteller(room, playerToken);
  const p = room.stPending;
  if (!p) throw new Error('当前没有待裁定事项');
  if (pendingId && p.id !== pendingId) throw new Error('该裁定已过期，请刷新后重试');
  const custom = String(text || '').trim().slice(0, 200);
  if (custom && !p.allowCustom) throw new Error('此项不支持自定义内容');
  const k = custom ? null : String(key ?? '');
  if (!custom && !findCandidate(p, k)) throw new Error('请选择一个候选项');
  resolvePending(room, k, custom || null, !custom && k === p.recommended ? '说书人（采纳 AI）' : '说书人');
  room.updatedAt = clockNow();
}

export function storytellerAutoState(room, { playerToken }) {
  requireStoryteller(room, playerToken);
  if (room.night) room.night.autoRest = true;
  if (room.stPending) resolvePending(room, room.stPending.recommended, null, '说书人（一键采纳 AI）');
  room.updatedAt = clockNow();
}

export function storytellerToolState(room, { playerToken, tool, seat, text, role, notify, align }) {
  requireStoryteller(room, playerToken);
  if (['lobby', 'setup'].includes(room.phase)) throw new Error('开局发身份后才能使用魔典工具');
  const N = room.seats.length;
  const i = seat == null || seat === '' ? NaN : Number(seat);
  const s = Number.isInteger(i) && i >= 0 && i < N ? room.seats[i] : null;
  const needSeat = () => {
    if (!s) throw new Error('请选择一名玩家');
  };
  let desc = '';

  if (tool === 'info') {
    needSeat();
    const clean = String(text || '').trim().slice(0, 200);
    if (!clean) throw new Error('请输入要告知的信息');
    addLog(room, `📖 【说书人信息】${clean}`, { seat: i, cue: 'check' });
    room.ledger.push({ t: 'info', day: room.day, seat: i, human: s.occupantType === 'human', role: getApparentRole(s), ev: null, truthful: null, custom: true, text: anonText(clean).slice(0, 200) });
    desc = `私下告知 ${i + 1}号：${clean}`;
  } else if (tool === 'kill' || tool === 'revive') {
    needSeat();
    if (room.phase === 'end') throw new Error('对局已结束');
    if (tool === 'kill') {
      if (!s.alive) throw new Error('该玩家已死亡');
      const aliveBefore = room.seats.filter(x => x.alive).length;
      s.alive = false;
      room.ledger.push({ t: 'death', day: room.day, seat: i, cause: 'st' });
      onSeatDeath(room, i, 'st');
      addLog(room, `☠ 说书人宣布：${seatLabel(room, i)}死亡。`);
      if (s.role === 'imp') checkScarletWomanTakeover(room, aliveBefore);
      desc = `宣布 ${i + 1}号 死亡`;
    } else {
      if (s.alive) throw new Error('该玩家仍存活');
      s.alive = true;
      s.ghostVote = true;
      addLog(room, `✨ 说书人宣布：${seatLabel(room, i)}复活。`);
      desc = `宣布 ${i + 1}号 复活`;
    }
  } else if (tool === 'poison') {
    // 手动中毒单独存放：不会在入夜结算时被清掉，也不会被投毒者当晚的选择覆盖；直到说书人清除。
    setStPoison(room, s ? i : null);
    desc = s ? `将 ${i + 1}号 设为中毒（持续到手动清除）` : '清除中毒状态';
  } else if (tool === 'role') {
    needSeat();
    if (!scriptRoles(room)[role]) throw new Error('请选择有效的角色');
    s.role = role;
    s.align = roleAlign(role); // 与 v1 一致：说书人改身份时阵营跟着新角色走
    s.drunkAs = role === 'drunk' ? pick(scriptGroups(room).townsfolk.filter(r => !room.seats.some(x => x.role === r)), ruleRand) || 'soldier' : null;
    if (notify) {
      const r = roleDef(getApparentRole(s));
      addLog(room, `📖 说书人告知：你的身份现在是【${r.name}】（${alignOf(room, i) === 'evil' ? '邪恶阵营' : '善良阵营'} · ${r.teamName}）。能力：${r.ability}`, { seat: i, cue: 'check' });
    }
    desc = `将 ${i + 1}号 身份改为 ${getTrueRoleDisplayName(s)}${notify ? '（已告知）' : ''}`;
  } else if (tool === 'skip_night') {
    if (room.phase !== 'night' || room.night) throw new Error('只有在夜晚等待玩家行动时可以跳过');
    const waiting = room.seats.filter(x => hasAbility(x) && x.occupantType === 'human' && !x.nightDone);
    waiting.forEach(x => {
      x.nightDone = true;
      x.nightTargets = [];
    });
    desc = `跳过 ${waiting.map(x => `${x.index + 1}号`).join('、') || '无人'} 的夜间行动`;
    pushStLog(room, { title: '魔典工具', chosen: desc, by: '说书人' });
    checkNightComplete(room);
    room.updatedAt = clockNow();
    return;
  } else if (tool === 'end') {
    if (room.phase === 'end') throw new Error('对局已结束');
    if (align !== 'good' && align !== 'evil') throw new Error('请选择获胜阵营');
    room.winner = align === 'good' ? '善良阵营获胜（说书人裁定）' : '邪恶阵营获胜（说书人裁定）';
    desc = `裁定${align === 'good' ? '善良' : '邪恶'}阵营获胜`;
  } else if (editionOf(room).stTools?.[tool]) {
    desc = editionOf(room).stTools[tool](room, i, { text, role });
  } else {
    throw new Error('未知的魔典工具');
  }

  pushStLog(room, { title: '魔典工具', chosen: desc, by: '说书人' });
  editionOf(room).onStTool?.(room, tool, s ? i : null);
  if (['kill', 'revive', 'end'].includes(tool)) checkWin(room);
  room.updatedAt = clockNow();
}
