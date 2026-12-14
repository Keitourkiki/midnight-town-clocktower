// 梦殒春宵的共用工具：恶魔、镇民邻座、信息真假的要求、异常记录（数学家）、用过的能力。

import { addReminder, drunkIn, poisonedIn, reminders } from '../../rules/reminders.mjs';
import { roleName, roleTeam } from '../../rules/registry.mjs';
import { abilityOf, alignOf, hasAbility } from '../../rules/seats.mjs';
import { isHealthy } from '../../rules/status.mjs';
import { TAG_FALSE, TAG_TRUE_DROISONED, infoDecision } from '../../rules/info.mjs';
import { wakeChoiceOf } from '../../rules/night.mjs';

export const isDemonRole = r => roleTeam(r) === 'demon';
/** 存活的恶魔座位（可能有多个：麻脸巫婆可以再造一个恶魔）。 */
export const demonSeats = room => room.seats.filter(s => s.alive && isDemonRole(s.role)).map(s => s.index);

/** 离 i 最近的顺时针、逆时针各一名镇民（不论生死；跳过外来者、爪牙、恶魔）。 */
export function townsfolkNeighbors(room, i) {
  const N = room.seats.length;
  const out = [];
  for (const dir of [1, -1]) {
    for (let k = 1; k < N; k++) {
      const j = (i + dir * k + N * N) % N;
      if (j === i) break;
      if (roleTeam(room.seats[j].role) === 'townsfolk') { out.push(j); break; }
    }
  }
  return [...new Set(out)];
}

/** 不考虑动态中毒时座位是否清醒健康（计算诺-达鲺的毒时用，避免互相递归）。 */
const baseHealthy = (room, i) => room.seats[i]?.role !== 'drunk' && !drunkIn(room, i) && !poisonedIn(room, i);

/** 诺-达鲺的毒：存活且自己未醉未毒的诺-达鲺，其两名镇民邻座中毒。 */
export function snvExtraPoisoned(room, i) {
  for (const s of room.seats) {
    if (s.alive && s.role === 'nodashii' && s.index !== i && baseHealthy(room, s.index) && townsfolkNeighbors(room, s.index).includes(i)) return true;
  }
  return false;
}

/** 涡流是否生效（存活、未醉未毒）。 */
export const vortoxActive = room => room.seats.some(s => s.alive && s.role === 'vortox' && isHealthy(room, s.index));

/**
 * 某座位的信息必须是什么：'true' 健康且没有涡流（只能给真信息）；'false' 涡流生效时的镇民能力（只能给假信息，
 * 官方百科：镇民醉/毒时也必须是假的）；'any' 其余醉/毒的情况（说书人可以给真也可以给假）。
 */
export function truthMode(room, idx) {
  const townsfolkAbility = roleTeam(abilityOf(room.seats[idx])) === 'townsfolk';
  if (townsfolkAbility && vortoxActive(room)) return 'false';
  return isHealthy(room, idx) ? 'true' : 'any';
}

/** 按真假要求筛选候选：每个选项带 truth（与魔典是否相符）。 */
export function filterByMode(room, idx, options) {
  const mode = truthMode(room, idx);
  const ok = options.filter(o => (mode === 'any' ? true : mode === 'true' ? o.truth : !o.truth));
  return ok.map(o => ({
    ...o,
    truthful: o.truth,
    tag: mode === 'true' ? '真实' : mode === 'false' ? '涡流：只能给假信息' : o.truth ? TAG_TRUE_DROISONED : TAG_FALSE
  }));
}

/** 信息类裁量点（白天的信息把标题里的"夜"改成"天"）。 */
export function snvInfo(room, idx, prefix, cands, desc = '', { daytime = false } = {}) {
  const d = infoDecision(room, idx, prefix, cands, desc);
  if (daytime) d.title = d.title.replace(`第 ${room.day} 夜`, `第 ${room.day} 天`);
  if (vortoxActive(room) && truthMode(room, idx) === 'false') d.desc = `${d.desc ? `${d.desc} · ` : ''}涡流在场：镇民只能得到假信息`;
  return d;
}

/** 数学家：记录一次"能力因为其他角色而未正常生效"。 */
export function markAbnormal(room, seat, why) {
  room.ledger.push({ t: 'abnormal', day: room.day, phase: room.phase, seat, why });
}

/** 从上一个黎明（首夜为开局）起，能力异常的玩家数（不含 exclude）。 */
export function abnormalSinceDawn(room, exclude = -1) {
  let start = 0;
  room.ledger.forEach((e, k) => { if (e.t === 'phase' && e.phase === 'day') start = k; });
  const seats = new Set();
  for (const e of room.ledger.slice(start)) if (e.t === 'abnormal' && e.seat !== exclude) seats.add(e.seat);
  return seats.size;
}

/** 大模型翻译失败只限制本局该座位的后续自由提问，真人判断和结构化问题不受影响。 */
export const snvArtistTranslationLimited = seat => (seat.artistFreeFails || 0) >= 3;

/** 每局一次的能力是否已经用过。 */
export const abilityUsed = (room, seat, role) => reminders(room).some(r => r.key === 'used' && r.seat === seat && r.role === role);
export const markUsed = (room, seat, role) => addReminder(room, { key: 'used', seat, role, while: 'always' });

/**
 * 镜像双子的一对：{ holder, other, evil, good }。holder 是持有镜像双子角色的座位，other 是说书人为他选的对立双子；
 * evil / good 按两人当前的阵营定（麻脸巫婆可以造出善良的镜像双子，这时邪恶的是 other）。两人同阵营时 evil、good 为 null。
 * 没有双子时为 null。
 */
export function twinPair(room) {
  const r = reminders(room).find(x => x.key === 'twin');
  if (!r) return null;
  const holder = r.by;
  const other = r.seat;
  const ah = alignOf(room, holder);
  if (ah === alignOf(room, other)) return { holder, other, evil: null, good: null };
  return { holder, other, evil: ah === 'evil' ? holder : other, good: ah === 'evil' ? other : holder };
}

/** 镜像双子的能力是否生效（持有者还是镜像双子、持有能力并且健康，两人阵营相反）。 */
export function twinActive(room) {
  const p = twinPair(room);
  if (!p || p.good == null) return false;
  const s = room.seats[p.holder];
  return Boolean(hasAbility(s) && s.role === 'eviltwin' && isHealthy(room, p.holder));
}

/**
 * 某个需要选玩家的能力今晚的目标。今晚才获得这个能力的人（哲学家刚选了它、被麻脸巫婆变成它）在行动阶段没有选过，
 * 这时先唤醒他选（返回唤醒请求），选完再结算。
 */
export function stepTargets(room, idx, role, count, { optional = false, notSelf = false, aliveOnly = false } = {}) {
  const s = room.seats[idx];
  if ((s.nightRole ?? abilityOf(s)) === role) return s.nightTargets || [];
  const w = wakeChoiceOf(room, idx, role);
  if (w) return w;
  return { kind: 'wake', seat: idx, role, count, optional, notSelf, aliveOnly, selfOk: !notSelf };
}

export const seatName = (room, i) => `${i + 1} 号「${room.seats[i].name}」`;
export const alignText = (room, i) => (alignOf(room, i) === 'evil' ? '邪恶' : '善良');
export const nameOf = roleName;
