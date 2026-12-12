// 梦殒春宵给本人的额外视图字段：呆瓜选人、疯狂要求、当前可用的白天能力。

import { reminders } from '../../rules/reminders.mjs';
import { abilityOf } from '../../rules/seats.mjs';
import { STATEMENT_KINDS } from '../../rules/statements.mjs';
import { abilityUsed, snvArtistTranslationLimited } from './common.mjs';

/** 某座位现在可以用的白天能力：[{ key, label, ... }]。 */
export function snvDayAbilitiesFor(room, i) {
  const s = room.seats[i];
  if (!s?.alive || room.phase !== 'day') return [];
  const role = abilityOf(s);
  const out = [];
  if (role === 'savant' && s.savantDay !== room.day) out.push({ key: 'savant', label: '📜 拜访说书人（博学者：一真一假两条信息）' });
  if (role === 'artist' && !abilityUsed(room, i, 'artist')) {
    // free：自由提问由谁理解（storyteller 真人说书人判断；llm 大模型先翻译成结构化问题，翻译不了不消耗能力）。
    const waiting = (room.llmTasks || []).some(t => t.seat === i && t.kind === 'artist');
    const free = room.storyteller ? 'storyteller' : room.advisor && !snvArtistTranslationLimited(s) ? 'llm' : false;
    out.push({ key: 'artist', label: '🎨 向说书人提问（艺术家：每局一次）', kinds: Object.keys(STATEMENT_KINDS), free, ...(waiting ? { waiting: true } : {}) });
  }
  if (role === 'juggler' && (s.abilityFrom || 1) === room.day && !s.juggle) out.push({ key: 'juggler', label: '🤹 公开猜测角色（杂耍艺人：最多 5 个）', max: 5 });
  return out;
}

export function snvViewerExtras(room, i) {
  const x = {};
  const k = room.klutzPending;
  if (k?.seat === i) x.klutz = { deadline: k.deadline ?? null };
  // 疯狂要求按夜里收到的通知显示，不随洗脑师的死活变化（否则本人能从提示消失推出谁是洗脑师）。
  const mad = reminders(room).find(r => r.key === 'mad' && r.seat === i && r.day === room.day);
  if (mad && (room.phase === 'day' || room.phase === 'vote')) x.mad = { role: mad.role };
  const abilities = snvDayAbilitiesFor(room, i);
  if (abilities.length) x.dayAbilities = abilities;
  return x;
}
