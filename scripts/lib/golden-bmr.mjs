// 固定操作序列。全部通过动作、定时器及服务器回调推进，包括说书人离房和断点恢复。
import crypto from 'node:crypto';
import { CLOCK_BASE, esmApi, makeCanon } from './golden-driver.mjs';
import { checkBmrRoom } from './oracle-bmr.mjs';

export const BMR_SCENARIOS = [
  ['feign', 'zombuul assassin chambermaid fool gambler', [0, 0], { persist: true }],
  ['mastermind', 'po mastermind chambermaid fool professor', [0, 2]],
  ['dead', 'po godfather lunatic grandmother chambermaid gossip fool', [5, 5, 0], { persist: true }],
  ['fool', 'pukka devilsadvocate fool chambermaid grandmother', [2, 0]],
  ['professor', 'po assassin professor grandmother chambermaid gossip fool', [5, 0], { persist: true }],
  ['goon', 'pukka godfather goon gossip chambermaid fool grandmother', [0]],
  ['moon', 'shabaloth godfather moonchild chambermaid professor fool grandmother', [2, 0]],
  ['tinker', 'po godfather tinker chambermaid innkeeper grandmother fool', [0], { tinker: true }],
  ['leave', 'pukka assassin grandmother chambermaid gossip', [0], { leave: true }],
  ['advisor', 'po assassin gossip chambermaid sailor grandmother fool', [6, 0], { leave: true, advisor: true, persist: true }],
  ['regurgitate', 'shabaloth devilsadvocate chambermaid gossip professor sailor fool grandmother minstrel', [6, 8, 0]],
  ['charge', 'po devilsadvocate chambermaid innkeeper gossip grandmother fool', [6, 3, 0]],
  ['ai', null, [], { persist: true }]
].map(([id, bag, votes, flags], j) => ({
  edition: 'bmr', id: 'bmr-' + id, seed: 'bmr-v1-' + j, roles: bag?.split(' '), votes, ...flags
}));

