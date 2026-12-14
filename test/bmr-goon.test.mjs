import test from 'node:test';
import assert from 'node:assert/strict';
import { runNightQueue } from '../rules/night.mjs';
import { alignOf } from '../rules/seats.mjs';
import { isDrunk } from '../rules/status.mjs';
import { bmrOnTargetedTonight } from '../editions/bmr/hooks.mjs';
import { bmrTestRoom } from './lib/bmr.mjs';
import { arrayOf, forAll, integer, pick, record } from './lib/pbt.mjs';

test('Property 16 仅首个选中健康莽夫的人醉酒并决定阵营，当晚后续选择正常结算', () => {
  const action = record({ by: integer(1, 4), align: pick(['good', 'evil']), poisoned: pick([true, false]) });
  forAll('莽夫', arrayOf(action, { min: 1, max: 16 }), actions => {
    const room = bmrTestRoom(['goon', 'sailor', 'gambler', 'assassin', 'po']);
    const first = actions.find(x => !x.poisoned);
    for (const { by, align, poisoned } of actions) {
      room.seats[by].align = align;
      if (poisoned) room.reminders.push({ key: 'poisoned', seat: 0, source: 'st' });
      bmrOnTargetedTonight(room, by, 0);
      room.reminders = room.reminders.filter(r => r.key !== 'poisoned');
    }
    assert.equal(alignOf(room, 0), first?.align ?? 'good');
    assert.deepEqual(room.ledger.filter(e => e.t === 'bmr_goon').map(e => e.by), first ? [first.by] : []);
    for (let j = 1; j <= 4; j++) assert.equal(isDrunk(room, j), first?.by === j);
    room.day++;
    assert.ok(room.seats.every((_, j) => !isDrunk(room, j)));
    assert.ok(bmrOnTargetedTonight(room, 2, 0));
  }, { runs: 300 });
});

test('侍臣选择角色不触发莽夫，刺客第一次选中莽夫仍令其死亡并转邪恶', () => {
  for (const source of ['courtier', 'assassin']) {
    const room = bmrTestRoom(['goon', source, 'gambler', 'gossip', 'po']);
    if (source === 'courtier') room.seats[1].nightChars = ['goon'];
    else room.seats[1].nightTargets = [0];
    runNightQueue(room);
    assert.equal(room.seats[0].alive, source === 'courtier');
    assert.equal(alignOf(room, 0), source === 'courtier' ? 'good' : 'evil');
    assert.equal(isDrunk(room, 1), source === 'assassin');
    assert.equal(isDrunk(room, 0), source === 'courtier');
  }
});

test('沙巴洛斯和蓄力珀按顺序结算到莽夫为止，后续刺客仍能正常击杀', () => {
  for (const demon of ['po', 'shabaloth']) {
    for (const first of [true, false]) {
      const room = bmrTestRoom(['goon', 'gossip', 'minstrel', 'assassin', demon]);
      room.seats[4].nightTargets = first ? [0, 1] : [1, 0];
      if (demon === 'po') {
        room.seats[4].poCharge = true;
        room.seats[4].nightTargets.push(2);
      }
      room.seats[3].nightTargets = [0];
      runNightQueue(room);
      assert.deepEqual(room.night.deaths, first ? [0] : [1, 0]);
      assert.ok(isDrunk(room, 4) && !isDrunk(room, 3));
      assert.equal(alignOf(room, 0), 'evil');
    }
  }
});
