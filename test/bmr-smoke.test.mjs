import test from 'node:test';
import assert from 'node:assert/strict';
import { editionById } from '../rules/registry.mjs';
import { winAlignOf } from '../rules/win.mjs';
import { shuffle, setupRand } from '../core/random.mjs';
import { playGame, seedGame, unseedGame } from '../scripts/simulate.mjs';

// 仅在隔离的测试进程中开放剧本和固定角色袋。每个种子分别恢复随机流与剧本定义。
function simulateBmr(seed, bag, storyteller) {
  const ed = editionById('bmr');
  const { preview, planSetup } = ed;
  try {
    ed.preview = false;
    ed.planSetup = room => {
      const roles = shuffle(bag, setupRand);
      const draft = ed.validateSetup(room, { roles });
      return { ...draft, ...ed.describeSetup(draft) };
    };
    seedGame(seed);
    const { room } = playGame({ players: bag.length, mode: 'random', edition: 'bmr', storyteller });
    assert.equal(room.phase, 'end', seed);
    assert.ok(room.winner, seed);
    assert.deepEqual([...room.setupRoles].sort(), [...bag].sort(), seed);
    return room;
  } catch (cause) {
    throw new Error(seed + ' ' + cause.message, { cause });
  } finally {
    unseedGame();
    ed.planSetup = planSetup;
    if (preview === undefined) delete ed.preview;
    else ed.preview = preview;
  }
}

test('检查点 11：四种恶魔与驱魔人固定配板，各 10 局都能走到终局', () => {
  for (const demon of editionById('bmr').groups.demon) {
    const bag = [demon, 'exorcist', 'minstrel', 'pacifist', 'mastermind'];
    for (let g = 0; g < 10; g++) simulateBmr('check11-' + demon + '-' + g, bag, g % 2 === 1);
  }
});

test('检查点 14：四恶魔与四爪牙的 16 组固定配板都能终局，主谋只在恶魔真死于处决后延长', t => {
  const ed = editionById('bmr');
  const extended = new Set();
  let games = 0, extensions = 0;
  for (const demon of ed.groups.demon) {
    for (const minion of ed.groups.minion) {
      const bag = [demon, minion, 'exorcist', 'minstrel', minion === 'godfather' ? 'tinker' : 'pacifist'];
      assert.ok(ed.isStandardSetup(bag));
      for (let g = 0; g < 20; g++) {
        const seed = `check14-${demon}-${minion}-${g}`;
        const room = simulateBmr(seed, bag, g % 2 === 1);
        games++;
        const events = JSON.parse(JSON.stringify(room.ledger));
        assert.ok(events.length && events.every(e => e.t && Number.isInteger(e.day)), seed);
        const death = events.find(e => e.t === 'death' && e.cause === 'exec' && e.seat === room.setupRoles.indexOf(demon));
        const trigger = minion === 'mastermind' && death && !events.some(e => e.t === 'death'
          && e.seat === room.setupRoles.indexOf(minion) && e.day <= death.day);
        const extra = events.filter(e => e.t === 'bmr_mastermind_day');
        assert.equal(extra.length, trigger ? 1 : 0, seed);
        if (!trigger) continue;
        extensions++;
        extended.add(demon);
        assert.equal(extra[0].day, death.day + 1, seed);
        const execution = events.find(e => e.day === extra[0].day && (e.t === 'execution' || (e.t === 'death' && e.cause === 'exec')));
        assert.equal(extra[0].seat, execution?.seat ?? null, seed);
        const lostGood = execution && ed.roles[room.setupRoles[execution.seat]][4] === 'good';
        assert.equal(winAlignOf(room.winner), lostGood ? 'evil' : 'good', seed);
      }
    }
  }
  t.diagnostic(`${games} 局全部终局，主谋触发 ${extensions} 局`);
  assert.deepEqual(extended, new Set(ed.groups.demon));
});
