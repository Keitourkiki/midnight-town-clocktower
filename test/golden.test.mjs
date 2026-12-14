// 黄金对照：全部场景逐步比较各视角的可见输出（多线程并行），另用快速子集检查发布的单文件 HTML。
// 有意改变行为时（v2 的 P2 起），用 `node scripts/golden.mjs record --force` 重新录制，并在提交说明里写明原因。
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkAll, loadGolden, BMR_GOLDEN_FILE, SNV_GOLDEN_FILE } from '../scripts/golden.mjs';
import { staleOutputs } from '../scripts/build.mjs';
import {
  cryptoRand, setRandomSource, setRandomStreams, seededRandom, clockNow, setClock, setupRand, ruleRand, miscRand, idRand, secureRand
} from '../core.mjs';
import { secureCode, randomCode } from '../engine.mjs';

test('随机流：种子可复现；四条流互不影响；凭据随机数不受注入影响', () => {
  const a = seededRandom('x');
  const b = seededRandom('x');
  const xs = Array.from({ length: 5 }, () => a());
  assert.deepEqual(xs, Array.from({ length: 5 }, () => b()));
  assert.ok(xs.every(x => x >= 0 && x < 1));

  setRandomStreams({ setup: seededRandom('s'), rule: seededRandom('r'), misc: seededRandom('m'), id: seededRandom('i') });
  const rule1 = [ruleRand(), ruleRand()];
  setRandomStreams({ setup: seededRandom('s'), rule: seededRandom('r'), misc: seededRandom('m'), id: seededRandom('i') });
  idRand(); idRand(); idRand(); setupRand(); miscRand(); // 其他流多抽几次
  assert.deepEqual([ruleRand(), ruleRand()], rule1, '其他流的用量不影响 rule 流');
  setRandomStreams(null);

  setRandomSource(() => 0);
  assert.equal(cryptoRand(), 0);
  assert.equal(setupRand(), 0, '没单独注入的流退回总随机源');
  const tokens = new Set(Array.from({ length: 20 }, () => secureCode(16)));
  assert.equal(tokens.size, 20, '凭据不受注入的随机源影响');
  assert.ok(secureRand() >= 0);
  assert.equal(randomCode(4), '2222', '编号用的是可注入的流');
  setRandomSource(null);

  setClock(() => 42);
  assert.equal(clockNow(), 42);
  setClock(null);
  assert.ok(Math.abs(clockNow() - Date.now()) < 1000);
});

test('黄金对照：全部场景与录制结果逐步一致，独立合法性检查零违规', async () => {
  const golden = loadGolden();
  assert.ok(golden.scenarios.length >= 40);
  assert.ok(golden.setupBaselines?.[7]?.sd > 0, '录制文件里钉着开局基线');
  const { results } = await checkAll();
  const bad = results.filter(r => r.diff || r.problems.length);
  assert.deepEqual(bad.map(r => `${r.id} ${JSON.stringify(r.diff)} ${r.problems.join('；')}`), [], '定位：node scripts/golden.mjs diff <场景>');
});

test('黄金对照：发布的单文件 HTML 与源模块行为一致（快速子集）', async () => {
  assert.deepEqual(staleOutputs(), [], '单文件版与源文件不一致，请先 npm run build');
  const quick = loadGolden().scenarios.filter(s => s.quick).map(s => s.id);
  assert.ok(quick.length >= 5);
  const { results } = await checkAll({ only: quick, mode: 'bundle' });
  const bad = results.filter(r => r.diff || r.problems.length);
  assert.deepEqual(bad.map(r => `${r.id} ${JSON.stringify(r.diff)}`), []);
});

test('梦殒春宵黄金对照：全部场景在源模块与单文件 HTML 里都与录制结果逐步一致，独立合法性检查零违规', async () => {
  const golden = loadGolden(SNV_GOLDEN_FILE);
  assert.equal(golden.edition, 'snv');
  assert.ok(golden.scenarios.length >= 12);
  for (const mode of ['esm', 'bundle']) {
    const { results } = await checkAll({ file: SNV_GOLDEN_FILE, mode });
    const bad = results.filter(r => r.diff || r.problems.length);
    assert.deepEqual(bad.map(r => `[${mode}] ${r.id} ${JSON.stringify(r.diff)} ${r.problems.join('；')}`), [], '定位：node scripts/golden.mjs diff <场景> --edition snv');
  }
});

test('黯月初升黄金对照：完整场景、关键交互、全员视角和终局独立审计', async () => {
  const golden = loadGolden(BMR_GOLDEN_FILE);
  assert.ok(golden.scenarios.length >= 12);
  for (const sc of golden.scenarios) {
    assert.equal(sc.summary.finalPhase, 'end', sc.id);
    assert.ok(sc.summary.oracleChecked > 0 && sc.summary.oracleSkippedGames === 0, sc.id);
  }
  for (const k of [
    '角色/zombuul', '角色/pukka', '角色/shabaloth', '角色/po', '角色/godfather', '角色/devilsadvocate',
    '角色/assassin', '角色/mastermind', '账本/bmr_lunatic', '账本/bmr_goon', '账本/bmr_moonchild',
    '账本/bmr_tinker', '账本/bmr_feign', '账本/bmr_revive', '账本/bmr_mastermind_day', '账本/bmr_saved',
    '说书人离席', '操作/persist', '操作/translate', '操作/advisor', '处决真死座位', '处决假死座位', '处决免死'
  ]) assert.ok(golden.coverage[k], k);
  for (const mode of ['esm', 'bundle']) {
    const { results } = await checkAll({ mode, file: BMR_GOLDEN_FILE });
    assert.deepEqual(results.filter(r => r.diff || r.problems.length), [], '定位请运行 node scripts/golden.mjs diff <场景> --edition bmr');
  }
});
