// 黄金对照：用带种子的随机流和假时钟跑一批暗流涌动对局，逐步记录"每个视角能看到的输出"的摘要。
// 结构重构（v2 的 P1）必须让这些摘要逐步相同；算法改动（P2 起）会有意改变它们，届时重新录制并写明原因。
//
//   node scripts/golden.mjs check [--only a,b] [--bundle]   # 与录制结果比较（--bundle：测发布的单文件 HTML 里的引擎）
//   node scripts/golden.mjs record [--force]                # 录制全部场景；已有录制时必须加 --force 才覆盖
//   node scripts/golden.mjs diff <场景> [--base 提交]        # 在 git worktree 里取出基准版本，打印第一个分歧步骤的字段差异
//   node scripts/golden.mjs trace <场景> [--from n] [--to n] [--viewer token] [--out 目录]
//   以上命令加 --edition snv：梦殒春宵的场景（scripts/lib/golden-snv.mjs）与录制文件 test/golden/snv-v1.json
//
// 场景与驱动在 scripts/lib/golden-driver.mjs（暗流涌动）与 scripts/lib/golden-snv.mjs（梦殒春宵）；check / record 按 CPU 核数开 worker 并行。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SCENARIOS, runScenario, computeBaselines, esmApi, makeCanon } from './lib/golden-driver.mjs';
import { BMR_SCENARIOS, runBmrScenario } from './lib/golden-bmr.mjs';
import { SNV_SCENARIOS, runSnvScenario } from './lib/golden-snv.mjs';
import { staleOutputs } from './build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const GOLDEN_FILE = path.join(ROOT, 'test', 'golden', 'tb-v1.json');
/** 梦殒春宵的录制（scripts/lib/golden-snv.mjs 的场景）：node scripts/golden.mjs <命令> --edition snv。 */
export const SNV_GOLDEN_FILE = path.join(ROOT, 'test', 'golden', 'snv-v1.json');
export const BMR_GOLDEN_FILE = path.join(ROOT, 'test', 'golden', 'bmr-v1.json');
const ALL_SCENARIOS = [...SCENARIOS, ...SNV_SCENARIOS, ...BMR_SCENARIOS];
const scenarioById = id => ALL_SCENARIOS.find(s => s.id === id);
const runnerOf = sc => (sc.edition === 'bmr' ? runBmrScenario : sc.edition === 'snv' ? runSnvScenario : runScenario);
const HTML = path.join(ROOT, 'index.html');

export function loadGolden(file = GOLDEN_FILE) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** 并行跑若干场景。返回 Map(id → run | { error })。 */
export async function runMany(ids, { baselines, mode = 'esm', workers = Math.max(1, Math.min(ids.length, (os.availableParallelism?.() || os.cpus().length) - 1)) } = {}) {
  const buckets = Array.from({ length: workers }, () => []);
  ids.forEach((id, i) => buckets[i % workers].push(id));
  const results = new Map();
  await Promise.all(buckets.filter(b => b.length).map(b => new Promise((resolve, reject) => {
    const w = new Worker(new URL('./lib/golden-worker.mjs', import.meta.url), { workerData: { ids: b, baselines, mode, html: HTML } });
    w.on('message', m => results.set(m.id, m.error ? { error: m.error } : m.run));
    w.on('error', reject);
    w.on('exit', code => (code === 0 ? resolve() : reject(new Error(`worker 退出码 ${code}`))));
  })));
  return results;
}

/** 比较一次运行与录制结果；返回 null 表示一致，否则返回第一个分歧的描述。 */
export function compareRun(rec, run, { cloud = true } = {}) {
  if (run.error) return { kind: 'error', error: run.error.split('\n').slice(0, 3).join(' | ') };
  const n = Math.min(rec.digests.length, run.digests.length);
  for (let i = 0; i < n; i++) if (rec.digests[i] !== run.digests[i]) return { kind: 'step', index: i, label: run.labels?.[i] };
  if (rec.digests.length !== run.digests.length) return { kind: 'length', recorded: rec.digests.length, now: run.digests.length, label: run.labels?.[n] };
  if (JSON.stringify(rec.ends) !== JSON.stringify(run.ends)) return { kind: 'record' };
  if (cloud && JSON.stringify(rec.cloud) !== JSON.stringify(run.cloud)) return { kind: 'cloud', index: rec.cloud.findIndex((c, i) => c !== run.cloud[i]) };
  return null;
}

