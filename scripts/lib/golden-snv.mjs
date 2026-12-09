// 梦殒春宵的黄金对照：与暗流涌动的驱动（golden-driver.mjs）相同的思路——带种子的随机流与假时钟，
// 每一步之后对所有视角的可见输出取摘要；驱动自己的选择只看视图（以及服务端与引擎之间约定可读的 room.stPending、room.night、room.llmTasks）。
//
// 场景覆盖：四种恶魔、AI 与真人说书人、说书人中途离席交给 AI、大模型代为裁定与白天的大模型任务（艺术家翻译、博学者提议）、
// 夜里的角色选择与可以不选、被唤醒的玩家、疯狂与按违反疯狂处决、呆瓜、杂耍艺人、博学者与艺术家、房间经 JSON 持久化后恢复。

import crypto from 'node:crypto';
import * as core from '../../core.mjs';
import { CLOCK_BASE, esmApi, makeCanon } from './golden-driver.mjs';
import { checkSnvRoom } from './oracle-snv.mjs';

export const SNV_STEP_LIMIT = 1400;

const MODES = ['balanced', 'newbie', 'hard', 'random'];
const TEXTS = ['先对一下昨晚的信息', '涡流可能在场，今天最好处决一个人', '我觉得 4 号有点可疑', '数学家有数字吗？', '我是好人，别投我'];
const FREE_QUESTIONS = ['3号是邪恶的吗？', '恶魔是涡流吗？', '我的两个邻座是同一阵营吗？', '今晚谁会死？'];

/** 指定配板（真人说书人发牌）；stLeaves：发完身份真人说书人离席，交给 AI 说书人。 */
const RIGS = [
  { players: 9, roles: ['savant', 'artist', 'clockmaker', 'oracle', 'mathematician', 'mutant', 'klutz', 'witch', 'vortox'] },
  { players: 10, roles: ['dreamer', 'flowergirl', 'towncrier', 'seamstress', 'juggler', 'sage', 'barber', 'cerenovus', 'pithag', 'fanggu'] },
  { players: 8, roles: ['snakecharmer', 'clockmaker', 'dreamer', 'artist', 'savant', 'sweetheart', 'cerenovus', 'nodashii'] },
  { players: 11, roles: ['philosopher', 'juggler', 'mathematician', 'oracle', 'flowergirl', 'towncrier', 'sage', 'seamstress', 'pithag', 'eviltwin', 'vigormortis'], twin: 0 },
  { players: 7, roles: ['philosopher', 'juggler', 'mathematician', 'savant', 'barber', 'eviltwin', 'fanggu'], twin: 3 },
  { players: 14, roles: ['clockmaker', 'dreamer', 'snakecharmer', 'mathematician', 'flowergirl', 'towncrier', 'oracle', 'savant', 'artist', 'klutz', 'witch', 'cerenovus', 'pithag', 'nodashii'], pause: 'all' },
  { players: 12, roles: ['clockmaker', 'dreamer', 'oracle', 'savant', 'artist', 'sage', 'juggler', 'seamstress', 'sweetheart', 'witch', 'cerenovus', 'vigormortis'], stLeaves: true, advisor: true }
];

function buildSnvScenarios() {
  const out = [];
  let k = 0;
  // AI 说书人按风格配板（含 AI 补位、大模型代为裁定、持久化）。
  for (const [players, humans, extra] of [[5, 5, {}], [6, 3, { persist: true }], [7, 7, { advisor: true }], [10, 6, {}], [13, 8, { advisor: true, persist: true }], [15, 15, {}]]) {
    const i = k++;
    out.push({ id: `snv-${String(players).padStart(2, '0')}-${String(i).padStart(2, '0')}`, edition: 'snv', seed: `golden-snv-${i}`, players, humans, fillBots: humans < players, st: null, mode: MODES[i % MODES.length], intensity: [0.7, 0.4, 1][i % 3], quick: players <= 7, ...extra });
  }
  for (const r of RIGS) {
    const i = k++;
    out.push({ id: `snv-${String(r.players).padStart(2, '0')}-${String(i).padStart(2, '0')}r`, edition: 'snv', seed: `golden-snv-${i}`, players: r.players, humans: r.players, fillBots: false, st: { pause: r.pause || 'branch' }, mode: MODES[i % MODES.length], intensity: 0.7, rig: r.roles, twin: r.twin ?? null, stLeaves: Boolean(r.stLeaves), advisor: Boolean(r.advisor), persist: i % 3 === 0, quick: r.players <= 8 });
  }
  return out;
}

