// 提醒标记（魔典上的 reminder token）：中毒、僧侣保护、红鲱鱼、管家主人等附着在座位上的状态。
//
// room.reminders = [{ key, seat, by, source, until }]
//   key    标记种类：'poisoned' | 'protected' | 'red_herring' | 'master' | 'drunk' | 'cursed' | 'mad' | 'twin' | 'used' | 'abnormal'…
//   seat   标记放在哪个座位上
//   by     施加者的座位（没有时为 null）
//   source 来源：施加者的角色，或 'st'（说书人用魔典工具手动设置）
//   until  何时自动移除：'night' = 下一个夜晚开始结算时；null = 一直保留，直到被替换或手动清除
//   while  何时生效：'always' = 一直生效；缺省 = 施加者存活并且仍持有来源角色的能力（投毒者的毒、亡骨魔的毒、哲学家造成的醉酒）；
//          其他取值由剧本的 reminderWhile[取值](room, r, roles) 判断（梦殒春宵的 'philosopher'、'vigor'）
//   其他字段按种类附带，例如 mad 的 role（要"疯狂"证明的角色）
//
// 旧版本房间把这些状态存在 room.poisoned / poisonedBy / stPoison / monkProtected / redHerring 与座位的 masterSeat 上，
// 第一次读取时原地迁移过来（视图、对局记录、云快照里的字段名和取值不变）。

import { editionOf } from './registry.mjs';

const LEGACY_ROOM_FIELDS = ['poisoned', 'poisonedBy', 'stPoison', 'monkProtected', 'redHerring'];

function migrateReminders(room) {
  const list = [];
  // 旧版的 poisonedBy 为空表示更早版本的手动中毒：仍按投毒者的毒处理（入夜结算时清掉），与旧逻辑一致。
  if (room.poisoned != null) list.push({ key: 'poisoned', seat: room.poisoned, by: room.poisonedBy ?? null, source: 'poisoner', until: 'night' });
  if (room.stPoison != null) list.push({ key: 'poisoned', seat: room.stPoison, by: null, source: 'st', until: null });
  if (room.monkProtected != null) list.push({ key: 'protected', seat: room.monkProtected, by: null, source: 'monk', until: 'night' });
  if (room.redHerring != null) list.push({ key: 'red_herring', seat: room.redHerring, by: null, source: 'fortune', until: null });
  for (const s of room.seats || []) {
    if (s.masterSeat != null) list.push({ key: 'master', seat: s.masterSeat, by: s.index, source: 'butler', until: null });
    delete s.masterSeat;
  }
  for (const k of LEGACY_ROOM_FIELDS) delete room[k];
  room.reminders = list;
}

/** 房间的全部提醒标记（必要时先从旧字段迁移）。 */
export function reminders(room) {
  if (!Array.isArray(room.reminders)) migrateReminders(room);
  return room.reminders;
}

export function addReminder(room, { key, seat, by = null, source = null, until = null, ...extra }) {
  reminders(room).push({ key, seat, by, source, until, ...extra });
}

export function clearReminders(room, pred) {
  room.reminders = reminders(room).filter(r => !pred(r));
}

/** 入夜结算开始时移除 until = 'night' 的标记（投毒者的毒、僧侣的保护）。 */
export function expireReminders(room, when) {
  clearReminders(room, r => r.until === when);
}

const first = (room, pred) => reminders(room).find(pred) || null;

// ── 中毒 ──

/**
 * 能力来源的毒是否仍然生效。投毒者死亡或不再是投毒者（例如自刀传位后成了小恶魔）时，毒立即解除。
 * roles 可传入假设的角色数组（AI 推演角色变化时用），生死始终按房间当前状态。
 */