/** 运行中出现的问题（与录制无关、必须为零）：独立合法性检查的违规、非校验类的内部错误。 */
export function runProblems(run) {
  const out = [];
  for (const v of run.summary?.oracle?.violations || []) out.push(`合法性：第${v.day}夜 ${v.seat + 1}号 ${v.role} ${v.kind}：${v.reason}`);
  for (const k of Object.keys(run.coverage || {})) if (k.startsWith('内部错误:')) out.push(k);
  return out;
}

/** check 的主体（npm test 也调用它）。返回 { results: [{ id, diff, problems }], ms }。 */
export async function checkAll({ only = null, mode = 'esm', file = GOLDEN_FILE } = {}) {
  const golden = loadGolden(file);
  const recs = golden.scenarios.filter(s => !only || only.includes(s.id));
  if (only) for (const id of only) if (!recs.some(r => r.id === id)) throw new Error(`录制文件里没有场景 ${id}`);
  const t0 = Date.now();
  const runs = await runMany(recs.map(r => r.id).filter(id => scenarioById(id)), { baselines: golden.setupBaselines, mode });
  const results = recs.map(rec => {
    const run = runs.get(rec.id);
    if (!run) return { id: rec.id, diff: { kind: 'missing', error: '场景定义已不存在' }, problems: [] };
    return { id: rec.id, diff: compareRun(rec, run, { cloud: mode !== 'bundle' }), problems: runProblems(run) };
  });
  return { results, ms: Date.now() - t0 };
}

function gitInfo() {
  try {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['status', '--porcelain', '--', '*.mjs', 'dist'], { cwd: ROOT, encoding: 'utf8' }).trim().length > 0;
    return { commit, dirty };
  } catch {
    return { commit: null, dirty: null };
  }
}