export async function runBmrScenario(sc, { api: A = esmApi, onStep = null } = {}) {
  const ed = A.editionById('bmr');
  let time = CLOCK_BASE;
  A.setClock(() => time);
  A.setRandomStreams(Object.fromEntries(['setup', 'rule', 'misc', 'id'].map(k => [k, A.seededRandom(sc.seed + ':' + k)])));
  try {
    return drive();
  } finally {
    A.setClock(null);
    A.setRandomStreams(null);
    A.setRandomSource(null);
  }

  function drive() {
    const canon = makeCanon();
    const hash = value => crypto.createHash('sha256').update(canon(value)).digest('hex').slice(0, 16);
    const tokens = Array.from({ length: sc.roles?.length ?? 7 }, (_, i) => 'bmr-' + i);
    const host = tokens[0], st = 'bmr-st';
    const viewers = [...tokens, st, 'bmr-public'];
    const coverage = {}, digests = [];
    const bump = k => { coverage[k] = (coverage[k] || 0) + 1; };
    let room;
    function run(action, fn, token, payload) {
      time += 250;
      fn();
      const views = new Map(viewers.map(t => [t, A.sanitizeRoomForViewer(room, t)]));
      const label = { action, token, payload };
      const h = crypto.createHash('sha256');
      h.update(canon(label));
      for (const v of views.values()) h.update(canon(v));
      digests.push(h.digest('hex').slice(0, 16));
      onStep?.({ index: digests.length - 1, label, ok: true, err: null, views, room });
      bump('操作/' + action);
    }
    const act = (action, payload = {}, token = host) => run(action, () => A.applyAction(room, action, payload, token), token, payload);
    run('create', () => {
      room = A.createRoomState({ code: 'BMR001', hostName: '房主', hostToken: host, fillBots: false, seatCount: tokens.length });
      room.nightMinMs = 0;
    });
    for (let i = 1; i < tokens.length; i++) act('join', { name: '玩家' + i, preferredSeat: i }, tokens[i]);
    act('set_edition', { edition: 'bmr' });
    if (sc.roles) act('claim_storyteller', { name: '说书人' }, st);
    act('st_config', { mode: 'balanced', intensity: .7 }, sc.roles ? st : host);
    act('start');
    if (sc.roles) {
      act('st_setup', { op: 'update', roles: sc.roles, grandchild: 2, lunaticDemon: 'pukka' }, st);
      act('st_setup', { op: 'confirm' }, st);
      if (sc.leave) {
        act('claim_storyteller', { leave: true }, st);
        bump('说书人离席');
      }
    }
    if (sc.advisor) room.advisor = 'llm';
    const roles = room.setupRoles;
    const demon = roles.findIndex(r => ed.groups.demon.includes(r));
    const seats = tokens.map((_, i) => i);
    const visible = i => room.seats[i].alive && !room.seats[i].feigned;
    const done = new Set();
    function once(k) {
      if (done.has(k)) return false;
      done.add(k);
      return true;
    }
    function night(i) {
      const c = A.nightChoiceFor(room, i);
      if (!c) return act('night_action', {}, tokens[i]);
      const r = roles[i];
      const allowed = seats.filter(j => !(c.notSelf && i === j) && (!c.aliveOnly || visible(j))
        && (!c.deadOnly || !room.seats[j].alive) && !c.exclude?.includes(j));
      const prefer = {
        pukka: [roles.indexOf('goon'), 3], shabaloth: [3, 4], godfather: [2],
        devilsadvocate: [1, 4], sailor: [5], innkeeper: [5, 6], exorcist: [1],
        po: [3, 4, 5], chambermaid: [1, 0], gambler: [demon]
      }[r] || [];
      const skip = c.optional && (r === 'assassin' || r === 'courtier' || r === 'po' && room.day === 2
        || r === 'professor' && sc.id !== 'bmr-professor');
      const targets = skip ? [] : [...new Set([...prefer, ...allowed])].filter(x => allowed.includes(x)).slice(0, c.players);
      const characters = !skip && c.characters ? [roles[demon]] : [];
      act('night_action', { targets, characters }, tokens[i]);
    }
    while (room.phase !== 'end') {
      if (digests.length > 220) throw new Error(sc.id + ' 未能终局');
      const day = room.day;
      const p = room.stPending;
      if (sc.persist && (day >= 2 || p) && once('persist')) {
        run('persist', () => { room = JSON.parse(JSON.stringify(room)); A.ensureRoomFields(room); });
      } else if (p?.awaiting === 'advisor') {
        const payload = { pendingId: p.id, key: p.advisorKeys[0], reason: '采纳合法选项', model: 'fixture' };
        run('advisor', () => A.applyAdvisorResult(room, payload), null, payload);
      } else if (p?.awaiting === 'timer' || room.night?.awaitDawn) {
        run('timer', () => { time = Math.max(time, A.nextTimerAt(room)); A.runTimers(room); });
      } else if (p) {
        const key = p.kind === 'bmr_regurgitate' ? p.candidates.find(c => c.key !== 'none')?.key
          : p.kind === 'bmr_tinker' ? 'no' : p.recommended;
        act('st_decide', { pendingId: p.id, key: key ?? p.recommended }, st);
      } else if (room.llmTasks?.length) {
        const payload = { id: room.llmTasks[0].id, result: { statement: { k: 'role_in_play', role: 'po' } } };
        run('translate', () => A.applyLlmTaskResult(room, payload), null, payload);
      } else if (room.bmrMoonchildPending) {
        const i = room.bmrMoonchildPending.seat;
        act('day_ability', { ability: 'moonchild', targetSeat: seats.find(j => i !== j && visible(j)) }, tokens[i]);
      } else if (room.night?.wake) {
        const w = room.night.wake;
        const targets = seats.filter(j => !(w.notSelf && w.seat === j) && (!w.aliveOnly || visible(j)) && !w.exclude?.includes(j));
        act('night_wake', { targets: w.optional ? [] : targets.slice(0, w.count) }, tokens[w.seat]);
      } else if (room.phase === 'night') {
        const actor = room.seats.find(s => A.hasAbility(s) && !s.nightDone);
        if (!actor || room.night) throw new Error(sc.id + ' 夜晚无可执行步骤');
        night(actor.index);
      } else if (room.phase === 'day') {
        const actor = roles.indexOf('gossip');
        if (sc.advisor && day === 1 && once('gossip')) {
          act('declare_public', { text: '珀在场' }, tokens[actor]);
        } else if (sc.tinker && once('tool')) {
          act('st_tool', { tool: 'tinker_kill', seat: roles.indexOf('tinker') }, st);
        } else if (once('nom' + day)) {
          const targetSeat = sc.votes[day - 1] ?? demon;
          const nom = seats.find(i => visible(i) && i !== targetSeat);
          if (!visible(targetSeat)) bump('提名死亡座位');
          act('nominate', { targetSeat }, tokens[nom]);
          for (const i of seats) {
            if (room.phase !== 'vote') break;
            if (visible(i) || room.seats[i].ghostVote) act('vote', { yes: true }, tokens[i]);
          }
          if (room.phase === 'vote') act('advance', { force: true });
        } else act('advance', { force: true });
      } else throw new Error('意外阶段 ' + room.phase);
    }
    const audit = checkBmrRoom(room);
    if (audit.skipped) throw new Error(audit.skipped);
    const oracle = { checked: audit.checked, skipped: 0, violations: audit.violations };
    const ends = [hash({ rec: A.buildGameRecord(room), review: room.review })];
    const dead = new Set(), fake = new Set();
    for (const e of room.ledger) {
      bump('账本/' + e.t);
      if (e.t === 'death') dead.add(e.seat);
      if (e.t === 'bmr_feign') fake.add(e.seat);
      if (e.t === 'bmr_revive') dead.delete(e.seat);
      if (e.t === 'execution') {
        if (fake.has(e.seat) && e.died) bump('处决假死座位');
        if (dead.has(e.seat) && !e.died) bump('处决真死座位');
        if (!e.died && !dead.has(e.seat) && !fake.has(e.seat)) bump('处决免死');
      }
    }
    for (const r of roles) bump('角色/' + r);
    return { coverage, digests, ends, cloud: [], summary: {
      steps: digests.length, games: 1, winners: [room.winner], finalPhase: room.phase, stalled: false, errors: 0, oracle
    } };
  }
}
