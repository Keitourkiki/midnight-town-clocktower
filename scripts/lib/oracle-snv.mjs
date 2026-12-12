// 梦殒春宵的独立合法性检查（"预言机"）：不看引擎给候选打的 truthful 标记，按官方百科的规则从开局身份与账本重建
// 每一时刻的角色、阵营、生死、醉酒与中毒，逐条核对信息是否合法、引擎记录的"是否健康"是否正确，
// 以及方古跳跃、舞蛇人交换、亡骨魔、麻脸巫婆、理发师、心上人、女巫、呆瓜、疯狂处决、涡流、镜像双子与胜负。
//
// 规则来源（官方百科 wiki.bloodontheclocktower.com）的要点：
//   · 健康且没有涡流：信息必须为真；涡流存活且健康时，镇民能力给出的信息必须为假（"Even if they are drunk or poisoned"）；
//     其余醉/毒的情况可真可假。博学者健康时一真一假，涡流在场时两条都假。
//   · 诺-达鲺：顺、逆时针最近的镇民中毒，不论生死，跳过外来者与爪牙；诺-达鲺死亡或醉/毒时解除。
//   · 亡骨魔杀死的爪牙保留能力，并让一名镇民邻座中毒；亡骨魔死亡、爪牙变成别的角色时解除。
//   · 舞蛇人选中恶魔：交换角色与阵营，原恶魔从此中毒。心上人死亡（健康时）：一名玩家从此醉酒。
//   · 哲学家获得的能力所属角色在场时，那名玩家醉酒；哲学家死亡、醉/毒、换角色时恢复清醒。哲学家醉/毒时选择：能力作废。
//   · 方古杀死的第一个外来者变成邪恶的方古，原方古死亡；整局只发生一次。
//   · 数学家：从上个黎明起，因为别的角色而能力异常（错误信息、能力失效）的玩家数，不含自己；醉酒本身不算。
// 规则 A（本项目对疯狂的 App 认定）：被洗脑师选中的玩家，当天最后一次声明是别的角色，或没声明又被举报，算违反；
// 畸形秀演员在 App 里声明外来者，或没声明又被举报，算违反。AI 说书人只能处决违反的人；真人说书人用魔典工具自行判断。
//
// 账本里没有记下、无法重建的局面（说书人用魔典工具改身份、手动下毒、复活）整局跳过。
// 规则有歧义或重建不出来的地方（例如被哲学家弄醉的人后来换了角色）按"不确定"处理：不据此报违规。

import { roleTeam, roleAlign, roleName } from '../../core.mjs';

const INFO_ROLE = {
  clock: 'clockmaker', dream: 'dreamer', math: 'mathematician', flower: 'flowergirl', crier: 'towncrier', oracle: 'oracle',
  same: 'seamstress', juggle: 'juggler', sage: 'sage', savant: 'savant', artist: 'artist'
};
const DAY_INFO = new Set(['savant', 'artist']);
const OTHER_NIGHTS_ONLY = new Set(['flower', 'crier', 'oracle', 'juggle']);
const DEMON_ROLES = ['fanggu', 'nodashii', 'vortox', 'vigormortis'];
const MAYBE_ABNORMAL_ROLES = new Set([...DEMON_ROLES, 'snakecharmer', 'pithag', 'witch', 'cerenovus', 'philosopher']);

const isDemon = r => roleTeam(r) === 'demon';
const isMinion = r => roleTeam(r) === 'minion';
const isOutsider = r => roleTeam(r) === 'outsider';
const isGoodChar = r => roleTeam(r) === 'townsfolk' || roleTeam(r) === 'outsider';