/** 录制文件：头部一行，之后每个场景一行，重录时 diff 能看出哪些场景变了。 */
function writeGolden(file, { edition = 'tb', baselines, coverage, scenarios }) {
  const head = {
    version: 2,
    edition,
    note: '由 scripts/golden.mjs record 生成，请勿手改。每个场景的 digests 是逐步摘要；编号已换成序号，time 字段不计。',
    provenance: { node: process.version, v8: process.versions.v8, ...gitInfo(), recordedAt: new Date().toISOString() },
    setupBaselines: baselines,
    coverage
  };
  const body = JSON.stringify(head, null, 1).replace(/\n}$/, '');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${body},\n "scenarios": [\n${scenarios.map(s => `  ${JSON.stringify(s)}`).join(',\n')}\n ]\n}\n`);
}

// ── 结构化差异：两份视图在哪些路径上不同 ──
function diffPaths(a, b, p = '', out = [], limit = 60) {
  if (out.length >= limit) return out;
  if (a === b) return out;
  const ta = Array.isArray(a) ? 'array' : a === null ? 'null' : typeof a;
  const tb = Array.isArray(b) ? 'array' : b === null ? 'null' : typeof b;
  if (ta !== tb || (ta !== 'object' && ta !== 'array')) {
    out.push(`${p || '(根)'}: ${JSON.stringify(a)?.slice(0, 120)} → ${JSON.stringify(b)?.slice(0, 120)}`);
    return out;
  }
  if (ta === 'array') {
    if (a.length !== b.length) out.push(`${p}.length: ${a.length} → ${b.length}`);
    for (let i = 0; i < Math.min(a.length, b.length); i++) diffPaths(a[i], b[i], `${p}[${i}]`, out, limit);
    return out;
  }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diffPaths(a[k], b[k], `${p}.${k}`, out, limit);
  return out;
}

async function main() {
  const [cmd = 'check', ...rest] = process.argv.slice(2);
  const arg = (k, d = null) => {
    const i = rest.indexOf(`--${k}`);
    return i === -1 ? d : rest[i + 1];
  };
  const flag = k => rest.includes(`--${k}`);
  const edition = arg('edition', 'tb');
  const LIST = edition === 'bmr' ? BMR_SCENARIOS : edition === 'snv' ? SNV_SCENARIOS : SCENARIOS;
  const FILE = edition === 'bmr' ? BMR_GOLDEN_FILE : edition === 'snv' ? SNV_GOLDEN_FILE : GOLDEN_FILE;

  if (cmd === 'check') {
    const mode = flag('bundle') ? 'bundle' : 'esm';
    if (mode === 'bundle') {
      const stale = staleOutputs();
      if (stale.length) throw new Error(`单文件版与源文件不一致（${stale.join('、')}），请先 npm run build`);
    }
    const only = arg('only') ? arg('only').split(',') : null;
    const { results, ms } = await checkAll({ only, mode, file: arg('file', FILE) });
    let bad = 0;
    for (const r of results) {
      const fail = r.diff || r.problems.length;
      if (fail) bad++;
      console.log(`  ${fail ? '✗' : '✓'} ${r.id}${r.diff ? `：${JSON.stringify(r.diff)}` : ''}${r.problems.length ? `\n      ${r.problems.slice(0, 5).join('\n      ')}` : ''}`);
    }
    console.log(bad ? `${bad}/${results.length} 个场景不通过（${mode === 'bundle' ? '单文件版' : '源模块'}，${(ms / 1000).toFixed(1)} 秒）` : `全部 ${results.length} 个场景一致（${mode === 'bundle' ? '单文件版' : '源模块'}，${(ms / 1000).toFixed(1)} 秒）`);
    if (bad) console.log('定位：node scripts/golden.mjs diff <场景>（与录制时的提交对比第一个分歧步骤）');
    process.exitCode = bad ? 1 : 0;
  } else if (cmd === 'record') {
    const file = arg('out', FILE);
    const old = fs.existsSync(file) ? loadGolden(file) : null;
    // 梦殒春宵的开局强度基线由剧本内部的固定种子算出，不需要钉在录制文件里。
    const baselines = edition !== 'tb' ? {} : computeBaselines(esmApi);
    const t0 = Date.now();
    const runs = await runMany(LIST.map(s => s.id), { baselines });
    const coverage = {};
    const scenarios = [];
    const problems = [];
    for (const sc of LIST) {
      const run = runs.get(sc.id);
      if (run.error) throw new Error(`${sc.id} 运行出错：${run.error}`);
      problems.push(...runProblems(run).map(p => `${sc.id} ${p}`));
      for (const [k, n] of Object.entries(run.coverage)) coverage[k] = (coverage[k] || 0) + n;
      const { oracle, ...summary } = run.summary;
      scenarios.push({ id: sc.id, quick: sc.quick, summary: { ...summary, oracleChecked: oracle.checked, oracleSkippedGames: oracle.skipped }, digests: run.digests, ends: run.ends, cloud: run.cloud });
      console.log(`  ${sc.id}  ${String(run.summary.steps).padStart(4)} 步  ${run.summary.games} 局  校验报错 ${run.summary.errors}  ${run.summary.winners.join(' / ') || run.summary.finalPhase}${run.summary.stalled ? '（中途僵局，已停）' : ''}`);
    }
    if (problems.length) throw new Error(`录制中发现问题，不写入：\n${problems.join('\n')}`);
    const sorted = Object.fromEntries(Object.entries(coverage).sort((a, b) => a[0].localeCompare(b[0])));
    if (old && !flag('force')) {
      const changed = scenarios.filter(s => {
        const o = old.scenarios?.find(x => x.id === s.id);
        return !o || JSON.stringify(o.digests) !== JSON.stringify(s.digests) || JSON.stringify(o.ends) !== JSON.stringify(s.ends);
      });
      console.log(`\n与现有录制相比有 ${changed.length}/${scenarios.length} 个场景不同${changed.length ? `：${changed.slice(0, 8).map(s => s.id).join('、')}${changed.length > 8 ? '…' : ''}` : ''}。`);
      console.log('没有写入。确认这些变化是有意的，再加 --force 覆盖，并在提交说明里写明原因。');
      process.exitCode = changed.length ? 1 : 0;
      return;
    }
    writeGolden(file, { edition, baselines, coverage: sorted, scenarios });
    console.log('覆盖（全部场景合计）：');
    for (const [k, n] of Object.entries(sorted)) console.log(`  ${k.padEnd(28)} ${n}`);
    console.log(`已录制 ${scenarios.length} 个场景（${scenarios.reduce((a, s) => a + s.digests.length, 0)} 步），用时 ${((Date.now() - t0) / 1000).toFixed(1)} 秒 → ${path.relative(ROOT, file)}`);
  } else if (cmd === 'diff') {
    const id = rest[0];
    const golden = loadGolden(FILE);
    const base = arg('base', golden.provenance?.commit);
    if (!base) throw new Error('录制文件里没有提交号，请用 --base 指定');
    const sc = LIST.find(s => s.id === id);
    if (!sc) throw new Error(`没有场景 ${id}`);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-golden-base-'));
    execFileSync('git', ['worktree', 'add', '--detach', tmp, base], { cwd: ROOT, stdio: 'ignore' });
    try {
      const tbDriver = await import(pathToFileURL(path.join(tmp, 'scripts', 'lib', 'golden-driver.mjs')).href);
      let baseDriver = tbDriver;
      if (edition === 'snv' || edition === 'bmr') {
        const module = await import(pathToFileURL(path.join(tmp, 'scripts', 'lib', 'golden-' + edition + '.mjs')).href);
        baseDriver = { esmApi: tbDriver.esmApi,
          SCENARIOS: edition === 'bmr' ? module.BMR_SCENARIOS : module.SNV_SCENARIOS,
          runScenario: edition === 'bmr' ? module.runBmrScenario : module.runSnvScenario };
      }
      const baseSc = baseDriver.SCENARIOS.find(s => s.id === id);
      if (!baseSc) throw new Error(`基准版本里没有场景 ${id}`);
      const baselines = golden.setupBaselines;
      const a = await baseDriver.runScenario(baseSc, { api: baseDriver.esmApi, baselines });
      const b = await runnerOf(sc)(sc, { api: esmApi, baselines });
      const k = a.digests.findIndex((d, i) => d !== b.digests[i]);
      if (k === -1 && a.digests.length === b.digests.length) {
        console.log(`${id}：与 ${base.slice(0, 8)} 逐步一致`);
        return;
      }
      const at = k === -1 ? Math.min(a.digests.length, b.digests.length) : k;
      const grab = async (driver, s) => {
        let got = null;
        await driver.runScenario(s, { api: driver.esmApi, baselines, onStep: x => { if (x.index === at) got = { label: x.label, ok: x.ok, err: x.err, views: Object.fromEntries(x.views) }; } });
        return got;
      };
      const va = await grab(baseDriver, baseSc);
      const vb = await grab({ runScenario: runnerOf(sc), esmApi }, sc);
      console.log(`${id}：第 ${at} 步开始不同（基准 ${base.slice(0, 8)} → 当前工作区）`);
      console.log(`  基准：${JSON.stringify(va?.label)} ${va?.ok ? 'ok' : `✗ ${va?.err}`}`);
      console.log(`  当前：${JSON.stringify(vb?.label)} ${vb?.ok ? 'ok' : `✗ ${vb?.err}`}`);
      for (const p of diffPaths(va, vb)) console.log(`  ${p}`);
    } finally {
      execFileSync('git', ['worktree', 'remove', '--force', tmp], { cwd: ROOT, stdio: 'ignore' });
    }
  } else if (cmd === 'trace') {
    const id = rest[0];
    const sc = LIST.find(s => s.id === id);
    if (!sc) throw new Error(`没有场景 ${id}`);
    const from = Number(arg('from', 0));
    const to = Number(arg('to', Infinity));
    const viewer = arg('viewer');
    const dir = arg('out', path.join(ROOT, '.data', 'golden-trace'));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${id}.jsonl`);
    const canon = makeCanon();
    const lines = [];
    await runnerOf(sc)(sc, {
      baselines: loadGolden(FILE).setupBaselines,
      onStep: ({ index, label, ok, err, views }) => {
        if (index < from || index > to) return;
        const v = viewer ? { [viewer]: views.get(viewer) } : Object.fromEntries(views);
        lines.push(canon({ index, label, ok, err, views: v }));
      }
    });
    fs.writeFileSync(file, lines.join('\n') + '\n');
    console.log(`已写入 ${path.relative(ROOT, file)}（${lines.length} 步）`);
  } else {
    throw new Error(`未知命令 ${cmd}（check / record / diff / trace）`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => {
    console.error(e?.message || e);
    process.exitCode = 1;
  });
}
