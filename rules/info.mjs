// 信息类裁量点的通用部分：登记规则、掩护世界、数字型与身份型信息的候选。

import { sampleCoverWorld } from '../ai/cover.mjs';
import { pick, ruleRand } from '../core/random.mjs';
import { roleAlign, roleName, roleTeam, scriptGroups, scriptRoles } from './registry.mjs';
import { abilityOf, alignOf, getApparentRole } from './seats.mjs';
import { isDrunk, isHealthy } from './status.mjs';

export const TAG_FALSE = '假信息（醉/毒）';
export const TAG_TRUE_DROISONED = '真实（醉/毒也可给真）';

export function infoDecision(room, idx, prefix, candidates, desc = '') {
  const s = room.seats[idx];
  const app = abilityOf(s);
  const healthy = isHealthy(room, idx);
  const state = s.role === 'drunk' ? '（酒鬼，可给假信息或碰巧为真）' : healthy ? '' : isDrunk(room, idx) ? '（醉酒）' : '（今夜中毒）';
  for (const c of candidates) if (room.bluffKeys?.includes(c.shownRole)) c.bluff = true;
  return {
    kind: 'info',
    seat: idx,
    infoSeat: idx,
    prefix,
    cue: app,
    allowCustom: true,
    meta: { seat: idx, role: app, droisoned: !healthy },
    title: `第 ${room.day} 夜 · ${idx + 1}号「${s.name}」【${roleName(app)}】${state}`,
    desc,
    candidates
  };
}

// ── 登记（陌客、间谍未中毒时，即使已死也可错误登记） ──
export const canMisregister = (room, i) => ['recluse', 'spy'].includes(room.seats[i]?.role) && isHealthy(room, i);

/** 某座位对"镇民/外来者/爪牙"类信息可以合法登记成哪些角色（健康接收者视角）。 */
export function registrableAs(room, i, team, selfRole) {
  const r = room.seats[i].role;
  const out = new Set();
  if (roleTeam(r) === team) out.add(r);
  if (canMisregister(room, i)) {
    const groups = scriptGroups(room);
    if (r === 'spy' && (team === 'townsfolk' || team === 'outsider')) groups[team].forEach(x => out.add(x));
    if (r === 'recluse' && team === 'minion') groups.minion.forEach(x => out.add(x));
  }
  if (team === 'townsfolk') out.delete(selfRole); // 洗衣妇不会被告知"有人是洗衣妇"
  return out;
}

/**
 * 房间级掩护世界：所有醉/毒玩家共用，彼此一致、跨夜自洽。
 * 接收者（相信自己是善良的）若在掩护世界的邪恶阵营里，就把他换成另一名玩家；
 * 掩护恶魔死亡时优先做一次"假传位"（由掩护爪牙接任），实在无法延续才重抽。
 */
export function coverWorldFor(room, idx) {
  const droisoned = room.seats.filter(s => !isHealthy(room, s.index)).map(s => s.index);
  const trueDemon = i => roleTeam(room.seats[i]?.role) === 'demon';
  let cw = room.coverWorld;
  // 掩护恶魔死了，或者真恶魔传位/继任后恰好成了掩护恶魔：做一次假传位，继任者不能是真恶魔。
  if (cw && (!room.seats[cw.demon]?.alive || trueDemon(cw.demon))) {
    const heir = cw.evil.find(i => i !== cw.demon && room.seats[i]?.alive && !droisoned.includes(i) && !trueDemon(i));
    cw = heir != null ? { demon: heir, evil: cw.evil } : null;
  }
  if (cw && cw.evil.includes(idx)) {
    const pool = room.seats.map(s => s.index).filter(i => !cw.evil.includes(i) && !droisoned.includes(i) && room.seats[i].alive && alignOf(room, i) === 'good');
    const swap = pick(pool, ruleRand);
    if (swap == null) cw = null;
    else cw = { demon: cw.demon === idx ? swap : cw.demon, evil: cw.evil.map(i => (i === idx ? swap : i)) };
  }
  if (!cw) cw = sampleCoverWorld(room, [...new Set([...droisoned, idx])]);
  room.coverWorld = cw || null;
  return cw;
}

export function markCover(cands, pred) {
  for (const c of cands) if (pred(c)) c.cover = true;
  return cands;
}

export function numberCandidates(room, idx, { truth, vals }, maxFalse, coverN, make) {
  const healthy = isHealthy(room, idx);
  const all = new Set(vals);
  if (!healthy) {
    for (let n = 0; n <= maxFalse; n++) all.add(n);
    if (coverN != null) all.add(coverN);
  }
  return [...all].sort((a, b) => a - b).map(n => {
    const legal = vals.has(n);
    const tag = healthy ? (n === truth ? '真实' : '陌客/间谍登记') : legal ? TAG_TRUE_DROISONED : TAG_FALSE;
    return { ...make(n), tag, truthful: legal, cover: n === coverN };
  });
}

/** 送葬者/守鸦人看到的角色。醉/毒时可以是任意角色，额外标出恶魔的伪装身份（顺着邪恶方的谎言做实）。 */
export function revealCandidates(room, x, idx, msgOf) {
  const healthy = isHealthy(room, idx);
  const r = room.seats[x].role;
  const legal = new Set([r]);
  const groups = scriptGroups(room);
  if (canMisregister(room, x)) {
    if (r === 'recluse') [...groups.demon, ...groups.minion].forEach(k => legal.add(k));
    if (r === 'spy') [...groups.townsfolk, ...groups.outsider].forEach(k => legal.add(k));
  }
  const roles = healthy ? [...legal] : Object.keys(scriptRoles(room));
  let coverTeam = null;
  if (!healthy) {
    const cw = coverWorldFor(room, idx);
    if (cw) coverTeam = x === cw.demon ? 'demon' : cw.evil.includes(x) ? 'minion' : 'good';
  }
  const teamOf = role => (roleAlign(role) === 'good' ? 'good' : roleTeam(role));
  // 别人自认的身份（每个人只知道自己的表面角色）：假角色与之撞车，第二天一对就露馅。
  const claimed = new Set(room.seats.filter(s => s.index !== x && s.index !== idx).map(s => getApparentRole(s)));
  return roles.map(role => {
    const good = roleAlign(role) === 'good';
    const clash = good && claimed.has(role);
    const bluffMatch = roleTeam(r) === 'demon' && (room.bluffKeys || []).includes(role);
    const outOfPlay = good && role !== 'drunk' && !claimed.has(role) && role !== getApparentRole(room.seats[x]);
    const truthful = legal.has(role);
    const base = healthy ? (role === r ? '真实' : r === 'recluse' ? '陌客登记' : '间谍登记') : truthful ? TAG_TRUE_DROISONED : TAG_FALSE;
    return {
      key: role,
      shownRole: role,
      label: `【${roleName(role)}】`,
      truthful,
      tag: !truthful && clash ? `${base} · 与在场身份撞车` : !truthful && bluffMatch ? `${base} · 恶魔伪装` : base,
      clash,
      bluffMatch,
      outOfPlay,
      cover: coverTeam != null && teamOf(role) === coverTeam,
      msg: msgOf(role),
      evidence: { k: 'reveal', x, role }
    };
  });
}
