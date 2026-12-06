// 梦殒春宵的开局：配板（方古 +1 外来者、亡骨魔 −1 外来者）、镜像双子的对立双子、三个伪装身份。
// P3 的 AI 配板只保证合法：按人数随机抽角色袋并随机落座（7 人以下不放方古与镜像双子，官方说明它们在小局里不公平）。
// 按局势选板与按风格调胜率在 P4 做。

import { pick, setupRand, shuffle } from '../../core/random.mjs';
import { getBaseSetup } from '../../rules/setup-counts.mjs';
import { roleAlign, roleName, roleTeam } from '../../rules/registry.mjs';
import { addReminder, clearReminders } from '../../rules/reminders.mjs';
import { SNV_GROUPS, SNV_OUTSIDER_MOD } from './roles.mjs';

/** 某个恶魔下的标准配比。 */
export function snvCounts(N, demon) {
  const base = getBaseSetup(N);
  const mod = SNV_OUTSIDER_MOD[demon] || 0;
  const outsider = Math.max(0, Math.min(SNV_GROUPS.outsider.length, base.outsider + mod));
  return { townsfolk: N - 1 - base.minion - outsider, outsider, minion: base.minion, demon: 1 };
}

export function snvIsStandard(roles) {
  const demon = roles.find(r => roleTeam(r) === 'demon');
  const want = snvCounts(roles.length, demon);
  const count = t => roles.filter(r => roleTeam(r) === t).length;
  return ['townsfolk', 'outsider', 'minion', 'demon'].every(t => count(t) === want[t]);
}

function bluffsFor(roles) {
  return shuffle([...SNV_GROUPS.townsfolk, ...SNV_GROUPS.outsider].filter(r => !roles.includes(r)), setupRand).slice(0, 3);
}

/** 随机合法配板（ctx.locks 为预设锁定，本剧本不用）。 */
export function snvPlanSetup(room) {
  const N = room.seats.length;
  const small = N < 7;
  const demon = pick(SNV_GROUPS.demon.filter(d => !(small && d === 'fanggu')), setupRand);
  const c = snvCounts(N, demon);
  const minions = shuffle(SNV_GROUPS.minion.filter(m => !(small && m === 'eviltwin')), setupRand).slice(0, c.minion);
  const outsiders = shuffle(SNV_GROUPS.outsider, setupRand).slice(0, c.outsider);
  const townsfolk = shuffle(SNV_GROUPS.townsfolk, setupRand).slice(0, c.townsfolk);
  const roles = shuffle([demon, ...minions, ...outsiders, ...townsfolk], setupRand);
  const plan = { roles, drunkAs: null, redHerring: null, bluffKeys: bluffsFor(roles), pGood: 0.5, good: null, evil: null, notes: [] };
  plan.twin = roles.includes('eviltwin') ? pick(roles.map((r, i) => i).filter(i => roleAlign(roles[i]) === 'good'), setupRand) : null;
  plan.notes = snvNotes(plan);
  return plan;
}

function snvNotes(plan) {
  const roles = plan.roles;
  const demon = roles.find(r => roleTeam(r) === 'demon');
  const c = snvCounts(roles.length, demon);
  const notes = [`配板：${c.townsfolk}镇民 · ${c.outsider}外来者 · ${c.minion}爪牙 · 1恶魔（${roleName(demon)}${SNV_OUTSIDER_MOD[demon] ? `，${SNV_OUTSIDER_MOD[demon] > 0 ? '+' : ''}${SNV_OUTSIDER_MOD[demon]} 外来者` : ''}）`];
  if (plan.twin != null) notes.push(`镜像双子的对立双子：${plan.twin + 1}号【${roleName(roles[plan.twin])}】`);
  notes.push('梦殒春宵的 AI 配板目前只保证合法，不按局势调整（P4 实现）。');
  return notes;
}

/** 说书人修改后的配板：角色必须属于本剧本、不重复、恰好一个恶魔；镜像双子的对立双子必须是善良玩家。 */
export function snvValidateSetup(room, d) {
  const N = room.seats.length;
  if (!Array.isArray(d.roles) || d.roles.length !== N) throw new Error('身份列表与座位数不一致');
  const roles = d.roles.map(String);
  const all = new Set(Object.values(SNV_GROUPS).flat());
  if (roles.some(r => !all.has(r))) throw new Error('存在未知角色');
  if (new Set(roles).size !== N) throw new Error('同一角色不能分给两名玩家');
  if (roles.filter(r => roleTeam(r) === 'demon').length !== 1) throw new Error('场上需要恰好一个恶魔');
  const goods = roles.map((r, i) => i).filter(i => roleAlign(roles[i]) === 'good');
  const tw = Number(d.twin);
  const twin = roles.includes('eviltwin') ? (goods.includes(tw) ? tw : pick(goods, setupRand) ?? null) : null;
  const ok = r => all.has(r) && roleAlign(r) === 'good' && !roles.includes(r);
  const bluffKeys = [...new Set((Array.isArray(d.bluffKeys) ? d.bluffKeys : []).filter(ok))].slice(0, 3);
  for (const r of bluffsFor(roles)) if (bluffKeys.length < 3 && !bluffKeys.includes(r)) bluffKeys.push(r);
  return { roles, drunkAs: null, redHerring: null, bluffKeys, twin };
}

export function snvDescribeSetup(draft) {
  const notes = snvNotes(draft);
  if (!snvIsStandard(draft.roles)) notes.unshift('⚠ 非标准配比：允许开局，但不参与统计。');
  return { pGood: 0.5, good: null, evil: null, notes };
}

/** 发身份后：镜像双子与对立双子配对。 */
export function snvOnSetup(room, plan) {
  clearReminders(room, r => r.key === 'twin');
  const evil = room.seats.findIndex(s => s.role === 'eviltwin');
  if (evil !== -1 && plan.twin != null) {
    addReminder(room, { key: 'twin', seat: plan.twin, by: evil, source: 'eviltwin', while: 'always' });
    room.ledger.push({ t: 'twin', day: room.day, seat: evil, x: plan.twin });
  }
  room.fangguJumped = false;
  room.sweetheartDied = false;
  room.sweetheartHandled = false;
  room.sweetheartSeat = null;
  room.barberDied = null;
  room.barberHandled = null;
  room.barberSeat = null;
  room.klutzPending = null;
}
