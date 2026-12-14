import test from 'node:test';
import assert from 'node:assert/strict';
import { endDay } from '../rules/day.mjs';
import { setStorytellerConfigState } from '../rules/st-tools.mjs';
import { bmrResolveExecution } from '../editions/bmr/hooks.mjs';
import { bmrTestRoom } from './lib/bmr.mjs';
import { forAll, pick, record } from './lib/pbt.mjs';

function trial(role, ruling = 'no') {
  const room = bmrTestRoom([role, 'devilsadvocate', 'pacifist', 'gossip', role === 'zombuul' ? 'minstrel' : 'po']);
  Object.assign(room, { phase: 'day', night: null, storyteller: { playerToken: 'st', name: '主持' } });
  setStorytellerConfigState(room, { playerToken: 'st', rulings: { pacifist: ruling } });
  return room;
}

test('Property 5 处决按代言人、和平主义者、通用死亡管线的顺序结算，逐日核对处决和死亡', () => {
  const state = pick(['healthy', 'drunk', 'poisoned', 'dead']);
  const bool = pick([true, false]);
  forAll('处决', record({ role: pick(['gossip', 'sailor', 'fool', 'zombuul']), good: bool,
    da: state, pac: state, picked: bool, healthyThen: bool, save: bool, used: bool, sick: bool, dead: bool }),
  ({ role, good, da, pac, picked, healthyThen, save, used, sick, dead }) => {
    const room = trial(role, save ? 'yes' : 'no');
    const s = room.seats[0];
    Object.assign(s, { alive: !dead, align: good ? 'good' : 'evil', feigned: !dead && role === 'zombuul' && used });
    s.bmrOncePer.fool = used;
    if (sick) room.reminders.push({ key: 'drunk', source: 'st', seat: 0 });
    for (const [seat, status] of [[1, da], [2, pac]]) {
      if (status === 'dead') room.seats[seat].alive = false;
      else if (status !== 'healthy') room.reminders.push({ key: status, source: 'st', seat });
    }
    room.ledger.push({ t: 'bmr_da', day: 2, seat: 1, target: picked ? 0 : 3, healthy: healthyThen });
    const protectedDA = picked && healthyThen && da === 'healthy';
    const ask = !dead && !protectedDA && good && pac === 'healthy';
    const intrinsic = !sick && (role === 'sailor' || (!used && ['fool', 'zombuul'].includes(role)));
    const died = !dead && !protectedDA && !(ask && save) && !intrinsic;
    assert.equal(bmrResolveExecution(structuredClone(room), 0).died, died);
    room.onTheBlock = { seat: 0, votes: 5 };
    endDay(room);
    assert.deepEqual(room.ledger.filter(e => e.t === 'execution'), [{ t: 'execution', day: 2, seat: 0, died }]);
    assert.equal(room.ledger.filter(e => e.t === 'death' && e.cause === 'exec').length, Number(died));
    assert.equal(room.stLog.some(e => e.title.includes('和平主义者')), ask);
    assert.equal(room.ledger.some(e => e.t === 'bmr_da_saved'), !dead && protectedDA);
    assert.equal(s.alive, !dead && !died);
  }, { runs: 500 });
});

test('代言人的保护优先，不消耗弄臣能力。和平主义者选择照常结算时仍应用弄臣免死', () => {
  const room = trial('fool');
  room.ledger.push({ t: 'bmr_da', day: 2, seat: 1, target: 0, healthy: true });
  assert.ok(!bmrResolveExecution(room, 0).died);
  assert.ok(!room.seats[0].bmrOncePer.fool);
  room.day++;
  assert.ok(!bmrResolveExecution(room, 0).died);
  assert.ok(room.seats[0].bmrOncePer.fool);
  assert.ok(bmrResolveExecution(room, 0).died);
});

test('和平主义者三态预设均即时结算，公屏不公布免死来源', () => {
  for (const preset of ['ai', 'yes', 'no']) {
    const room = trial('gossip', preset);
    room.onTheBlock = { seat: 0 };
    endDay(room);
    assert.equal(room.stConfig.rulings.pacifist, preset);
    if (preset !== 'ai') assert.equal(room.seats[0].alive, preset === 'yes');
    assert.ok(!room.stPending);
    assert.doesNotMatch(room.logs.map(m => m.text).join(''), /和平主义者|代言人/);
  }
});
