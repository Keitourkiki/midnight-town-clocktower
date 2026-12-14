// 基线报表：用带种子的自对局给当前版本拍一张"体检照"，之后每个算法改动都和它逐局配对比较。
//
//   node scripts/baseline.mjs                                   # 5/7/10/13 人 × 4 种风格 × 每格每个种子 300 局，另跑 1650 局校准
//   node scripts/baseline.mjs --seeds v1,v1b,v1c --out docs/baseline/tb-v3        # 重新生成当前版本的暗流涌动报表
//   node scripts/baseline.mjs --compare docs/baseline/tb-v3.json   # 用同样的种子跑当前代码，与报表逐局配对比较（梦殒春宵用 docs/baseline/snv-p5.json）
//   不给 --out 时写到 .data/（不进仓库），避免误覆盖 docs/baseline/ 里的报表
//   node scripts/baseline.mjs --perf                            # 只测单次裁定耗时（请在机器空闲时单独运行）
//
// 第 g 局的种子 = 种子:人数:g。引擎四条随机流与模拟玩家各用独立种子（见 simulate.mjs 的 seedGame）。
// 报表保存每一局的结果，比较时不需要再跑旧代码。数字只反映"简单档"模拟玩家，不代表真人桌。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { playGameSafe, warmSetupBaselines, seedGame, unseedGame } from './simulate.mjs';
import { runPool } from './lib/sim-pool.mjs';
import { seededRandom } from '../core.mjs';
import { setDecisionProbe, ST_MODES } from '../storyteller.mjs';
import { BMR_GROUPS } from '../editions/bmr/roles.mjs';
import { KNOWLEDGE } from '../knowledge.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d = null) => {
  const i = process.argv.indexOf(`--${k}`);
  return i === -1 ? d : process.argv[i + 1];
};
const flag = k => process.argv.includes(`--${k}`);
const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const r3 = x => (x == null ? null : Math.round(x * 1000) / 1000);
const r4 = x => (x == null || !Number.isFinite(Number(x)) ? null : Math.round(Number(x) * 10000) / 10000);
const pct = x => (x == null ? '—' : `${Math.round(x * 100)}%`);
const pp = x => (x == null ? '—' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}`);
const TARGETS = Object.fromEntries(Object.entries(ST_MODES).map(([k, v]) => [k, v.target]));

function wilson(k, n, z = 1.96) {
  if (!n) return [null, null];
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [r3(c - h), r3(c + h)];
}

function gitInfo() {
  try {
    return {
      commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
      dirty: execFileSync('git', ['status', '--porcelain', '--', '*.mjs'], { cwd: ROOT, encoding: 'utf8' }).trim().length > 0
    };
  } catch {
    return { commit: null, dirty: null };
  }
}
const machine = () => ({ cpu: os.cpus()[0]?.model || '?', cores: os.cpus().length, os: `${os.type()} ${os.release()}`, node: process.version });

/** 一格的全部对局（每个种子 games 局）。逐局结果由 scripts/lib/sim-worker.mjs 的 baselineRow 生成，并行执行。 */
function cellJobs(players, mode, seeds, games, intensity, agents, edition = 'tb') {
  return seeds.flatMap(seed => Array.from({ length: games }, (_, g) => ({ players, mode, seed, g, intensity, agents, edition })));
}

function summarizeCell(players, mode, rows, edition) {
  const fin = rows.filter(r => !r.stalled);
  const wins = fin.filter(r => r.y).length;
  const rate = fin.length ? wins / fin.length : null;
  const day1 = mean(fin.map(r => r.day1).filter(x => x != null));
  const target = TARGETS[mode] ?? null;
  return {
    players, mode, target, games: rows.length, finished: fin.length, stalled: rows.length - fin.length,
    goodWins: wins, goodRate: r3(rate), ci95: wilson(wins, fin.length),
    balanceError: target == null || rate == null ? null : r3(Math.abs(rate - target)),
    avgDays: r3(mean(fin.map(r => r.days))),
    setupP: r3(mean(fin.map(r => r.setupP).filter(x => x != null))),
    day1Forecast: r3(day1),
    // 黯月初升验收保留原始精度，避免四舍五入把越线样本算成通过。
    day1Bias: day1 == null || rate == null ? null : edition === 'bmr' ? day1 - rate : r3(day1 - rate),
    brier: r4(mean(fin.map(r => r.brier).filter(x => x != null))),
    branchingPerGame: r3(mean(fin.map(r => r.branching))),
    oracleChecked: fin.reduce((a, r) => a + r.checked, 0),
    oracleViolations: fin.reduce((a, r) => a + r.violations, 0),
    // 按恶魔分开的善良胜率 { 恶魔: [善良胜, 局数] }，以及恶魔占本格全部完局的比例。
    ...(fin.some(r => r.demon) ? {
      byDemon: fin.reduce((m, r) => { const v = m[r.demon] || [0, 0]; v[0] += r.y; v[1]++; m[r.demon] = v; return m; }, {}),
      demonShare: Object.fromEntries(Object.entries(fin.reduce((m, r) => { m[r.demon] = (m[r.demon] || 0) + 1; return m; }, {})).map(([d, n]) => [d, r3(n / fin.length)]))
    } : {}),
    // 逐局结果（列式存储）：配对比较用。
    perGame: {
      key: rows.map(r => `${r.seed}:${r.g}`),
      y: rows.map(r => (r.stalled ? 's' : String(r.y))).join(''),
      days: rows.map(r => r.days ?? null),
      day1: rows.map(r => (r.day1 == null ? null : r3(r.day1))),
      setup: rows.map(r => r.setup ?? null)
    }
  };
}

// 只在完整的五人数、四风格基线上给出总判定。留出样本和局部试跑保留逐格诊断。
export function bmrAcceptance(cells, holdout = false) {
  const sizes = [5, 7, 10, 13, 15];
  const at = (n, mode) => cells.find(c => c.players === n && c.mode === mode);
  const complete = sizes.every(n => ['random', 'newbie', 'balanced', 'hard'].every(m => at(n, m)));
  const failures = [];
  const percent = x => (100 * x).toFixed(3) + '%';
  const rate = c => c.goodWins / c.finished;
  const biases = [];
  for (const c of cells) {
    const tag = c.players + ' 人 ' + c.mode;
    if (c.oracleViolations || !c.oracleChecked) failures.push(tag + ' 违规 ' + c.oracleViolations + ' / 检查 ' + c.oracleChecked + '，须检查且零违规');
    if (c.stalled > .01 * c.games) failures.push(tag + ' 卡死 ' + c.stalled + '/' + c.games + '，超过 1%');
    if (!c.finished) failures.push(tag + ' 完局 0，无法评估');
    if (!sizes.includes(c.players) || c.mode !== 'balanced' || !c.finished) continue;
    if (rate(c) < .42 || rate(c) > .58) failures.push(tag + ' 善良胜率 ' + percent(rate(c)) + '，要求 42% 至 58%');
    const order = [at(c.players, 'newbie'), c, at(c.players, 'hard')];
    if (order.every(x => x?.finished) && (rate(order[0]) < rate(c) || rate(c) < rate(order[2]))) {
      failures.push(c.players + ' 人新手、平衡、高难胜率须依次不升，实测 ' + order.map(x => percent(rate(x))).join('、'));
    }
    if (c.day1Bias == null) failures.push(tag + ' 缺首日预测');
    else {
      biases.push(Math.abs(c.day1Bias));
      if (Math.abs(c.day1Bias) > .06 + 1e-12) failures.push(tag + ' 首日偏差 ' + percent(c.day1Bias) + '，绝对值超过 6 个百分点');
    }
    for (const demon of BMR_GROUPS.demon) {
      const share = (c.byDemon?.[demon]?.[1] ?? 0) / c.finished;
      if (share < .12) failures.push(tag + ' ' + demon + ' 占比 ' + percent(share) + '，低于 12%');
    }
  }
  const meanAbsBias = biases.length === sizes.length ? mean(biases) : null;
  if (meanAbsBias > .04 + 1e-12) failures.push('平衡局首日平均绝对偏差 ' + percent(meanAbsBias) + '，超过 4 个百分点');
  return { holdout, complete, pass: complete && !holdout ? !failures.length : null, meanAbsBias, failures };
}

// ── 配对比较 ──
// 每一格用同一批种子比较两个版本。"变差"= 平衡误差 |善良胜率 − 目标| 变大。
// 单格：配对 bootstrap 估计"变差"的单侧 p 值，12 个有目标的格子做 Holm 校正，α = 0.05。
// 合并：所有有目标的格子平衡误差变化的平均值，配对 bootstrap 95% 上界不超过 margin（默认 2 个百分点）。
// 另外三条硬性要求（任一不满足即不通过）：旧报表的每一格在新报表里都在、且至少有一局种子相同（missingCells）；
// 有目标的格子至少有一对双方都打完的局（emptyCells）；新版僵局率低于 maxStallRate（默认 1%，技术报告 12.6 节的验收线），
// 单格不足 100 局时改为不许新增僵局（stalledCells）。配对时丢掉僵局，整格卡死会让"变差"无从计算，不能因此当作通过。
const cellLabel = c => `${c.players} 人 ${c.mode}`;
const stallCount = c => c.stalled ?? [...(c.perGame?.y || '')].filter(y => y === 's').length;

export function compareReports(oldR, newR, { alpha = 0.05, margin = 0.02, reps = 4000, maxStallRate = 0.01 } = {}) {
  const rand = seededRandom('baseline-compare');
  const cells = [];
  const missingCells = [];
  const emptyCells = [];
  const stalledCells = [];
  for (const oc of oldR.cells) {
    const nc = newR.cells.find(c => c.players === oc.players && c.mode === oc.mode);
    if (!nc) { missingCells.push(`${cellLabel(oc)}（新报表里没有这一格）`); continue; }
    const keys = new Set(nc.perGame.key);
    if (!oc.perGame.key.some(k => keys.has(k))) missingCells.push(`${cellLabel(oc)}（没有种子相同的对局）`);
  }
  for (const nc of newR.cells) {
    const oc = oldR.cells.find(c => c.players === nc.players && c.mode === nc.mode);
    if (!oc) continue;
    const games = nc.games ?? nc.perGame.key.length;
    const stalled = stallCount(nc);
    const stallOk = stalled === 0 || (games >= 100 ? stalled / games < maxStallRate : stalled <= stallCount(oc));
    if (!stallOk) stalledCells.push(`${cellLabel(nc)}（僵局 ${stalled}/${games}${games >= 100 ? `，上限 ${pct(maxStallRate)}` : `，旧版 ${stallCount(oc)}`}）`);
    const pairs = [];
    nc.perGame.key.forEach((k, i) => {
      const j = oc.perGame.key.indexOf(k);
      const a = oc.perGame.y[j];
      const b = nc.perGame.y[i];
      if (j !== -1 && a !== 's' && b !== 's') pairs.push([Number(a), Number(b), oc.perGame.setup[j] === nc.perGame.setup[i]]);
    });
    const n = pairs.length;
    const tau = nc.target;
    if (tau != null && !n) emptyCells.push(`${cellLabel(nc)}（没有双方都打完的配对局）`);
    const rate = (xs, k) => xs.reduce((s, p) => s + p[k], 0) / xs.length;
    const err = (xs, k) => (tau == null ? null : Math.abs(rate(xs, k) - tau));
    const dErr = tau == null ? null : err(pairs, 1) - err(pairs, 0);
    let worseP = null;
    const boot = [];
    if (n && tau != null) {
      let le = 0;
      for (let r = 0; r < reps; r++) {
        const s = Array.from({ length: n }, () => pairs[Math.floor(rand() * n)]);
        const d = err(s, 1) - err(s, 0);
        boot.push(d);
        if (d <= 0) le++;
      }
      worseP = (le + 1) / (reps + 1); // "其实没有变差"的单侧 p 值：越小越说明真的变差了
    }
    cells.push({
      players: nc.players, mode: nc.mode, n,
      sameSetup: n ? r3(pairs.filter(p => p[2]).length / n) : null,
      sameOutcome: n ? r3(pairs.filter(p => p[0] === p[1]).length / n) : null,
      oldRate: n ? r3(rate(pairs, 0)) : null, newRate: n ? r3(rate(pairs, 1)) : null,
      dErr: r4(dErr), worseP: r4(worseP), boot
    });
  }
  const styled = cells.filter(c => c.worseP != null).sort((a, b) => a.worseP - b.worseP);
  styled.forEach((c, i) => { c.holm = r4(Math.min(1, c.worseP * (styled.length - i))); });
  for (let i = 1; i < styled.length; i++) styled[i].holm = Math.max(styled[i].holm, styled[i - 1].holm);
  const worse = styled.filter(c => c.holm < alpha);
  const pooledBoot = styled.length ? styled[0].boot.map((_, r) => mean(styled.map(c => c.boot[r]))) : [];
  pooledBoot.sort((a, b) => a - b);
  const pooled = styled.length ? mean(styled.map(c => c.dErr)) : null;
  const upper = pooledBoot.length ? pooledBoot[Math.floor(0.975 * pooledBoot.length)] : null;
  for (const c of cells) delete c.boot;
  const statOk = !worse.length && (upper == null || upper <= margin);
  return {
    alpha, margin, maxStallRate, cells, pooledDErr: r4(pooled), pooledUpper95: r4(upper),
    pass: statOk && !missingCells.length && !emptyCells.length && !stalledCells.length,
    worseCells: worse.map(c => `${c.players} 人 ${c.mode}`),
    missingCells, emptyCells, stalledCells
  };
}

// ── 单次裁定耗时 ──
function perfRun({ sizes, games, reps, seed, edition = 'tb' }) {
  const ms = new Map(sizes.map(n => [n, []]));
  let current = null;
  setDecisionProbe(x => current?.push(x.ms));
  try {
    for (let w = 0; w < 30; w++) { seedGame(`perf-warm:${w}`); try { playGameSafe({ players: 7 + (w % 7), mode: 'balanced', edition }); } finally { unseedGame(); } }
    for (let r = 0; r < reps; r++) {
      for (const players of sizes) {
        current = ms.get(players);
        for (let g = 0; g < games; g++) {
          seedGame(`${seed}:perf:${players}:${g}`);
          try { playGameSafe({ players, mode: 'balanced', edition }); } finally { unseedGame(); }
        }
      }
    }
  } finally {
    setDecisionProbe(null);
  }
  const q = (xs, p) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(p * xs.length))] : null);
  return sizes.map(players => {
    const xs = ms.get(players).sort((a, b) => a - b);
    return { players, decisions: xs.length, p50: r3(q(xs, 0.5)), p95: r3(q(xs, 0.95)), max: r3(xs.at(-1) ?? null) };
  });
}

// ───────────────────────── 入口 ─────────────────────────
// 只在直接运行时执行；测试里 import { compareReports } 不会跑自对局。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {

  const games = Number(arg('games', 300));
  const seeds = String(arg('seeds', arg('seed', 'v1'))).split(',');
  const sizes = String(arg('sizes', arg('edition') === 'bmr' ? '5,6,7,8,9,10,11,12,13,14,15' : '5,7,10,13')).split(',').map(Number);
  const modes = String(arg('modes', 'random,balanced,newbie,hard')).split(',');
  const calN = Number(arg('calibrate', 1650));
  const intensity = Number(arg('intensity', 0.7));
  // --agents v2：模拟 v2（善良只把信息告诉部分玩家，AI 说书人看不到这个线下通道）。缺省为 v1 的"简单档"。
  const threads = arg('threads') ? Number(arg('threads')) : undefined;
  // --model v1：在同一份代码里用 v1 的推理与胜率模型（见 ai/model.mjs），与 v2 做配对比较。
  const model = arg('model', 'v2');
  // --edition snv：梦殒春宵（合法性检查换成 scripts/lib/oracle-snv.mjs，校准用梦殒春宵的胜率模型）。
  const edition = arg('edition', 'tb');

  if (flag('perf')) {
    const out = path.resolve(ROOT, arg('out', '.data/baseline-perf'));
    const t0 = Date.now();
    const rows = perfRun({ sizes: String(arg('sizes', '5,7,10,13,15')).split(',').map(Number), games: Number(arg('games', 12)), reps: Number(arg('reps', 3)), seed: seeds[0], edition });
    const report = { generatedAt: new Date().toISOString(), ...gitInfo(), machine: machine(), knowledge: KNOWLEDGE.version, edition, seed: seeds[0], games: Number(arg('games', 12)), reps: Number(arg('reps', 3)), rows, seconds: Math.round((Date.now() - t0) / 1000) };
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(`${out}.json`, JSON.stringify(report, null, 2) + '\n');
    for (const r of rows) console.log(`${String(r.players).padStart(2)} 人：${r.decisions} 次裁定，p50 ${r.p50} ms，p95 ${r.p95} ms，最长 ${r.max} ms`);
    console.log(`已写入 ${path.relative(ROOT, out)}.json（${machine().cpu}）`);
    process.exit(0);
  }

  const oldFile = arg('compare');
  const oldReport = oldFile ? JSON.parse(fs.readFileSync(path.resolve(ROOT, oldFile), 'utf8')) : null;
  const useSeeds = oldReport ? oldReport.seeds : seeds;
  const useGames = oldReport ? oldReport.games : games;
  const useSizes = oldReport ? [...new Set(oldReport.cells.map(c => c.players))] : sizes;
  const useModes = oldReport ? [...new Set(oldReport.cells.map(c => c.mode))] : modes;
  const simVariant = arg('agents', oldReport?.agents ?? null);

  const t0 = Date.now();
  const cells = [];
  const grid = useSizes.flatMap(players => useModes.map(mode => ({ players, mode })));
  const useEdition = oldReport?.edition ?? edition;
  const jobs = grid.map(({ players, mode }) => cellJobs(players, mode, useSeeds, useGames, intensity, simVariant, useEdition));
  const flat = await runPool(jobs.flat(), { kind: 'row', threads, model });
  let offset = 0;
  for (const [k, { players, mode }] of grid.entries()) {
    {
      const rows = flat.slice(offset, offset + jobs[k].length);
      offset += jobs[k].length;
      const c = summarizeCell(players, mode, rows, useEdition);
      cells.push(c);
      console.log(`${String(players).padStart(2)} 人 ${mode.padEnd(8)} 善良 ${pct(c.goodRate)} [${pct(c.ci95[0])}, ${pct(c.ci95[1])}]  第一天预测 ${pct(c.day1Forecast)}  僵局 ${c.stalled}  合法性违规 ${c.oracleViolations}/${c.oracleChecked}`);
    }
  }
  const simSeconds = Math.round((Date.now() - t0) / 1000);

  if (oldReport) {
    const cmp = compareReports(oldReport, { cells });
    if ((oldReport.agents ?? null) !== simVariant) console.log(`注意：旧报表的模拟档是 ${oldReport.agents ?? '简单档'}，本次是 ${simVariant ?? '简单档'}。`);
    console.log(`\n与 ${oldFile} 逐局配对比较（Holm 校正 α=${cmp.alpha}，合并上界 ≤ ${pp(cmp.margin)} 个百分点）：`);
    for (const c of cmp.cells) {
      console.log(`  ${String(c.players).padStart(2)} 人 ${c.mode.padEnd(8)} ${pct(c.oldRate)} → ${pct(c.newRate)}  平衡误差 ${pp(c.dErr)}  配板相同 ${pct(c.sameSetup)}  结局相同 ${pct(c.sameOutcome)}${c.holm != null ? `  Holm p=${c.holm}` : ''}`);
    }
    console.log(`  合并：平衡误差平均变化 ${pp(cmp.pooledDErr)}，95% 上界 ${pp(cmp.pooledUpper95)}`);
    const violations = cells.reduce((a, c) => a + c.oracleViolations, 0);
    const reasons = [
      cmp.worseCells.length && `显著变差：${cmp.worseCells.join('、')}`,
      cmp.pooledUpper95 > cmp.margin && `合并变化的 95% 上界 ${pp(cmp.pooledUpper95)} 超过容差 ${pp(cmp.margin)}：确实变差，或局数不够`,
      cmp.missingCells.length && `缺格：${cmp.missingCells.join('、')}`,
      cmp.emptyCells.length && `无法配对：${cmp.emptyCells.join('、')}`,
      cmp.stalledCells.length && `僵局过多：${cmp.stalledCells.join('、')}`,
      violations && `合法性违规 ${violations} 条`
    ].filter(Boolean);
    console.log(cmp.pass && !violations ? '结论：通过（没有统计上显著变差的格子，合并变化在容差内，各格齐全且僵局率在验收线内，合法性零违规）'
      : `结论：不通过${reasons.map(r => `（${r}）`).join('')}`);
    process.exit(cmp.pass && !violations ? 0 : 1);
  }

  let calibration = null;
  let calFailed = false;
  if (calN > 0) {
    console.log(`\n校准：自对局 ${calN} 局（种子 ${seeds[0]}）…`);
    const tmp = path.join(os.tmpdir(), `mt-baseline-cal-${process.pid}.json`);
    const t1 = Date.now();
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'calibrate.mjs'), '--sim', String(calN), '--seed', seeds[0], '--out', tmp, '--model', model, '--edition', edition, '--no-setup', ...(simVariant ? ['--agents', simVariant] : [])], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.status === 0 && fs.existsSync(tmp)) {
      const s = JSON.parse(fs.readFileSync(tmp, 'utf8'));
      fs.rmSync(tmp, { force: true });
      calibration = { games: calN, seed: seeds[0], seconds: Math.round((Date.now() - t1) / 1000), cvBrierCurrent: r4(s.cvBrier?.current), cvBrierRefit: r4(s.cvBrier?.fitted), cvBrierDiffCI: s.cvBrier?.diffCI || null, refitCoef: s.WIN_COEF || null };
      console.log(`  按整局分组的 5 折交叉验证 Brier：当前系数 ${calibration.cvBrierCurrent} → 重新拟合 ${calibration.cvBrierRefit}`);
    } else {
      calFailed = true;
      console.log(`  校准失败：${(r.stderr || '').slice(-400)}`);
    }
  }

  const out = path.resolve(ROOT, arg('out', '.data/baseline'));
  const report = {
    generatedAt: new Date().toISOString(), ...gitInfo(), machine: machine(), knowledge: KNOWLEDGE.version,
    seeds, games, intensity, simulator: simVariant ? `agents-${simVariant}` : 'simple', agents: simVariant, model, edition, simSeconds, cells, calibration
  };
  if (edition === 'bmr') report.acceptance = bmrAcceptance(cells, flag('holdout'));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(`${out}.json`, JSON.stringify(report) + '\n');

  const md = [];
  md.push(`# 基线报表（${path.basename(out)}${edition === 'bmr' ? ' · 黯月初升' : edition === 'snv' ? ' · 梦殒春宵' : ''}）`, '');
  md.push(`由 \`node scripts/baseline.mjs\` 生成：提交 \`${(report.commit || '?').slice(0, 8)}\`${report.dirty ? '（有未提交改动）' : ''}，种子 \`${seeds.join('、')}\`，每格每个种子 ${games} 局（每格共 ${games * seeds.length} 局），干预强度 ${intensity}，简单档模拟玩家，知识库 ${KNOWLEDGE.version}。`);
  md.push('第 g 局的种子为 `种子:人数:g`，引擎四条随机流与模拟玩家各用独立种子。逐局结果在同名 .json 里，`--compare` 用它做配对比较。数字只反映模拟玩家，不代表真人桌。', '');
  if (report.acceptance) {
    const { holdout, pass, meanAbsBias, failures } = report.acceptance;
    const status = holdout ? '留出样本，仅报告' : pass == null ? '部分样本，仅报告' : pass ? '通过' : '未通过';
    md.push('## 需求 21.4 验收结果（' + status + '）', '',
      '逐格检查零违规、卡死率 ≤ 1%、新手 ≥ 平衡 ≥ 高难。平衡局另查善良胜率 42% 至 58%、各恶魔 ≥ 12%、首日绝对偏差 ≤ 6 个百分点。', '');
    if (meanAbsBias != null) md.push('五个人数的平衡局首日平均绝对偏差为 ' + (100 * meanAbsBias).toFixed(3) + ' 个百分点，上限为 4。', '');
    md.push(...failures.map(f => '- ' + f), '');
    console.log(status, ...failures);
  }
  md.push('## 善良胜率（95% Wilson 区间）', '');
  md.push(`| 人数 | ${modes.join(' | ')} |`, `|---|${modes.map(() => '---').join('|')}|`);
  for (const players of sizes) md.push(`| ${players} | ${modes.map(m => { const c = cells.find(x => x.players === players && x.mode === m); return `${pct(c.goodRate)}（${pct(c.ci95[0])}–${pct(c.ci95[1])}）`; }).join(' | ')} |`);
  md.push('', '## 每个种子单独看（善良胜率）', '');
  md.push(`| 人数 | 风格 | ${seeds.join(' | ')} |`, `|---|---|${seeds.map(() => '---').join('|')}|`);
  for (const c of cells) {
    const bySeed = seeds.map(s => {
      const idx = c.perGame.key.map((k, i) => (k.startsWith(`${s}:`) ? i : -1)).filter(i => i !== -1);
      const ys = idx.map(i => c.perGame.y[i]).filter(y => y !== 's');
      return pct(ys.length ? ys.filter(y => y === '1').length / ys.length : null);
    });
    md.push(`| ${c.players} | ${c.mode} | ${bySeed.join(' | ')} |`);
  }
  md.push('', '## 第一天白天的平均预测与实际（偏差 = 预测 − 实际）', '');
  md.push(`| 人数 | ${modes.join(' | ')} |`, `|---|${modes.map(() => '---').join('|')}|`);
  for (const players of sizes) md.push(`| ${players} | ${modes.map(m => { const c = cells.find(x => x.players === players && x.mode === m); return `${pct(c.day1Forecast)} / ${pct(c.goodRate)}（${pp(c.day1Bias)}）`; }).join(' | ')} |`);
  if (cells.some(c => c.byDemon)) {
    const demons = [...new Set(cells.flatMap(c => Object.keys(c.byDemon || {})))].sort();
    md.push('', '## 按恶魔的善良胜率与出现占比（占比 · 善良胜/局数）', '', '> 注意：有目标的风格会先锁定或挑选恶魔，再用其余角色向本局目标补偿；因此某一恶魔下的善良胜率是“配板选择后的结果”，不直接等于这个恶魔本身的强度。占比更适合用来检查多样性。', '');
    md.push(`| 人数 | 风格 | ${demons.join(' | ')} |`, `|---|---|${demons.map(() => '---').join('|')}|`);
    for (const c of cells) md.push(`| ${c.players} | ${c.mode} | ${demons.map(d => { const v = c.byDemon?.[d]; return v ? `${pct(c.demonShare?.[d])} · （${v[0]}/${v[1]}）` : '—'; }).join(' | ')} |`);
  }
  md.push('', '## 其他', '');
  md.push('| 人数 | 风格 | 打完 / 僵局 | 平均天数 | 开局估计 | 白天预测 Brier（每局等权） | 分歧裁定 / 局 | 独立合法性检查：违规 / 检查条数 |', '|---|---|---|---|---|---|---|---|');
  for (const c of cells) md.push(`| ${c.players} | ${c.mode} | ${c.finished} / ${c.stalled} | ${c.avgDays} | ${pct(c.setupP)} | ${c.brier} | ${c.branchingPerGame} | ${c.oracleViolations} / ${c.oracleChecked} |`);
  if (calibration) {
    md.push('', '## 胜率模型', '');
    md.push(`\`calibrate --sim ${calibration.games} --seed ${calibration.seed}\`：按整局分组的 5 折交叉验证 Brier，当前系数 ${calibration.cvBrierCurrent}，重新拟合 ${calibration.cvBrierRefit}${calibration.cvBrierDiffCI ? `（重新拟合 − 当前的 95% 区间 ${calibration.cvBrierDiffCI.map(x => x.toFixed(4)).join(' ~ ')}）` : ''}。0.25 = 瞎猜。`);
  }
  md.push('', `自对局用时 ${simSeconds} 秒${calibration ? `，校准 ${calibration.seconds} 秒` : ''}。单次裁定耗时见 \`--perf\` 的单独报表。`, '');
  fs.writeFileSync(`${out}.md`, md.join('\n'));
  console.log(`\n已写入 ${path.relative(ROOT, out)}.json / .md`);
  process.exit(calFailed ? 1 : 0);
}
