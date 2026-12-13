import test from 'node:test';
import assert from 'node:assert/strict';
import { forAll, integer, pick, arrayOf, record, oneOf } from './lib/pbt.mjs';

test('性质测试按种子复现组合输入，默认运行 100 次', () => {
  const gen = record({ n: integer(-1, 1), list: arrayOf(oneOf(pick(['甲']), integer(2, 2)), { min: 2, max: 2 }) });
  function sample(options) {
    const rows = [];
    forAll('组合', gen, row => rows.push(row), options);
    return rows;
  }
  const rows = sample();
  assert.equal(rows.length, 100);
  assert.deepEqual(sample({ seed: '组合', runs: 5 }), rows.slice(0, 5));
  assert.notDeepEqual(sample({ seed: '另一组' }), rows);
  assert.deepEqual(new Set(rows.map(row => row.n)), new Set([-1, 0, 1]));
  assert.ok(rows.every(row => row.list.length === 2));
  assert.deepEqual(new Set(rows.flatMap(row => row.list)), new Set(['甲', 2]));
});

test('性质失败报告原始输入、种子、轮次并保留异常', () => {
  const error = new Error('断言失败');
  assert.throws(() => forAll('修改', record({ n: integer(3, 3) }), row => {
    row.n++;
    throw error;
  }, { seed: '复现' }), e => e.cause === error && /修改.*复现.*1.*"n":3.*断言失败/.test(e.message));
  assert.throws(() => forAll('返回假', integer(7, 7), () => false), /返回假.*7/);
});
