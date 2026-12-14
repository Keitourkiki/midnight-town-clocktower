// 校准 AI 说书人的估算模型（逻辑回归，零依赖）。三种数据来源可以单独或组合使用：
//
//   node scripts/calibrate.mjs --sim 1200
//       自对局：拟合实时局势系数 WIN_COEF（作为没有真实数据时的先验）。
//   node scripts/calibrate.mjs --records .data/records
//       网站自动记录的真实对局：以当前 WIN_COEF 为先验微调实时局势系数；按角色微调强度；汇总玩家评价。
//   node scripts/calibrate.mjs --csv docs/templates/历史对局模板.csv
//       手工整理的线下历史对局（只需人数、角色、胜方）：按角色微调强度、按人数给出胜率偏置。
//
// 输出可直接粘贴到 ai/winmodel.mjs（WIN_COEF）与 editions/tb/knowledge.mjs（roleStrength / setupBias）的建议值。
// 加 --out 文件名 可把建议保存为 JSON。
//
// 网站记录默认只用"够格"的对局：真人 ≥ 3（--min-humans 调整）、未使用测试预设；角色强度另要求标准配比。
// --all 关闭这些过滤。每局的样本按 1/该局样本数 加权，避免长局主导；交叉验证按整局分组，避免同局样本泄漏。

import fs from 'node:fs';
import crypto from 'node:crypto';
import { playGameSafe, warmSetupBaselines, seedGame, unseedGame } from './simulate.mjs';
import { WIN_FEATURES, WIN_COEF, currentFeatures, roleStrength, setupScale } from '../storyteller.mjs';
import { KNOWLEDGE } from '../knowledge.mjs';
import { ROLES, roleAlign, clampSeatCount } from '../core.mjs';
import { readRecordLines, joinRecords, summarizeGames } from '../records.mjs';
import { moduleOrder } from './build.mjs';
import { WIN_GROUPS, winGroupOf, winCoefFor } from '../ai/winmodel.mjs';
import { modelVariant, setModelVariant } from '../ai/model.mjs';
import { runPool } from './lib/sim-pool.mjs';
import { SNV_WIN_FEATURES, SNV_WIN_SIGN, snvWinCoefFor } from '../editions/snv/winmodel.mjs';
import { BMR_WIN_FEATURES, BMR_WIN_SIGN, bmrWinCoefFor } from '../editions/bmr/winmodel.mjs';
import { BMR_ROLE_PRIOR, bmrSetupGroupOf } from '../editions/bmr/knowledge.mjs';
import { bmrIsStandard } from '../editions/bmr/setup.mjs';
import { snvSetupGroupOf } from '../editions/snv/knowledge.mjs';
import { editionById } from '../engine.mjs';

const arg = (k, d = null) => {
  const i = process.argv.indexOf(`--${k}`);
  return i === -1 ? d : process.argv[i + 1];
};
const sigmoid = z => 1 / (1 + Math.exp(-z));
const r2 = x => Math.round(x * 100) / 100;

// 带先验的加权逻辑回归（牛顿法 / IRLS）：最小化 Σ wt·对数损失 + λ·Σ(w - w0)²。
// sign 约束系数方向（+1/-1/0，越界的系数钉在 0，梯度指回可行方向时再放开）；
// fixed[k] 为 true 的系数保持先验不动（数据里没有变化的特征，例如自对局里永远为 0 的"AI 补位占比"）。
// 特征没有标准化（人数 5–15 与 0/1 开关混在一起），一阶梯度下降收敛很慢，所以用二阶方法。
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = M[r][c] / d;
      if (k) for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  return M.map((row, i) => row[n] / (row[i] || 1e-12));
}

function fit(rows, K, { prior = new Array(K).fill(0), lambda = null, sign = new Array(K).fill(0), fixed = new Array(K).fill(false), iters = 40 } = {}) {
  const n = Math.max(1e-9, rows.reduce((a, r) => a + (r.wt ?? 1), 0));
  const lamAll = lambda ?? 1e-3 * n;
  const lamOf = Array.isArray(lamAll) ? k => lamAll[k] : () => lamAll;
  const nzOf = new Map(rows.map(r => [r, r.x.map((v, k) => (v ? k : -1)).filter(k => k >= 0)]));
  const objective = w => {
    let s = 0;
    for (const r of rows) {
      const z = r.x.reduce((a, v, k) => a + v * w[k], 0);
      s += (r.wt ?? 1) * (Math.max(z, 0) - z * r.y + Math.log1p(Math.exp(-Math.abs(z))));
    }
    return s + w.reduce((a, v, k) => a + lamOf(k) * (v - prior[k]) ** 2, 0);
  };
  const clampSign = (v, k) => (sign[k] > 0 ? Math.max(0, v) : sign[k] < 0 ? Math.min(0, v) : v);
  let w = prior.map(clampSign);
  let obj = objective(w);
  const pinned = new Array(K).fill(false);
  for (let it = 0; it < iters; it++) {
    const g = new Array(K).fill(0);
    const H = Array.from({ length: K }, () => new Array(K).fill(0));
    for (const r of rows) {
      const p = sigmoid(r.x.reduce((a, v, k) => a + v * w[k], 0));
      const wt = r.wt ?? 1;
      const e = wt * (p - r.y);
      const h = wt * p * (1 - p);
      const nz = nzOf.get(r);
      for (let i = 0; i < nz.length; i++) {
        const a = nz[i];
        const xa = r.x[a];
        g[a] += e * xa;
        for (let j = i; j < nz.length; j++) H[a][nz[j]] += h * xa * r.x[nz[j]];
      }
    }
    for (let a = 0; a < K; a++) {
      g[a] += 2 * lamOf(a) * (w[a] - prior[a]);
      H[a][a] += 2 * lamOf(a) + 1e-9;
      for (let b = 0; b < a; b++) H[a][b] = H[b][a];
    }
    // 钉在边界上的系数：梯度指向可行域内部时放开。
    for (let k = 0; k < K; k++) if (pinned[k] && ((sign[k] > 0 && g[k] < 0) || (sign[k] < 0 && g[k] > 0))) pinned[k] = false;
    const free = [...Array(K).keys()].filter(k => !fixed[k] && !pinned[k]);
    if (!free.length) break;
    const step = solve(free.map(a => free.map(b => H[a][b])), free.map(a => -g[a]));
    let scale = 1;
    let next = w;
    let nextObj = obj;
    for (let ls = 0; ls < 20; ls++) {
      const cand = [...w];
      free.forEach((k, i) => { cand[k] = clampSign(w[k] + scale * step[i], k); });
      const o = objective(cand);
      if (o <= obj + 1e-12) { next = cand; nextObj = o; break; }
      scale /= 2;
    }
    free.forEach((k, i) => {
      const raw = w[k] + scale * step[i];
      if ((sign[k] > 0 && raw < 0) || (sign[k] < 0 && raw > 0)) pinned[k] = true;
    });
    const moved = Math.max(...next.map((v, k) => Math.abs(v - w[k])));
    w = next;
    const gain = obj - nextObj;
    obj = nextObj;
    if (moved < 1e-6 || gain < 1e-9 * n) break;
  }
  return w;
}

