// 基线报表：用带种子的自对局给当前版本拍一张"体检照"，供之后每个算法改动做配对比较。
//
//   node scripts/baseline.mjs                         # 默认：5/7/10/13 人 × 4 种风格 × 每格 300 局，种子 v1，另跑 1650 局校准
//   node scripts/baseline.mjs --games 100 --calibrate 0 --out docs/baseline/试跑
//
// 第 g 局的种子 = 种子:人数:g，同一份代码重跑结果完全相同；换一个版本用同一个种子，就是逐局配对的比较。
// 输出 <out>.json（全部数字）与 <out>.md（表格）。数字只反映"简单档"模拟玩家，不代表真人桌。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { playGameSafe, warmSetupBaselines } from './simulate.mjs';
import { setRandomSource, seededRandom } from '../core.mjs';
import { KNOWLEDGE } from '../knowledge.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d = null) => {
  const i = process.argv.indexOf(`--${k}`);
  return i === -1 ? d : process.argv[i + 1];
};
const games = Number(arg('games', 300));
const seed = arg('seed', 'v1');
const sizes = String(arg('sizes', '5,7,10,13')).split(',').map(Number);
const modes = String(arg('modes', 'random,balanced,newbie,hard')).split(',');
const calN = Number(arg('calibrate', 1650));
const out = path.resolve(ROOT, arg('out', 'docs/baseline/tb-v1'));
const intensity = Number(arg('intensity', 0.7));

const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const r3 = x => (x == null ? null : Math.round(x * 1000) / 1000);
const r4 = x => (x == null || !Number.isFinite(Number(x)) ? null : Math.round(Number(x) * 10000) / 10000);
const pct = x => (x == null ? '—' : `${Math.round(x * 100)}%`);
function wilson(k, n, z = 1.96) {
  if (!n) return [null, null];
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [r3(c - h), r3(c + h)];
}

warmSetupBaselines();
const t0 = Date.now();
const cells = [];
for (const players of sizes) {
  for (const mode of modes) {
    const res = [];
    let stalled = 0;
    let ms = 0;
    for (let g = 0; g < games; g++) {
      setRandomSource(seededRandom(`${seed}:${players}:${g}`));
      const t = performance.now();
      const r = playGameSafe({ players, mode, intensity });
      ms += performance.now() - t;
      if (!r) { stalled++; continue; }
      const y = r.goodWin ? 1 : 0;
      const ledger = r.room.ledger || [];
      res.push({
        y,
        days: r.days,
        setupP: r.setupP,
        day1: r.forecasts.find(f => f.day === 1)?.p ?? null,
        brier: r.forecasts.map(f => (f.p - y) ** 2),
        decisions: (r.room.stLog || []).filter(d => d.title !== '开局配板与发身份').length,
        branching: (r.room.stLog || []).filter(d => d.title !== '开局配板与发身份' && (d.options || 0) > 1).length,
        illegal: ledger.filter(e => e.t === 'info' && !e.custom && e.healthy && e.truthful === false).length,
        healthyInfo: ledger.filter(e => e.t === 'info' && !e.custom && e.healthy).length
      });
    }
    setRandomSource(null);
    const wins = res.filter(x => x.y).length;
    const cell = {
      players, mode, games, finished: res.length, stalled,
      goodWins: wins,
      goodRate: r3(wins / Math.max(1, res.length)),
      ci95: wilson(wins, res.length),
      avgDays: r3(mean(res.map(x => x.days))),
      setupP: r3(mean(res.map(x => x.setupP).filter(x => x != null))),
      day1Forecast: r3(mean(res.map(x => x.day1).filter(x => x != null))),
      day1Bias: null,
      brier: r3(mean(res.flatMap(x => x.brier))),
      decisionsPerGame: r3(mean(res.map(x => x.decisions))),
      branchingPerGame: r3(mean(res.map(x => x.branching))),
      msPerGame: r3(ms / games),
      healthyInfo: res.reduce((a, x) => a + x.healthyInfo, 0),
      illegalHealthyInfo: res.reduce((a, x) => a + x.illegal, 0)
    };
    cell.day1Bias = cell.day1Forecast == null ? null : r3(cell.day1Forecast - cell.goodRate);
    cells.push(cell);
    console.log(`${String(players).padStart(2)} 人 ${mode.padEnd(8)} 善良 ${pct(cell.goodRate)} [${pct(cell.ci95[0])}, ${pct(cell.ci95[1])}]  第一天预测 ${pct(cell.day1Forecast)}  僵局 ${stalled}  ${cell.msPerGame.toFixed(0)} ms/局  ${cell.branchingPerGame} 次分歧裁定/局`);
  }
}
const simSeconds = (Date.now() - t0) / 1000;

