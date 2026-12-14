import { miscRand, shuffle } from '../../core/random.mjs';
import { bmrApparentAlive, bmrDiedToday, bmrPoChargeOf } from './common.mjs';
import { BMR_GROUPS, BMR_ROLES } from './roles.mjs';

const bmrCharacterChoice = () => ({ count: 1, pool: Object.keys(BMR_ROLES) });
const bmrUnused = (room, i, key) => !room.seats[i].bmrOncePer?.[key];

export function bmrDemonChoice(room, i, demon) {
  if (demon === 'pukka') return { players: 1 };
  if (room.day === 1) return null;
  if (demon === 'shabaloth') return { players: 2 };
  if (demon === 'zombuul') return bmrDiedToday(room) ? null : { players: 1 };
  if (demon === 'po') return bmrPoChargeOf(room, i) === 3 ? { players: 3 } : { players: 1, optional: true };
  return null;
}

// 依据设计文档第 5 节。旅店老板先于侍臣，教授先于造谣者。
export const BMR_NIGHT = {
  lunatic: { order: [8, 20], choice: (room, i) => bmrDemonChoice(room, i, room.bmrLunaticDemon) },
  sailor: { order: [11, 4], choice: () => ({ players: 1, aliveOnly: true }) },
  innkeeper: { order: [0, 8], choice: room => room.day > 1 ? { players: 2 } : null },
  courtier: { order: [19, 9], choice: (room, i) => bmrUnused(room, i, 'courtier')
    ? { players: 0, characters: bmrCharacterChoice(), optional: true, once: true } : null },
  godfather: { order: [21, 37], choice: room => room.day > 1 && bmrDiedToday(room, s => BMR_GROUPS.outsider.includes(s.role))
    ? { players: 1 } : null },
  devilsadvocate: { order: [22, 13], choice: (room, i) => ({
    players: 1, aliveOnly: true, excludeLast: true, exclude: [room.seats[i].lastDevilsAdvocate].filter(Number.isInteger)
  }) },
  pukka: { order: [28, 26], choice: (room, i) => bmrDemonChoice(room, i, 'pukka') },
  grandmother: { order: [40, 51] },
  chambermaid: { order: [51, 70], choice: () => ({ players: 2, notSelf: true, aliveOnly: true }) },
  gambler: { order: [0, 10], choice: room => room.day > 1 ? { players: 1, characters: bmrCharacterChoice() } : null },
  exorcist: { order: [0, 21], choice: (room, i) => room.day > 1
    ? { players: 1, excludeLast: true, exclude: [room.seats[i].lastExorcist].filter(Number.isInteger) } : null },
  zombuul: { order: [0, 25], choice: (room, i) => bmrDemonChoice(room, i, 'zombuul') },
  shabaloth: { order: [0, 27], choice: (room, i) => bmrDemonChoice(room, i, 'shabaloth') },
  po: { order: [0, 28], choice: (room, i) => bmrDemonChoice(room, i, 'po') },
  assassin: { order: [0, 36], choice: (room, i) => room.day > 1 && bmrUnused(room, i, 'assassin')
    ? { players: 1, optional: true, once: true } : null },
  professor: { order: [0, 38], choice: (room, i) => room.day > 1 && bmrUnused(room, i, 'professor') && room.seats.some(s => !s.alive)
    ? { players: 1, deadOnly: true, optional: true, once: true } : null },
  gossip: { order: [0, 43] },
  moonchild: { order: [0, 50] }
};

export function bmrBotTargets(room, i, role, choice) {
  if (choice.optional && miscRand() < 0.5) return [];
  const candidates = room.seats.map((_, j) => j).filter(j =>
    !(choice.notSelf && i === j) && !choice.exclude?.includes(j)
    && (!choice.aliveOnly || bmrApparentAlive(room, j)) && (!choice.deadOnly || !room.seats[j].alive));
  return {
    targets: shuffle(candidates, miscRand).slice(0, choice.players),
    characters: choice.characters ? shuffle(choice.characters.pool, miscRand).slice(0, choice.characters.count) : []
  };
}
