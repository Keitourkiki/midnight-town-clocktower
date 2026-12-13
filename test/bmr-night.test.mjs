import test from 'node:test';
import assert from 'node:assert/strict';
import { seededRandom, setRandomStreams } from '../core/random.mjs';
import { createRoomState } from '../rules/room.mjs';
import { botNightAct, nightChoiceFor, submitNightActionState } from '../rules/night.mjs';
import { BMR_NIGHT } from '../editions/bmr/meta.mjs';
import { BMR_ROLES } from '../editions/bmr/roles.mjs';
import { bmrPoChargeOf, bmrRecordPoChoice } from '../editions/bmr/common.mjs';
import { arrayOf, forAll, integer, pick, record } from './lib/pbt.mjs';

const roleKeys = Object.keys(BMR_ROLES);
const bool = pick([true, false]);

function nightRoom(role, day = 2, n = 7) {
  const room = createRoomState({ code: 'BMR006', seatCount: n, hostName: '甲', hostToken: 'p0' });
  Object.assign(room, { phase: 'night', edition: 'bmr', day, bmrLunaticDemon: 'po', ledger: [], night: null });
  room.seats.forEach((s, i) => Object.assign(s, {
    role: i ? 'gossip' : role, alive: true, occupantType: 'human', nightDone: false, nightTargets: [], nightChars: [],
    playerToken: 'p' + i, bmrOncePer: {}
  }));
  return room;
}

test('黯月初升：首夜与其他夜晚次序、主动与被动步骤', () => {
  const ordered = k => Object.entries(BMR_NIGHT).filter(([, m]) => m.order[k])
    .sort((a, b) => a[1].order[k] - b[1].order[k]).map(([r]) => r).join(' ');
  assert.equal(ordered(0), 'lunatic sailor courtier godfather devilsadvocate pukka grandmother chambermaid');
  assert.equal(ordered(1), 'sailor innkeeper courtier gambler devilsadvocate lunatic exorcist zombuul pukka shabaloth po assassin godfather professor gossip moonchild grandmother chambermaid');
  for (const role of ['grandmother', 'gossip', 'moonchild']) assert.equal(BMR_NIGHT[role].choice, undefined);
  for (const role of ['innkeeper', 'gambler', 'exorcist', 'zombuul', 'shabaloth', 'po', 'assassin', 'godfather', 'professor']) {
    assert.equal(nightChoiceFor(nightRoom(role, 1), 0), null);
  }
  const room = nightRoom('godfather');
  assert.equal(nightChoiceFor(room, 0), null);
  room.seats[2].role = 'tinker';
  room.ledger.push({ t: 'death', cause: 'exec', day: 1, seat: 2 });
  assert.equal(nightChoiceFor(room, 0).players, 1);
  room.seats[0].role = 'zombuul';
  assert.equal(nightChoiceFor(room, 0), null);
});

function accepts(room, spec, targets, characters) {
  if (!targets.length && !characters.length && spec?.optional) return true;
  if (targets.length !== (spec?.players ?? 0) || characters.length !== (spec?.characters?.count ?? 0)) return false;
  if (new Set(targets).size !== targets.length || new Set(characters).size !== characters.length) return false;
  if (!characters.every(k => spec.characters.pool.includes(k))) return false;
  return targets.every(i => room.seats[i] && !(spec.notSelf && i === 0) && !spec.exclude?.includes(i)
    && (!spec.aliveOnly || (room.seats[i].alive && !room.seats[i].feigned)) && (!spec.deadOnly || !room.seats[i].alive));
}

test('Property 2：提交与补位按相同规格校验，目标按选择顺序保存', () => {
  const gen = record({ role: pick(roleKeys), n: integer(5, 15), day: integer(1, 5), used: bool, charged: bool,
    alive: arrayOf(bool, { min: 15, max: 15 }), last: integer(0, 4), seed: integer(0, 100000),
    targets: arrayOf(integer(-1, 10), { max: 3 }), characters: arrayOf(pick(['imp', 'fool', 'po', 'unknown']), { max: 1 }) });
  forAll('夜间选择', gen, ({ n, role, day, used, charged, alive, last, targets, characters, seed }) => {
    const room = nightRoom(role, day, n);
    const s = room.seats[0];
    Object.assign(s, { lastExorcist: last, lastDevilsAdvocate: last, poCharge: charged, bmrOncePer: { [role]: used } });
    room.seats.forEach((seat, i) => { seat.alive = i < 2 || alive[i]; });
    const spec = nightChoiceFor(room, 0);
    const submit = () => submitNightActionState(room, { playerToken: 'p0', targets, characters });
    if (accepts(room, spec, targets, characters)) {
      submit();
      assert.deepEqual(s.nightTargets, targets);
      assert.deepEqual(s.nightChars, characters);
    } else assert.throws(submit, /选择|角色|玩家/);
    Object.assign(s, { occupantType: 'bot', nightDone: false, nightTargets: [], nightChars: [] });
    try {
      setRandomStreams({ misc: seededRandom(seed) });
      botNightAct(room, 0);
      assert.ok(accepts(room, spec, s.nightTargets, s.nightChars));
    } finally {
      setRandomStreams(null);
    }
  }, { runs: 1200 });
});

test('连续选择排除零号座位，教授只选真死，侍女不能选假死或自己', () => {
  const room = nightRoom('exorcist');
  const s = room.seats[0];
  const submit = (...targets) => submitNightActionState(room, { playerToken: 'p0', targets });
  s.lastExorcist = s.lastDevilsAdvocate = 0;
  for (const role of ['devilsadvocate', 'exorcist']) {
    s.role = role;
    assert.throws(() => submit(0), /连续/);
  }
  s.role = 'professor';
  room.seats[1].feigned = true;
  assert.equal(nightChoiceFor(room, 0), null);
  room.seats[2].alive = false;
  assert.throws(() => submit(1), /死亡/);
  submit(2);
  s.role = 'chambermaid';
  assert.throws(() => submit(1, 3), /存活/);
  assert.throws(() => submit(0, 3), /自己/);
  submit(5, 3);
  assert.deepEqual(s.nightTargets, [5, 3]);
});

test('Property 3：珀与疯子按各自上次唤醒独立蓄力，不受醉毒、跳过唤醒影响', () => {
  const gen = record({ seat: integer(0, 1), woke: bool, empty: bool, drunk: bool, poisoned: bool });
  forAll('蓄力历史', arrayOf(gen, { min: 1, max: 32 }), events => {
    const room = nightRoom('po');
    room.seats[1].role = 'lunatic';
    const expected = [1, 1];
    for (const { seat, woke, empty, drunk, poisoned } of events) {
      room.reminders = ['drunk', 'poisoned'].filter((_, i) => i ? poisoned : drunk).map(key => ({ key, seat, source: 'st' }));
      if (woke) {
        const targets = empty && expected[seat] === 1 ? [] : [2, 3, 4].slice(0, expected[seat]);
        bmrRecordPoChoice(room, seat, targets);
        expected[seat] = targets.length ? 1 : 3;
      }
      for (const i of [0, 1]) {
        assert.equal(bmrPoChargeOf(room, i), expected[i]);
        const spec = nightChoiceFor(room, i);
        assert.equal(spec.players, expected[i]);
        assert.equal(Boolean(spec.optional), expected[i] === 1);
      }
    }
  });
});
