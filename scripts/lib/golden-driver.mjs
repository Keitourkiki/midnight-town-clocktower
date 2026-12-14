// 黄金对照的场景与驱动（由 scripts/golden.mjs 调用，也可在 worker 线程里运行）。
//
// 设计要点：
// - 随机数分流：引擎的 setup / rule / misc / id 四条流和驱动自己的流各用独立种子。某处多抽或少抽一次随机数，
//   只会影响同一条流，不会把后面所有步骤都带偏。
// - 摘要里的编号（日志、待裁定项、接管申请、对局记录）换成"第几次出现"的序号：编号的具体值不算输出，
//   编号之间的对应关系与先后顺序仍然要一致。
// - 只按完整路径忽略字段（例如 `.logs[].time`），不会因为忽略一个名字而顺带漏掉别处的同名字段。
// - 驱动只看各视角的输出和公开的推理函数（数值取到 1e-9，避免加法顺序造成的末位差异改变驱动的选择）。
//   模拟服务端时才读 room.stPending / room.night，这是服务端与引擎之间的既有约定。
// - 开局评估的基线（每个人数的中位数与离散度）钉在录制时的数值上，抽样方式变了也不影响对照。

import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import * as core from '../../core.mjs';
import * as story from '../../storyteller.mjs';
import * as engine from '../../engine.mjs';
import * as cloudMod from '../../cloud.mjs';
import { moduleMarker } from '../build.mjs';
import { auditLedger } from './oracle-tb.mjs';

export const CLOCK_BASE = Date.UTC(2027, 0, 15, 12, 0, 0);
export const STEP_LIMIT = 1800;
/** 摘要里忽略的字段（完整路径）。`time` 是按本地时区格式化的"时:分"。P1 新增视图字段时在这里登记完整路径。 */
// P1：.logs[].cue（过场动画标记，由日志文字推出，与 v1 前端的匹配规则相同）。
export const IGNORED_PATHS = new Set(['.logs[].time', '.review.timeline[].time', '.logs[].cue']);
const ID_KEYS = new Set(['id', 'pendingId', 'requestId']);

/** 每个场景一个：键排序、编号换成出现序号、按完整路径忽略字段。 */
export function makeCanon(ignore = IGNORED_PATHS) {
  const ids = new Map();
  const idOf = v => {
    if (!ids.has(v)) ids.set(v, `#${ids.size}`);
    return ids.get(v);
  };
  const canon = (v, path = '') => {
    if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
    if (Array.isArray(v)) return `[${v.map(x => (x === undefined || typeof x === 'function' ? 'null' : canon(x, `${path}[]`))).join(',')}]`;
    const keys = Object.keys(v).filter(k => v[k] !== undefined && typeof v[k] !== 'function' && !ignore.has(`${path}.${k}`)).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${ID_KEYS.has(k) && typeof v[k] === 'string' ? JSON.stringify(idOf(v[k])) : canon(v[k], `${path}.${k}`)}`).join(',')}}`;
  };
  return canon;
}

// ───────────────────────── 两种被测对象：源模块 / 打包后的单文件脚本 ─────────────────────────

const API_NAMES = [
  'editionById', 'nightChoiceFor', 'createRoomState', 'applyAction', 'sanitizeRoomForViewer', 'buildGameRecord', 'applyAdvisorResult', 'applyLlmTaskResult', 'hasAbility', 'releaseDawn', 'runTimers', 'nextTimerAt', 'ensureRoomFields',
  'publicDemonBelief', 'setupScale', 'getSetupBaselines', 'pinSetupBaselines', 'ROLES', 'ROLE_GROUPS', 'roleAlign',
  'setRandomStreams', 'setRandomSource', 'setClock', 'seededRandom',
  'ensureCloudKeys', 'createCloudSnapshot', 'decodeCloudSnapshotForViewer'
];
export const esmApi = Object.fromEntries(API_NAMES.map(n => [n, core[n] ?? story[n] ?? engine[n] ?? cloudMod[n]]));
for (const n of API_NAMES) if (esmApi[n] === undefined) throw new Error(`源模块缺少导出 ${n}`);