const predict = (row, w) => sigmoid(row.x.reduce((a, v, k) => a + v * (w[k] ?? 0), 0));

const report = (rows, w) => reportFn(rows, r => predict(r, w));

function reportFn(rows, pr) {
  let ll = 0;
  let br = 0;
  let n = 0;
  const buckets = Array.from({ length: 10 }, () => ({ n: 0, y: 0 }));
  for (const row of rows) {
    const p = pr(row);
    const wt = row.wt ?? 1;
    ll += wt * (row.y ? Math.log(p) : Math.log(1 - p));
    br += wt * (p - row.y) ** 2;
    n += wt;
    const b = buckets[Math.min(9, Math.floor(p * 10))];
    b.n++;
    b.y += row.y;
  }
  console.log(`  加权平均对数似然 ${(ll / n).toFixed(3)} · Brier ${(br / n).toFixed(4)}（样本 ${rows.length}）`);
  buckets.forEach((b, i) => b.n && console.log(`  预测 ${i * 10}-${i * 10 + 10}% → 实际 ${Math.round((b.y / b.n) * 100)}% (n=${b.n})`));
}

/**
 * 按整局分组的 k 折交叉验证 Brier 分：fitFn(训练行) → 系数；同一局的样本不会同时出现在训练和验证里。
 * perGame（可选）收集每局的加权平方误差之和与权重，用于两组系数在同一批对局上的配对比较。
 */
function groupedCvBrier(rows, fitFn, k = 5, perGame = null) {
  let br = 0;
  let n = 0;
  for (let fold = 0; fold < k; fold++) {
    const train = rows.filter(r => r.g % k !== fold);
    const test = rows.filter(r => r.g % k === fold);
    if (!train.length || !test.length) continue;
    const w = fitFn(train);
    const pr = typeof w === 'function' ? w : r => predict(r, w);
    for (const r of test) {
      const e = (r.wt ?? 1) * (pr(r) - r.y) ** 2;
      br += e;
      n += r.wt ?? 1;
      if (perGame) {
        const cur = perGame.get(r.g) || { e: 0, w: 0 };
        cur.e += e;
        cur.w += r.wt ?? 1;
        perGame.set(r.g, cur);
      }
    }
  }
  return n ? br / n : null;
}

/** 两组系数在同一批对局上的 Brier 差（b − a）的配对 bootstrap 95% 区间（按整局重抽）。 */
function pairedBrierCI(a, b, reps = 2000) {
  const games = [...a.keys()].filter(g => b.has(g));
  let s = 0x9e3779b9;
  const rnd = () => ((s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x6d2b79f5) >>> 0) / 4294967296);
  const diffs = [];
  for (let r = 0; r < reps; r++) {
    let ea = 0, eb = 0, w = 0;
    for (let i = 0; i < games.length; i++) {
      const g = games[Math.floor(rnd() * games.length)];
      ea += a.get(g).e; eb += b.get(g).e; w += a.get(g).w;
    }
    diffs.push((eb - ea) / w);
  }
  diffs.sort((x, y) => x - y);
  return [diffs[Math.floor(0.025 * reps)], diffs[Math.floor(0.975 * reps)]].map(x => Math.round(x * 1e5) / 1e5);
}

const SIGN = {
  bias: 0, logitDemonBelief: 1, executionsLeft: 1, goodMinusEvil: 1, infoAlive: 1,
  scarlet: -1, slayer: 1, saint: -1, mayor: 1, soldier: 1, monk: 1, poisoner: -1, spy: -1,
  beliefXlate: 1, aliveCount: 0, day: 0, seats: 0, setupZ: 1, d1: 0, d2: 0,
  aiGoodShare: -1, aiEvilShare: 1, infoPendingTonight: 1, aliveFour: -1, deadEvil: 1, drunkInfo: -1, bigGame: 0, bigEarly: 0
};
// --edition snv：拟合梦殒春宵的系数（editions/snv/winmodel.mjs 的 SNV_WIN_COEF），特征、方向约束、当前系数都换成梦殒春宵的。
const EDITION = arg('edition', 'tb');
const SNV = EDITION === 'snv';
const BMR = EDITION === 'bmr';
const customModel = SNV || BMR;
const FEATS = BMR ? BMR_WIN_FEATURES : SNV ? SNV_WIN_FEATURES : WIN_FEATURES;
const signs = FEATS.map(f => (BMR ? BMR_WIN_SIGN[f] : SNV ? SNV_WIN_SIGN[f] : SIGN[f]) ?? 0);
const coefNow = n => (BMR ? bmrWinCoefFor(n) : SNV ? snvWinCoefFor(n) : winCoefFor(n));