export function reminderActive(room, r, roles = null) {
  if (r.while === 'always' || r.source === 'st' || r.by == null) return true;
  // 剧本自定义的生效条件（梦殒春宵：哲学家造成的醉酒要求哲学家健康；亡骨魔的毒随爪牙保留的能力）。暗流涌动没有。
  const custom = r.while && editionOf(room).reminderWhile?.[r.while];
  if (custom) return custom(room, r, roles);
  const s = room.seats[r.by];
  if (r.source === 'poisoner') return Boolean(s?.alive && (roles ? roles[r.by] : s.role) === 'poisoner');
  // 其他来源：施加者存活（或死后仍保留能力，例如被亡骨魔杀死的爪牙）并且仍持有来源角色的能力（失去能力时持续效果随之结束）。
  return Boolean((s?.alive || s?.keepsAbility) && (roles ? roles[r.by] : s.ability ?? s.role) === r.source);
}

/** 投毒者的毒当前落在哪个座位（失效或没有时为 null）。 */
export function poisonedSeat(room) {
  const r = first(room, x => x.key === 'poisoned' && x.source !== 'st');
  return r && reminderActive(room, r) ? r.seat : null;
}

/** 说书人手动设置的毒落在哪个座位（没有时为 null）。 */
export function stPoisonSeat(room) {
  return first(room, x => x.key === 'poisoned' && x.source === 'st')?.seat ?? null;
}

/** 投毒者今夜下毒：替换上一份投毒者的毒。 */
export function setPoisonerPoison(room, by, seat) {
  clearReminders(room, r => r.key === 'poisoned' && r.source !== 'st');
  addReminder(room, { key: 'poisoned', seat, by, source: 'poisoner', until: 'night' });
}

/** 说书人手动设置中毒（不会在入夜时清掉，也不会被投毒者的选择覆盖）；seat 为 null 时清除全部中毒。 */
export function setStPoison(room, seat) {
  if (seat == null) {
    clearReminders(room, r => r.key === 'poisoned');
    return;
  }
  clearReminders(room, r => r.key === 'poisoned' && r.source === 'st');
  addReminder(room, { key: 'poisoned', seat, source: 'st' });
}

/** 某座位此刻是否中毒（roles 见 reminderActive）。 */
export function poisonedIn(room, i, roles = null) {
  return reminders(room).some(r => r.key === 'poisoned' && r.seat === i && reminderActive(room, r, roles));
}

/** 某座位是否因提醒标记而醉酒（心上人、哲学家造成的醉酒）。酒鬼角色本身的醉酒见 rules/status.mjs。 */
export function drunkIn(room, i, roles = null) {
  return reminders(room).some(r => r.key === 'drunk' && r.seat === i && reminderActive(room, r, roles));
}

/** 某座位身上某种标记（第一枚）；没有时为 null。 */
export function reminderOn(room, key, seat) {
  return first(room, x => x.key === key && x.seat === seat);
}

// ── 保护、红鲱鱼、管家主人 ──

/** 僧侣今夜保护的座位（没有时为 null）。 */
export function protectedSeat(room) {
  return first(room, x => x.key === 'protected')?.seat ?? null;
}

export function setMonkProtection(room, by, seat) {
  clearReminders(room, r => r.key === 'protected');
  addReminder(room, { key: 'protected', seat, by, source: 'monk', until: 'night' });
}

export function redHerringSeat(room) {
  return first(room, x => x.key === 'red_herring')?.seat ?? null;
}

export function setRedHerring(room, seat) {
  clearReminders(room, r => r.key === 'red_herring');
  if (seat != null) addReminder(room, { key: 'red_herring', seat, source: 'fortune' });
}

/** 管家 butlerSeat 选的主人（没有时为 null）。 */
export function masterOf(room, butlerSeat) {
  return first(room, x => x.key === 'master' && x.by === butlerSeat)?.seat ?? null;
}

export function setMaster(room, butlerSeat, seat) {
  clearReminders(room, r => r.key === 'master' && r.by === butlerSeat);
  if (seat != null) addReminder(room, { key: 'master', seat, by: butlerSeat, source: 'butler' });
}
