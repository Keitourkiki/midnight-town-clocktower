// 黄金对照（快速子集）：几个小人数场景逐步比较各视角的可见输出。完整的 40 个场景用 `npm run golden`。
// 有意改变行为时（v2 的 P2 起），用 `node scripts/golden.mjs record` 重新录制，并在提交说明里写明原因。
import test from 'node:test';
import assert from 'node:assert/strict';
import { SCENARIOS, runScenario, loadGolden, compareRun } from '../scripts/golden.mjs';
import { cryptoRand, setRandomSource, seededRandom, clockNow, setClock } from '../core.mjs';

test('种子随机源与假时钟：同一种子序列相同；恢复后回到加密随机数与系统时钟', () => {
  const a = seededRandom('x');
  const b = seededRandom('x');
  const c = seededRandom('y');
  const xs = Array.from({ length: 5 }, () => a());
  assert.deepEqual(xs, Array.from({ length: 5 }, () => b()));
  assert.notDeepEqual(xs, Array.from({ length: 5 }, () => c()));
  assert.ok(xs.every(x => x >= 0 && x < 1));
  setRandomSource(seededRandom('z'));
  const first = cryptoRand();
  setRandomSource(seededRandom('z'));
  assert.equal(cryptoRand(), first);
  setRandomSource(null);
  setClock(() => 42);
  assert.equal(clockNow(), 42);
  setClock(null);
  assert.ok(Math.abs(clockNow() - Date.now()) < 1000);
});

test('黄金对照：暗流涌动快速子集与录制结果逐步一致', async () => {
  const golden = loadGolden();
  const quick = golden.scenarios.filter(s => s.quick);
  assert.ok(quick.length >= 4, '快速子集至少 4 个场景');
  for (const rec of quick) {
    const sc = SCENARIOS.find(s => s.id === rec.id);
    assert.ok(sc, `场景 ${rec.id} 的定义不存在`);
    const diff = compareRun(rec, await runScenario(sc));
    assert.equal(diff, null, `${rec.id} 与录制结果不同：${JSON.stringify(diff)}（用 node scripts/golden.mjs trace ${rec.id} 导出完整输出对比）`);
  }
});