// ── 读取历史对局 CSV ──
// 角色名按当前剧本（--edition）的角色表识别：中文名与角色键都认。剧本的角色表是 { 键: [名称, …] }，也兼容 { 键: { name } }。
const editionRoleName = v => (Array.isArray(v) ? v[0] : v?.name);
const NAME_TO_KEY = Object.fromEntries(Object.entries(editionById(EDITION).roles).flatMap(([k, v]) => [[k, k], ...(editionRoleName(v) ? [[editionRoleName(v), k]] : [])]));
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}
function csvGames(file) {
  const [head, ...rows] = parseCsv(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const col = name => head.findIndex(h => h.trim().toLowerCase() === name);
  const iP = col('players'), iR = col('roles'), iW = col('winner'), iN = col('notes');
  if (iP < 0 || iR < 0 || iW < 0) throw new Error('CSV 需要 players、roles、winner 三列');
  const out = [];
  rows.forEach((r, n) => {
    if (iN >= 0 && /^示例/.test(r[iN] || '')) return;
    const roles = String(r[iR] || '').split(/[;；、|/]/).map(s => NAME_TO_KEY[s.trim()]).filter(Boolean);
    const w = String(r[iW] || '').trim().toLowerCase();
    const winAlign = ['good', '善良', '善', 'g'].includes(w) ? 'good' : ['evil', '邪恶', '邪', 'e'].includes(w) ? 'evil' : null;
    const players = clampSeatCount(r[iP]);
    if (!winAlign || roles.length < 3) return console.warn(`  跳过 CSV 第 ${n + 2} 行：胜方或角色无法识别`);
    out.push({ players, roles, winAlign, source: 'csv' });
  });
  return out;
}

const suggestions = {};
const simN = Number(arg('sim', 0)) || (arg('records') || arg('csv') ? 0 : 1200);
const allRecords = arg('records') ? joinRecords(readRecordLines(arg('records'))) : [];
// --model v1：用 v1 的推理与胜率模型跑自对局、并以 v1 系数为"当前"（见 ai/model.mjs）。
setModelVariant(arg('model', 'v2'));
const noFilter = process.argv.includes('--all');
const minHumans = Number(arg('min-humans', 3));
// 够格的真实对局：真人足够多（AI 补位多的局主要反映 AI 的水平）、没用测试预设。
const recordEdition = g => g.edition || 'tb';
const editionRecords = allRecords.filter(g => recordEdition(g) === EDITION && (!BMR || (g.standardSetup !== false && (!g.setup?.roles || bmrIsStandard(g.setup.roles)))));
const realGames = noFilter ? editionRecords : editionRecords.filter(g => (g.humans ?? Infinity) >= minHumans && !g.presetLocks);
if (allRecords.length) console.error(`网站记录 ${allRecords.length} 局，其中 ${EDITION} ${editionRecords.length} 局，参与校准 ${realGames.length} 局${noFilter ? '' : `（真人 ≥ ${minHumans}、非预设局）`}`);
const csv = arg('csv') ? csvGames(arg('csv')) : [];

// ── 1. 实时局势系数 ──
// 样本 = 每局记录的若干时刻（入夜、黎明、黄昏）的特征；标签 = 该局善良是否获胜；每局总权重为 1。
const stateRows = [];
// 自对局的开局身份与结局（--edition snv 用来拟合梦殒春宵的开局强度）。
const simSetups = [];
const bmrFirstDawns = new Map();
// 样本权重（--weight）：day（缺省）= 每局每天总权重 1，局面在每一天都按局等权校准；game（v1）= 每局总权重 1，
// 样本大多来自长局的后半程，第一天的预测会系统性偏高（长局与短局的胜负比例不同，第一天的样本在长局里权重很小）。
const WEIGHTING = arg('weight', 'day');
const DAY_IDX = FEATS.indexOf('day');
const pushGame = (xs, y, real, g) => {
  const perDay = new Map();
  for (const x of xs) perDay.set(x[DAY_IDX], (perDay.get(x[DAY_IDX]) || 0) + 1);
  for (const x of xs) {
    const wt = WEIGHTING === 'game' ? 1 / Math.max(1, xs.length) : 1 / perDay.get(x[DAY_IDX]);
    stateRows.push({ x, y, real, g, wt });
  }
};
realGames.forEach((g, gi) => {
  const y = g.outcome?.winAlign === 'good' ? 1 : 0;
  const names = g.features || [];
  const xs = [];
  for (const f of g.forecasts || []) {
    if (!f.x) continue;
    const x = FEATS.map(name => {
      const j = names.indexOf(name);
      return j === -1 ? null : f.x[j];
    });
    if (x.some(v => v == null)) continue; // 特征定义变化过的旧记录不参与
    xs.push(x);
  }
  pushGame(xs, y, true, gi);
});
if (simN) {
  // --cache 文件：保存/复用自对局样本（同样的局数与特征定义时直接读取）。
  const cacheFile = arg('cache');
  const seed = arg('seed');
  const agents = arg('agents'); // 模拟玩家档：缺省为简单档，v2 见 simulate.mjs
  // --modes random：只用某些风格的自对局拟合。暗流涌动缺省一半纯随机、一半有目标的风格；
  // 梦殒春宵缺省只用纯随机风格：有目标的局里说书人之后还会持续纠偏，"偏邪恶的配板"会和"之后帮邪恶的裁定"一起出现，
  // 模型会把纠偏的效果记到配板特征上（v3 的系数因此在 13 人平衡局里把善良低估了约 16 个百分点）。
  const calModes = arg('modes') ? String(arg('modes')).split(',') : customModel ? ['random'] : null;
  // 缓存键带上代码版本：规则、推理、模拟玩家的源码任何一处变了，都不再复用旧的自对局样本。
  // 从 simulate.mjs 出发沿 import 收集（含 core/ rules/ ai/ editions/ 下的全部模块）。
  const codeVersion = crypto.createHash('sha256').update(moduleOrder('scripts/simulate.mjs')
    .map(f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')).join('\n')).digest('hex').slice(0, 16);
  let cached = null;
  try { cached = cacheFile && JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch {}
  // 交叉验证按原始局号分折。未完局保留空位，旧缓存丢过局号时重新生成。
  let games;
  if (cached?.simN === simN && cached.games?.length === simN && (cached.seed ?? null) === seed && (cached.agents ?? null) === (agents ?? null) && (cached.model ?? 'v2') === arg('model', 'v2') && (cached.modes ?? null) === (calModes?.join(',') ?? null) && cached.codeVersion === codeVersion && JSON.stringify(cached.features) === JSON.stringify(FEATS)) {
    console.error(`读取自对局缓存 ${cacheFile}（${simN} 局）`);
    games = cached.games;
  } else {
    console.error(`自对局 ${simN} 局${seed != null ? `（种子 ${seed}）` : ''}…`);
    // --seed：第 g 局的种子为 `${seed}:cal:${g}`，同一份代码重跑结果相同。没给种子时每次随机取一个。并行执行（scripts/lib/sim-pool.mjs）。
    const base = seed ?? `rand-${crypto.randomBytes(6).toString('hex')}`;
    const jobs = Array.from({ length: simN }, (_, g) => ({
      players: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15][g % 11],
      mode: calModes ? calModes[g % calModes.length] : g % 2 === 0 ? 'random' : ['balanced', 'balanced', 'newbie', 'hard'][Math.floor(g / 2) % 4],
      intensity: 0.7, gameSeed: `${base}:cal:${g}`, agents, edition: EDITION
    }));
    const rows = await runPool(jobs, { kind: 'features', model: arg('model', 'v2'), threads: arg('threads') ? Number(arg('threads')) : undefined });
    games = rows.map((res, g) => res ? [res.xs, res.y, res.roles, jobs[g].mode] : null);
    if (cacheFile) fs.writeFileSync(cacheFile, JSON.stringify({ simN, seed, agents, model: arg('model', 'v2'), modes: calModes?.join(',') ?? null, codeVersion, features: FEATS, games }));
  }
  games.forEach((game, g) => {
    if (!game) return;
    const [xs, y, roles, mode] = game;
    pushGame(xs, y, false, 100000 + g);
    // 有目标的局会在局中继续纠偏，混入开局拟合会高估角色强度。
    if (roles && mode === 'random') simSetups.push({ roles, y, g: 100000 + g });
    // 黯月初升首夜依次记录入夜、黎明。每局只取首个黎明，排除风格干预局。
    if (BMR && mode === 'random' && xs[1]?.[DAY_IDX] === 1) {
      const n = roles.length;
      if (!bmrFirstDawns.has(n)) bmrFirstDawns.set(n, []);
      bmrFirstDawns.get(n).push({ x: xs[1], y });
    }
  });
}
if (stateRows.length) {
  const real = stateRows.filter(r => r.real);
  const rows = real.length ? real : stateRows;
  const K = FEATS.length;
  const seatsIdx = FEATS.indexOf('seats');
  // 数据里没有变化的特征保持当前系数（例如自对局里没有 AI 补位玩家，aiGoodShare 恒为 0）。
  const fixed = FEATS.map((_, k) => {
    if (k === 0) return false;
    const vals = rows.map(r => r.x[k]);
    return Math.max(...vals) - Math.min(...vals) < 1e-9;
  });
  // "当前"= 现在实际使用的系数（随 --model：v1 为单组，v2 为按人数分组）。
  const currentOf = r => coefNow(r.x[seatsIdx]);
  const current = Object.assign(r => predict(r, currentOf(r)), {});
  const base0 = customModel ? coefNow(10) : WIN_COEF;
  const prior = real.length ? base0.map(c => c ?? 0) : base0.map((c, k) => (fixed[k] ? c ?? 0 : 0));
  while (prior.length < K) prior.push(0);
  const opts = real.length ? { prior, lambda: 60, sign: signs, fixed } : { prior, sign: signs, fixed };
  console.log(`\n① 实时局势系数（${real.length ? `真实对局 ${realGames.length} 局，以当前系数为先验` : '自对局'}，模型 ${modelVariant().coef}）`);
  console.log('  当前系数：');
  reportFn(rows, current);
  const w = fit(rows, K, opts);
  console.log('  重新拟合（单组）：');
  report(rows, w);

  // 按人数分组：x → [x, x·[小局], x·[中局], x·[大局]]，组内偏离向 0 收缩（λ 由按局分组的交叉验证选）。
  const G = WIN_GROUPS.length;
  const gIdx = r => WIN_GROUPS.findIndex(([name]) => name === winGroupOf(r.x[seatsIdx]));
  const expand = r => {
    const gi = gIdx(r);
    return { ...r, x: [...r.x, ...Array.from({ length: G }, (_, j) => r.x.map(v => (j === gi ? v : 0))).flat()] };
  };
  const KE = K * (1 + G);
  const fitGrouped = (train, lamGroup) => {
    const n = train.reduce((a, r) => a + (r.wt ?? 1), 0);
    const lam = [...new Array(K).fill(1e-3 * n), ...new Array(K * G).fill(lamGroup)];
    const pe = [...prior, ...new Array(K * G).fill(0)];
    const se = [...signs, ...new Array(K * G).fill(0)];
    const fe = [...fixed, ...Array.from({ length: G }, () => fixed).flat()];
    const we = fit(train.map(expand), KE, { prior: pe, lambda: lam, sign: se, fixed: fe });
    return Object.fromEntries(WIN_GROUPS.map(([name], j) => [name, we.slice(0, K).map((v, k) => {
      const value = v + we[K * (1 + j) + k];
      // 分段偏移可以抵消全局系数，黯月初升要求最终系数仍符合方向约束。
      return BMR && value * signs[k] < 0 ? 0 : value;
    })]));
  };
  const groupedPredictor = W => r => predict(r, W[winGroupOf(r.x[seatsIdx])]);
  const games = new Set(rows.map(r => r.g)).size;
  let lamBest = null;
  let Wg = null;
  if (games >= 10) {
    const pgNow = new Map();
    const pgFlat = new Map();
    const cvNow = groupedCvBrier(rows, () => current, 5, pgNow);
    // 与 v1 系数在同一批局面上配对比较（两者都不在这批数据上拟合；请用没参与过拟合的种子生成这批局面）。
    const pgV1 = new Map();
    const cvV1 = customModel ? cvNow : groupedCvBrier(rows, () => r => predict(r, WIN_COEF), 5, pgV1);
    const vsV1 = customModel ? [0, 0] : pairedBrierCI(pgV1, pgNow);
    console.log(`  当前系数 − v1 系数（同一批局面）：Brier ${cvNow.toFixed(4)} − ${cvV1.toFixed(4)}，差值 95% 区间 ${vsV1.join(' ~ ')}`);
    suggestions.vsV1 = { v1: Math.round(cvV1 * 1e4) / 1e4, current: Math.round(cvNow * 1e4) / 1e4, diffCI: vsV1 };
    const cvFlat = groupedCvBrier(rows, train => { const wf = fit(train, K, opts); return r => predict(r, wf); }, 5, pgFlat);
    const lams = String(arg('group-lambda', '2,5,10,20,50')).split(',').map(Number);
    let best = null;
    for (const lg of lams) {
      const pg = new Map();
      const cv = groupedCvBrier(rows, train => groupedPredictor(fitGrouped(train, lg)), 5, pg);
      console.log(`  分组系数 λ=${lg}：交叉验证 Brier ${cv.toFixed(4)}`);
      if (!best || cv < best.cv) best = { lg, cv, pg };
    }
    lamBest = best.lg;
    const flatCI = pairedBrierCI(pgNow, pgFlat);
    const groupedCI = pairedBrierCI(pgNow, best.pg);
    console.log(`  按整局分组的 5 折交叉验证 Brier：当前 ${cvNow.toFixed(4)} · 单组重拟合 ${cvFlat.toFixed(4)}（差值 95% 区间 ${flatCI.join(' ~ ')}） · 分组重拟合 λ=${lamBest} ${best.cv.toFixed(4)}（差值 95% 区间 ${groupedCI.join(' ~ ')}）`);
    suggestions.cvBrier = { current: Math.round(cvNow * 1e4) / 1e4, fitted: Math.round(best.cv * 1e4) / 1e4, diffCI: groupedCI, flat: Math.round(cvFlat * 1e4) / 1e4, flatDiffCI: flatCI, groupLambda: lamBest };
    if (best.cv >= cvNow) console.log('  ⚠ 重新拟合没有改善交叉验证分数，建议保留当前系数。');
    Wg = fitGrouped(rows, lamBest);
    console.log('  分组重拟合（全部数据）：');
    reportFn(rows, groupedPredictor(Wg));
  }
  FEATS.forEach((f, k) => console.log(`  ${f.padEnd(18)} ${(base0[k] ?? 0).toFixed(2)} → ${w[k].toFixed(2)}${Wg ? `  ｜ 分组 ${WIN_GROUPS.map(([name]) => Wg[name][k].toFixed(2)).join(' / ')}` : ''}${fixed[k] ? '（数据无变化，保持不变）' : ''}`));
  if (real.length && games < 300) console.log(`  ⚠ 真实对局只有 ${games} 局，建议积累到 300–500 局再替换系数。`);
  suggestions.WIN_COEF = w.map(r2);
  console.log(`  export const WIN_COEF = [${suggestions.WIN_COEF.join(', ')}];`);
  if (Wg) {
    suggestions.WIN_COEF_V2 = Object.fromEntries(Object.entries(Wg).map(([name, ws]) => [name, ws.map(r2)]));
    if (BMR && !real.length) {
      // 同一人数段里爪牙、外来者数量会跳变。只修正首日截距，向零收缩，避免小样本过拟合。
      suggestions.bmrDayOneShift = {};
      for (const [n, samples] of bmrFirstDawns) {
        const w = suggestions.WIN_COEF_V2[winGroupOf(n)];
        const logits = samples.map(r => r.x.reduce((sum, v, j) => sum + v * w[j], 0));
        const wins = samples.reduce((sum, r) => sum + r.y, 0);
        let lo = -4, hi = 4;
        for (let j = 0; j < 24; j++) {
          const mid = (lo + hi) / 2;
          if (logits.reduce((sum, z) => sum + sigmoid(z + mid), 20 * mid) > wins) hi = mid;
          else lo = mid;
        }
        suggestions.bmrDayOneShift[n] = r2((lo + hi) / 2);
      }
      console.log('  首日人数偏移 ' + JSON.stringify(suggestions.bmrDayOneShift));
    }
    console.log(`  export const ${BMR ? 'BMR_WIN_COEF' : SNV ? 'SNV_WIN_COEF' : 'WIN_COEF_V2'} = {\n${Object.entries(suggestions.WIN_COEF_V2).map(([name, ws]) => `    ${name}: [${ws.join(', ')}]`).join(',\n')}\n  };`);
  }
}

// ── 2. 角色强度与各人数胜率偏置（真实对局 + 线下历史）──
// 角色强度只用标准配比的对局：说书人手动改出的非标准配板（例如 7 人局放 2 个外来者）会把配比效应混进角色强度。
const setupGames = [
  ...realGames.filter(g => g.setup?.roles && (noFilter || g.standardSetup !== false))
    .map(g => ({ players: g.players, roles: g.setup.roles, winAlign: g.outcome.winAlign, source: 'records' })),
  ...csv.filter(g => !BMR || bmrIsStandard(g.roles))
];
// 这一段是暗流涌动的角色强度模型（角色表、强度先验都是暗流涌动的）；梦殒春宵的真实对局与 CSV 并入下面的 ②'。
if (!customModel && setupGames.length) {
  // setupScale 按人数抽样随机配板得到离散度：先用固定种子算好（与自对局 worker 相同），同一份数据每次校准结果一致。
  warmSetupBaselines();
  console.log(`\n② 角色强度（${setupGames.length} 局：网站记录 ${setupGames.length - csv.length} · 线下 ${csv.length}）`);
  const keys = Object.keys(ROLES);
  const sizes = [...new Set(setupGames.map(g => g.players))].sort((a, b) => a - b);
  const slope = KNOWLEDGE.setupSlope ?? 1.2;
  // logit P(善良胜) = 人数偏置 + Σ 在场角色的先验贡献 + Σ 在场角色的修正 δ
  // 先验贡献 = slope/sd(人数) × 有符号强度（邪恶角色取负），δ 以 0 为先验，按"强度分"单位换算回去。
  // 另有一个整体倍率 γ（先验 1）：数据显示强度差异的影响比假设的大或小时，会体现为 setupSlope 的调整。
  const sign = r => (roleAlign(r) === 'evil' ? -1 : 1);
  const raw = setupGames.map(g => {
    const k = slope / setupScale(g.players);
    const base = g.roles.reduce((a, r) => a + k * sign(r) * roleStrength(r, g.players), 0);
    return { g, k, base };
  });
  const meanBase = raw.reduce((a, r) => a + r.base, 0) / raw.length;
  const rows = raw.map(({ g, k, base }) => ({
    x: [...sizes.map(n => (n === g.players ? 1 : 0)), base - meanBase, ...keys.map(r => (g.roles.includes(r) ? k * sign(r) : 0))],
    y: g.winAlign === 'good' ? 1 : 0
  }));
  const K = sizes.length + 1 + keys.length;
  const prior = new Array(K).fill(0);
  prior[sizes.length] = 1;
  // λ = 60：一个角色要在几十局里持续偏离，修正才会明显（角色强度的噪声远大于实时局势）。
  const w = fit(rows, K, { prior, lambda: 60 });
  report(rows, w);
  const gamma = w[sizes.length];
  console.log(`  强度整体倍率 γ = ${gamma.toFixed(2)} → 建议 setupSlope ${(slope * gamma).toFixed(2)}（当前 ${slope}）`);
  suggestions.setupSlope = r2(slope * gamma);
  const strength = {};
  keys.forEach((r, j) => {
    const delta = w[sizes.length + 1 + j];
    const count = setupGames.filter(g => g.roles.includes(r)).length;
    if (!count) return;
    const cur = roleStrength(r, 10);
    const next = cur + delta;
    strength[r] = r2(next);
    if (Math.abs(delta) >= 0.3) console.log(`  ${ROLES[r][0].padEnd(6)} 出场 ${String(count).padStart(3)} 局  强度 ${cur.toFixed(1)} → ${next.toFixed(1)}`);
  });
  const bias = Object.fromEntries(sizes.map((n, j) => [n, r2(w[j])]));
  console.log(`  各人数胜率偏置 setupBias（正 = 善良更容易赢）：${JSON.stringify(bias)}`);
  if (setupGames.length < 150) console.log(`  ⚠ 只有 ${setupGames.length} 局：人数偏置 setupBias 建议 150–250 局以上再采纳，单个角色强度建议 800–1500 局以上。`);
  suggestions.roleStrengthAt10 = strength;
  suggestions.setupBias = bias;
}

// ── 2'. 梦殒春宵的开局强度（真实对局、线下 CSV 与自对局）──
// logit P(善良胜) = 人数偏置 + Σ 在场角色的贡献；全局贡献以社区先验为中心收缩，
// 人数分段（5–7 / 8–11 / 12–15）的偏离向全局值收缩。分段比全局多出来的数据需求由更宽的 λ 控制，
// 避免把几百局模拟里的噪声当成"某人数下某角色特别强"。
// 人数按角色列表的长度计，所以真实对局与 CSV 只用列全了身份的局（角色数 = 人数）。
// 编号要是数字：交叉验证按 g % 5 分折。自对局用 100000 起，真实对局与 CSV 用 1000000 起。
const SETUP_MIN = 200;
const realSetups = customModel ? setupGames.filter(g => g.roles.length === g.players) : [];
const allSetups = customModel ? [...realSetups.map((g, idx) => ({ roles: g.roles, y: g.winAlign === 'good' ? 1 : 0, g: 1000000 + idx })), ...simSetups] : [];
if (customModel && !process.argv.includes('--no-setup') && allSetups.length && allSetups.length < SETUP_MIN) {
  console.log(`\n②' ${editionById(EDITION).name}开局强度：有效开局 ${allSetups.length} 局（真实对局与线下 ${realSetups.length} · 自对局 ${simSetups.length}），不足建议门槛 ${SETUP_MIN} 局，跳过拟合`);
  if (setupGames.length > realSetups.length) console.log(`  另有 ${setupGames.length - realSetups.length} 局没有列全身份（角色数少于人数），未计入`);
}
if (customModel && allSetups.length >= SETUP_MIN && !process.argv.includes('--no-setup')) {
  const rolePrior = BMR ? BMR_ROLE_PRIOR : (await import('../editions/snv/knowledge.mjs')).SNV_ROLE_PRIOR;
  const setupGroupOf = BMR ? bmrSetupGroupOf : snvSetupGroupOf;
  const keys = Object.keys(rolePrior);
  const groups = ['small', 'mid', 'big'];
  const sizes = [...new Set(allSetups.map(g => g.roles.length))].sort((a, b) => a - b);
  const baseX = g => [...sizes.map(n => (n === g.roles.length ? 1 : 0)), ...keys.map(r => (g.roles.includes(r) ? 1 : 0))];
  const rows = allSetups.map(g => ({ ...g, x: baseX(g) }));
  const K = sizes.length + keys.length;
  const prior = [...sizes.map(() => 0), ...keys.map(r => rolePrior[r])];
  const fitterFor = l => {
    const lambda = [...sizes.map(() => 1e-3), ...keys.map(() => l)];
    return train => fit(train, K, { prior, lambda });
  };
  // 收缩强度本身也用同一套按整局分组的交叉验证挑选；手抖指定的 λ 不再默默决定恶魔是否会从平衡局里消失。
  const lamCandidates = arg('setup-lambda') != null ? [Number(arg('setup-lambda'))] : [5, 10, 20, 40];
  const cvByLam = Object.fromEntries(lamCandidates.map(l => [l, groupedCvBrier(rows, fitterFor(l))]));
  const lam = lamCandidates.reduce((a, b) => (cvByLam[b] < cvByLam[a] ? b : a));
  const groupLam = Number(arg('setup-group-lambda', lam * 3));
  const lambda = [...sizes.map(() => 1e-3), ...keys.map(() => lam)];
  const fitFlat = fitterFor(lam);

  const expand = r => {
    const gi = groups.indexOf(setupGroupOf(r.roles.length));
    return { ...r, x: [...r.x, ...groups.flatMap((_, j) => keys.map(role => (j === gi && r.roles.includes(role) ? 1 : 0)))] };
  };
  const KE = K + keys.length * groups.length;
  const fitGrouped = train => fit(train.map(expand), KE, {
    prior: [...prior, ...new Array(keys.length * groups.length).fill(0)],
    lambda: [...lambda, ...new Array(keys.length * groups.length).fill(groupLam)]
  });

  console.log(`\n②' ${editionById(EDITION).name}开局强度（开局 ${allSetups.length} 局：真实对局与线下 ${realSetups.length} · 自对局 ${simSetups.length}，全局向先验收缩 λ=${lam}，分段偏离向全局收缩 λ=${groupLam}，单位：善良胜率的对数几率）`);
  if (lamCandidates.length > 1) console.log(`  全局收缩强度交叉验证：${lamCandidates.map(l => `λ=${l} → ${cvByLam[l]?.toFixed(4)}`).join(' · ')}`);
  const cvFlat = cvByLam[lam];
  const cvGrouped = groupedCvBrier(rows, fitGrouped);
  console.log(`  按整局分组的 5 折交叉验证 Brier：全局 ${cvFlat?.toFixed(4)} → 分段 ${cvGrouped?.toFixed(4)}${cvGrouped != null && cvGrouped >= cvFlat ? '（没有改善，建议先不采纳分段系数）' : ''}`);

  // 人数段的整体缩放：logit = 人数偏置 + κ(人数段) × Σ 角色强度。只多 3 个参数（κ 向 1 收缩），
  // 表达"人越多、单个角色对胜负的影响越小"，比"每段每个角色一个偏离"需要的数据少得多。两步拟合：先全局强度，再固定强度拟合偏置与 κ。
  const scaleLam = Number(arg('setup-scale-lambda', 20));
  const scoreWith = (wv, r) => keys.reduce((a, role, j) => a + (r.roles.includes(role) ? wv[sizes.length + j] : 0), 0);
  const scaledRows = (wv, list) => list.map(r => ({ ...r, x: [...sizes.map(n => (n === r.roles.length ? 1 : 0)), ...groups.map(name => (setupGroupOf(r.roles.length) === name ? scoreWith(wv, r) : 0))] }));
  const fitScale = (wv, train) => fit(scaledRows(wv, train), sizes.length + groups.length, {
    prior: [...sizes.map(() => 0), ...groups.map(() => 1)],
    lambda: [...sizes.map(() => 1e-3), ...groups.map(() => scaleLam)]
  });
  const cvScaled = groupedCvBrier(rows, train => {
    const wf = fitFlat(train);
    const ws = fitScale(wf, train);
    return r => predict(scaledRows(wf, [r])[0], ws);
  });
  console.log(`  人数段整体缩放（κ 向 1 收缩 λ=${scaleLam}）：交叉验证 Brier ${cvScaled?.toFixed(4)}${cvScaled != null && cvScaled >= cvFlat ? '（没有改善）' : ''}`);

  const w = fitFlat(rows);
  console.log('  全局拟合：');
  report(rows, w);
  const wg = fitGrouped(rows);
  const wsAll = fitScale(w, rows);
  const scale = Object.fromEntries(groups.map((name, gi) => [name, r2(wsAll[sizes.length + gi])]));
  // 分段只有在交叉验证真的更好时才采纳；否则强度与人数偏置取全局模型，避免把噪声当成"某人数下某角色特别强"。
  const best = Math.min(cvFlat ?? Infinity, cvGrouped ?? Infinity, cvScaled ?? Infinity);
  const adoptGrouped = cvGrouped != null && cvGrouped === best && cvGrouped < cvFlat;
  const adoptScaled = !adoptGrouped && cvScaled != null && cvScaled === best && cvScaled < cvFlat;
  const wc = adoptGrouped ? wg : w;
  const strength = Object.fromEntries(keys.map((r, j) => [r, r2(wc[sizes.length + j])]));
  const groupedBySize = Object.fromEntries(groups.map((name, gi) => [name, Object.fromEntries(keys.map((r, j) => {
    const global = wg[sizes.length + j];
    const dev = wg[K + gi * keys.length + j];
    return [r, r2(global + dev)];
  }))]));
  const bySize = adoptGrouped ? groupedBySize : Object.fromEntries(groups.map(name => [name, {}]));
  const bias = Object.fromEntries(sizes.map((n, j) => [n, r2(adoptScaled ? wsAll[j] : wc[j])]));
  keys.forEach((r, j) => console.log(`  ${r.padEnd(14)} 先验 ${rolePrior[r].toFixed(2)} → 全局 ${strength[r].toFixed(2)}｜分段 ${groups.map(gname => groupedBySize[gname][r].toFixed(2)).join(' / ')}（出场 ${allSetups.filter(g => g.roles.includes(r)).length} 局）`));
  console.log(`  人数段缩放 κ：${JSON.stringify(scale)}${adoptScaled ? '（按交叉验证采用）' : '（未采纳）'}`);
  console.log(`  人数偏置：${JSON.stringify(bias)}${adoptGrouped ? '（分段模型）' : adoptScaled ? '（缩放模型）' : '（按交叉验证采用全局模型）'}`);
  console.log(`  export const ${EDITION.toUpperCase()}_ROLE_STRENGTH_BY_SIZE = ` + JSON.stringify(bySize, null, 2).replace(/"([^"]+)":/g, '$1:') + ';');
  console.log(`  export const ${EDITION.toUpperCase()}_SETUP_SCALE = ${JSON.stringify(adoptScaled ? scale : Object.fromEntries(groups.map(name => [name, 1])))};`);
  suggestions[EDITION + 'RoleStrength'] = strength;
  suggestions[EDITION + 'RoleStrengthBySize'] = bySize;
  suggestions[EDITION + 'SetupBias'] = bias;
  suggestions[EDITION + 'SetupScale'] = adoptScaled ? scale : Object.fromEntries(groups.map(name => [name, 1]));
  suggestions[EDITION + 'SetupCv'] = { flat: cvFlat, grouped: cvGrouped, scaled: cvScaled, scale, setupLambda: lam, setupGroupLambda: groupLam, setupScaleLambda: scaleLam, adopted: adoptGrouped ? 'grouped' : adoptScaled ? 'scaled' : 'flat' };
}

// ── 3. 真实对局统计与玩家评价 ──
if (realGames.length) {
  const s = summarizeGames(realGames);
  console.log('\n③ 真实对局统计');
  console.log(`  ${s.games} 局（真人说书人 ${s.humanStorytellerGames} 局），预测 Brier 分 ${s.forecastBrier}（越低越准，0.25 = 瞎猜）`);
  for (const [mode, v] of Object.entries(s.byMode)) console.log(`  风格 ${mode}：${v.games} 局，善良胜率 ${Math.round(v.goodWinRate * 100)}%，平均 ${v.avgDays} 天`);
  if (s.feedback.count) {
    const fb = s.feedback;
    console.log(`  终局评价 ${fb.count} 份（说书人 ${fb.storytellers} · 玩家 ${fb.players}）`);
    console.log(`    平衡感：说书人 ${fb.avgBalanceSt ?? '—'} · 玩家 ${fb.avgBalancePlayers ?? '—'}（-2 邪恶明显占优 … +2 善良明显占优；玩家的判断受胜负影响，以说书人为准）`);
    console.log(`    悬念 ${fb.avgSuspense ?? '—'}/2 · 能动感 ${fb.avgAgency ?? '—'}/2 · 好玩 ${fb.avgFun ?? '—'}/5 · 说出过自己信息的比例 ${fb.sharedRate ?? '—'}（前两天就说的 ${fb.earlyShareRate ?? '—'}）`);
    console.log(`    信息自然度：拿到过假信息的玩家 ${fb.naturalFalse ?? '—'}/2 · 只拿到真信息的玩家 ${fb.naturalTrue ?? '—'}/2（两者越接近，假信息越不容易被看穿）`);
    for (const [mode, v] of Object.entries(fb.byMode)) console.log(`    ${mode}：${v.count} 份，平衡感 ${v.avgBalance ?? '—'}，悬念 ${v.avgSuspense ?? '—'}，好玩 ${v.avgFun ?? '—'}`);
  }
  suggestions.summary = s;
}

if (arg('out')) {
  fs.writeFileSync(arg('out'), JSON.stringify(suggestions, null, 2));
  console.log(`\n建议已写入 ${arg('out')}`);
}
