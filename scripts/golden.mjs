// 黄金对照：用带种子的随机源和假时钟跑一批暗流涌动对局，逐步记录"每个视角能看到的输出"的摘要。
// 结构重构（v2 的 P1）必须让这些摘要逐步相同；算法改动（P2 起）会有意改变它们，届时重新录制。
//
//   node scripts/golden.mjs record                 # 录制全部场景，写入 test/golden/tb-v1.json
//   node scripts/golden.mjs check [--only a,b]     # 与已录制的摘要比较，报告每个场景第一个分歧的步骤
//   node scripts/golden.mjs trace <场景> [--out 目录] # 把某个场景每一步的完整可见输出写成 JSONL，便于两个版本之间 diff
//
// 模拟驱动只依据各视角能看到的内容（sanitizeRoomForViewer）和公开的推理函数做决定，不读房间内部字段，
// 所以内部状态结构改了也不影响驱动本身。驱动有自己的随机流，与引擎的随机流分开：引擎消耗随机数的次数一变，
// 第一个分歧步骤就能定位到出问题的那次操作。

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRoomState, applyAction, sanitizeRoomForViewer, buildGameRecord } from '../engine.mjs';
import { publicDemonBelief, setupScale } from '../storyteller.mjs';
import { ROLES, ROLE_GROUPS, roleAlign, setRandomSource, setClock, seededRandom } from '../core.mjs';
import { ensureCloudKeys, createCloudSnapshot, decodeCloudSnapshotForViewer } from '../cloud.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const GOLDEN_FILE = path.join(ROOT, 'test', 'golden', 'tb-v1.json');
const CLOCK_BASE = Date.UTC(2027, 0, 15, 12, 0, 0);
const STEP_LIMIT = 1600;

// 摘要里忽略的字段：time 是按本地时区格式化的"时:分"，换一台机器就不同。
// P1 若给视图新增字段（只允许新增），把字段名加到这里，旧摘要仍然有效。
export const IGNORED_FIELDS = new Set(['time']);

