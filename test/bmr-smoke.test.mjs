import test from 'node:test';
import assert from 'node:assert/strict';
import { editionById } from '../rules/registry.mjs';
import { shuffle, setupRand } from '../core/random.mjs';
import { playGame, seedGame, unseedGame } from '../scripts/simulate.mjs';

test('检查点 11：四种恶魔与驱魔人固定配板，各 10 局都能走到终局', () => {
  const ed = editionById('bmr');
  const { preview, planSetup } = ed;
  try {
    // 仅在隔离的测试进程中开放剧本。用没有夜间选择的角色补齐五座。
    ed.preview = false;
    for (const demon of ed.groups.demon) {
      ed.planSetup = room => {
        const roles = shuffle([demon, 'exorcist', 'minstrel', 'pacifist', 'mastermind'], setupRand);
        const draft = ed.validateSetup(room, { roles });
        return { ...draft, ...ed.describeSetup(draft) };
      };
      for (let g = 0; g < 10; g++) {
        const seed = 'check11-' + demon + '-' + g;
        try {
          seedGame(seed);
          const { room } = playGame({ players: 5, mode: 'random', edition: 'bmr', storyteller: g % 2 === 1 });
          assert.equal(room.phase, 'end', seed);
          assert.ok(room.winner && room.setupRoles.includes(demon) && room.setupRoles.includes('exorcist'), seed);
        } catch (cause) {
          throw new Error(seed + ' ' + cause.message, { cause });
        } finally {
          unseedGame();
        }
      }
    }
  } finally {
    ed.planSetup = planSetup;
    if (preview === undefined) delete ed.preview;
    else ed.preview = preview;
  }
});
