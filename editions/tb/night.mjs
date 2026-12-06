// 暗流涌动的夜晚：唤醒顺序、每个角色的夜间步骤、AI 补位玩家的目标、恶魔击杀与传位、红唇女郎继任。

import { miscRand, pick, shuffle } from '../../core/random.mjs';
import { grimoireText, grimoireView, poisonedSpyView } from './grimoire.mjs';
import {
  chefDecision, empathDecision, fortuneDecision, pairInfoDecision, ravenkeeperDecision, undertakerDecision
} from './info.mjs';
import { addLog } from '../../rules/log.mjs';
import { killAtNight, nightPrivate } from '../../rules/night.mjs';
import { roleName, roleTeam } from '../../rules/registry.mjs';
import { protectedSeat, setMaster, setMonkProtection, setPoisonerPoison } from '../../rules/reminders.mjs';
import { abilityOf, alignOf } from '../../rules/seats.mjs';
import { isHealthy } from '../../rules/status.mjs';

/**
 * 每个角色的夜晚信息：order = [首夜, 其他夜晚] 的唤醒顺序号（取自 townsquare 的 roles.json，0 = 该夜不唤醒），
 * targets = [首夜, 其他夜晚] 需要选择的玩家数，notSelf = 不能选自己。
 * 红唇女郎的顺序号只作记录：她的继任在恶魔死亡时立即结算，没有夜间步骤。
 */
export const NIGHT_META = {
  poisoner:     { order: [17, 7], targets: [1, 1] },
  washerwoman:  { order: [33, 0] },
  librarian:    { order: [34, 0] },
  investigator: { order: [35, 0] },
  chef:         { order: [36, 0] },
  empath:       { order: [37, 53] },
  fortune:      { order: [38, 54], targets: [2, 2] },
  butler:       { order: [39, 67], targets: [1, 1], notSelf: true },
  spy:          { order: [49, 68] },
  monk:         { order: [0, 12], targets: [0, 1], notSelf: true },
  scarlet:      { order: [0, 19] },
  imp:          { order: [0, 24], targets: [0, 1] },
  ravenkeeper:  { order: [0, 52], targets: [0, 1] },
  undertaker:   { order: [0, 55] }
};

/** 今夜会收到信息的角色（用于"今夜待发的真人信息条数"这一局势特征）。 */
export function infoRolesTonight(room) {
  return room.day === 1
    ? ['washerwoman', 'librarian', 'investigator', 'chef', 'empath', 'fortune']
    : ['empath', 'fortune', ...(room.lastExecutedSeat != null ? ['undertaker'] : [])];
}

/** 入夜结算开始时记下今夜行动的小恶魔：他当晚传位后，继任者不会在同一晚再行动一次。 */
export function onNightStart(room, night) {
  night.impSeat = room.seats.findIndex(s => s.alive && s.role === 'imp');
}

/** 默认按"存活且持有该能力"唤醒；这里是例外。返回要唤醒的座位列表。 */
export const WAKE_SEATS = {
  imp: room => (room.night.impSeat !== -1 ? [room.night.impSeat] : []),
  ravenkeeper: room => room.night.deaths.filter(i => abilityOf(room.seats[i]) === 'ravenkeeper'),
  undertaker: (room, seats) => (room.lastExecutedSeat == null ? [] : seats)
};

/** AI 补位玩家的夜间目标。 */
export function botTargets(room, i, role) {
  const N = room.seats.length;
  const living = room.seats.map((_, idx) => idx).filter(idx => room.seats[idx].alive);
  if (role === 'poisoner' || role === 'imp') {
    const good = living.filter(idx => alignOf(room, idx) === 'good');
    return [pick(good.length ? good : living, miscRand)];
  }
  if (role === 'monk' || role === 'butler') {
    const others = living.filter(idx => idx !== i);
    return [pick(others.length ? others : Array.from({ length: N }, (_, idx) => idx).filter(idx => idx !== i), miscRand)];
  }
  if (role === 'ravenkeeper') return [pick(Array.from({ length: N }, (_, idx) => idx).filter(idx => idx !== i), miscRand) ?? 0];
  if (role === 'fortune') return shuffle(Array.from({ length: N }, (_, idx) => idx).filter(idx => idx !== i), miscRand).slice(0, 2);
  return null;
}

/** 玩家提交夜间行动后的回执（只发给本人）；返回 null 时用通用回执。 */
export function actionNote(room, idx, role, targets) {
  const t = targets[0];
  const tl = t != null ? `${t + 1} 号「${room.seats[t].name}」` : '';
  const night = `第 ${room.day} 夜：`;
  if (role === 'poisoner') return `${night}你对 ${tl}悄然下毒。`;
  if (role === 'monk' && room.day >= 2) return `${night}你祈祷庇护 ${tl}今晚免受恶魔侵害。`;
  if (role === 'imp' && room.day >= 2) return `${night}你选择在暗夜中袭击 ${tl}。`;
  if (role === 'butler') return `${night}你选择 ${tl}作为明天白天的主人（只有他举手时你才能举手）。`;
  if (role === 'ravenkeeper' && room.day >= 2) return `${night}你已预设若今夜不幸遇害，将临终查验 ${tl}的身份。`;
  if (role === 'fortune') return `${night}你已提交占卜目标（${targets.map(x => `${x + 1}号`).join('、')}），天亮前将揭晓占卜结果。`;
  return null;
}

/** 提交时立即生效的部分：管家的主人在提交时就记下（说书人魔典里马上能看到）。 */
export function onSubmit(room, idx, role, targets) {
  if (role === 'butler') setMaster(room, idx, targets[0]);
}

export function checkScarletWomanTakeover(room, aliveBeforeDeath) {
  const impAlive = room.seats.some(s => s.alive && s.role === 'imp');
  if (impAlive) return false;
  if (aliveBeforeDeath < 5) return false;

  const scarlet = room.seats.find(s => s.alive && s.role === 'scarlet' && isHealthy(room, s.index));
  if (!scarlet) return false;

  scarlet.role = 'imp'; // 阵营不变（爪牙本来就是邪恶）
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
