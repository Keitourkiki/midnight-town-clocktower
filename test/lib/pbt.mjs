import { seededRandom } from '../../core/random.mjs';

export function integer(lo, hi) {
  if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || hi < lo) throw new RangeError('整数范围无效');
  return rand => lo + Math.floor(rand() * (hi - lo + 1));
}

export function pick(arr) {
  const index = integer(0, arr.length - 1);
  return rand => arr[index(rand)];
}

export function arrayOf(itemGen, { min = 0, max = 6 } = {}) {
  if (min < 0) throw new RangeError('数组长度不能为负');
  const length = integer(min, max);
  return rand => Array.from({ length: length(rand) }, () => itemGen(rand));
}

export function record(shape) {
  const fields = Object.entries(shape);
  return rand => Object.fromEntries(fields.map(([key, gen]) => [key, gen(rand)]));
}

export function oneOf(...gens) {
  const choose = pick(gens);
  return rand => choose(rand)(rand);
}

// 同步性质可直接使用断言，也可返回 false 表示失败。
export function forAll(label, gen, predicate, { runs = 100, seed = label } = {}) {
  if (!Number.isSafeInteger(runs) || runs < 1) throw new RangeError('运行次数必须为正整数');
  const rand = seededRandom(seed);
  for (let i = 1; i <= runs; i++) {
    let input = '生成失败';
    try {
      const value = gen(rand);
      input = JSON.stringify(value);
      if (predicate(value) === false) throw new Error('性质返回 false');
    } catch (cause) {
      throw new Error(`${label} 种子=${seed} 第 ${i} 次 反例=${input} 原因=${cause?.message ?? cause}`, { cause });
    }
  }
}
