// 校准脚本（scripts/calibrate.mjs）的数据管道：--edition snv 时真实对局与 CSV 进入梦殒春宵的开局强度拟合；
// 暗流涌动的校准不受混在同一份记录里的梦殒春宵对局影响。用子进程跑命令行，数据是带种子生成的合成对局。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getBaseSetup, seededRandom } from '../core.mjs';
import { editionById } from '../engine.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SIZES = [5, 7, 9, 11, 13];

/** 按官方配比随机抽一套身份（不考虑男爵/方古等修正，记录里标为标准配比）。 */
function randomRoles(edition, n, rnd) {
  const ed = editionById(edition);
  const counts = getBaseSetup(n);
  const pick = (team, k) => {
    const pool = [...ed.groups[team]];
    const out = [];
    while (out.length < k && pool.length) out.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
    return out;
  };
  return ['townsfolk', 'outsider', 'minion', 'demon'].flatMap(t => pick(t, counts[t]));
}

function gameRecord(edition, i, rnd) {
  const players = SIZES[i % SIZES.length];
  const good = rnd() < 0.5;
  return {
    type: 'game', v: 3, id: `${edition}_${i}`, edition, players, humans: 5, presetLocks: 0, standardSetup: true,
    features: [], forecasts: [], config: { mode: 'random' }, humanStoryteller: false, ledger: [],
    setup: { roles: randomRoles(edition, players, rnd) },
    outcome: { winner: good ? '善良阵营获胜（恶魔已伏诛）' : '邪恶阵营获胜（恶魔屠城）', winAlign: good ? 'good' : 'evil', days: 3 }
  };
}

function calibrate(args) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'calibrate.mjs'), ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(r.status, 0, r.stderr.slice(-800));
  return { out: r.stdout, err: r.stderr };
}

test('校准缓存保留未完局的位置，旧缓存缺少局号时重新计算', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-cal-cache-'));
  try {
    const cache = path.join(dir, 'samples.json');
    const args = ['--edition', 'snv', '--seed', 'cache-gap', '--sim', '3', '--cache', cache];
    calibrate(args);
    const samples = JSON.parse(fs.readFileSync(cache, 'utf8'));
    assert.equal(samples.games.length, 3);
    const missing = { ...samples, games: [samples.games[0], samples.games[2]] };
    fs.writeFileSync(cache, JSON.stringify(missing));
    assert.doesNotMatch(calibrate(args).err, /读取自对局缓存/);
    assert.deepEqual(JSON.parse(fs.readFileSync(cache, 'utf8')), samples);
    samples.games[1] = null;
    fs.writeFileSync(cache, JSON.stringify(samples));
    const { out, err } = calibrate(args);
    assert.match(err, /读取自对局缓存/);
    assert.match(out, /有效开局 2 局/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('校准：--edition snv 时识别梦殒春宵的中文角色名 CSV；不足 200 局时明确提示并跳过拟合', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-cal-'));
  try {
    const rnd = seededRandom('cal-csv');
    const names = editionById('snv').roles;
    const rows = Array.from({ length: 30 }, (_, i) => {
      const g = gameRecord('snv', i, rnd);
      return `${g.players},${g.setup.roles.map(k => names[k][0]).join('、')},${g.outcome.winAlign === 'good' ? '善良' : '邪恶'}`;
    });
    const csv = path.join(dir, 'snv.csv');
    fs.writeFileSync(csv, ['players,roles,winner', ...rows].join('\n'));
    const { out, err } = calibrate(['--edition', 'snv', '--csv', csv]);
    assert.ok(!/跳过 CSV/.test(err), `有行没能识别：${err.slice(0, 300)}`);
    assert.match(out, /有效开局 30 局（真实对局与线下 30 · 自对局 0）/);
    assert.match(out, /不足建议门槛 200 局/);
    assert.ok(!/② 角色强度/.test(out), '梦殒春宵的局不进暗流涌动的角色强度模型');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('校准：暗流涌动与梦殒春宵混在一份记录里，--edition snv 用其中的梦殒春宵局拟合开局强度；--edition tb 的结果与只有暗流涌动时相同', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-cal-'));
  try {
    const rnd = seededRandom('cal-records');
    const tb = Array.from({ length: 120 }, (_, i) => gameRecord('tb', i, rnd));
    const snv = Array.from({ length: 240 }, (_, i) => gameRecord('snv', i, rnd));
    const write = (name, games) => {
      const f = path.join(dir, name);
      fs.writeFileSync(f, games.map(g => JSON.stringify(g)).join('\n') + '\n');
      return f;
    };
    // 两个剧本的局交错排列，模拟同一个服务端的记录目录。
    const interleaved = snv.flatMap((g, i) => (i < tb.length ? [tb[i], g] : [g]));
    const mixed = write('mixed.jsonl', interleaved);
    const tbOnly = write('tb.jsonl', tb);

    const snvOut = path.join(dir, 'snv.json');
    const s = calibrate(['--edition', 'snv', '--records', mixed, '--out', snvOut]);
    assert.match(s.err, /其中 snv 240 局，参与校准 240 局/);
    assert.match(s.out, /②' 梦殒春宵开局强度（开局 240 局：真实对局与线下 240 · 自对局 0/);
    const sug = JSON.parse(fs.readFileSync(snvOut, 'utf8'));
    assert.ok(sug.snvRoleStrength && Object.keys(sug.snvRoleStrength).length > 0, '产出梦殒春宵的角色强度');
    assert.ok(sug.snvSetupBias && Object.keys(sug.snvSetupBias).length > 0);
    assert.equal(sug.roleStrengthAt10, undefined, '不再落进暗流涌动的拟合器、产出空的 roleStrengthAt10');

    const a = path.join(dir, 'tb-mixed.json');
    const b = path.join(dir, 'tb-only.json');
    calibrate(['--edition', 'tb', '--records', mixed, '--out', a]);
    calibrate(['--edition', 'tb', '--records', tbOnly, '--out', b]);
    const ta = JSON.parse(fs.readFileSync(a, 'utf8'));
    assert.ok(Object.keys(ta.roleStrengthAt10 || {}).length > 0, '暗流涌动照常产出角色强度');
    assert.equal(ta.snvRoleStrength, undefined);
    assert.deepEqual(ta, JSON.parse(fs.readFileSync(b, 'utf8')), '混入梦殒春宵的局不影响暗流涌动的校准');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('黯月初升校准默认仅抽纯随机，手动非标准配板即使关闭人数过滤也排除', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-cal-bmr-'));
  try {
    const cache = path.join(dir, 'samples.json');
    const records = path.join(dir, 'games.jsonl');
    const rnd = seededRandom('cal-bmr');
    const games = [0, 1].map(i => gameRecord('bmr', i, rnd));
    games[0].setup.roles = ['po', 'assassin', 'fool', 'sailor', 'chambermaid'];
    games[1].setup.roles = ['po', 'godfather', 'fool', 'sailor', 'chambermaid', 'goon'];
    fs.writeFileSync(records, games.map(g => JSON.stringify(g)).join('\n') + '\n');
    const r = calibrate(['--edition', 'bmr', '--sim', '3', '--seed', 'cal-bmr', '--cache', cache, '--records', records, '--all']);
    const samples = JSON.parse(fs.readFileSync(cache, 'utf8'));
    assert.equal(samples.modes, 'random');
    assert.ok(samples.games.every(g => g && g[3] === 'random'));
    assert.ok(samples.features.includes('poCharge'));
    assert.match(r.out, /黯月初升开局强度：有效开局 4 局（真实对局与线下 1 · 自对局 3）/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
