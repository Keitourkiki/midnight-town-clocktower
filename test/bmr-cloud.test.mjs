import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudSnapshot, decodeCloudSnapshotForViewer, ensureCloudKeys } from '../cloud.mjs';
import { sanitizeRoomForViewer } from '../rules/view.mjs';
import { releaseDawn } from '../rules/night.mjs';
import { applyAction } from '../rules/actions.mjs';
import { viewGame } from './lib/bmr-views.mjs';

function contract(v) {
  const { phase, day, viewer, grimoire, storytellerView } = v;
  const seats = v.seats.map(({ index, alive, ghostVote, role, roleName, roleAlign, nightTargets, nightDone }) =>
    ({ index, alive, ghostVote, role, roleName, roleAlign, nightTargets, nightDone }));
  return { phase, day, seats, viewer, grimoire, edition: storytellerView?.edition ?? null };
}

test('Property 9 所有令牌的云端契约与本地一致，声明和魔典私有字段仅在对应密封包内', async () => {
  for (let seed = 0; seed < 12; seed++) {
    const room = viewGame(seed);
    const seat = role => room.setupRoles.indexOf(role);
    await ensureCloudKeys(room);
    for (const where of ['夜间', '白天', '终局']) {
      if (where === '白天') {
        room.night.holdUntil = 0;
        releaseDawn(room);
        applyAction(room, 'declare_public', { statement: { k: 'role_in_play', role: 'po' } }, 'p' + seat('gossip'));
      }
      if (where === '终局') applyAction(room, 'st_tool', { tool: 'end', align: 'evil' }, 'st');
      const snap = JSON.parse(JSON.stringify(await createCloudSnapshot(room)));
      assert.doesNotMatch(JSON.stringify(snap), /"(abilityUsed|declaredToday|gossipToday|pukkaTarget|feigning|mastermind|moonchildPending)":/);
      for (const t of ['st', 'spectator', ...room.seats.map(s => s.playerToken)]) {
        const a = sanitizeRoomForViewer(room, t);
        const b = await decodeCloudSnapshotForViewer(snap, t);
        assert.deepEqual(contract(b), contract(a), where + t);
        if (t === 'st') {
          const x = b.storytellerView.edition;
          assert.deepEqual(x.feigning, [seat('zombuul')]);
          assert.equal(x.exorcistTarget, seat('grandmother'));
          assert.equal(x.devilsAdvocateSeat, seat('goon'));
          assert.equal(x.grandchild, seat('gossip'));
          assert.ok(x.drunkenness.some(r => r.source === 'courtier' && r.untilDay === 5));
          if (where === '白天') assert.equal(x.gossipToday[0].truth, false);
        } else {
          assert.ok(!b.storytellerView && !b.grimoire);
          if (where === '白天' && b.viewer.seat >= 0) assert.equal(b.viewer.declaredToday, b.viewer.seat === seat('gossip'));
        }
      }
    }
  }
});

test('月之子待选仅本人可见，假死僵怖仍有行动提示，公共等待人数不暴露假死', async () => {
  const room = viewGame(47);
  room.night.holdUntil = 0;
  releaseDawn(room);
  const moon = room.seats.find(s => s.role === 'moonchild');
  const demon = room.seats.find(s => s.role === 'zombuul');
  room.onTheBlock = { seat: moon.index, votes: 10 };
  applyAction(room, 'advance', { force: true }, 'st');
  assert.equal(room.phase, 'night');
  await ensureCloudKeys(room);
  const snap = await createCloudSnapshot(room);
  for (const t of ['st', moon.playerToken, demon.playerToken, 'spectator']) {
    const v = await decodeCloudSnapshotForViewer(snap, t);
    assert.deepEqual(contract(v), contract(sanitizeRoomForViewer(room, t)));
    if (t === 'st') assert.equal(v.storytellerView.edition.moonchildPending.seat, moon.index);
    else {
      assert.equal(Boolean(v.viewer.moonchild), t === moon.playerToken);
      assert.equal(v.viewer.nightPending, room.seats.length - 2);
      if (t === demon.playerToken) {
        assert.equal(v.viewer.keepsAbility, true);
        assert.match(v.viewer.nightPrompt, /僵怖/);
      }
      assert.doesNotMatch(JSON.stringify(v), /"feigned"/);
    }
  }
});
