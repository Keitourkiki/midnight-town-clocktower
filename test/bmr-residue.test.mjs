import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAction } from '../rules/actions.mjs';
import { editionById } from '../rules/registry.mjs';
import { seededRandom, setRandomSource } from '../core/random.mjs';
import { releaseDawn } from '../rules/night.mjs';
import { viewGame } from './lib/bmr-views.mjs';

test('Property 15 任意阵营终局，持久化后同房重开与切换剧本均清除黯月状态', () => {
  const ed = editionById('bmr');
  const preview = ed.preview;
  try {
    ed.preview = false;
    for (let seed = 0; seed < 30; seed++) {
      let room = viewGame(seed);
      setRandomSource(seededRandom('reopen-' + seed));
      room.night.holdUntil = 0;
      releaseDawn(room);
      const gossip = room.setupRoles.indexOf('gossip');
      applyAction(room, 'declare_public', { statement: { k: 'role_in_play', role: 'gossip' } }, 'p' + gossip);
      room.bmrMastermind = { day: 1, extraExecuted: false };
      room.bmrMoonchildPending = { seat: 0, deadline: 1234 };
      room.seats[seed % room.seats.length].poCharge = true;
      room.seats[1].pukkaCharge = true;
      room.llmTasks = [{ kind: 'bmr_gossip', seat: gossip, day: 2, deadline: 1000 }];
      applyAction(room, 'st_tool', { tool: 'end', align: seed % 2 ? 'good' : 'evil' }, 'st');
      room = JSON.parse(JSON.stringify(room));
      const edition = ['bmr', 'tb', 'snv'][seed % 3];
      applyAction(room, 'set_edition', { edition }, 'p0');
      applyAction(room, 'start', {}, 'p0');
      assert.equal(room.phase, 'setup');
      assert.ok(!room.bmrMastermind && !room.bmrMoonchildPending && !room.bmrLunaticDemon);
      assert.deepEqual([room.ledger, room.reminders, room.llmTasks, room.decisionQueue], [[], [], [], []]);
      for (const s of room.seats) {
        assert.deepEqual([s.feigned, s.poCharge, s.pukkaCharge, s.bmrOncePer, s.lastExorcist, s.lastDevilsAdvocate],
          [false, false, false, {}, null, null]);
        assert.ok(s.alive && s.ghostVote && !s.keepsAbility);
      }
      applyAction(room, 'st_setup', { op: 'confirm' }, 'st');
      assert.equal(room.phase, 'night');
      assert.ok(!room.ledger.some(e => e.t === 'bmr_gossip'));
      assert.equal(Boolean(room.bmrLunaticDemon), room.setupRoles.includes('lunatic'));
    }
  } finally {
    setRandomSource(null);
    if (preview === undefined) delete ed.preview;
    else ed.preview = preview;
  }
});
