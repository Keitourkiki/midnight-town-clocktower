// 暗流涌动的夜晚：行动顺序、每个角色的夜间步骤、恶魔击杀与传位、红唇女郎继任。

import { grimoireText, grimoireView, poisonedSpyView } from './grimoire.mjs';
import {
  chefDecision, empathDecision, fortuneDecision, pairInfoDecision, ravenkeeperDecision, undertakerDecision
} from './info.mjs';
import { addLog } from '../../rules/log.mjs';
import { killAtNight, nightPrivate } from '../../rules/night.mjs';
import { roleName, roleTeam } from '../../rules/registry.mjs';
import { protectedSeat, setMaster, setMonkProtection, setPoisonerPoison } from '../../rules/reminders.mjs';
import { isHealthy } from '../../rules/status.mjs';

export function getNightRequiredCount(apparentRole, day) {
  if (apparentRole === 'fortune') return 2;
  if (apparentRole === 'poisoner') return 1;
  if (apparentRole === 'butler') return 1;
  if (apparentRole === 'monk' && day >= 2) return 1;
  if (apparentRole === 'imp' && day >= 2) return 1;
  if (apparentRole === 'ravenkeeper' && day >= 2) return 1;
  return 0;
}

export function checkScarletWomanTakeover(room, aliveBeforeDeath) {
  const impAlive = room.seats.some(s => s.alive && s.role === 'imp');
  if (impAlive) return false;
  if (aliveBeforeDeath < 5) return false;

  const scarlet = room.seats.find(s => s.alive && s.role === 'scarlet' && isHealthy(room, s.index));
  if (!scarlet) return false;

  scarlet.role = 'imp';
  room.ledger?.push({ t: 'scarlet', day: room.day, seat: scarlet.index });
  addLog(
    room,
    `💋 【红唇女郎继任】原小恶魔已死亡，且当时场上有 ${aliveBeforeDeath} 名玩家存活（≥5人），你已秘密化身为新的【小恶魔】！`,
    { seat: scarlet.index }
  );
  return true;
}

// ───────────────────────── 夜晚：说书人按夜晚顺序结算 ─────────────────────────
// 每一步要么直接生效，要么生成一个"裁量点"（合法候选 + AI 推荐）。
// 无真人说书人时直接采纳 AI 推荐；有真人说书人时停在该步等待拍板。

export const NIGHT_ORDER_FIRST = ['poisoner', 'washerwoman', 'librarian', 'investigator', 'chef', 'empath', 'fortune', 'butler', 'spy'];
export const NIGHT_ORDER_OTHER = ['poisoner', 'monk', 'imp', 'ravenkeeper', 'empath', 'fortune', 'undertaker', 'butler', 'spy'];

// 保护成功只记入魔典账本（复盘可见），不给任何玩家发回执：真实游戏里僧侣、士兵、镇长都不会得知自己挡下了袭击。
export function markSaved(room, i) {
  const s = room.seats[i];
  const by = protectedSeat(room) === i ? 'monk' : s?.role === 'soldier' ? 'soldier' : !s?.alive ? 'dead' : null;
  if (by) room.ledger.push({ t: 'saved', day: room.day, seat: i, by });
}

export function becomeImpByStarpass(room, heir) {
  room.seats[heir].role = 'imp';
  room.ledger.push({ t: 'starpass', day: room.day, seat: heir });
  nightPrivate(room, '♆ 【恶魔传位】原小恶魔在暗夜自杀传位，你已继任成为新的【小恶魔】！', heir);
}

