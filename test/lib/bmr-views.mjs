import { seededRandom, setRandomStreams, shuffle, setupRand } from '../../core/random.mjs';
import { applySetupPlan } from '../../rules/setup.mjs';
import { checkNightComplete } from '../../rules/night.mjs';
import { resolvePending } from '../../rules/decision.mjs';
import { bmrValidateSetup } from '../../editions/bmr/setup.mjs';
import { bmrTestRoom } from './bmr.mjs';

// 经真实发牌和夜间队列产生视图样本。打乱座位，包含三种按顺序改变本人的效果。
export function viewGame(seed) {
  const rand = seededRandom('bmr-view-' + seed);
  setRandomStreams({ setup: rand, rule: rand, misc: rand, id: rand });
  try {
    const roles = shuffle(['lunatic', 'zombuul', 'exorcist', 'devilsadvocate', 'grandmother',
      'assassin', 'goon', 'gossip', 'fool', 'moonchild', 'professor', 'courtier'], setupRand);
    const room = bmrTestRoom(roles, 1);
    room.storyteller = { name: '主持', playerToken: 'st' };
    room.nightMinMs = 60000;
    const i = r => roles.indexOf(r);
    applySetupPlan(room, bmrValidateSetup(room, { roles, lunaticDemon: 'shabaloth', grandchild: i('gossip') }), '主持');
    room.day = 2;
    const player = r => room.seats[i(r)];
    Object.assign(player('gossip'), { alive: false, ghostVote: false, nightDone: true });
    player('assassin').nightTargets = [i('zombuul')];
    player('zombuul').nightTargets = [i('fool')];
    player('exorcist').nightTargets = [i('grandmother')];
    player('devilsadvocate').nightTargets = [i('goon')];
    player('lunatic').nightTargets = [i('exorcist'), i('assassin')];
    player('professor').nightTargets = [i('gossip')];
    player('courtier').nightChars = ['grandmother'];
    for (const s of room.seats) s.nightDone = true;
    checkNightComplete(room);
    while (room.stPending) resolvePending(room, room.stPending.recommended, null, '测试');
    return room;
  } finally { setRandomStreams(null); }
}