let calibration = null;
if (calN > 0) {
  console.log(`\n校准：自对局 ${calN} 局（种子 ${seed}）…`);
  const tmp = path.join(os.tmpdir(), `mt-baseline-cal-${process.pid}.json`);
  const t1 = Date.now();
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'calibrate.mjs'), '--sim', String(calN), '--seed', seed, '--out', tmp], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status === 0 && fs.existsSync(tmp)) {
    const s = JSON.parse(fs.readFileSync(tmp, 'utf8'));
    fs.rmSync(tmp, { force: true });
    calibration = { games: calN, seconds: Math.round((Date.now() - t1) / 1000), cvBrierCurrent: r4(s.cvBrier?.current), cvBrierRefit: r4(s.cvBrier?.fitted), refitCoef: s.WIN_COEF || null };
    console.log(`  按整局分组的 5 折交叉验证 Brier：当前系数 ${calibration.cvBrierCurrent} → 重新拟合 ${calibration.cvBrierRefit}`);
  } else {
    console.log(`  校准失败：${(r.stderr || '').slice(-400)}`);
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  node: process.version,
  knowledge: KNOWLEDGE.version,
  seed, games, intensity, simulator: 'simple',
  simSeconds: Math.round(simSeconds),
  cells,
  calibration
};
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(`${out}.json`, JSON.stringify(report, null, 2) + '\n');

const md = [];
md.push(`# 基线报表（${path.basename(out)}）`, '');
md.push(`由 \`node scripts/baseline.mjs\` 生成：种子 \`${seed}\`，每格 ${games} 局，干预强度 ${intensity}，简单档模拟玩家（scripts/simulate.mjs），Node ${process.version}，知识库 ${KNOWLEDGE.version}。`);
md.push('第 g 局的种子为 `种子:人数:g`。数字只反映模拟玩家，不代表真人桌。', '');
md.push('## 善良胜率（95% Wilson 区间）', '');
md.push(`| 人数 | ${modes.join(' | ')} |`, `|---|${modes.map(() => '---').join('|')}|`);
for (const players of sizes) {
  md.push(`| ${players} | ${modes.map(m => { const c = cells.find(x => x.players === players && x.mode === m); return `${pct(c.goodRate)}（${pct(c.ci95[0])}–${pct(c.ci95[1])}）`; }).join(' | ')} |`);
}
md.push('', '## 第一天白天的平均预测与实际（偏差 = 预测 − 实际）', '');
md.push(`| 人数 | ${modes.join(' | ')} |`, `|---|${modes.map(() => '---').join('|')}|`);
for (const players of sizes) {
  md.push(`| ${players} | ${modes.map(m => { const c = cells.find(x => x.players === players && x.mode === m); return `${pct(c.day1Forecast)} / ${pct(c.goodRate)}（${c.day1Bias >= 0 ? '+' : ''}${Math.round(c.day1Bias * 100)}）`; }).join(' | ')} |`);
}
md.push('', '## 其他', '');
md.push('| 人数 | 风格 | 打完 / 僵局 | 平均天数 | 开局估计 | 白天预测 Brier | 分歧裁定 / 局 | 毫秒 / 局 | 健康信息 / 其中非法 |', '|---|---|---|---|---|---|---|---|---|');
for (const c of cells) md.push(`| ${c.players} | ${c.mode} | ${c.finished} / ${c.stalled} | ${c.avgDays} | ${pct(c.setupP)} | ${c.brier} | ${c.branchingPerGame} | ${Math.round(c.msPerGame)} | ${c.healthyInfo} / ${c.illegalHealthyInfo} |`);
if (calibration) {
  md.push('', '## 胜率模型', '');
  md.push(`\`calibrate --sim ${calibration.games} --seed ${seed}\`：按整局分组的 5 折交叉验证 Brier，当前系数 ${calibration.cvBrierCurrent}，重新拟合 ${calibration.cvBrierRefit}（0.25 = 瞎猜）。`);
}
md.push('', `自对局用时 ${Math.round(simSeconds)} 秒${calibration ? `，校准 ${calibration.seconds} 秒` : ''}。`, '');
fs.writeFileSync(`${out}.md`, md.join('\n'));
console.log(`\n已写入 ${path.relative(ROOT, out)}.json / .md`);