/** 键排序后的 JSON：字段顺序变了不算变化。 */
export function canon(v, ignore = IGNORED_FIELDS) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(x => (x === undefined || typeof x === 'function' ? 'null' : canon(x, ignore))).join(',')}]`;
  const keys = Object.keys(v).filter(k => v[k] !== undefined && typeof v[k] !== 'function' && !ignore.has(k)).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canon(v[k], ignore)}`).join(',')}}`;
}

// ───────────────────────── 场景 ─────────────────────────

const MODES = ['balanced', 'newbie', 'hard', 'random'];
const INTENSITIES = [0.7, 0.4, 1];
const EVENTS = ['lobbyFiddle', 'lateJoin', 'leaveRejoin', 'hostLeave', 'stLeave', 'hostBecomesST', 'stTools', 'presets'];

function buildScenarios() {
  const out = [];
  let k = 0;
  for (const players of [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]) {
    const variants = [
      { st: null, humans: players, fillBots: false },
      { st: { pause: 'branch' }, humans: players, fillBots: false },
      { st: { pause: k % 2 ? 'all' : 'branch' }, humans: Math.max(2, Math.ceil(players / 2)), fillBots: true },
      ...(players % 3 === 1 ? [{ st: null, humans: 2, fillBots: true }] : [])
    ];
    for (const v of variants) {
      const i = k++;
      const ev = EVENTS[i % EVENTS.length];
      out.push({
        id: `tb-${String(players).padStart(2, '0')}-${String(i).padStart(2, '0')}`,
        seed: `golden-tb-${i}`,
        players,
        ...v,
        mode: MODES[i % MODES.length],
        intensity: INTENSITIES[i % INTENSITIES.length],
        seating: i % 5 === 3 ? 'random' : 'ai',
        rotation: i % 7 !== 4,
        rulings: i % 6 === 2 ? { recluseSlayer: 'yes', spyVirgin: 'no' } : i % 6 === 5 ? { recluseSlayer: 'no', spyVirgin: 'yes' } : null,
        games: i % 4 === 1 ? 2 : 1,
        events: ev === 'stLeave' || ev === 'stTools' ? (v.st ? [ev] : []) : ev === 'hostBecomesST' ? (v.st ? [] : [ev]) : [ev],
        cloud: i % 5 === 0,
        quick: players <= 7 && i % 2 === 0
      });
    }
  }
  // 指定配板的场景：真人说书人按给定角色发牌，驱动借说书人视角让猎手、间谍去触发白天的即时裁定（只为覆盖这些分支）。
  const rigged = [
    { players: 8, rig: ['slayer', 'recluse', 'spy', 'imp', 'virgin', 'chef', 'empath', 'fortune'], events: ['cheatSlayer:recluse', 'cheatVirgin'], rulings: null },
    { players: 8, rig: ['slayer', 'virgin', 'chef', 'monk', 'undertaker', 'recluse', 'spy', 'imp'], events: ['cheatSlayer:recluse', 'cheatVirgin'], rulings: { recluseSlayer: 'yes', spyVirgin: 'yes' } },
    { players: 9, rig: ['washerwoman', 'librarian', 'investigator', 'drunk', 'butler', 'recluse', 'saint', 'baron', 'imp'], events: [], rulings: null },
    { players: 10, rig: ['poisoner', 'scarlet', 'imp', 'monk', 'soldier', 'mayor', 'ravenkeeper', 'undertaker', 'slayer', 'fortune'], events: ['cheatSlayer:imp'], rulings: null }
  ];
  for (const r of rigged) {
    const i = k++;
    out.push({
      id: `tb-${String(r.players).padStart(2, '0')}-${String(i).padStart(2, '0')}r`,
      seed: `golden-tb-${i}`,
      st: { pause: i % 2 ? 'all' : 'branch' },
      humans: r.players,
      fillBots: false,
      mode: MODES[i % MODES.length],
      intensity: 0.7,
      seating: 'ai',
      rotation: true,
      games: 1,
      cloud: i % 2 === 0,
      quick: false,
      ...r
    });
  }
  return out;
}

export const SCENARIOS = buildScenarios();

// ───────────────────────── 驱动 ─────────────────────────

let warmed = false;
/** 开局评估的基线分布在每个进程里第一次用到某个人数时才计算（会消耗随机数），先用固定种子统一算好。 */
export function warmBaselines() {
  if (warmed) return;
  setRandomSource(seededRandom('golden-setup-baseline'));
  for (let n = 5; n <= 15; n++) setupScale(n);
  setRandomSource(null);
  warmed = true;
}

const TEXTS = ['我昨晚没什么特别的信息', '先听听信息位怎么说', '我觉得 3 号有点可疑', '今天多提名几个人试试票型', '我是好人，别投我'];
const SECRET = ['我是共情者，邻座 0 个邪恶', '我拿到的信息和你对不上', '要不要今天一起投 2 号'];

/**
 * 跑一个场景。每一步之后调用 onStep({ index, label, views, room })，views 为 token → 视图（含日志）。
 * 返回 { digests, ends, cloud, summary }。
 */
export async function runScenario(sc, { onStep = null } = {}) {
  warmBaselines();
  const R = seededRandom(`${sc.seed}:driver`);
  const rint = n => Math.floor(R() * n);
  const rpick = a => (a.length ? a[rint(a.length)] : undefined);
  const chance = p => R() < p;
  let step = 0;
  setRandomSource(seededRandom(`${sc.seed}:engine`));
  setClock(() => CLOCK_BASE + step * 1000);

  const tok = i => `gtok${String(i).padStart(2, '0')}`;
  const ST = 'gtok_st';
  const PUB = 'gtok_pub';
  const tokens = [PUB];
  const addToken = t => { if (!tokens.includes(t)) tokens.push(t); };
  const digests = [];
  const ends = [];
  const cloud = [];
  const prevLogs = new Map();
  let views = new Map();
  let errors = 0;
  const winners = [];
  const coverage = {};
  const bump = k => { coverage[k] = (coverage[k] || 0) + 1; };
  // 覆盖统计只用于报告（读房间内部），不进摘要。
  const collectCoverage = () => {
    for (const e of room.ledger || []) bump(`账本:${e.t}${e.t === 'death' ? `/${e.cause}` : e.t === 'saved' ? `/${e.by}` : ''}`);
    for (const d of room.stLog || []) {
      const t = String(d.title || '');
      const kind = t.includes('镇长') ? '镇长转移' : t.includes('传位') ? '自刀传位' : t.includes('陌客是否') ? '猎手射陌客' : t.includes('贞洁者') ? '间谍提名贞洁者'
        : t.includes('魔典工具') ? '魔典工具' : t.includes('开局') ? '开局' : (t.match(/【([^】]+)】/)?.[1] || '其他');
      bump(`裁定:${kind}${String(d.chosen || '').startsWith('自定义') ? '/手写' : ''}${d.by ? `/${d.by}` : ''}`);
    }
    bump(`结局:${room.winner}`);
  };

  const code = sc.events.includes('presets') ? 'IMP001' : `G${sc.id.replace(/[^0-9]/g, '').slice(-5)}`;
  const room = createRoomState({ code, hostName: '房主', hostToken: tok(0), fillBots: sc.fillBots, seatCount: sc.players, allowPresets: sc.events.includes('presets') });
  addToken(tok(0));

  const snapshotViews = () => {
    const m = new Map();
    for (const t of tokens) m.set(t, sanitizeRoomForViewer(room, t));
    return m;
  };
  const record = (label, ok, err) => {
    views = snapshotViews();
    const h = crypto.createHash('sha256');
    h.update(canon({ label, ok, err }));
    for (const t of tokens) {
      const { logs, ...rest } = views.get(t);
      const seen = prevLogs.get(t) || new Set();
      h.update(t);
      h.update(canon(rest));
      h.update(canon({ n: logs.length, first: logs[0]?.id ?? null, add: logs.filter(l => !seen.has(l.id)) }));
      prevLogs.set(t, new Set(logs.map(l => l.id)));
    }
    const d = h.digest('hex').slice(0, 16);
    digests.push(d);
    onStep?.({ index: digests.length - 1, label, ok, err, views, room });
  };
  record({ action: 'create' }, true, null);

  const act = (action, payload, token) => {
    step++;
    addToken(token);
    let ok = true;
    let err = null;
    try {
      applyAction(room, action, payload, token);
    } catch (e) {
      ok = false;
      err = String(e.message || e);
      errors++;
    }
    record({ action, token, payload }, ok, err);
    return ok;
  };

  const view = t => views.get(t) || sanitizeRoomForViewer(room, t);
  const mySeat = t => view(t).viewer.seat;
  const hostTok = () => tokens.find(t => view(t).viewer.isHost) || tok(0);
  const stTok = () => tokens.find(t => view(t).viewer.isStoryteller) || null;
  const seated = () => tokens.filter(t => t !== PUB && mySeat(t) !== -1 && !view(t).viewer.isStoryteller);
  const pub = () => view(PUB);
  const belief = () => publicDemonBelief(room);
  const topSuspect = (exclude = []) => {
    const b = belief();
    const alive = pub().seats.filter(s => s.alive && !exclude.includes(s.index)).map(s => s.index);
    return alive.sort((a, c) => b[c] - b[a] || a - c)[0];
  };

  // ── 大厅 ──
  for (let i = 1; i < sc.humans; i++) act('join', { name: `玩家${i}`, preferredSeat: i, profileId: `gprof${sc.seed.length}${i}x${sc.players}` }, tok(i));
  act('join', { name: '房主', profileId: `gprof0x${sc.players}host` }, tok(0));
  if (sc.events.includes('lobbyFiddle')) {
    act('set_seat_count', { seatCount: Math.min(15, sc.players + 1) }, tok(0));
    act('set_seat_count', { seatCount: sc.players }, tok(0));
    act('toggle_bots', {}, tok(0));
    act('toggle_bots', {}, tok(0));
    act('st_config', { mode: 'hard' }, tok(1));
    act('ready', {}, tok(1));
    act('chat', { text: '大家好' }, tok(1));
    act('whisper', { target: sc.players - 1, text: '你好' }, tok(0));
    act('claim_seat', { targetSeat: sc.players - 1 }, tok(1));
    act('claim_seat', { targetSeat: 1 }, tok(1));
  }
  if (sc.st) act('claim_storyteller', { name: '说书人' }, ST);
  act('st_config', { mode: sc.mode, intensity: sc.intensity, seating: sc.seating, rotation: sc.rotation, ...(sc.st ? { pause: sc.st.pause } : {}), ...(sc.rulings ? { rulings: sc.rulings } : {}) }, sc.st ? ST : tok(0));
  const clientHistory = { [tok(0)]: { games: 4, wins: 2, roles: { imp: 1, chef: 2 }, lastRole: 'chef', lastAlign: 'good', alignStreak: 2 } };
  act('start', sc.games === 2 ? { clientHistory } : {}, tok(0));

  let gamesDone = 0;
  let dayActions = 0;
  let lastPhaseKey = '';
  let quietDays = 0;
  let lastAlive = -1;
  let lastDay = -1;
  let stalled = false;
  const done = new Set();
  const once = (key, fn) => { if (!done.has(key)) { done.add(key); fn(); return true; } return false; };
  const voteFail = new Set();

  while (step < STEP_LIMIT) {
    const P = pub();
    const phaseKey = `${P.phase}:${P.day}`;
    if (P.phase === 'day' && P.day !== lastDay) {
      lastDay = P.day;
      dayActions = 0;
      // 僵局（例如只剩士兵与恶魔、AI 补位不提名）：连续 6 个白天存活人数不变就停下，不再空转。
      const alive = P.seats.filter(s => s.alive).length;
      quietDays = alive === lastAlive ? quietDays + 1 : 0;
      lastAlive = alive;
      if (quietDays >= 6) { stalled = true; break; }
    }
    if (phaseKey !== lastPhaseKey) {
      if (sc.cloud && room.phase !== 'lobby') {
        await ensureCloudKeys(room);
        const snap = await createCloudSnapshot(room);
        const h = crypto.createHash('sha256');
        for (const t of tokens) {
          const { hostKeyFp, ...v } = await decodeCloudSnapshotForViewer(snap, t);
          h.update(t);
          h.update(canon(v));
        }
        cloud.push(`${phaseKey}:${h.digest('hex').slice(0, 16)}`);
      }
      lastPhaseKey = phaseKey;
    }
    const stT = stTok();
    const stView = stT ? view(stT).storytellerView : null;

    if (P.phase === 'end') {
      winners.push(P.winner);
      collectCoverage();
      const rec = buildGameRecord(room);
      ends.push(crypto.createHash('sha256').update(canon({ rec, review: room.review })).digest('hex').slice(0, 16));
      gamesDone++;
      for (const t of seated().slice(0, 3)) act('feedback', { suspense: rint(3), agency: rint(3), fun: 1 + rint(5), ...(chance(0.5) ? { natural: rint(3), shared: rint(3) } : {}) }, t);
      act('feedback', { balance: 9 }, seated()[0] || tok(0));
      if (stT) act('feedback', { balance: rint(5) - 2, suspense: rint(3), fun: 1 + rint(5) }, stT);
      if (gamesDone >= sc.games) break;
      lastDay = -1;
      lastAlive = -1;
      quietDays = 0;
      if (chance(0.5)) act('st_config', { mode: rpick(MODES) }, stT || hostTok());
      act('advance', {}, hostTok());
      continue;
    }

    if (P.phase === 'setup') {
      const d = stView?.setupDraft;
      if (!d) break;
      if (sc.rig && gamesDone === 0 && once('rig', () => {
        const drunkAs = sc.rig.includes('drunk') ? ROLE_GROUPS.townsfolk.find(r => !sc.rig.includes(r)) : null;
        const redHerring = sc.rig.findIndex(r => roleAlign(r) === 'good' && r !== 'fortune');
        act('st_setup', { op: 'update', roles: sc.rig, drunkAs, redHerring, bluffKeys: [] }, stT);
      })) continue;
      if (!sc.rig && !done.has(`setup${gamesDone}`)) {
        done.add(`setup${gamesDone}`);
        const r = rint(4);
        if (r === 0) act('st_setup', { op: 'regen' }, stT);
        else if (r === 1) {
          const roles = [...d.roles];
          const a = rint(roles.length);
          const b = rint(roles.length);
          [roles[a], roles[b]] = [roles[b], roles[a]];
          act('st_setup', { op: 'update', roles, drunkAs: d.drunkAs, redHerring: d.redHerring, bluffKeys: d.bluffKeys }, stT);
        } else if (r === 2) {
          // 非标准配比：把一名镇民换成不在场的外来者（允许开局，但会提示）。
          const roles = [...d.roles];
          const tf = roles.findIndex(x => ROLE_GROUPS.townsfolk.includes(x));
          const out = ROLE_GROUPS.outsider.find(x => !roles.includes(x));
          if (tf !== -1 && out) roles[tf] = out;
          act('st_setup', { op: 'update', roles, drunkAs: d.drunkAs, redHerring: d.redHerring, bluffKeys: d.bluffKeys }, stT);
          act('st_setup', { op: 'update', roles: roles.map(() => 'imp') }, stT);
        }
        continue;
      }
      act('st_setup', { op: 'confirm' }, stT);
      continue;
    }

    if (P.phase === 'night') {
      const pending = stView?.pending;
      if (pending && stT) {
        if (sc.events.includes('stLeave') && P.day >= 2 && once('stLeave', () => act('claim_storyteller', { leave: true }, stT))) {
          act('claim_storyteller', { name: '回来的说书人' }, stT); // 对局中非房主不能入座说书人席
          continue;
        }
        const all = [...pending.candidates, ...(pending.more || [])];
        const r = R();
        if (r < 0.5) act('st_decide', { pendingId: pending.id, key: pending.recommended }, stT);
        else if (r < 0.8) act('st_decide', { pendingId: pending.id, key: rpick(all).key }, stT);
        else if (r < 0.9 && pending.allowCustom) act('st_decide', { pendingId: pending.id, text: `说书人手写：${rpick(TEXTS)}` }, stT);
        else if (r < 0.93) act('st_decide', { pendingId: 'stale-id', key: pending.recommended }, stT);
        else act('st_auto', {}, stT);
        continue;
      }
      const actors = seated().filter(t => {
        const v = view(t);
        const me = v.seats[v.viewer.seat];
        return me && me.alive && me.nightDone === false;
      });
      if (!actors.length) {
        if (stT && chance(0.5)) { act('st_tool', { tool: 'skip_night' }, stT); continue; }
        break; // 没人能行动、也没有待裁定：不应出现
      }
      if (sc.events.includes('leaveRejoin') && P.day === 2 && actors.length > 1) {
        const leaver = actors.find(t => t !== hostTok());
        if (leaver && once('leave', () => act('leave', {}, leaver))) continue;
      }
      if (stT && sc.events.includes('stTools') && chance(0.05)) {
        act('st_tool', { tool: 'skip_night' }, stT);
        continue;
      }
      const t = rpick(actors);
      const v = view(t);
      const me = v.viewer.seat;
      const need = v.viewer.nightNeed || 0;
      const role = v.seats[me].role;
      const others = v.seats.map(s => s.index).filter(i => i !== me);
      const aliveOthers = v.seats.filter(s => s.alive && s.index !== me).map(s => s.index);
      let targets = [];
      if (need === 2) targets = [topSuspect([me]) ?? others[0], rpick(others)];
      else if (need === 1) {
        if (role === 'imp' && P.day >= 2 && chance(0.06)) targets = [me];
        else targets = [rpick(chance(0.9) && aliveOthers.length ? aliveOthers : others)];
      }
      if (chance(0.03)) targets = need ? [...targets, me, (me + 1) % v.seats.length] : [me];
      act('night_action', { targets }, t);
      continue;
    }

    if (P.phase === 'vote') {
      const vs = P.voteState;
      const voters = seated().filter(t => {
        const s = view(t).seats[mySeat(t)];
        return typeof vs?.votes?.[mySeat(t)] !== 'boolean' && s && (s.alive || s.ghostVote);
      });
      if (!voters.length || chance(0.03)) {
        act('advance', { force: true }, chance(0.8) ? hostTok() : rpick(seated()) || hostTok());
        continue;
      }
      const t = rpick(voters);
      const b = belief();
      const yes = voteFail.has(`${P.day}:${vs.target}:${t}`) ? false : chance(b[vs.target] > 1.5 / P.seats.filter(s => s.alive).length ? 0.75 : 0.35);
      if (!act('vote', { yes }, t)) voteFail.add(`${P.day}:${vs.target}:${t}`);
      continue;
    }

    if (P.phase === 'day') {
      dayActions++;
      const humans = seated();
      const aliveHumans = humans.filter(t => view(t).seats[mySeat(t)]?.alive);
      // 场景事件
      if (sc.events.includes('lateJoin') && P.day === 2 && once('lateJoin', () => act('join', { name: '迟到的人' }, 'gtok_late'))) {
        const req = view(hostTok()).joinRequests?.[0];
        const bot = P.seats.find(s => s.occupantType === 'bot');
        if (req) act('join_request', bot ? { requestId: req.id, seat: bot.index } : { requestId: req.id, approve: false }, hostTok());
        continue;
      }
      if (sc.events.includes('leaveRejoin') && P.day >= 3 && done.has('leave') && once('rejoin', () => {
        const back = tokens.find(t => t !== PUB && t !== ST && mySeat(t) === -1 && !view(t).viewer.isStoryteller);
        if (back) act('join', { name: '回来了' }, back);
      })) continue;
      if (sc.events.includes('hostLeave') && P.day === 2 && once('hostLeave', () => act('leave', {}, tok(0)))) {
        const nh = hostTok();
        act('claim_host', {}, rpick(seated().filter(t => t !== nh)) || nh);
        act('claim_storyteller', { name: '新房主' }, nh);
        act('join', { name: '老房主' }, tok(0));
        continue;
      }
      if (sc.events.includes('hostBecomesST') && P.day === 2 && once('hostST', () => act('claim_storyteller', { name: '房主说书' }, hostTok()))) {
        act('join', { name: '房主' }, hostTok());
        continue;
      }
      // 借说书人视角（真实身份）触发白天的即时裁定：猎手射指定角色、间谍提名贞洁者。
      const truth = stView ? view(stT).seats : null;
      const tokOfSeat = seat => seated().find(t => mySeat(t) === seat);
      const seatOf = role => truth?.find(s => s.role === role && s.alive)?.index;
      const cheat = sc.events.find(e => e.startsWith('cheatSlayer:'));
      if (truth && cheat && seatOf('slayer') != null && seatOf(cheat.split(':')[1]) != null && once('cheatSlayer', () => {
        act('slayer_shot', { targetSeat: seatOf(cheat.split(':')[1]) }, tokOfSeat(seatOf('slayer')));
      })) continue;
      if (truth && sc.events.includes('cheatVirgin') && seatOf('spy') != null && seatOf('virgin') != null && !P.nominators.includes(seatOf('spy'))
        && !P.nominated.includes(seatOf('virgin')) && once('cheatVirgin', () => {
          act('nominate', { targetSeat: seatOf('virgin') }, tokOfSeat(seatOf('spy')));
        })) continue;
      const limit = 5 + (P.day % 4) * 2;
      if (dayActions > limit || !aliveHumans.length) {
        if (chance(0.3) && humans.length > 1) act('advance', {}, rpick(humans.filter(t => t !== hostTok())) || hostTok());
        act('advance', { force: true }, stT && chance(0.5) ? stT : hostTok());
        continue;
      }
      const r = R();
      if (r < 0.1) act('chat', { text: rpick(TEXTS) }, rpick(humans));
      else if (r < 0.17) act('whisper', { target: chance(0.25) ? 'storyteller' : rint(P.seats.length), text: rpick(SECRET) }, rpick(humans));
      else if (r < 0.22) {
        const shooter = rpick(aliveHumans);
        act('slayer_shot', { targetSeat: chance(0.5) ? topSuspect([mySeat(shooter)]) : rint(P.seats.length) }, shooter);
      } else if (r < 0.62) {
        const free = aliveHumans.filter(t => !P.nominators.includes(mySeat(t)));
        const nominator = chance(0.9) ? rpick(free) : rpick(aliveHumans);
        const targets = P.seats.filter(s => s.alive && !P.nominated.includes(s.index)).map(s => s.index);
        const target = chance(0.6) ? topSuspect(P.nominated) : rpick(targets);
        if (nominator && target != null) act('nominate', { targetSeat: target }, nominator);
        else act('advance', { force: true }, hostTok());
      } else if (r < 0.7 && stT) {
        const seat = rint(P.seats.length);
        const tool = rpick(sc.events.includes('stTools') ? ['info', 'poison', 'poison', 'kill', 'revive', 'role'] : ['info', 'poison']);
        if (tool === 'info') act('st_tool', { tool, seat, text: rpick(SECRET) }, stT);
        else if (tool === 'poison') act('st_tool', { tool, seat: chance(0.7) ? seat : null }, stT);
        else if (tool === 'role') act('st_tool', { tool, seat, role: rpick(Object.keys(ROLES).filter(k => roleAlign(k) === 'good')), notify: chance(0.5) }, stT);
        else act('st_tool', { tool, seat }, stT);
      } else if (r < 0.74) act('st_tool', { tool: 'kill', seat: 0 }, rpick(humans)); // 非说书人：应被拒绝
      else if (r < 0.8) act('advance', {}, rpick(humans));
      else if (r < 0.84) act('feedback', { fun: 3 }, rpick(humans)); // 对局中：应被拒绝
      else act('chat', { text: rpick(TEXTS) }, rpick(humans));
      continue;
    }

    break; // 其他阶段（lobby 等）不应在开局后出现
  }

  if (room.phase !== 'end' && stTok()) {
    act('st_tool', { tool: 'end', align: chance(0.5) ? 'good' : 'evil' }, stTok());
    if (room.phase === 'end') {
      const rec = buildGameRecord(room);
      ends.push(crypto.createHash('sha256').update(canon({ rec, review: room.review })).digest('hex').slice(0, 16));
      winners.push(room.winner);
      collectCoverage();
    }
  }

  setRandomSource(null);
  setClock(null);
  return {
    digests,
    ends,
    cloud,
    summary: { steps: digests.length, errors, games: winners.length, winners, finalPhase: room.phase, day: room.day, stalled },
    coverage
  };
}

// ───────────────────────── 录制与比较 ─────────────────────────

export function loadGolden(file = GOLDEN_FILE) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** 比较一次运行与录制结果；返回 null 表示一致，否则返回第一个分歧的描述。 */
export function compareRun(rec, run) {
  const n = Math.min(rec.digests.length, run.digests.length);
  for (let i = 0; i < n; i++) if (rec.digests[i] !== run.digests[i]) return { kind: 'step', index: i };
  if (rec.digests.length !== run.digests.length) return { kind: 'length', recorded: rec.digests.length, now: run.digests.length };
  if (canon(rec.ends) !== canon(run.ends)) return { kind: 'record' };
  if (canon(rec.cloud) !== canon(run.cloud)) return { kind: 'cloud', index: rec.cloud.findIndex((c, i) => c !== run.cloud[i]) };
  return null;
}

async function main() {
  const [cmd = 'check', ...rest] = process.argv.slice(2);
  const arg = (k, d = null) => {
    const i = rest.indexOf(`--${k}`);
    return i === -1 ? d : rest[i + 1];
  };
  if (cmd === 'record') {
    const file = arg('out', GOLDEN_FILE);
    const t0 = Date.now();
    const scenarios = [];
    const coverage = {};
    for (const sc of SCENARIOS) {
      const run = await runScenario(sc);
      for (const [k, n] of Object.entries(run.coverage)) coverage[k] = (coverage[k] || 0) + n;
      scenarios.push({ id: sc.id, quick: sc.quick, summary: run.summary, digests: run.digests, ends: run.ends, cloud: run.cloud });
      console.log(`  ${sc.id}  ${String(run.summary.steps).padStart(4)} 步  ${run.summary.games} 局  错误 ${run.summary.errors}  ${run.summary.winners.join(' / ') || run.summary.finalPhase}${run.summary.stalled ? '（中途僵局，已停）' : ''}`);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const sorted = Object.fromEntries(Object.entries(coverage).sort((a, b) => a[0].localeCompare(b[0])));
    fs.writeFileSync(file, JSON.stringify({ version: 1, edition: 'tb', note: '由 scripts/golden.mjs record 生成，请勿手改', coverage: sorted, scenarios }, null, 0) + '\n');
    console.log('覆盖（全部场景合计）：');
    for (const [k, n] of Object.entries(sorted)) console.log(`  ${k.padEnd(28)} ${n}`);
    console.log(`已录制 ${scenarios.length} 个场景（${scenarios.reduce((a, s) => a + s.digests.length, 0)} 步），用时 ${((Date.now() - t0) / 1000).toFixed(1)} 秒 → ${path.relative(ROOT, file)}`);
  } else if (cmd === 'check') {
    const golden = loadGolden(arg('file', GOLDEN_FILE));
    const only = arg('only') ? arg('only').split(',') : null;
    let bad = 0;
    const t0 = Date.now();
    for (const rec of golden.scenarios) {
      if (only && !only.includes(rec.id)) continue;
      const sc = SCENARIOS.find(s => s.id === rec.id);
      if (!sc) { console.log(`  ✗ ${rec.id}：场景定义已不存在`); bad++; continue; }
      const diff = compareRun(rec, await runScenario(sc));
      if (diff) bad++;
      console.log(`  ${diff ? '✗' : '✓'} ${rec.id}${diff ? `：${JSON.stringify(diff)}` : ''}`);
    }
    console.log(bad ? `${bad} 个场景与录制结果不同` : `全部一致（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`);
    process.exitCode = bad ? 1 : 0;
  } else if (cmd === 'trace') {
    const id = rest[0];
    const sc = SCENARIOS.find(s => s.id === id);
    if (!sc) throw new Error(`没有场景 ${id}`);
    const dir = arg('out', path.join(ROOT, '.data', 'golden-trace'));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${id}.jsonl`);
    const lines = [];
    await runScenario(sc, {
      onStep: ({ index, label, ok, err, views }) => {
        lines.push(canon({ index, label, ok, err, views: Object.fromEntries(views) }));
      }
    });
    fs.writeFileSync(file, lines.join('\n') + '\n');
    console.log(`已写入 ${path.relative(ROOT, file)}（${lines.length} 步）`);
  } else {
    throw new Error(`未知命令 ${cmd}（record / check / trace）`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => {
    console.error(e);
    process.exitCode = 1;
  });
}