/** 从发布的单文件 HTML 里截出前端之前的引擎部分，在独立的 vm 上下文里运行，返回同样的一组函数。 */
export function loadBundleApi(htmlFile) {
  const html = fs.readFileSync(htmlFile, 'utf8').replace(/\r\n/g, '\n');
  const start = html.indexOf('<script>\n');
  const end = html.indexOf(moduleMarker('dist/app.js'));
  if (start === -1 || end === -1 || end < start) throw new Error(`${htmlFile} 里找不到引擎脚本（缺少 ${moduleMarker('dist/app.js')} 分隔行）`);
  const code = `${html.slice(start + 9, end)}\nglobalThis.__goldenApi = { ${API_NAMES.join(', ')} };`;
  const ctx = vm.createContext({ crypto: globalThis.crypto, TextEncoder, TextDecoder, btoa, atob, console, performance, structuredClone, URL, URLSearchParams, setTimeout, clearTimeout });
  vm.runInContext(code, ctx, { filename: htmlFile });
  return ctx.__goldenApi;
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
        // 服务端才有的路径：最短夜晚与 releaseDawn、大模型代为裁定/给建议、房间经 JSON 持久化后恢复、服务端注入的玩家档案。
        server: {
          nightMinMs: i % 6 === 1 ? 5000 : 0,
          advisor: !v.st && i % 2 === 0,
          advise: Boolean(v.st) && i % 4 === 3,
          persist: i % 3 === 0,
          profiles: i % 7 === 3
        },
        cloud: i % 5 === 0 ? (i % 10 === 0 ? 'every' : 'phase') : null,
        quick: players <= 7 && i % 2 === 0
      });
    }
  }
  // 指定配板的场景：真人说书人按给定角色发牌，驱动借说书人视角让猎手、间谍去触发白天的即时裁定（只为覆盖这些分支）。
  const rigged = [
    { players: 8, rig: ['slayer', 'recluse', 'spy', 'imp', 'virgin', 'chef', 'empath', 'fortune'], events: ['cheatSlayer:recluse', 'cheatVirgin'], rulings: null },
    { players: 8, rig: ['slayer', 'virgin', 'chef', 'monk', 'undertaker', 'recluse', 'spy', 'imp'], events: ['cheatSlayer:recluse', 'cheatVirgin'], rulings: { recluseSlayer: 'yes', spyVirgin: 'yes' } },
    { players: 9, rig: ['washerwoman', 'librarian', 'investigator', 'drunk', 'butler', 'recluse', 'saint', 'baron', 'imp'], events: [], rulings: null },
    { players: 10, rig: ['poisoner', 'scarlet', 'imp', 'monk', 'soldier', 'mayor', 'ravenkeeper', 'undertaker', 'slayer', 'fortune'], events: ['cheatSlayer:imp'], rulings: null },
    // 权限与报错分支（覆盖率报告里没走到的那些）：大厅、白天、夜晚、终局各一组。
    { players: 8, rig: ['monk', 'butler', 'chef', 'empath', 'fortune', 'undertaker', 'poisoner', 'imp'], events: ['perms'], rulings: null, humans: 6, fillBots: true }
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
      server: { nightMinMs: i % 2 ? 3000 : 0, advisor: false, advise: i % 2 === 0, persist: true, profiles: false },
      cloud: i % 2 === 0 ? 'phase' : null,
      quick: r.events.includes('perms'),
      ...r
    });
  }
  // 按名字锁定身份的预设房间号（S3EMPATH = 3 号位锁定为共情者），AI 说书人。
  out.push({
    id: 'tb-07-preset', seed: 'golden-tb-preset', players: 7, st: null, humans: 7, fillBots: false, mode: 'balanced', intensity: 0.7, seating: 'ai',
    rotation: true, rulings: null, games: 1, events: ['presets'], code: 'S3EMPATH', server: { nightMinMs: 0, advisor: false, advise: false, persist: false, profiles: false }, cloud: null, quick: true
  });
  return out;
}

export const SCENARIOS = buildScenarios();

/** 用固定种子算出 5–15 人的开局基线（录制时调用一次，结果写进录制文件）。 */
export function computeBaselines(api = esmApi) {
  api.pinSetupBaselines({});
  api.setRandomSource(api.seededRandom('golden-setup-baseline'));
  try {
    for (let n = 5; n <= 15; n++) api.setupScale(n);
  } finally {
    api.setRandomSource(null);
  }
  return api.getSetupBaselines();
}

const TEXTS = ['我昨晚没什么特别的信息', '先听听信息位怎么说', '我觉得 3 号有点可疑', '今天多提名几个人试试票型', '我是好人，别投我'];
const SECRET = ['我是共情者，邻座 0 个邪恶', '我拿到的信息和你对不上', '要不要今天一起投 2 号'];