export const SNV_SCENARIOS = buildSnvScenarios();

/** 跑一个梦殒春宵场景；返回值与 golden-driver.mjs 的 runScenario 相同（没有云快照）。 */
export async function runSnvScenario(sc, { api = esmApi, onStep = null } = {}) {
  const A = api;
  const R = core.seededRandom(`${sc.seed}:driver`);
  const rint = n => Math.floor(R() * n);
  const rpick = a => (a.length ? a[rint(a.length)] : undefined);
  const chance = p => R() < p;
  const shuffled = a => {
    const x = [...a];
    for (let i = x.length - 1; i > 0; i--) { const j = rint(i + 1); [x[i], x[j]] = [x[j], x[i]]; }
    return x;
  };
  let step = 0;
  let clockSkip = 0;
  A.setRandomStreams({
    setup: A.seededRandom(`${sc.seed}:setup`), rule: A.seededRandom(`${sc.seed}:rule`),
    misc: A.seededRandom(`${sc.seed}:misc`), id: A.seededRandom(`${sc.seed}:id`)
  });
  A.setClock(() => CLOCK_BASE + step * 1000 + clockSkip);
  try {
    return drive();
  } finally {
    A.setRandomStreams(null);
    A.setRandomSource(null);
    A.setClock(null);
  }

  function drive() {
    const canon = makeCanon();
    const tok = i => `gsnv${String(i).padStart(2, '0')}`;
    const ST = 'gsnv_st';
    const PUB = 'gsnv_pub';
    const tokens = [PUB];
    const addToken = t => { if (t && !tokens.includes(t)) tokens.push(t); };
    const digests = [];
    const ends = [];
    const prevLogs = new Map();
    let views = new Map();
    let errors = 0;
    const winners = [];
    const oracle = { checked: 0, skipped: 0, violations: [] };
    const coverage = {};
    const bump = key => { coverage[key] = (coverage[key] || 0) + 1; };

    let room = A.createRoomState({ code: `S${sc.id.replace(/[^0-9]/g, '').slice(-5)}`, hostName: '房主', hostToken: tok(0), fillBots: sc.fillBots, seatCount: sc.players });
    // 服务端 prepareRoom 做的事：大模型代为裁定的开关。
    const serverPrepare = () => {
      A.ensureRoomFields(room);
      room.nightMinMs = 0;
      room.advisor = sc.advisor ? 'llm' : null;
    };
    serverPrepare();
    addToken(tok(0));

    const snapshotViews = () => new Map(tokens.map(t => [t, A.sanitizeRoomForViewer(room, t)]));
    let fullLogsNext = true;
    const record = (label, ok, err) => {
      views = snapshotViews();
      const h = crypto.createHash('sha256');
      h.update(canon({ label, ok, err }));
      for (const t of tokens) {
        const { logs, ...rest } = views.get(t);
        const seen = prevLogs.get(t) || new Set();
        h.update(t);
        h.update(canon(rest));
        h.update(canon({ n: logs.length, id: logs[0]?.id ?? null }));
        h.update(canon(logs.filter(l => !seen.has(l.id)), '.logs'));
        if (fullLogsNext) h.update(canon(logs, '.logs'));
        prevLogs.set(t, new Set(logs.map(l => l.id)));
      }
      fullLogsNext = false;
      digests.push(h.digest('hex').slice(0, 16));
      onStep?.({ index: digests.length - 1, label, ok, err, views, room });
    };
    record({ action: 'create' }, true, null);

    const run = (label, fn, token = null) => {
      step++;
      addToken(token);
      let ok = true;
      let err = null;
      try {
        if (fn() === false) ok = false;
      } catch (e) {
        ok = false;
        err = String(e?.message || e);
        errors++;
        if (!/[\u4e00-\u9fff]/.test(err)) bump(`内部错误:${label.action}:${err.slice(0, 60)}`);
      }
      record(label, ok, err);
      return ok;
    };
    const act = (action, payload, token) => run({ action, token, payload }, () => { A.applyAction(room, action, payload, token); }, token);
    const tick = label => {
      const at = A.nextTimerAt(room);
      if (at != null) clockSkip += Math.max(0, at - (CLOCK_BASE + step * 1000 + clockSkip));
      return run({ action: label }, () => A.runTimers(room));
    };

    const view = t => views.get(t) || A.sanitizeRoomForViewer(room, t);
    const mySeat = t => view(t).viewer.seat;
    const stTok = () => (tokens.includes(ST) && view(ST).viewer.isStoryteller ? ST : null);
    const seated = () => tokens.filter(t => t !== PUB && t !== ST && mySeat(t) !== -1);
    const tokenOf = seat => seated().find(t => mySeat(t) === seat) || null;
    const pub = () => view(PUB);
    const boss = () => stTok() || tok(0);

    const collect = () => {
      for (const e of room.ledger || []) bump(`账本:${e.t}${e.t === 'death' ? `/${e.cause}` : ''}`);
      for (const d of room.stLog || []) bump(`裁定:${String(d.title || '').match(/【([^】]+)】/)?.[1] || (String(d.title || '').includes('开局') ? '开局' : '其他')}${d.by ? `/${d.by}` : ''}`);
      bump(`结局:${room.winner}`);
      bump(`恶魔:${(room.setupRoles || []).find(r => ['fanggu', 'vigormortis', 'nodashii', 'vortox'].includes(r))}`);
      const a = checkSnvRoom(room);
      oracle.checked += a.checked;
      if (a.skipped) oracle.skipped++;
      oracle.violations.push(...a.violations.map(v => ({ ...v, game: winners.length })));
    };

    // ── 大厅 ──
    for (let i = 1; i < sc.humans; i++) act('join', { name: `玩家${i}`, preferredSeat: i }, tok(i));
    act('set_edition', { edition: 'snv' }, tok(0));
    if (sc.st) act('claim_storyteller', { name: '说书人' }, ST);
    act('st_config', { mode: sc.mode, intensity: sc.intensity, ...(sc.st ? { pause: sc.st.pause } : {}) }, sc.st ? ST : tok(0));
    act('start', {}, tok(0));

    let lastPhase = '';
    let dayActions = 0;
    const used = new Set();
    const once = (key, fn) => { if (used.has(key)) return false; used.add(key); fn(); return true; };

    while (step < SNV_STEP_LIMIT) {
      const P = pub();
      const phaseKey = `${P.phase}:${P.day}`;
      if (phaseKey !== lastPhase) {
        dayActions = 0;
        fullLogsNext = true;
        if (sc.persist && P.phase !== 'lobby') {
          bump('服务端:持久化后恢复');
          run({ action: 'persist' }, () => { room = JSON.parse(JSON.stringify(room)); serverPrepare(); });
        }
        lastPhase = phaseKey;
      }
      const stT = stTok();
      const stView = stT ? view(stT).storytellerView : null;

      if (P.phase === 'end') {
        winners.push(P.winner);
        collect();
        ends.push(crypto.createHash('sha256').update(canon({ rec: A.buildGameRecord(room), review: room.review })).digest('hex').slice(0, 16));
        for (const t of seated().slice(0, 2)) act('feedback', { suspense: rint(3), agency: rint(3), fun: 1 + rint(5) }, t);
        if (stT) act('feedback', { balance: rint(5) - 2, fun: 1 + rint(5) }, stT);
        break;
      }

      if (P.phase === 'setup') {
        if (!stView?.setupDraft) break;
        if (sc.rig && once('rig', () => act('st_setup', { op: 'update', roles: sc.rig, twin: sc.twin, bluffKeys: [] }, stT))) continue;
        if (!sc.rig && once('regen', () => act('st_setup', { op: 'regen' }, stT))) continue;
        act('st_setup', { op: 'confirm' }, stT);
        if (sc.stLeaves) act('claim_storyteller', { leave: true }, ST);
        continue;
      }

      // 服务端的大模型：代为裁定（awaiting = advisor）与白天的大模型任务。
      const sp = room.stPending;
      if (sp?.awaiting === 'advisor' && chance(0.85)) {
        const r = R();
        const res = r < 0.6 ? { key: rpick(sp.advisorKeys), reason: '前后自洽', model: 'fake' } : r < 0.8 ? { key: '不存在的选项', model: 'fake' } : { error: '超时', model: 'fake' };
        bump(`服务端:大模型代为裁定/${res.error ? '报错' : sp.advisorKeys.includes(res.key) ? '合法' : '越界'}`);
        run({ action: 'advisor', payload: { pendingId: sp.id, ...res } }, () => A.applyAdvisorResult(room, { pendingId: sp.id, ...res }));
        continue;
      }
      const task = (room.llmTasks || [])[0];
      if (task && chance(0.8)) {
        const N = room.seats.length;
        const stmt = () => rpick([
          { k: 'align_is', seat: 1 + rint(N), align: rpick(['good', 'evil']) },
          { k: 'role_in_play', role: rpick(['女巫', '涡流', '方古', '舞蛇人']) },
          { k: 'evil_count_among', seats: [1, 2, 3], n: rint(4) },
          { k: 'outsider_count', n: rint(3) },
          { k: 'same_align', a: 1 + rint(N), b: 1 + rint(N) }
        ]);
        const toZero = s => ({ ...s, ...(s.seat ? { seat: s.seat - 1 } : {}), ...(s.a ? { a: s.a - 1, b: s.b - 1 } : {}), ...(s.seats ? { seats: s.seats.map(x => x - 1) } : {}), ...(s.role ? { role: { 女巫: 'witch', 涡流: 'vortox', 方古: 'fanggu', 舞蛇人: 'snakecharmer' }[s.role] } : {}) });
        const r = R();
        const res = r < 0.25 ? { error: '大模型没有返回 JSON' } : task.kind === 'artist' ? { result: { statement: toZero(stmt()) } } : { result: { statements: [stmt(), stmt(), stmt()].map(toZero) } };
        bump(`服务端:大模型任务/${task.kind}/${res.error ? '报错' : '给出'}`);
        run({ action: 'llmTask', payload: { id: task.id, ...res } }, () => A.applyLlmTaskResult(room, { id: task.id, ...res }));
        continue;
      }
      if (sp?.awaiting === 'timer' || (sp?.awaiting === 'advisor') || (task && !sp)) {
        bump(`定时:${sp ? sp.awaiting : '大模型任务'}`);
        tick('runTimers');
        continue;
      }
      const pending = stView?.pending;
      if (pending && stT) {
        const all = [...pending.candidates, ...(pending.more || [])];
        const r = R();
        if (r < 0.5) act('st_decide', { pendingId: pending.id, key: pending.recommended }, stT);
        else if (r < 0.85) act('st_decide', { pendingId: pending.id, key: rpick(all).key }, stT);
        else if (r < 0.93 && pending.allowCustom) act('st_decide', { pendingId: pending.id, text: `说书人手写：${rpick(TEXTS)}` }, stT);
        else act('st_auto', {}, stT);
        continue;
      }

      if (P.phase === 'night') {
        const w = room.night?.wake;
        if (w) {
          const wt = tokenOf(w.seat);
          if (wt && chance(0.85)) {
            const legal = room.seats.map(s => s.index).filter(i => !(w.notSelf && i === w.seat) && !(w.aliveOnly && !room.seats[i].alive) && !(w.exclude || []).includes(i));
            const targets = w.optional && chance(0.3) ? [] : shuffled(legal).slice(0, w.count || 1);
            act('night_wake', { targets }, wt);
          } else {
            bump('唤醒:超时由 AI 代选');
            tick('runTimers');
          }
          continue;
        }
        const actors = seated().filter(t => {
          const s = room.seats[mySeat(t)];
          return s && s.occupantType === 'human' && !s.nightDone && A.hasAbility(s);
        });
        if (!actors.length) {
          if (A.nextTimerAt(room) != null) { tick('runTimers'); continue; }
          const k = room.klutzPending;
          if (k && tokenOf(k.seat)) { act('day_ability', { ability: 'klutz', targetSeat: rpick(room.seats.filter(s => s.alive && s.index !== k.seat).map(s => s.index)) }, tokenOf(k.seat)); continue; }
          if (stT) { act('st_tool', { tool: 'skip_night' }, stT); continue; }
          break;
        }
        const t = rpick(actors);
        const v = view(t);
        const me = v.viewer.seat;
        const c = v.viewer.nightChoice || { players: v.viewer.nightNeed || 0 };
        let pool = v.seats.filter(s => (!c.aliveOnly || s.alive) && !(c.notSelf && s.index === me)).map(s => s.index);
        if (chance(0.7)) pool = pool.filter(i => i !== me);
        const skip = c.optional && chance(0.25);
        const targets = skip ? [] : shuffled(pool).slice(0, c.players || 0);
        const characters = skip || !c.characters ? [] : shuffled(c.characters.pool || []).slice(0, c.characters.count || 1);
        if (c.characters) bump('夜晚:选角色');
        act('night_action', { targets, characters }, t);
        continue;
      }

      if (P.phase === 'day') {
        dayActions++;
        const alive = P.seats.filter(s => s.alive).map(s => s.index);
        if (dayActions > 14) { act('advance', {}, boss()); continue; }
        // 被处决的呆瓜（白天也可能还没选）。
        const k = room.klutzPending;
        if (k && tokenOf(k.seat) && chance(0.7)) {
          act('day_ability', { ability: 'klutz', targetSeat: rpick(alive.filter(i => i !== k.seat)) }, tokenOf(k.seat));
          continue;
        }
        // 白天能力、疯狂声明、举报、聊天。有白天能力的人优先（否则大局里很少轮到他们）。
        const living = seated().filter(x => P.seats[mySeat(x)]?.alive);
        const able = living.filter(x => view(x).viewer.dayAbilities?.length);
        const actor = able.length && chance(0.5) ? rpick(able) : rpick(living);
        const av = actor ? view(actor) : null;
        const abil = av?.viewer.dayAbilities || [];
        const r = R();
        if (abil.length && r < 0.35) {
          const a = rpick(abil);
          if (a.key === 'savant') act('day_ability', { ability: 'savant' }, actor);
          else if (a.key === 'artist') {
            if (a.free && chance(0.4)) act('day_ability', { ability: 'artist', text: rpick(FREE_QUESTIONS) }, actor);
            else act('day_ability', { ability: 'artist', question: rpick([{ k: 'align_is', seat: rpick(alive), align: 'evil' }, { k: 'demon_is_role', role: rpick(['vortox', 'fanggu', 'nodashii', 'vigormortis']) }, { k: 'minion_next_to_demon' }]) }, actor);
          } else if (a.key === 'juggler') {
            act('day_ability', { ability: 'juggler', guesses: shuffled(alive).slice(0, 1 + rint(3)).map(seat => ({ seat, role: rpick(['vortox', 'witch', 'clockmaker', 'dreamer', 'sage']) })) }, actor);
          }
          continue;
        }
        if (av?.viewer.mad && r < 0.25) {
          act('declare', { role: chance(0.7) ? av.viewer.mad.role : 'clockmaker' }, actor);
          continue;
        }
        const violated = stView?.madness?.mad?.find(m => m.violation);
        if (stT && violated && !stView.madness.executedToday && chance(0.6)) {
          bump('魔典工具:按违反疯狂处决');
          act('st_tool', { tool: 'mad_execute', seat: violated.seat }, stT);
          continue;
        }
        if (r < 0.45 && actor) { act('chat', { text: rpick(TEXTS) }, actor); continue; }
        if (r < 0.5 && actor && chance(0.3)) { act('report', { targetSeat: rpick(alive) }, actor); continue; }
        // 提名：存活的真人提名一名还没被提名过的存活玩家。
        const noms = seated().filter(x => P.seats[mySeat(x)]?.alive && !P.nominators.includes(mySeat(x)));
        const targets = alive.filter(i => !P.nominated.includes(i));
        if (noms.length && targets.length && r < 0.8) {
          act('nominate', { targetSeat: rpick(targets) }, rpick(noms));
          continue;
        }
        act('advance', {}, boss());
        continue;
      }

      if (P.phase === 'vote') {
        const voters = seated().filter(x => (P.seats[mySeat(x)]?.alive || P.seats[mySeat(x)]?.ghostVote) && !used.has(`vote:${P.day}:${(P.nominated || []).length}:${x}`));
        if (voters.length) {
          const x = rpick(voters);
          used.add(`vote:${P.day}:${(P.nominated || []).length}:${x}`);
          act('vote', { yes: chance(0.55) }, x);
          continue;
        }
        act('advance', { force: true }, boss());
        continue;
      }
      break;
    }

    const stalled = pub().phase !== 'end';
    return {
      digests, ends, cloud: [],
      summary: { steps: step, errors, games: winners.length, winners, finalPhase: pub().phase, stalled, oracle },
      coverage
    };
  }
}
