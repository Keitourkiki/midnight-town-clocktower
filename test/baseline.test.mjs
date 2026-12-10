// 配对基线比较（scripts/baseline.mjs 的 compareReports）：整格卡死、僵局过多、缺格都不能判为通过。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareReports } from '../scripts/baseline.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 一格的逐局结果：ys 每个字符是一局（'1' 善良胜、'0' 邪恶胜、's' 僵局），种子 seed:0、seed:1…… */
function cell(players, mode, target, ys, seed = 'v1') {
  return {
    players, mode, target, games: ys.length, stalled: [...ys].filter(y => y === 's').length,
    perGame: { key: [...ys].map((_, g) => `${seed}:${g}`), y: ys, setup: [...ys].map((_, g) => `setup${g}`) }
  };
}
const report = (...cells) => ({ cells });
const alt = n => Array.from({ length: n }, (_, g) => String(g % 2)).join('');
const opts = { reps: 200 };

test('配对比较：整格卡死（1010 → ssss）不通过；旧实现在这里会判为通过', () => {
  const r = compareReports(report(cell(7, 'balanced', 0.5, '1010')), report(cell(7, 'balanced', 0.5, 'ssss')), opts);
  assert.equal(r.pass, false);
  assert.equal(r.stalledCells.length, 1);
  assert.match(r.stalledCells[0], /7 人 balanced/);
  assert.equal(r.emptyCells.length, 1, '有目标的格子没有一对双方都打完的局');
  // 没有目标的格子同样按僵局率判。
  assert.equal(compareReports(report(cell(7, 'random', null, '1010')), report(cell(7, 'random', null, 'ssss')), opts).pass, false);
});

test('配对比较：僵局率达到 1% 不通过；不足 100 局的格子不许新增僵局；上限可以调整', () => {
  const base = alt(100);
  const oneStall = 's' + base.slice(1);
  assert.equal(compareReports(report(cell(10, 'balanced', 0.5, base)), report(cell(10, 'balanced', 0.5, base)), opts).pass, true);
  const r = compareReports(report(cell(10, 'balanced', 0.5, base)), report(cell(10, 'balanced', 0.5, oneStall)), opts);
  assert.equal(r.pass, false, '1/100 = 1%，没有低于验收线');
  assert.match(r.stalledCells[0], /僵局 1\/100/);
  assert.equal(compareReports(report(cell(10, 'balanced', 0.5, base)), report(cell(10, 'balanced', 0.5, oneStall)), { ...opts, maxStallRate: 0.05 }).pass, true);
  // 小格子：旧版也卡死过一局时，新版一局不算变差；多一局就不通过。
  assert.equal(compareReports(report(cell(5, 'hard', 0.4, 's010')), report(cell(5, 'hard', 0.4, 's010')), opts).pass, true);
  assert.equal(compareReports(report(cell(5, 'hard', 0.4, 's010')), report(cell(5, 'hard', 0.4, 'ss10')), opts).pass, false);
});

test('配对比较：旧报表的格子在新报表里缺失、或没有种子相同的对局，都不通过', () => {
  const old = report(cell(5, 'balanced', 0.5, alt(40)), cell(7, 'balanced', 0.5, alt(40)));
  const missing = compareReports(old, report(cell(5, 'balanced', 0.5, alt(40))), opts);
  assert.equal(missing.pass, false);
  assert.deepEqual(missing.missingCells, ['7 人 balanced（新报表里没有这一格）']);
  const otherSeeds = compareReports(old, report(cell(5, 'balanced', 0.5, alt(40)), cell(7, 'balanced', 0.5, alt(40), 'v9')), opts);
  assert.equal(otherSeeds.pass, false);
  assert.match(otherSeeds.missingCells[0], /没有种子相同的对局/);
});

test('配对比较：零僵局的同一份报表与自己比较通过（含仓库里的两份基线）', () => {
  const same = report(cell(5, 'balanced', 0.5, alt(60)), cell(5, 'random', null, alt(60)));
  const r = compareReports(same, same, opts);
  assert.equal(r.pass, true);
  assert.deepEqual([r.missingCells, r.emptyCells, r.stalledCells, r.worseCells], [[], [], [], []]);
  for (const f of ['docs/baseline/tb-v3.json', 'docs/baseline/snv-p4.json']) {
    const rep = JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    const self = compareReports(rep, rep, opts);
    assert.equal(self.pass, true, f);
    assert.equal(self.cells.length, rep.cells.length);
  }
});