/** 返回 { checked, skipped, violations: [{ day, seat, role, kind, reason }] }。 */
export function checkSnvRoom(room) {
  if (room.edition !== 'snv') return { checked: 0, skipped: '不是梦殒春宵的房间', violations: [] };
  const tools = (room.stLog || []).filter(d => d.title === '魔典工具' && /身份改为|设为中毒|清除中毒|复活/.test(String(d.chosen || '')));
  if (tools.length) return { checked: 0, skipped: `说书人用魔典工具改过身份/中毒/生死（${tools.length} 次），无法从账本重建`, violations: [] };
  const start = room.setupRoles;
  if (!Array.isArray(start) || !start.every(r => roleTeam(r))) return { checked: 0, skipped: '缺少开局身份', violations: [] };
  const humanMadTool = (room.stLog || []).some(d => d.title === '魔典工具' && /按违反疯狂处决/.test(String(d.chosen || '')));

  const N = start.length;
  // ── 重建的魔典 ──
  const roles = [...start];
  const align = start.map(r => roleAlign(r));
  const alive = new Array(N).fill(true);
  const ability = new Array(N).fill(null); // 哲学家获得的能力
  const keeps = new Array(N).fill(false); // 被亡骨魔杀死、保留能力的爪牙
  const philFail = new Set(); // 醉/毒时选择的哲学家：能力作废（之后按醉酒处理）
  const scPoison = new Set(); // 被舞蛇人换走的原恶魔：从此中毒
  const swDrunk = new Set(); // 心上人造成的醉酒
  const vigor = []; // { x, m, v }：亡骨魔杀死的爪牙 m 让镇民 x 中毒
  const copies = []; // { p, c, seats, unsure }：哲学家 p 获得 c 的能力，seats 是因此醉酒的玩家
  const tenure = new Array(N).fill(0); // 角色变化的次数（每局一次的能力按"这一任角色"计）
  let twin = null; // { holder, other }
  let jumped = false;

  const violations = [];
  let checked = 0;
  const bad = (e, kind, reason, seat = e?.seat ?? null) =>
    violations.push({ day: e?.day ?? null, seat: seat ?? null, role: seat != null && roles[seat] ? roles[seat] : null, kind, reason });

  const abilityOf = i => ability[i] ?? roles[i];
  const aliveCount = () => alive.filter(Boolean).length;
  const inPlay = r => roles.includes(r);

  /** i 顺、逆时针最近的镇民（按当前角色，不论生死）。 */
  function tfNeighbors(i) {
    const out = [];
    for (const dir of [1, -1]) {
      for (let k = 1; k < N; k++) {
        const j = (((i + dir * k) % N) + N) % N;
        if (j === i) break;
        if (roleTeam(roles[j]) === 'townsfolk') { out.push(j); break; }
      }
    }
    return [...new Set(out)];
  }

  function livingNeighbors(i, aliveArr = alive) {
    const find = dir => {
      for (let k = 1; k < N; k++) {
        const j = (((i + dir * k) % N) + N) % N;
        if (aliveArr[j]) return j;
      }
      return -1;
    };
    return [...new Set([find(-1), find(1)].filter(x => x !== -1 && x !== i))];
  }

  // ── 健康：true 健康，false 醉/毒，null 不确定 ──
  function copyActive(c, guard) {
    if (!alive[c.p] || roles[c.p] !== 'philosopher' || ability[c.p] !== c.c || philFail.has(c.p)) return false;
    const h = health(c.p, guard);
    return h === true ? true : h === false ? false : null;
  }

  function vigorActive(p, guard) {
    if (!(alive[p.v] && roles[p.v] === 'vigormortis' && keeps[p.m] && !alive[p.m] && isMinion(roles[p.m]))) return false;
    // 官方：亡骨魔"otherwise loses their ability"（醉/毒）时毒也解除，与引擎一致。被杀的爪牙本身健康与否不确定时按不确定处理。
    const hv = health(p.v, guard);
    if (hv === false) return false;
    const hm = health(p.m, guard);
    return hv === true && hm === true ? true : null;
  }

  function health(i, guard = new Set()) {
    if (guard.has(i)) return true;
    const g = new Set(guard).add(i);
    let sick = false;
    let unsure = false;
    if (swDrunk.has(i) || philFail.has(i) || scPoison.has(i)) sick = true;
    for (const p of vigor) {
      if (p.x !== i) continue;
      const a = vigorActive(p, g);
      if (a === true) sick = true;
      else if (a === null) unsure = true;
    }
    for (let n = 0; n < N; n++) {
      if (n === i || !alive[n] || roles[n] !== 'nodashii' || !tfNeighbors(n).includes(i)) continue;
      const h = health(n, g);
      if (h === true) sick = true;
      else if (h === null) unsure = true;
    }
    for (const c of copies) {
      const listed = c.seats.has(i);
      const holds = roles[i] === c.c && i !== c.p;
      if (!listed && !holds) continue;
      const a = copyActive(c, g);
      if (a === false) continue;
      if (a === null || c.unsure || !listed || !holds) unsure = true;
      else sick = true;
    }
    return sick ? false : unsure ? null : true;
  }

  function vortoxActive() {
    let res = false;
    for (let i = 0; i < N; i++) {
      if (!alive[i] || roles[i] !== 'vortox') continue;
      const h = health(i);
      if (h === true) return true;
      if (h === null) res = null;
    }
    return res;
  }

  function twinActive() {
    if (!twin) return false;
    const { holder, other } = twin;
    if (align[holder] === align[other] || roles[holder] !== 'eviltwin' || !(alive[holder] || keeps[holder])) return false;
    const h = health(holder);
    return h === true ? true : h === false ? false : null;
  }
  const twinBlocked = () => (twin && alive[twin.holder] && alive[twin.other] ? twinActive() : false);
  const goodTwin = () => (twin ? (align[twin.holder] === 'good' ? twin.holder : twin.other) : null);

  /** 'good' | 'evil' | '?'（不确定）| null（对局继续）。 */
  function winState() {
    const demonAlive = roles.some((r, i) => alive[i] && isDemon(r));
    const blk = twinBlocked();
    if (!demonAlive) {
      if (blk === false) return 'good';
      if (blk === null) return '?';
    }
    if (aliveCount() <= 2 && (demonAlive || blk === true)) return 'evil';
    return null;
  }

  // ── 博学者、艺术家的结构化陈述（本项目的陈述 DSL，按拜访时的魔典求值；"恶魔"指存活的恶魔） ──
  const snapshot = () => ({ roles: [...roles], align: [...align], alive: [...alive] });
  function stmt(s, v) {
    const team = i => roleTeam(v.roles[i]);
    switch (s?.k) {
      case 'role_is': return v.roles[s.seat] === s.role;
      case 'align_is': return v.align[s.seat] === s.align;
      case 'team_is': return team(s.seat) === s.team;
      case 'same_align': return v.align[s.a] === v.align[s.b];
      case 'role_in_play': return v.roles.includes(s.role);
      case 'demon_is_role': return isDemon(s.role) && v.roles.some((r, i) => r === s.role && v.alive[i]);
      case 'demon_among': return s.seats.some(i => v.alive[i] && team(i) === 'demon');
      case 'evil_count_among': return s.seats.filter(i => v.align[i] === 'evil').length === s.n;
      case 'outsider_count': return v.roles.filter(r => isOutsider(r)).length === s.n;
      case 'evil_neighbors': return livingNeighbors(s.seat, v.alive).filter(i => v.align[i] === 'evil').length === s.n;
      case 'dead_evil_count': return v.roles.filter((_, i) => !v.alive[i] && v.align[i] === 'evil').length === s.n;
      case 'minion_next_to_demon':
        return v.roles.some((r, i) => isDemon(r) && [-1, 1].some(d => isMinion(v.roles[(i + d + N) % N])));
      default: return null;
    }
  }

  // ── 数学家：能力异常的事件（sure 确定异常 / 否则可能异常） ──
  const abn = []; // { k, seat, sure }
  let lastDawnIdx = -1;
  function mathBounds(self) {
    const sure = new Set();
    const any = new Set();
    for (const a of abn) {
      if (a.k <= lastDawnIdx || a.seat === self) continue;
      any.add(a.seat);
      if (a.sure) sure.add(a.seat);
    }
    return { L: sure.size, U: any.size };
  }

  // ── 夜晚与白天的上下文 ──
  const newNight = day => ({
    day, acts: [], snap: false, expectCharm: new Set(), charmed: new Set(), expectHag: new Set(), hagDone: new Set(),
    expectKeep: new Set(), keeps: [], poisoned: new Set(), sageKilled: new Map(), sageHag: new Set(), sageInfo: new Set(),
    gained: new Set(), arbitrary: false, hagKill: null, jumpFrom: null, barberWake: null
  });
  let phase = 'night';
  let curDay = 1;
  let night = newNight(1);
  let lastNight = null;
  let dayCtx = { day: 0, execs: 0, madExec: false };
  const voteDemon = {};
  const nomMinion = {};
  const declares = [];
  const reports = [];
  const juggles = {}; // seat → { day, correct, tenure }
  const visits = {}; // `${seat}:${role}` → { v, h, vx, tf, alive, ab }
  const used = {}; // `${seat}:${role}:${tenure}` → true（每局一次的能力）
  let pendingKlutz = null;
  let swPending = null;
  let swUsed = false;
  let barberPending = null;
  let expectWitchDeath = null;
  let mustEnd = null;
  let evilTwinWin = false;
  let klutzWin = null;
  const roleBuf = [];
  const deferred = [];

  const actOf = (n, seat, role) => [...(n?.acts || [])].reverse().find(a => a.seat === seat && a.role === role) || null;

  /** 应用一次角色变化（舞蛇人、麻脸巫婆、理发师、方古跳跃之后）。 */
  function applyRole(r) {
    roles[r.seat] = r.role;
    align[r.seat] = r.align;
    ability[r.seat] = null;
    keeps[r.seat] = false;
    tenure[r.seat]++;
    if (phase === 'night') night.gained.add(r.seat);
    if (!roles.some((x, i) => x === 'vigormortis' && alive[i])) keeps.fill(false);
  }

  function applyTwin(e) {
    twin = { holder: e.seat, other: e.x };
    if (roles[e.seat] !== 'eviltwin') bad(e, 'twin', `配对的持有者 ${e.seat + 1}号不是镜像双子（${roles[e.seat]}）`);
    if (align[e.seat] === align[e.x]) bad(e, 'twin', `镜像双子 ${e.seat + 1}号与对立双子 ${e.x + 1}号阵营相同（官方：对立双子是对立阵营的玩家）`);
  }

  /** 舞蛇人、麻脸巫婆、理发师的角色变化：核对缓冲的 role 记录是否正好是预期的变化，然后生效。 */
  function settleRoles(e, expected) {
    const key = r => `${r.seat}:${r.role}:${r.align}`;
    const got = roleBuf.map(key).sort().join('|');
    const want = expected.map(key).sort().join('|');
    if (got !== want) bad(e, 'role', `角色变化 ${got || '（无）'} 与预期 ${want} 不符`);
    for (const r of roleBuf.length ? roleBuf : expected) applyRole(r);
    roleBuf.length = 0;
    for (const t of deferred.splice(0)) applyTwin(t);
  }

  /** 女巫的诅咒此刻是否让提名者死亡：true / false / null（不确定）。 */
  function curseValid(from) {
    const acts = (lastNight?.acts || []).filter(a => a.role === 'witch' && a.targets?.[0] === from && !a.wake);
    let res = false;
    for (const a of acts) {
      const w = a.seat;
      const atNight = (a.aliveAtStep || a.keepsAtStep) && a.roleAtStep === 'witch' && a.aliveCount > 3;
      if (!atNight) continue;
      if (a.h === false) continue;
      const now = (alive[w] || keeps[w]) && roles[w] === 'witch' && aliveCount() > 3;
      if (!now) continue;
      const h = health(w);
      if (a.h === true && h === true) return true;
      if (h !== false) res = null;
    }
    return res;
  }

  /** 今天被要求疯狂的要求是否存在、是否被违反（规则 A）。返回 { required: true|false|null, violated }。 */
  function madStatus(seat, wasAlive) {
    const decls = declares.filter(d => d.day === curDay && d.seat === seat);
    const reported = reports.some(r => r.day === curDay && r.x === seat);
    const last = decls.length ? decls[decls.length - 1].role : null;
    let required = false;
    let violated = false;
    for (const a of (lastNight?.acts || []).filter(x => x.role === 'cerenovus' && !x.wake && x.targets?.[0] === seat)) {
      const c = a.seat;
      if (!(a.aliveAtStep || a.keepsAtStep) || a.roleAtStep !== 'cerenovus' || a.h === false) continue;
      if (!((alive[c] || keeps[c]) && roles[c] === 'cerenovus')) continue;
      if (a.h === null) { required = required || null; continue; }
      // 同一个洗脑师当晚只能选一人；以最后一次行动为准。
      required = true;
      const want = a.chars?.[0];
      if ((last && last !== want) || (!last && reported)) violated = true;
    }
    if (abilityOf(seat) === 'mutant' && wasAlive) {
      const h = health(seat);
      if (h === true) {
        required = true;
        if (decls.some(d => isOutsider(d.role)) || (!decls.length && reported)) violated = true;
      } else if (h === null) required = required || null;
    }
    return { required, violated };
  }

  // ── 信息 ──
  function checkInfo(e, k) {
    const seat = e.seat;
    if (e.custom || !e.ev) {
      abn.push({ k, seat, sure: false });
      return;
    }
    const ev = e.ev;
    const want = INFO_ROLE[ev.k];
    if (!want) { bad(e, 'unknown', `未知的信息类型 ${ev.k}`); return; }
    const daytime = DAY_INFO.has(ev.k);
    const visit = daytime ? visits[`${seat}:${ev.k}`] : null;
    if (daytime && !visit) { bad(e, ev.k, '没有拜访记录却收到了白天的信息'); return; }
    const v = visit ? visit.v : snapshot();
    const ab = visit ? visit.ab : abilityOf(seat);
    // 谁能收到这条信息
    if (ev.k === 'sage') {
      if (night.sageHag.has(seat)) { bad(e, 'sage', '贤者死于麻脸巫婆造出恶魔当晚说书人决定的死亡，不是被恶魔杀死，不应得知信息（官方百科：Sage）'); return; }
      if (!night.sageKilled.has(seat)) { bad(e, 'sage', '贤者今晚没有被恶魔杀死，却收到了贤者信息'); return; }
      night.sageInfo.add(seat);
    } else {
      if (ab !== want) bad(e, ev.k, `收到【${roleName(want)}】的信息，但持有的能力是【${roleName(ab)}】`);
      if (!(visit ? visit.alive : alive[seat])) bad(e, ev.k, '死亡的玩家没有能力，不应收到这条信息');
    }
    if (OTHER_NIGHTS_ONLY.has(ev.k) && e.day === 1) bad(e, ev.k, '这个角色首夜不行动');
    if (ev.k === 'clock' && e.day !== 1 && !night.gained.has(seat)) bad(e, 'clock', '钟表匠只在首夜（或当晚刚获得这个能力时）得知信息');

    const h = visit ? visit.h : health(seat);
    if (h !== null && Boolean(e.healthy) !== h && (!visit || health(seat) === h)) {
      bad(e, 'health', `引擎记为${e.healthy ? '健康' : '醉/毒'}，按账本重建应为${h ? '健康' : '醉/毒'}`);
    }
    const tf = roleTeam(ab) === 'townsfolk';
    const vx = visit ? visit.vx : vortoxActive();
    const mode = tf && vx === true ? 'false' : tf && vx === null ? null : h === true ? 'true' : h === false ? 'any' : null;

    // 按重建的魔典求真假（null：无法判断）
    let truth = null;
    let pair = null; // 博学者：[真假, 真假]
    if (ev.k === 'clock') {
      // 中途获得钟表匠能力时可能有死去的旧恶魔：只有一名存活恶魔时按他算；没有存活恶魔时按唯一的恶魔算；否则无法判断。
      const all = roles.map((r, i) => i).filter(i => isDemon(roles[i]));
      const living = all.filter(i => alive[i]);
      const demons = living.length ? living : all;
      const minions = roles.map((r, i) => i).filter(i => isMinion(roles[i]));
      if (demons.length === 1 && minions.length) {
        const d = demons[0];
        const dist = Math.min(...minions.map(m => Math.min((m - d + N) % N, (d - m + N) % N)));
        truth = ev.n === dist;
      }
    } else if (ev.k === 'dream') {
      if (ev.x === seat) bad(e, 'dream', '筑梦师不能选择自己');
      if (!isGoodChar(ev.good) || !(isMinion(ev.evil) || isDemon(ev.evil))) bad(e, 'dream', `应为一个善良角色和一个邪恶角色，实际是 ${ev.good} / ${ev.evil}`);
      truth = roles[ev.x] === ev.good || roles[ev.x] === ev.evil;
    } else if (ev.k === 'math') {
      const { L, U } = mathBounds(seat);
      truth = ev.n < L || ev.n > U ? false : L === U ? true : null;
    } else if (ev.k === 'flower') {
      truth = ev.yes === Boolean(voteDemon[e.day - 1]);
    } else if (ev.k === 'crier') {
      truth = ev.yes === Boolean(nomMinion[e.day - 1]);
    } else if (ev.k === 'oracle') {
      truth = ev.n === roles.filter((_, i) => !alive[i] && align[i] === 'evil').length;
    } else if (ev.k === 'same') {
      const a = actOf(night, seat, 'seamstress');
      const [x, y] = a?.targets || [];
      const key = `${seat}:seamstress:${tenure[seat]}`;
      if (used[key]) bad(e, 'same', '女裁缝的能力每局只能用一次');
      used[key] = true;
      if (x == null || y == null) bad(e, 'same', '找不到女裁缝当晚选择的两名玩家');
      else {
        if (x === seat || y === seat || x === y) bad(e, 'same', '女裁缝要选除自己以外的两名玩家');
        truth = ev.yes === (align[x] === align[y]);
      }
    } else if (ev.k === 'juggle') {
      const j = juggles[seat];
      if (!j || j.day !== e.day - 1) bad(e, 'juggle', '杂耍艺人前一天没有猜测，却收到了信息');
      else truth = ev.n === j.correct;
    } else if (ev.k === 'sage') {
      const killers = night.sageKilled.get(seat);
      if (ev.a === ev.b || ev.a === seat || ev.b === seat) bad(e, 'sage', '应为除自己以外的两名玩家');
      truth = [ev.a, ev.b].some(x => killers.has(x)) ? (killers.size === 1 ? true : null) : false;
    } else if (ev.k === 'savant') {
      pair = [stmt(ev.a, v), stmt(ev.b, v)];
      truth = pair.includes(null) ? null : pair[0] !== pair[1];
    } else if (ev.k === 'artist') {
      const t = stmt(ev.q, v);
      truth = t == null ? null : ev.yes === t;
    }

    if (mode != null) checked++;
    if (mode === 'true' && truth === false) bad(e, ev.k, `健康${tf ? '且没有涡流' : ''}，信息却与魔典不符${pair ? `（两条陈述的真假：${pair.join('、')}，应一真一假）` : ''}`);
    if (mode === 'false') {
      if (pair && pair.includes(true)) bad(e, ev.k, `涡流在场，博学者的两条信息都应为假（真假：${pair.join('、')}）`);
      else if (!pair && truth === true) bad(e, ev.k, '涡流在场，镇民的信息应为假，却与魔典相符');
    }
    if (e.truthful != null && truth != null && e.truthful !== truth) bad(e, 'label', `引擎把这条信息标为${e.truthful ? '真' : '假'}，按账本重建应为${truth ? '真' : '假'}`);
    // 数学家：错误信息算一次能力异常（确定）；无法判断真假的算"可能"。引擎认为是假的也计入"可能"（只放宽上界）。
    if (truth === false) abn.push({ k, seat, sure: true });
    else if (truth === null || e.truthful === false) abn.push({ k, seat, sure: false });
  }

  // ── 夜里的步骤：舞蛇人（顺序在哲学家之后）、麻脸巫婆的预期结果，在哲学家的步骤结束后按当时的魔典算出 ──
  function takeSnap() {
    night.snap = true;
    for (const a of night.acts) {
      if (a.wake) continue;
      // 哲学家的步骤可能刚让别人醉酒（他选了在场的角色）：按此刻的健康重新判断"能力可能失效"。
      const h = health(a.seat);
      if (MAYBE_ABNORMAL_ROLES.has(a.role) && h !== true) {
        const t = a.targets?.[0];
        // 另一名持有舞蛇人能力的人（例如刚获得这个能力的哲学家）可能先一步换走了这个恶魔：这时失效与否不确定。
        const rival = roles.some((r, i) => i !== a.seat && abilityOf(i) === 'snakecharmer' && (alive[i] || keeps[i]));
        const sureFail = h === false && a.role === 'snakecharmer' && !rival && t != null && t !== a.seat && isDemon(roles[t]) && alive[t];
        abn.push({ k: a.k, seat: a.seat, sure: sureFail });
      }
      if (a.role === 'snakecharmer') expectCharm(a);
      if (a.role === 'pithag') {
        const hag = a.seat;
        const c = a.chars?.[0];
        const ok = (alive[hag] || keeps[hag]) && roles[hag] === 'pithag' && c && !inPlay(c) && a.targets?.length === 1;
        if (ok && health(hag) === true) night.expectHag.add(hag);
      }
    }
  }
  function expectCharm(a) {
    const sc = a.seat;
    const t = a.targets?.[0];
    if (t == null || t === sc || !alive[sc] || abilityOf(sc) !== 'snakecharmer') return;
    if (isDemon(roles[t]) && alive[t] && health(sc) === true) night.expectCharm.add(sc);
  }

  function dawn(e, k) {
    for (const sc of night.expectCharm) if (!night.charmed.has(sc)) bad(e, 'snakecharmer', `健康的舞蛇人 ${sc + 1}号选中了存活的恶魔，却没有交换角色`, sc);
    for (const hag of night.expectHag) if (!night.hagDone.has(hag)) bad(e, 'pithag', `健康的麻脸巫婆 ${hag + 1}号选了不在场的角色，目标却没有变化`, hag);
    for (const m of night.expectKeep) if (!night.keeps.includes(m)) bad(e, 'vigormortis', `亡骨魔杀死的爪牙 ${m + 1}号没有保留能力`, m);
    for (const m of night.keeps) if (tfNeighbors(m).length && !night.poisoned.has(m)) bad(e, 'vigormortis', `亡骨魔杀死的爪牙 ${m + 1}号没有让镇民邻座中毒`, m);
    for (const [s] of night.sageKilled) if (!night.sageInfo.has(s)) bad(e, 'sage', `贤者 ${s + 1}号被恶魔杀死，却没有得知信息`, s);
    if (barberPending && (barberPending.phase === 'night' ? barberPending.day === night.day : barberPending.day === night.day - 1)) {
      if (!night.barberWake && roles.some((r, i) => alive[i] && isDemon(r))) bad(e, 'barber', `理发师 ${barberPending.seat + 1}号死亡，当晚恶魔没有被唤醒交换角色`, barberPending.seat);
      barberPending = null;
    }
    if (swPending && (swPending.phase === 'night' ? swPending.day === night.day : swPending.day === night.day - 1)) {
      bad(e, 'sweetheart', `心上人 ${swPending.seat + 1}号死亡，当晚没有人因此醉酒`, swPending.seat);
      swPending = null;
    }
    if (pendingKlutz && pendingKlutz.phase === 'day' && pendingKlutz.day === night.day - 1 && alive.some(Boolean)) {
      bad(e, 'klutz', `呆瓜 ${pendingKlutz.seat + 1}号被处决后没有公开选人`, pendingKlutz.seat);
      pendingKlutz = null;
    }
    lastNight = night;
    phase = 'day';
    curDay = e.day;
    dayCtx = { day: e.day, execs: 0, madExec: false };
    lastDawnIdx = k;
    const w = winState();
    if (w === 'good' || w === 'evil') mustEnd = `黎明时${w === 'good' ? '善良' : '邪恶'}已满足获胜条件`;
  }

  function dusk(e) {
    if (!dayCtx.execs && vortoxActive() === true) bad(e, 'vortox', `第 ${curDay} 天无人被处决、涡流存活且健康，邪恶应在黄昏获胜`);
    if (pendingKlutz && pendingKlutz.phase === 'night' && pendingKlutz.day === curDay && alive.some(Boolean)) {
      bad(e, 'klutz', `呆瓜 ${pendingKlutz.seat + 1}号死亡后整个白天没有公开选人`, pendingKlutz.seat);
      pendingKlutz = null;
    }
    const w = winState();
    if (w === 'good' || w === 'evil') bad(e, 'win', `第 ${curDay} 天黄昏${w === 'good' ? '善良' : '邪恶'}已满足获胜条件，对局却继续`);
    phase = 'night';
    curDay = e.day;
    night = newNight(e.day);
  }

  function onAct(e, k) {
    const a = { ...e, k, h: health(e.seat), aliveAtStep: alive[e.seat], keepsAtStep: keeps[e.seat], roleAtStep: roles[e.seat], aliveCount: aliveCount() };
    night.acts.push(a);
    const s = e.seat;
    const t = e.targets || [];
    if (!e.wake && !alive[s] && !keeps[s]) bad(e, 'act', `已死亡且没有保留能力的 ${s + 1}号仍在夜里行动（${e.role}）`);
    if (!e.wake && e.day === 1 && (e.role === 'pithag' || DEMON_ROLES.includes(e.role))) bad(e, 'act', `【${roleName(e.role)}】首夜不行动，却提交了选择`);
    if (e.role === 'snakecharmer' && t.some(x => !alive[x])) bad(e, 'act', '舞蛇人只能选择存活的玩家');
    if (e.role === 'dreamer' && t.includes(s)) bad(e, 'act', '筑梦师不能选择自己');
    if (e.role === 'seamstress' && t.length && (t.length !== 2 || t.includes(s))) bad(e, 'act', '女裁缝要选除自己以外的两名玩家');
    if (e.role === 'philosopher' && !(isGoodChar(e.chars?.[0]) && e.chars[0] !== 'philosopher')) bad(e, 'act', `哲学家要选一个善良角色，实际是 ${e.chars?.[0]}`);
    if (e.role === 'cerenovus' && !isGoodChar(e.chars?.[0])) bad(e, 'act', `洗脑师要选一个善良角色，实际是 ${e.chars?.[0]}`);
    if (e.role === 'barber' && e.wake) {
      night.barberWake = a;
      const others = roles.map((r, i) => i).filter(i => i !== s && isDemon(roles[i]));
      if (t.some(x => others.includes(x))) bad(e, 'barber', '理发师的交换不能选另一个恶魔');
      if (!isDemon(roles[s])) bad(e, 'barber', `被唤醒交换角色的 ${s + 1}号不是恶魔`);
    }
    if (e.wake && e.role === 'snakecharmer') expectCharm(a);
    if (MAYBE_ABNORMAL_ROLES.has(e.role) && a.h !== true) abn.push({ k, seat: s, sure: false });
  }

  function onDeath(e, k) {
    const i = e.seat;
    const wasAlive = alive[i];
    if (!wasAlive && e.cause !== 'exec') bad(e, 'death', '死亡的玩家又死了一次');
    const hag = night.hagKill === i;
    night.hagKill = null;
    // 诅咒与疯狂要求按死亡之前的局面判断（存活人数；洗脑师可以选自己）。
    const curse = e.cause === 'witch' ? curseValid(i) : null;
    const mad = e.cause === 'exec' && e.mad ? madStatus(i, wasAlive) : null;
    alive[i] = false;
    const ab = abilityOf(i);
    const h = health(i);
    if (e.cause === 'night') {
      // 夜里的死亡由谁造成：恶魔按夜晚顺序（方古、诺-达鲺、涡流、亡骨魔）依次袭击，第一个选中他的有效恶魔杀死了他。
      const killer = hag ? null : night.acts
        .filter(a => DEMON_ROLES.includes(a.role) && a.targets?.[0] === i && roles[a.seat] === a.role && alive[a.seat] && health(a.seat) !== false)
        .sort((x, y) => DEMON_ROLES.indexOf(x.role) - DEMON_ROLES.indexOf(y.role))[0] || null;
      if (night.jumpFrom === i) night.jumpFrom = null;
      else if (killer?.role === 'fanggu' && !jumped && isOutsider(roles[i]) && health(killer.seat) === true) {
        bad(e, 'fanggu', `方古 ${killer.seat + 1}号第一次杀死外来者 ${i + 1}号，应当跳到他身上（官方百科：Fang Gu）`, killer.seat);
      }
      if (ab === 'sage') {
        if (hag) night.sageHag.add(i);
        else if (killer) night.sageKilled.set(i, new Set([killer.seat]));
      }
      if (isMinion(roles[i]) && killer?.role === 'vigormortis' && health(killer.seat) === true) night.expectKeep.add(i);
    } else if (e.cause === 'exec') {
      dayCtx.execs++;
      if (dayCtx.execs > 1) bad(e, 'exec', '一天之内处决了不止一人');
      if (e.mad) {
        dayCtx.madExec = true;
        const m = mad;
        if (m.required === false) bad(e, 'mad', '这名玩家今天没有被要求"疯狂"，却按违反疯狂被处决');
        else if (m.required === true && !m.violated && !humanMadTool) bad(e, 'mad', 'AI 说书人按违反疯狂处决了一名没有违反规则 A 的玩家');
      }
      if (twinActive() === true && goodTwin() === i) {
        evilTwinWin = true;
        mustEnd = '善良的双子被处决';
      }
    } else if (e.cause === 'witch') {
      if (curse === false) bad(e, 'witch', '提名者没有被有效地诅咒（或只剩三人存活），却死于女巫');
      expectWitchDeath = null;
    }
    if (ab === 'sweetheart' && !swUsed) {
      if (h === true) { swPending = { seat: i, day: curDay, phase }; swUsed = true; } else abn.push({ k, seat: i, sure: false });
    }
    if (ab === 'barber') {
      if (h === true) barberPending = { seat: i, day: curDay, phase };
      else abn.push({ k, seat: i, sure: false });
    }
    if (ab === 'klutz') pendingKlutz = { seat: i, healthy: h, day: curDay, phase };
    if (!roles.some((r, j) => r === 'vigormortis' && alive[j])) keeps.fill(false);
  }

  // ── 按账本顺序重放 ──
  const ledger = room.ledger || [];
  ledger.forEach((e, k) => {
    if (e.day === 0) {
      if (e.t === 'twin') applyTwin(e);
      return;
    }
    if (mustEnd) {
      bad(e, 'end', `对局本应结束（${mustEnd}），之后还有 ${e.t} 记录`);
      mustEnd = null;
    }
    if (expectWitchDeath != null && e.t !== 'snv_nom') {
      if (!(e.t === 'death' && e.seat === expectWitchDeath && e.cause === 'witch')) bad(e, 'witch', `被女巫有效诅咒的 ${expectWitchDeath + 1}号发起提名后没有死亡`, expectWitchDeath);
      expectWitchDeath = null;
    }
    if (phase === 'day' && e.day > curDay && e.t !== 'phase') dusk(e);
    if (roleBuf.length && !['role', 'charm', 'pithag', 'barber', 'jump', 'twin'].includes(e.t)) {
      bad(e, 'role', `无法解释的角色变化：${roleBuf.map(r => `${r.seat + 1}号→${r.role}`).join('、')}`);
      for (const r of roleBuf.splice(0)) applyRole(r);
      for (const t of deferred.splice(0)) applyTwin(t);
    }
    if (phase === 'night' && !night.snap && !(e.t === 'act' && !e.wake) && e.t !== 'ability' && !(e.t === 'abnormal' && e.why === 'philosopher')) takeSnap();
    if (phase === 'day' && dayCtx.madExec && e.day === curDay && ['nom', 'vote', 'declare', 'report'].includes(e.t)) {
      bad(e, 'mad', '按违反疯狂处决之后白天应当立即结束');
    }

    switch (e.t) {
      case 'act': onAct(e, k); break;
      case 'ability': {
        const s = e.seat;
        const c = e.role;
        if (roles[s] !== 'philosopher' || ability[s] != null) bad(e, 'philosopher', `只有还没选过的哲学家能获得能力（${s + 1}号是 ${roles[s]}）`);
        if (!isGoodChar(c) || c === 'philosopher') bad(e, 'philosopher', `哲学家只能选善良角色，实际是 ${c}`);
        const h = health(s);
        ability[s] = c;
        night.gained.add(s);
        if (h === false) philFail.add(s);
        else copies.push({ p: s, c, seats: new Set(roles.map((r, i) => i).filter(i => i !== s && roles[i] === c)), unsure: h === null });
        break;
      }
      case 'role': roleBuf.push(e); break;
      case 'twin':
        if (roleBuf.length) deferred.push(e);
        else applyTwin(e);
        break;
      case 'charm': {
        const sc = e.seat;
        const t = e.demon;
        const a = actOf(night, sc, 'snakecharmer');
        if (!a || a.targets?.[0] !== t) bad(e, 'snakecharmer', '舞蛇人当晚没有选择这名玩家');
        if (!isDemon(roles[t]) || !alive[t] || t === sc) bad(e, 'snakecharmer', `${t + 1}号不是存活的恶魔，不应交换`);
        if (health(sc) === false) bad(e, 'snakecharmer', '醉/毒的舞蛇人不应交换角色');
        const old = { sr: roles[sc], sa: align[sc], sab: ability[sc], tr: roles[t], ta: align[t] };
        settleRoles(e, [{ seat: sc, role: old.tr, align: old.ta }, { seat: t, role: old.sr, align: old.sa }]);
        if (old.sab) ability[t] = old.sab;
        scPoison.add(t);
        night.charmed.add(sc);
        break;
      }
      case 'pithag': {
        const hag = e.seat;
        const a = actOf(night, hag, 'pithag');
        if (!a || a.targets?.[0] !== e.x || a.chars?.[0] !== e.role) bad(e, 'pithag', '与麻脸巫婆当晚的选择不符');
        if (inPlay(e.role)) bad(e, 'pithag', `【${roleName(e.role)}】已经在场，应当无事发生`);
        if (health(hag) === false) bad(e, 'pithag', '醉/毒的麻脸巫婆不应改变角色');
        settleRoles(e, [{ seat: e.x, role: e.role, align: align[e.x] }]);
        for (const c of copies) if (c.c === e.role && roles[c.p] === 'philosopher' && ability[c.p] === c.c && !philFail.has(c.p)) c.seats.add(e.x);
        if (isDemon(e.role)) night.arbitrary = true;
        night.hagDone.add(hag);
        break;
      }
      case 'barber': {
        const w = night.barberWake;
        if (!w || [...w.targets].sort().join() !== [e.a, e.b].sort().join()) bad(e, 'barber', '与恶魔当晚的理发师选择不符');
        if (!barberPending && !w) bad(e, 'barber', '没有理发师死亡，却交换了角色');
        const d = w?.seat;
        if ([e.a, e.b].some(x => x !== d && isDemon(roles[x]))) bad(e, 'barber', '理发师的交换不能选另一个恶魔');
        settleRoles(e, [{ seat: e.a, role: roles[e.b], align: align[e.a] }, { seat: e.b, role: roles[e.a], align: align[e.b] }]);
        // 按交换后的身份重新确定哲学家选中角色的持有者，不读取引擎的醉酒标记。
        for (const c of copies) {
          if (roles[e.a] !== c.c && roles[e.b] !== c.c) continue;
          c.seats.delete(e.a);
          c.seats.delete(e.b);
          for (const i of [e.a, e.b]) if (roles[i] === c.c && i !== c.p) c.seats.add(i);
        }
        break;
      }
      case 'jump': {
        const { from, to } = e;
        if (jumped) bad(e, 'fanggu', '方古的跳跃整局只能发生一次');
        const a = actOf(night, from, 'fanggu');
        if (roles[from] !== 'fanggu' || !alive[from]) bad(e, 'fanggu', `${from + 1}号不是存活的方古`);
        if (!a || a.targets?.[0] !== to) bad(e, 'fanggu', '方古当晚没有选择这名玩家');
        if (!isOutsider(roles[to]) || !alive[to]) bad(e, 'fanggu', `${to + 1}号不是存活的外来者（${roles[to]}）`);
        if (health(from) === false) bad(e, 'fanggu', '醉/毒的方古不应跳跃');
        jumped = true;
        night.jumpFrom = from;
        settleRoles(e, [{ seat: to, role: 'fanggu', align: 'evil' }]);
        break;
      }
      case 'hag_kill':
        if (!night.arbitrary) bad(e, 'pithag', '没有造出恶魔的夜晚，却出现了说书人决定的死亡');
        night.hagKill = e.seat;
        break;
      case 'keep': {
        const m = e.seat;
        if (alive[m] || !isMinion(roles[m]) || roles[e.by] !== 'vigormortis') bad(e, 'vigormortis', `${m + 1}号不是刚被亡骨魔杀死的爪牙`);
        keeps[m] = true;
        night.keeps.push(m);
        night.keepBy = { ...(night.keepBy || {}), [m]: e.by };
        break;
      }
      case 'poison': {
        const m = e.by;
        if (!tfNeighbors(m).includes(e.seat)) bad(e, 'vigormortis', `中毒的 ${e.seat + 1}号不是爪牙 ${m + 1}号最近的镇民邻座（应为 ${tfNeighbors(m).map(x => x + 1).join('、')}号之一）`);
        vigor.push({ x: e.seat, m, v: night.keepBy?.[m] ?? roles.findIndex(r => r === 'vigormortis') });
        night.poisoned.add(m);
        break;
      }
      case 'drunk':
        if (!swPending) bad(e, 'sweetheart', '没有健康的心上人死亡，却有人因心上人醉酒');
        swDrunk.add(e.seat);
        swPending = null;
        break;
      case 'death': onDeath(e, k); break;
      case 'nom':
        if (e.from >= 0) {
          if (!alive[e.from]) bad(e, 'nom', '死亡的玩家不能提名');
          if (isMinion(roles[e.from])) nomMinion[curDay] = true;
          const cv = curseValid(e.from);
          if (cv === true) expectWitchDeath = e.from;
          else {
            // 诅咒因女巫醉/毒而没有生效：可能算一次能力异常（只放宽数学家的上界）。
            for (const a of (lastNight?.acts || []).filter(x => x.role === 'witch' && x.targets?.[0] === e.from && !x.wake)) abn.push({ k, seat: a.seat, sure: false });
          }
        }
        break;
      case 'vote':
        if ((e.voters || []).some(v => isDemon(roles[v]))) voteDemon[curDay] = true;
        break;
      case 'declare': declares.push({ day: curDay, seat: e.seat, role: e.role }); break;
      case 'report': reports.push({ day: curDay, by: e.by, x: e.x }); break;
      case 'visit':
        visits[`${e.seat}:${e.role}`] = { v: snapshot(), h: health(e.seat), vx: vortoxActive(), ab: abilityOf(e.seat), alive: alive[e.seat] };
        if (e.role === 'artist') {
          const key = `${e.seat}:artist:${tenure[e.seat]}`;
          if (used[key]) bad(e, 'artist', '艺术家的能力每局只能用一次');
          used[key] = true;
        }
        break;
      case 'juggle':
        if (abilityOf(e.seat) !== 'juggler' || !alive[e.seat]) bad(e, 'juggle', '只有存活的杂耍艺人能猜测');
        if ((e.guesses || []).length > 5) bad(e, 'juggle', '杂耍艺人最多猜五个');
        juggles[e.seat] = { day: curDay, correct: (e.guesses || []).filter(g => roles[g.seat] === g.role).length };
        break;
      case 'klutz': {
        const p = pendingKlutz;
        if (!p || p.seat !== e.seat) { bad(e, 'klutz', '这名玩家现在不需要以呆瓜身份选人'); break; }
        if (!alive[e.x] || e.x === e.seat) bad(e, 'klutz', '呆瓜要选择一名存活的其他玩家');
        if (p.healthy === true && align[e.x] === 'evil') {
          klutzWin = align[e.seat] === 'evil' ? 'good' : 'evil';
          mustEnd = '呆瓜选中了邪恶玩家';
        } else if (p.healthy !== true) abn.push({ k, seat: e.seat, sure: false });
        pendingKlutz = null;
        break;
      }
      case 'phase': if (e.phase === 'day') dawn(e, k); break;
      case 'info': checkInfo(e, k); break;
      default: break;
    }
  });

  // ── 终局 ──
  if (room.phase === 'end' && room.winner && !/说书人裁定/.test(room.winner)) {
    const side = room.winner.startsWith('善良阵营') ? 'good' : 'evil';
    const allowed = new Set();
    const w = winState();
    if (w === 'good' || w === 'evil') allowed.add(w);
    if (evilTwinWin) allowed.add('evil');
    if (klutzWin) allowed.add(klutzWin);
    if (phase === 'day' && !dayCtx.execs && vortoxActive() === true) allowed.add('evil');
    const unsure = w === '?' || vortoxActive() === null || twinActive() === null || (pendingKlutz && pendingKlutz.healthy === null);
    if (!allowed.has(side) && !unsure) bad({ day: room.day }, 'win', `终局「${room.winner}」不成立：按账本重建的局面${w ? `只允许${w === 'good' ? '善良' : '邪恶'}获胜` : '还没有分出胜负'}`, null);
    if (side === 'good' && twinBlocked() === true && !klutzWin) bad({ day: room.day }, 'win', '镜像双子都存活且能力生效，善良不能获胜', null);
  }
  return { checked, skipped: null, violations };
}
