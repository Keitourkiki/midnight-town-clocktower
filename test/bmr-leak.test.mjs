import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeRoomForViewer } from '../rules/view.mjs';
import { releaseDawn } from '../rules/night.mjs';
import { createCloudSnapshot, decodeCloudSnapshotForViewer, ensureCloudKeys } from '../cloud.mjs';
import { viewGame } from './lib/bmr-views.mjs';

const secret = /"(feigned|feigning|bmrOncePer|bmrMastermind|bmrLunaticDemon|grandchild|pukkaCharge|poCharge|pukkaTarget|drunkenness|protection|exorcistTarget|devilsAdvocateSeat|gossipToday|truth|moonchildPending)":/;

test('Property 8 本人与旁观者均不见魔典数据，黎明前冻结能力、阵营、复活与幽灵票', async () => {
  for (let seed = 0; seed < 16; seed++) {
    const room = viewGame(seed);
    await ensureCloudKeys(room);
    const zombie = room.seats.find(s => s.role === 'zombuul');
    assert.ok(zombie.feigned);
    for (const dawn of [false, true]) {
      if (dawn) { room.night.holdUntil = 0; releaseDawn(room); }
      const snap = await createCloudSnapshot(room);
      assert.doesNotMatch(JSON.stringify(snap), secret);
      for (const token of ['spectator', ...room.seats.map(s => s.playerToken)]) {
        const views = [sanitizeRoomForViewer(room, token), await decodeCloudSnapshotForViewer(snap, token)];
        for (const view of views) {
          assert.doesNotMatch(JSON.stringify(view), secret);
          assert.equal(view.seats[zombie.index].alive, !dawn);
          assert.ok(!view.storytellerView && !view.grimoire);
          for (const s of view.seats) {
            const role = room.seats[s.index].role;
            if (role === 'gossip') assert.deepEqual([s.alive, s.ghostVote], [dawn, dawn]);
            if (s.index !== view.viewer.seat) {
              assert.deepEqual([s.role, s.roleAlign, s.nightDone, s.nightTargets], [null, null, null, []]);
              continue;
            }
            if (role === 'lunatic') assert.deepEqual([s.role, s.roleAlign], ['shabaloth', 'evil']);
            if (role === 'goon') assert.equal(s.roleAlign, dawn ? 'evil' : 'good');
            if (role === 'zombuul') assert.equal(Boolean(view.viewer.keepsAbility), dawn);
            if (['assassin', 'professor', 'courtier'].includes(role)) assert.equal(view.viewer.abilityUsed, dawn);
          }
          assert.ok(view.logs.every(m => m.kind !== 'private' || m.seat === view.viewer.seat));
        }
      }
    }
  }
});