function impDecision(room, idx) {
  const imp = room.seats[idx];
  const t = imp.nightTargets?.[0];
  if (!imp.alive || imp.role !== 'imp' || t == null || !isHealthy(room, idx)) return null;
  const target = room.seats[t];
  if (!target) return null;
  // 僧侣保护的目标（包括小恶魔自己）当晚不会因恶魔死亡：保护小恶魔时自刀无效，也不传位。
  if (protectedSeat(room) === t) {
    markSaved(room, t);
    return null;
  }
  if (!target.alive) return null;

  if (t === idx) {
    const aliveBefore = room.seats.filter(s => s.alive).length;
    killAtNight(room, idx);
    const minions = room.seats.filter(s => s.alive && roleTeam(s.role) === 'minion');
    if (!minions.length) return null;
    const scarlet = minions.find(s => s.role === 'scarlet' && isHealthy(room, s.index));
    if (scarlet && aliveBefore >= 5) {
      becomeImpByStarpass(room, scarlet.index);
      return null;
    }
    return {
      kind: 'starpass',
      seat: idx,
      meta: { highLeverage: true },
      title: `第 ${room.day} 夜 · 小恶魔 ${idx + 1}号自刀传位：选择继任的爪牙`,
      candidates: minions.map(m => ({
        key: `h${m.index}`, label: `${m.index + 1}号「${m.name}」（${roleName(m.role)}）继任`, tag: '', truthful: true,
        roleChanges: [[m.index, 'imp']], effect: { heir: m.index }
      }))
    };
  }
  if (target.role === 'mayor' && isHealthy(room, t)) {
    // 镇长转移可以指向任意其他玩家：已死玩家、健康士兵、受僧侣保护者都会导致平安夜。
    // 转给小恶魔本人属于"合法但不建议"的极端裁定，不列入候选（真人说书人可用魔典工具处理）。
    const cands = [{ key: 'none', label: `镇长 ${t + 1}号 正常死亡`, tag: '', truthful: true, kills: [t], publicEvidence: [{ k: 'nightdeath', x: t }], effect: { victim: t } }];
    for (const s of room.seats) {
      const v = s.index;
      if (v === t || v === idx) continue;
      const saved = !s.alive || protectedSeat(room) === v || (s.role === 'soldier' && isHealthy(room, v));
      cands.push({
        key: `b${v}`,
        label: `转移给 ${v + 1}号「${s.name}」（${roleName(s.role)}${s.alive ? '' : '·已死'}）${saved ? '，无人死亡' : ''}`,
        tag: '镇长能力',
        truthful: true,
        kills: saved ? [] : [v],
        publicEvidence: saved ? [] : [{ k: 'nightdeath', x: v }],
        effect: { victim: saved ? null : v, bounced: v, mayor: t }
      });
    }
    return { kind: 'kill', seat: t, meta: { highLeverage: true }, title: `第 ${room.day} 夜 · 恶魔袭击镇长 ${t + 1}号：是否转移死亡`, candidates: cands };
  }
  if (target.role === 'soldier' && isHealthy(room, t)) {
    markSaved(room, t);
    return null;
  }
  killAtNight(room, t);
  return null;
}

export const NIGHT_STEPS = {
  poisoner(room, idx) {
    const s = room.seats[idx];
    if (s.role === 'poisoner' && s.nightTargets.length === 1) {
      setPoisonerPoison(room, idx, s.nightTargets[0]);
    }
    return null;
  },
  monk(room, idx) {
    const s = room.seats[idx];
    const t = s.nightTargets[0];
    if (s.role === 'monk' && isHealthy(room, idx) && t != null && t !== idx) setMonkProtection(room, idx, t);
    return null;
  },
  imp: impDecision,
  ravenkeeper: ravenkeeperDecision,
  washerwoman: (room, idx) => pairInfoDecision(room, idx, 'washerwoman'),
  librarian: (room, idx) => pairInfoDecision(room, idx, 'librarian'),
  investigator: (room, idx) => pairInfoDecision(room, idx, 'investigator'),
  chef: chefDecision,
  empath: empathDecision,
  fortune: fortuneDecision,
  undertaker: undertakerDecision,
  butler(room, idx) {
    const s = room.seats[idx];
    if (s.nightTargets.length === 1) setMaster(room, idx, s.nightTargets[0]);
    return null;
  },
  spy(room, idx) {
    if (room.seats[idx].role !== 'spy') return null;
    const view = isHealthy(room, idx) ? grimoireView(room) : poisonedSpyView(room);
    nightPrivate(room, `👁 【间谍第 ${room.day} 夜魔典密报】${grimoireText(room, view)}`, idx);
    return null;
  }
};