// ───────────────────────── 驱动 ─────────────────────────

/**
 * 跑一个场景。onStep({ index, label, ok, err, views, room }) 在每一步之后调用（views 为 token → 视图，含日志）。
 * 返回 { digests, ends, cloud, summary, coverage }。
 */
export async function runScenario(sc, { api = esmApi, baselines, onStep = null, withCloud = true } = {}) {
  const A = api;
  const R = core.seededRandom(`${sc.seed}:driver`);
  const rint = n => Math.floor(R() * n);
  const rpick = a => (a.length ? a[rint(a.length)] : undefined);
  const chance = p => R() < p;
  const q = x => Math.round(x * 1e9) / 1e9;
  let step = 0;
  let clockSkip = 0;
  if (!baselines) throw new Error('runScenario 需要 baselines（录制文件里的开局基线）');
  A.pinSetupBaselines(baselines);
  A.setRandomStreams({
    setup: A.seededRandom(`${sc.seed}:setup`), rule: A.seededRandom(`${sc.seed}:rule`),
    misc: A.seededRandom(`${sc.seed}:misc`), id: A.seededRandom(`${sc.seed}:id`)
  });
  // 假时钟：每一步前进 1 秒；等待夜晚最短时长、守鸦人超时时整段跳过（clockSkip）。
  A.setClock(() => CLOCK_BASE + step * 1000 + clockSkip);
  try {
    return await drive();
  } finally {
    A.setRandomStreams(null);
    A.setRandomSource(null);
    A.setClock(null);
  }

  async function drive() {
    const canon = makeCanon();
    const tok = i => `gtok${String(i).padStart(2, '0')}`;
    const ST = 'gtok_st';
    const PUB = 'gtok_pub';
    const tokens = [PUB];
    const addToken = t => { if (t && !tokens.includes(t)) tokens.push(t); };
    const digests = [];
    const ends = [];
    const cloud = [];
    const prevLogs = new Map();
    let views = new Map();
    let errors = 0;
    const winners = [];
    const oracle = { checked: 0, skipped: 0, violations: [] };
    const coverage = {};
    const bump = k => { coverage[k] = (coverage[k] || 0) + 1; };
    const srv = sc.server || {};

    const code = sc.code || (sc.events.includes('presets') ? 'IMP001' : `G${sc.id.replace(/[^0-9]/g, '').slice(-5)}`);
    let room = A.createRoomState({ code, hostName: '房主', hostToken: tok(0), fillBots: sc.fillBots, seatCount: sc.players, allowPresets: sc.events.includes('presets') });
    // 服务端 prepareRoom 做的事：最短夜晚、大模型代为裁定的开关。
    const serverPrepare = () => {
      A.ensureRoomFields(room);
      room.nightMinMs = srv.nightMinMs || 0;
      room.advisor = srv.advisor ? 'llm' : null;
    };
    serverPrepare();
    addToken(tok(0));

    const collectCoverage = () => {
      for (const e of room.ledger || []) bump(`账本:${e.t}${e.t === 'death' ? `/${e.cause}` : e.t === 'saved' ? `/${e.by}` : ''}`);
      for (const d of room.stLog || []) {
        const t = String(d.title || '');
        const kind = t.includes('镇长') ? '镇长转移' : t.includes('传位') ? '自刀传位' : t.includes('陌客是否') ? '猎手射陌客' : t.includes('贞洁者') ? '间谍提名贞洁者'
          : t.includes('魔典工具') ? '魔典工具' : t.includes('开局') ? '开局' : (t.match(/【([^】]+)】/)?.[1] || '其他');
        bump(`裁定:${kind}${String(d.chosen || '').startsWith('自定义') ? '/手写' : ''}${d.by ? `/${d.by}` : ''}`);
      }
      bump(`结局:${room.winner}`);
      const a = auditLedger(room);
      oracle.checked += a.checked;
      if (a.skipped) oracle.skipped++;
      oracle.violations.push(...a.violations.map(v => ({ ...v, game: winners.length })));
    };

    const snapshotViews = () => {
      const m = new Map();
      for (const t of tokens) m.set(t, A.sanitizeRoomForViewer(room, t));
      return m;
    };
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
        h.update(canon({ n: logs.length, id: logs[0]?.id ?? null })); // 第一条的编号也换成序号
        h.update(canon(logs.filter(l => !seen.has(l.id)), '.logs'));
        // 阶段变化时把完整日志列表也算进去：已经送达的日志被改写或重排也能发现。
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
        const r = fn();
        if (r === false) ok = false;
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

    const view = t => views.get(t) || A.sanitizeRoomForViewer(room, t);
    const mySeat = t => view(t).viewer.seat;
    const hostTok = () => tokens.find(t => view(t).viewer.isHost) || tok(0);
    const stTok = () => tokens.find(t => view(t).viewer.isStoryteller) || null;
    const seated = () => tokens.filter(t => t !== PUB && mySeat(t) !== -1 && !view(t).viewer.isStoryteller);
    const pub = () => view(PUB);
    const belief = () => A.publicDemonBelief(room).map(q);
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
      if (sc.humans === sc.players) act('join', { name: '满员观众' }, 'gtok_full'); // 座位都是真人：只能旁观
    }
    if (sc.st) act('claim_storyteller', { name: '说书人' }, ST);
    if (sc.events.includes('perms')) {
      act('set_seat_count', { seatCount: sc.players - 1 }, tok(1)); // 非房主改人数
      act('toggle_bots', {}, tok(1));
      act('start', {}, tok(1)); // 非房主开局
      act('claim_seat', { targetSeat: 99 }, tok(1));
      act('claim_seat', { targetSeat: 0 }, tok(1)); // 真人占着
      act('ready', {}, 'gtok_stranger'); // 没入座
      act('claim_storyteller', { name: '抢位' }, tok(2)); // 说书人席有人
      act('join', { name: '说书人改名' }, ST);
      act('claim_seat', { targetSeat: sc.players - 1 }, tok(1)); // 坐到最后一个座位，再把人数调小：他被挤到别的空位
      act('set_seat_count', { seatCount: sc.players - 1 }, tok(0));
      act('set_seat_count', { seatCount: sc.players }, tok(0));
      act('leave', {}, tok(2));
      act('join', { name: '玩家2', preferredSeat: 2 }, tok(2));
      act('claim_storyteller', { leave: true }, ST); // 大厅里离开说书人席：入座玩家席
      act('claim_storyteller', { name: '说书人' }, ST);
    }
    act('st_config', { mode: sc.mode, intensity: sc.intensity, seating: sc.seating, rotation: sc.rotation, ...(sc.st ? { pause: sc.st.pause } : {}), ...(sc.rulings ? { rulings: sc.rulings } : {}) }, sc.st ? ST : tok(0));
    if (srv.profiles) {
      // 服务端开局前注入跨房间累积的玩家档案（injectProfiles）。
      room.playerHistory = room.playerHistory || {};
      room.playerHistory[`pf_gprof0x${sc.players}host`] = { games: 12, wins: 7, roles: { imp: 2, empath: 3 }, lastRole: 'empath', lastAlign: 'good', alignStreak: 3 };
    }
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
        dayActions = 0;
        fullLogsNext = true;
        if (srv.persist && P.phase !== 'lobby') {
          // 服务端重启：房间写成 JSON 再读回来，经 ensureRoomFields 补齐后继续。
          bump('服务端:持久化后恢复');
          run({ action: 'persist' }, () => {
            room = JSON.parse(JSON.stringify(room));
            serverPrepare();
          });
        }
        if (withCloud && sc.cloud === 'phase') await cloudCheck(phaseKey);
        lastPhaseKey = phaseKey;
      }
      if (withCloud && sc.cloud === 'every') await cloudCheck(`${phaseKey}#${digests.length}`);
      const stT = stTok();
      const stView = stT ? view(stT).storytellerView : null;

      if (P.phase === 'end') {
        winners.push(P.winner);
        collectCoverage();
        ends.push(crypto.createHash('sha256').update(canon({ rec: A.buildGameRecord(room), review: room.review })).digest('hex').slice(0, 16));
        gamesDone++;
        for (const t of seated().slice(0, 3)) act('feedback', { suspense: rint(3), agency: rint(3), fun: 1 + rint(5), ...(chance(0.5) ? { natural: rint(3), shared: rint(3) } : {}) }, t);
        act('feedback', { balance: 9 }, seated()[0] || tok(0));
        if (stT) {
          act('feedback', { balance: rint(5) - 2, suspense: rint(3), fun: 1 + rint(5) }, stT);
          if (sc.events.includes('perms')) act('st_tool', { tool: 'kill', seat: 0 }, stT); // 终局后不能再用魔典工具
        }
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
          const drunkAs = sc.rig.includes('drunk') ? A.ROLE_GROUPS.townsfolk.find(r => !sc.rig.includes(r)) : null;
          const redHerring = sc.rig.findIndex(r => A.roleAlign(r) === 'good' && r !== 'fortune');
          act('st_setup', { op: 'update', roles: sc.rig, drunkAs, redHerring, bluffKeys: [] }, stT);
          if (sc.events.includes('perms')) act('st_setup', { op: 'bogus' }, stT);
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
            const tf = roles.findIndex(x => A.ROLE_GROUPS.townsfolk.includes(x));
            const out = A.ROLE_GROUPS.outsider.find(x => !roles.includes(x));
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
        // 守鸦人夜里死亡后被唤醒：多数时候本人选人（偶尔选错人数、由别人提交），有时等到超时由 AI 代选。
        const wake = room.night?.wake;
        if (wake) {
          const wt = seated().find(t => mySeat(t) === wake.seat);
          if (wt && chance(0.85)) {
            if (chance(0.05)) act('night_wake', { targets: [] }, wt); // 人数不对
            if (chance(0.05)) act('night_wake', { targets: [0] }, rpick(seated().filter(t => t !== wt)) || wt); // 不是被唤醒的人
            act('night_wake', { targets: [rpick(room.seats.map(s => s.index))] }, wt);
          } else {
            bump('守鸦人:超时由 AI 代选');
            clockSkip += Math.max(0, A.nextTimerAt(room) - (CLOCK_BASE + step * 1000 + clockSkip));
            run({ action: 'runTimers' }, () => A.runTimers(room));
          }
          continue;
        }
        // 模拟服务端的大模型：代为裁定（awaiting = advisor）或给真人说书人建议（awaiting = storyteller）。
        const sp = room.stPending;
        if (sp?.awaiting === 'advisor') {
          const r = R();
          const res = r < 0.6 ? { key: rpick(sp.advisorKeys), reason: '前后自洽', model: 'fake' } : r < 0.8 ? { key: '不存在的选项', model: 'fake' } : { error: '超时', model: 'fake' };
          bump(`服务端:大模型代为裁定/${res.error ? '报错' : sp.advisorKeys.includes(res.key) ? '合法' : '越界'}`);
          run({ action: 'advisor', payload: { pendingId: sp.id, ...res } }, () => A.applyAdvisorResult(room, { pendingId: sp.id, ...res }));
          continue;
        }
        const pending = stView?.pending;
        if (pending && stT) {
          if (srv.advise && !pending.advice && once(`advise:${pending.id}`, () => {
            const res = chance(0.8) ? { key: rpick(pending.candidates).key, reason: '更有戏剧性', model: 'fake' } : { error: '服务商返回 500', model: 'fake' };
            bump(`服务端:大模型建议/${res.error ? '报错' : '给出'}`);
            run({ action: 'advise', payload: { pendingId: pending.id, ...res } }, () => A.applyAdvisorResult(room, { pendingId: pending.id, ...res }));
          })) continue;
          if (sc.events.includes('stLeave') && P.day >= 2 && once('stLeave', () => act('claim_storyteller', { leave: true }, stT))) {
            act('claim_storyteller', { name: '回来的说书人' }, stT); // 对局中非房主不能入座说书人席
            continue;
          }
          const all = [...pending.candidates, ...(pending.more || [])];
          const r = R();
          if (pending.advice?.key && r < 0.2) { bump('服务端:采纳大模型建议'); act('st_decide', { pendingId: pending.id, key: pending.advice.key }, stT); }
          else if (r < 0.5) act('st_decide', { pendingId: pending.id, key: pending.recommended }, stT);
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
          if (room.night?.awaitDawn) {
            // 统一夜晚时长：到点前 releaseDawn 返回 false；先试一次，再把假时钟跳到到点时刻。
            bump('服务端:统一夜晚时长等待');
            if (once(`dawnEarly${P.day}`, () => run({ action: 'releaseDawn' }, () => A.releaseDawn(room)))) continue;
            clockSkip += Math.max(0, A.nextTimerAt(room) - (CLOCK_BASE + step * 1000 + clockSkip));
            run({ action: 'runTimers' }, () => A.runTimers(room));
            continue;
          }
          if (stT && chance(0.5)) { act('st_tool', { tool: 'skip_night' }, stT); continue; }
          break; // 没人能行动、也没有待裁定：不应出现
        }
        if (sc.events.includes('perms') && once(`permsNight${P.day}`, () => {
          act('slayer_shot', { targetSeat: 1 }, actors[0]); // 夜里不能开枪
          act('nominate', { targetSeat: 1 }, actors[0]);
          act('vote', { yes: true }, actors[0]);
          const dead = seated().find(t => view(t).seats[mySeat(t)]?.alive === false);
          if (dead) act('night_action', { targets: [] }, dead); // 亡灵提交夜间行动：直接算完成
        })) continue;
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
          else if ((role === 'monk' || role === 'butler') && chance(0.1)) targets = [me]; // 僧侣/管家不能选自己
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
        if (sc.events.includes('perms') && once(`permsVote${P.day}`, () => {
          act('advance', {}, rpick(seated().filter(t => t !== hostTok())) || hostTok()); // 投票中非房主推进
          const spent = seated().find(t => { const s = view(t).seats[mySeat(t)]; return s && !s.alive && !s.ghostVote; });
          if (spent) act('vote', { yes: true }, spent); // 亡灵票已用完
        })) continue;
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
        if (sc.events.includes('perms') && once(`permsDay${P.day}`, () => {
          act('nominate', { targetSeat: 99 }, aliveHumans[0]);
          act('whisper', { target: 99, text: 'x' }, aliveHumans[0]);
          act('whisper', { target: 1, text: 'x' }, 'gtok_stranger');
          const dead = P.seats.find(s => !s.alive);
          if (dead) act('nominate', { targetSeat: dead.index }, aliveHumans[0]); // 提名死者
          const deadHuman = humans.find(t => view(t).seats[mySeat(t)]?.alive === false);
          if (deadHuman) act('nominate', { targetSeat: 0 }, deadHuman); // 亡灵提名
          if (stT && P.day === 1) {
            const target = P.seats.find(s => s.alive && !P.nominated.includes(s.index));
            if (target) act('nominate', { targetSeat: target.index }, stT); // 说书人发起提名
          }
          if (stT) {
            act('st_tool', { tool: 'kill', seat: dead ? dead.index : 0 }, stT); // 对死者宣布死亡 / 正常宣布死亡
            act('st_tool', { tool: 'revive', seat: P.seats.find(s => s.alive)?.index ?? 0 }, stT); // 复活活人
            act('st_tool', { tool: 'bogus' }, stT);
            act('st_tool', { tool: 'info', seat: 1, text: '' }, stT);
          }
        })) continue;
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
          else if (tool === 'role') act('st_tool', { tool, seat, role: rpick(Object.keys(A.ROLES).filter(k => A.roleAlign(k) === 'good')), notify: chance(0.5) }, stT);
          else act('st_tool', { tool, seat }, stT);
        } else if (r < 0.74) act('st_tool', { tool: 'kill', seat: 0 }, rpick(humans)); // 非说书人：应被拒绝
        else if (r < 0.8) act('advance', {}, rpick(humans));
        else if (r < 0.84) act('feedback', { fun: 3 }, rpick(humans)); // 对局中：应被拒绝
        else act('chat', { text: rpick(TEXTS) }, rpick(humans));
        continue;
      }

      break; // 其他阶段（lobby 等）不应在开局后出现
    }

    if (pub().phase !== 'end' && stTok()) {
      act('st_tool', { tool: 'end', align: chance(0.5) ? 'good' : 'evil' }, stTok());
      if (pub().phase === 'end') {
        winners.push(pub().winner);
        collectCoverage();
        ends.push(crypto.createHash('sha256').update(canon({ rec: A.buildGameRecord(room), review: room.review })).digest('hex').slice(0, 16));
      }
    }

    return {
      digests,
      ends,
      cloud,
      summary: { steps: digests.length, errors, games: winners.length, winners, finalPhase: pub().phase, day: pub().day, stalled, oracle },
      coverage
    };

    async function cloudCheck(tag) {
      if (pub().phase === 'lobby') return;
      await A.ensureCloudKeys(room);
      const snap = await A.createCloudSnapshot(room);
      const h = crypto.createHash('sha256');
      for (const t of tokens) {
        const { hostKeyFp, ...v } = await A.decodeCloudSnapshotForViewer(snap, t);
        h.update(t);
        h.update(canon(v));
      }
      cloud.push(`${tag}:${h.digest('hex').slice(0, 16)}`);
    }
  }
}
