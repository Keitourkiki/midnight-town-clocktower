// 梦殒春宵：每个角色的夜晚顺序、夜间选择规格、AI 补位玩家的选择、提交回执。
// 顺序号取自 townsquare 的 roles.json，与钟楼百科的夜晚顺序表一致。

import { miscRand, pick, shuffle } from '../../core/random.mjs';
import { roleAlign, roleName, scriptGroups } from '../../rules/registry.mjs';
import { alignOf } from '../../rules/seats.mjs';
import { abilityUsed } from './common.mjs';

const goodPool = room => [...scriptGroups(room).townsfolk, ...scriptGroups(room).outsider];
const allPool = room => Object.values(scriptGroups(room)).flat();

export const SNV_NIGHT = {
  philosopher: {
    order: [2, 2],
    choice: (room, i) => (abilityUsed(room, i, 'philosopher') ? null : {
      players: 0, optional: true, once: true,
      characters: { count: 1, pool: goodPool(room).filter(r => r !== 'philosopher'), label: '一个善良角色（获得它的能力）' }
    })
  },
  snakecharmer: { order: [20, 11], choice: () => ({ players: 1, aliveOnly: true }) },
  eviltwin: { order: [23, 0] },
  witch: { order: [24, 14], choice: room => (room.seats.filter(s => s.alive).length <= 3 ? null : { players: 1 }) },
  cerenovus: { order: [25, 15], choice: room => ({ players: 1, characters: { count: 1, pool: goodPool(room), label: '一个善良角色（他要"疯狂"地证明自己是它）' } }) },
  // "每个夜晚*"：首夜不行动，也不要求选择（否则首夜会让恶魔和麻脸巫婆白白选一次目标）。
  pithag: { order: [0, 16], choice: room => (room.day === 1 ? null : { players: 1, characters: { count: 1, pool: allPool(room), label: '一个角色（不在场时他变成该角色）' } }) },
  fanggu: { order: [0, 29], choice: room => (room.day === 1 ? null : { players: 1 }) },
  nodashii: { order: [0, 30], choice: room => (room.day === 1 ? null : { players: 1 }) },
  vortox: { order: [0, 31], choice: room => (room.day === 1 ? null : { players: 1 }) },
  vigormortis: { order: [0, 32], choice: room => (room.day === 1 ? null : { players: 1 }) },
  barber: { order: [0, 40] },
  sweetheart: { order: [0, 41] },
  sage: { order: [0, 42] },
  clockmaker: { order: [41, 0] },
  dreamer: { order: [42, 56], choice: () => ({ players: 1, notSelf: true }) },
  seamstress: { order: [43, 60], choice: (room, i) => (abilityUsed(room, i, 'seamstress') ? null : { players: 2, notSelf: true, optional: true, once: true }) },
  mathematician: { order: [52, 71] },
  flowergirl: { order: [0, 57] },
  towncrier: { order: [0, 58] },
  oracle: { order: [0, 59] },
  juggler: { order: [0, 61] }
};

/** 只在首夜行动、但在游戏中途获得时当晚也要行动的角色（"开局得知"类）。 */
export const START_KNOWING = new Set(['clockmaker', 'eviltwin']);

/** AI 补位玩家的夜间选择。 */
export function snvBotTargets(room, i, role, choice) {
  const N = room.seats.length;
  const living = room.seats.filter(s => s.alive).map(s => s.index);
  const others = [...Array(N).keys()].filter(x => x !== i);
  const evil = alignOf(room, i) === 'evil';
  const goodLiving = living.filter(x => alignOf(room, x) === 'good' && x !== i);
  const pool = choice.characters?.pool || [];
  if (role === 'philosopher') return miscRand() < 0.5 ? { targets: [], characters: [pick(pool, miscRand)] } : { targets: [], characters: [] };
  if (role === 'seamstress') return room.day >= 2 && miscRand() < 0.4 ? { targets: shuffle(others, miscRand).slice(0, 2) } : { targets: [] };
  if (['fanggu', 'nodashii', 'vortox', 'vigormortis', 'witch'].includes(role)) return [pick(goodLiving.length ? goodLiving : living, miscRand)];
  if (role === 'cerenovus') return { targets: [pick(goodLiving.length ? goodLiving : living, miscRand)], characters: [pick(pool, miscRand)] };
  if (role === 'pithag') {
    const inPlay = new Set(room.seats.map(s => s.role));
    const notIn = pool.filter(r => !inPlay.has(r) && roleAlign(r) === 'good');
    return { targets: [pick(goodLiving.length ? goodLiving : living, miscRand)], characters: [pick(notIn.length ? notIn : pool, miscRand)] };
  }
  if (role === 'snakecharmer') return [pick(living.filter(x => x !== i).length ? living.filter(x => x !== i) : living, miscRand)];
  if (role === 'dreamer') return [pick(others, miscRand)];
  if (evil) return null;
  return null;
}

/** 提交夜间行动后的回执。 */
export function snvActionNote(room, idx, role, targets, chars = []) {
  const t = targets[0];
  const tl = t != null ? `${t + 1} 号「${room.seats[t].name}」` : '';
  const night = `第 ${room.day} 夜：`;
  if (role === 'philosopher') return chars.length ? `${night}你选择获得【${roleName(chars[0])}】的能力。` : `${night}你今晚不使用哲学家的能力。`;
  if (role === 'seamstress') return targets.length ? `${night}你选择比较 ${targets.map(x => `${x + 1}号`).join(' 与 ')} 的阵营。` : `${night}你今晚不使用女裁缝的能力。`;
  if (role === 'snakecharmer') return `${night}你对 ${tl}吹响了蛇笛。`;
  if (role === 'witch') return `${night}你诅咒了 ${tl}。`;
  if (role === 'cerenovus') return `${night}你让 ${tl}明天"疯狂"地证明自己是【${roleName(chars[0])}】。`;
  if (role === 'pithag') return `${night}你选择把 ${tl}变成【${roleName(chars[0])}】。`;
  if (['fanggu', 'nodashii', 'vortox', 'vigormortis'].includes(role)) return `${night}你选择在暗夜中袭击 ${tl}。`;
  if (role === 'dreamer') return `${night}你走进了 ${tl}的梦境。`;
  return null;
}

/** 夜间行动提示（玩家在行动阶段看到的文字）。 */
export function snvNightPrompt(room, i, choice) {
  if (!choice) return null;
  const role = roleName(room.seats[i].ability ?? room.seats[i].role);
  const parts = [];
  if (choice.players) parts.push(`点击圆桌上的 ${choice.players} 名${choice.aliveOnly ? '存活' : ''}玩家${choice.notSelf ? '（不能选自己）' : ''}`);
  if (choice.characters) parts.push(`选择${choice.characters.label || '一个角色'}`);
  const opt = choice.optional ? '；也可以直接提交，今晚不使用能力' : '';
  return `【${role}】请${parts.join('，并')}${opt}。`;
}
