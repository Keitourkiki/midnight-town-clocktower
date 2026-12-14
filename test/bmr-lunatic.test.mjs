import test from 'node:test';
import assert from 'node:assert/strict';
import { applySetupPlan } from '../rules/setup.mjs';
import { bmrValidateSetup } from '../editions/bmr/setup.mjs';
import { bmrTestRoom } from './lib/bmr.mjs';
import { sanitizeRoomForViewer } from '../rules/view.mjs';
import { checkWin } from '../rules/win.mjs';
import { checkNightComplete, nightChoiceFor, runNightQueue } from '../rules/night.mjs';
import { ensureCloudKeys, createCloudSnapshot, decodeCloudSnapshotForViewer } from '../cloud.mjs';
import { isDrunk } from '../rules/status.mjs';

function deal(n, lunaticDemon = 'pukka') {
  const roles = ['lunatic', 'po', 'assassin', 'goon', 'minstrel', 'pacifist', 'gossip', 'mastermind'].slice(0, n);
  const room = bmrTestRoom(roles, 1);
  const plan = bmrValidateSetup(room, { roles, lunaticDemon, lunaticMinions: [2, 2, 0, 5], lunaticBluffs: ['fool', 'goon', 'sailor'] });
  applySetupPlan(room, plan, '主持');
  return room;
}

test('疯子首夜伪装与真恶魔私信，5、6 人不发爪牙和伪装，普卡式选择不下毒', () => {
  for (const n of [5, 6, 7, 8]) {
    const room = deal(n);
    const mine = room.logs.filter(m => m.seat === 0).map(m => m.text).join('\n');
    assert.match(mine, /秘密身份是【普卡】（邪恶阵营/);
    assert.doesNotMatch(mine, /疯子/);
    assert.equal(mine.includes('你的爪牙同伴是'), n >= 7);
    if (n >= 7) {
      assert.ok(mine.includes('3号'));
      assert.equal(mine.includes('6号'), n === 8);
      assert.match(mine, /弄臣、莽夫、水手/);
    }
    assert.ok(room.logs.some(m => m.seat === 1 && /1 号.*是疯子/.test(m.text)));
    room.seats[0].nightTargets = [3];
    for (const s of room.seats) s.nightDone = true;
    checkNightComplete(room);
    assert.equal(room.seats[3].align, 'good');
    assert.ok(isDrunk(room, 0));
    assert.ok(!room.reminders.some(r => r.key === 'poisoned'));
    assert.deepEqual(room.logs.filter(m => /今晚选择了4 号/.test(m.text)).map(m => m.seat), [1]);
  }
});

test('疯子珀独立蓄力，三人选择按序私报且不击杀', () => {
  const room = bmrTestRoom(['lunatic', 'po', 'gossip', 'minstrel', 'pacifist']);
  room.bmrLunaticDemon = 'po';
  room.seats[1].nightTargets = [3];
  runNightQueue(room);
  assert.match(room.night.outbox[0].text, /没有选择/);
  assert.equal(nightChoiceFor(room, 0).players, 3);
  assert.equal(nightChoiceFor(room, 1).players, 1);
  room.day++;
  room.night.done = [];
  room.seats[0].nightTargets = [4, 2, 1];
  room.seats[1].nightTargets = [];
  runNightQueue(room);
  assert.match(room.night.outbox.at(-1).text, /5 号、3 号、2 号/);
  assert.deepEqual(room.night.deaths, [3]);
  assert.equal(nightChoiceFor(room, 0).players, 1);
});

test('疯子本地与云端本人视图一致，入夜冻结并在终局揭晓', async () => {
  const room = deal(7);
  await ensureCloudKeys(room);
  for (const phase of ['night', 'resolving', 'end']) {
    if (phase === 'resolving') {
      room.nightMinMs = 50000;
      room.seats[0].nightTargets = [4];
      for (const s of room.seats) s.nightDone = true;
      checkNightComplete(room);
      assert.equal(room.night.seatAtStart[0].role, 'pukka');
    }
    const end = phase === 'end';
    if (end) {
      room.winner = '善良阵营获胜';
      checkWin(room);
      assert.match(room.logs.at(-1).text, /疯子\(以为是普卡\)/);
    }
    const snap = await createCloudSnapshot(room);
    for (const token of ['p0', 'p2', 'watch']) {
      const mine = token === 'p0';
      for (const v of [sanitizeRoomForViewer(room, token), await decodeCloudSnapshotForViewer(snap, token)]) {
        const s = v.seats[0];
        assert.equal(s.role, end ? 'lunatic' : mine ? 'pukka' : null);
        assert.equal(s.roleAlign, end ? 'good' : mine ? 'evil' : null);
        if (end) assert.equal(s.roleName, '疯子(以为是普卡)');
        if (mine && !end) {
          assert.equal(v.viewer.align, 'evil');
          assert.doesNotMatch(JSON.stringify(v), /疯子|lunatic/);
          if (phase === 'night') assert.match(v.viewer.nightPrompt, /普卡/);
        }
      }
    }
  }
});
